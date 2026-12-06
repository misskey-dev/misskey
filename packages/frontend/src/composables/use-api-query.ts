/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import { computed, getCurrentScope, nextTick, onScopeDispose, ref, watch } from 'vue';
import type * as Misskey from 'misskey-js';
import type { Ref } from 'vue';
import type { ApiFailure, ApiResult } from '@/utility/api/request.js';
import type { ApiGuidance } from '@/utility/api/guidance.js';
import type { Cloneable } from '@/utility/clone.js';
import type { ApiResponse, JsonEndpoint } from '@/utility/api/types.js';
import { deepEqual } from '@/utility/deep-equal.js';
import { deepClone } from '@/utility/clone.js';
import { reportApiCallbackError } from '@/utility/api/report-error.js';
import { resolveApiGuidance } from '@/utility/api/guidance.js';
import { requestApi } from '@/utility/api/request.js';

export type ApiQueryError = { guidance: ApiGuidance; failure: ApiFailure };

export type UseApiQueryOptions<P, T> = {
	/** 取得条件を返す。入れ子まで監視する。有効時に評価が throw すると `error` に `other` の失敗を入れる。 */
	params?: () => P;
	/**
	 * 真の間だけ取得する。偽になると進行中の取得を中断して `data` と `error` を消す。
	 * 省略時は常に真。評価が throw すると `error` に `other` の失敗を入れる。
	 */
	enabled?: () => boolean;
	/**
	 * 監視で有効になった時点に取得条件も評価できていれば、一度だけ呼ぶ。
	 * `undefined` 以外を返すと `data` に採用し、その回の取得を省く。
	 * 有効な状態で先に `refetch()` を呼んだ場合は使わない。throw したら報告して `undefined` と同じ扱いにする。
	 */
	initialData?: () => T | undefined;
	/** 真なら `refetch()` でだけ取得する。取得条件と対象の変化は引き続き監視する。 */
	manual?: boolean;
};

export type UseApiQueryReturn<T> = {
	/** 現在の取得条件に対応するデータ。書き換えでき、同じ条件での再取得中は直前の値を保持する。 */
	data: Ref<T | undefined>;
	/** 取得や条件の評価の失敗。中断時は案内を出す必要がないため失敗として保持しない。 */
	error: Readonly<Ref<ApiQueryError | null>>;
	isPending: Readonly<Ref<boolean>>;
	/**
	 * 現在の条件で取得する。取得の終了・置き換え・中断で解決し、取得の失敗は `error` に反映する。
	 * 無効時や scope の破棄後は送信せずに解決する。
	 */
	refetch: () => Promise<void>;
};

type EvalResult<V> = { ok: true; value: V } | { ok: false; error: unknown };

/** 取得条件は評価した時点の複製だけを持ち、比較・送信・監視に使う。複製の失敗も評価の失敗として扱う。 */
type ParamsEvalResult = { ok: true; snapshot: JsonLike } | { ok: false; error: unknown };

type JsonLike = Parameters<typeof deepEqual>[0];

function snapshotOf(params: unknown): JsonLike {
	// JSON API の params を複製可能な値として扱い、比較用の型に合わせる。
	return deepClone(params as Cloneable) as JsonLike;
}

function useQuery<P, T>(method: 'POST' | 'GET', endpoint: string, opts: UseApiQueryOptions<P, T>): UseApiQueryReturn<T> {
	// Vue が型に適用する Ref のアンラップを避け、呼び出し元の応答型 T を公開する。
	const data = ref<T>() as Ref<T | undefined>;
	const error = ref<ApiQueryError | null>(null);
	const pending = ref(false);

	// abort だけでは受信済みの応答を取り消せないため、世代番号でも結果の反映を制御する。
	let generation = 0;
	let controller: AbortController | null = null;
	let settleInflight: (() => void) | null = null;
	// 最後に評価した条件、通信中の条件、表示中データの条件はずれることがあるため個別に追跡する。
	let inflightParams: { value: JsonLike } | null = null;
	let dataParams: { value: JsonLike } | null = null;
	let seenParams: { value: JsonLike } | null = null;
	let wasEnabled = false;
	let initialDataChecked = false;
	let disposed = false;

	const source = computed(() => [evaluateEnabled(), evaluateParams()] as const);
	let watchedSource: typeof source.value | undefined;

	function evaluateParams(): ParamsEvalResult {
		try {
			return { ok: true, snapshot: snapshotOf(opts.params ? opts.params() : {}) };
		} catch (err) {
			return { ok: false, error: err };
		}
	}

	function evaluateEnabled(): EvalResult<boolean> {
		try {
			return { ok: true, value: opts.enabled?.() ?? true };
		} catch (err) {
			return { ok: false, error: err };
		}
	}

	function evaluateInitialData(): T | undefined {
		try {
			return opts.initialData?.();
		} catch (err) {
			reportApiCallbackError(err);
			return undefined;
		}
	}

	function toQueryError(failure: ApiFailure): ApiQueryError | null {
		let guidance: ApiGuidance | null;
		try {
			guidance = resolveApiGuidance(endpoint, failure);
		} catch (err) {
			// 案内を作れなくても失敗は画面に残す。
			reportApiCallbackError(err);
			guidance = resolveApiGuidance(endpoint, { kind: 'other', raw: err });
		}
		return guidance == null ? null : { guidance, failure };
	}

	function abortInflight(): number {
		// 中断で応答が返ってきても反映されないよう、先に世代を進める。
		const abortedGeneration = ++generation;
		const c = controller;
		const settle = settleInflight;
		controller = null;
		settleInflight = null;
		inflightParams = null;
		c?.abort();
		// 通信側の中断処理を待たずに、この取得を待っている refetch() を解決する。
		settle?.();
		return abortedGeneration;
	}

	function cancelInflight(): number {
		const canceledGeneration = abortInflight();
		if (canceledGeneration === generation) pending.value = false;
		return canceledGeneration;
	}

	function clearData(): void {
		dataParams = null;
		data.value = undefined;
	}

	function resetQuery(failure?: ApiFailure): void {
		seenParams = null;
		// isPending の監視から取り直しても、無効化されたデータは保持しない。
		const generationBeforeClear = generation;
		clearData();
		if (generationBeforeClear !== generation) return;
		const resetGeneration = cancelInflight();
		if (resetGeneration !== generation) return;
		const nextError = failure == null ? null : toQueryError(failure);
		if (resetGeneration === generation) error.value = nextError;
	}

	function startFetch(paramsSnapshot: JsonLike): Promise<void> {
		// 取り直しでは isPending を一時的にも偽にしない。
		const myGeneration = abortInflight();
		if (myGeneration !== generation) return Promise.resolve();
		// ref への代入は同期の監視をその場で呼ぶ。そこで破棄や取り直しが起きたら、この取得は置き換えられている。
		const replaced = () => myGeneration !== generation;
		const snapshot = { value: paramsSnapshot };
		seenParams = snapshot;

		function matchesCurrentSource(): boolean {
			const currentSource = source.value;
			if (currentSource === watchedSource) return true;
			const [enabledResult, paramsResult] = currentSource;
			return enabledResult.ok && enabledResult.value && paramsResult.ok && deepEqual(paramsResult.snapshot, snapshot.value);
		}

		error.value = null;
		if (replaced()) return Promise.resolve();
		if (dataParams == null || !deepEqual(dataParams.value, snapshot.value)) clearData();
		if (replaced()) return Promise.resolve();
		pending.value = true;
		if (replaced()) return Promise.resolve();

		const ac = new AbortController();
		controller = ac;
		inflightParams = snapshot;

		let resolve!: () => void;
		const settled = new Promise<void>((r) => { resolve = r; });
		settleInflight = resolve;

		// requestApi は渡した値を書き換えないので、比較に使う複製をそのまま送る。
		requestApi<T>(endpoint, paramsSnapshot as Record<string, unknown>, { method, signal: ac.signal })
			// requestApi は reject しない約束だが、万一の reject も失敗として扱う
			.catch((err: unknown): ApiResult<never> => ({ ok: false, failure: { kind: 'other', raw: err } }))
			.then(async (result) => {
				if (replaced()) return;
				// 条件の変更が監視の実行前に取り消されることがあるため、監視を待ってから判断する。
				if (!matchesCurrentSource()) {
					if (replaced()) return;
					await nextTick();
					if (replaced()) return;
					if (!matchesCurrentSource()) {
						if (!replaced()) resetQuery();
						return;
					}
				}
				if (replaced()) return;
				controller = null;
				settleInflight = null;
				inflightParams = null;
				// isPending が偽になった時点で、結果を読めるようにしておく。
				if (result.ok) {
					dataParams = snapshot;
					data.value = result.data;
				} else {
					const nextError = toQueryError(result.failure);
					if (!replaced()) error.value = nextError;
				}
				// 結果の同期の監視が取り直した場合は、新しい取得の isPending を倒さない。
				if (!replaced()) pending.value = false;
				resolve();
			});
		return settled;
	}

	function onSourceChange(enabledResult: EvalResult<boolean>, paramsResult: ParamsEvalResult): void {
		if (disposed) return;

		if (!enabledResult.ok) {
			// 評価できるようになった時点で、真になったものとして取り直す
			wasEnabled = false;
			resetQuery({ kind: 'other', raw: enabledResult.error });
			return;
		}

		if (!enabledResult.value) {
			wasEnabled = false;
			resetQuery();
			return;
		}

		const becameEnabled = !wasEnabled;
		wasEnabled = true;

		if (!paramsResult.ok) {
			resetQuery({ kind: 'other', raw: paramsResult.error });
			return;
		}

		const snapshot = { value: paramsResult.snapshot };
		const changed = seenParams == null || !deepEqual(seenParams.value, snapshot.value);
		seenParams = snapshot;

		if (becameEnabled && !initialDataChecked) {
			initialDataChecked = true;
			const initialGeneration = generation;
			const initial = evaluateInitialData();
			if (initialGeneration !== generation) return;
			if (initial !== undefined) {
				dataParams = snapshot;
				data.value = initial;
				if (initialGeneration === generation) error.value = null;
				return;
			}
		}

		if (!opts.manual) {
			if (becameEnabled || changed) void startFetch(paramsResult.snapshot);
			return;
		}

		// 手動取得でも、条件が変わった画面に前の対象のデータ・エラー・応答を出さないようにする。
		const sourceGeneration = generation;
		if (changed) error.value = null;
		if (sourceGeneration !== generation) return;
		if (dataParams != null && !deepEqual(dataParams.value, snapshot.value)) clearData();
		if (sourceGeneration !== generation) return;
		if (inflightParams != null && !deepEqual(inflightParams.value, snapshot.value)) cancelInflight();
	}

	function refetch(): Promise<void> {
		if (disposed) return Promise.resolve();
		const enabledResult = evaluateEnabled();
		// 呼び元の関数の評価中に scope が破棄されることがあるため、評価のたびに確かめる。
		if (disposed) return Promise.resolve();
		if (!enabledResult.ok) {
			wasEnabled = false;
			resetQuery({ kind: 'other', raw: enabledResult.error });
			return Promise.resolve();
		}
		if (!enabledResult.value) return Promise.resolve();

		// 監視が条件の変化を拾う前に呼ばれた場合も、ここで真になったものとして扱う (二重の取得と初期値の採用を避ける)
		wasEnabled = true;
		initialDataChecked = true;

		const paramsResult = evaluateParams();
		if (disposed) return Promise.resolve();
		if (!paramsResult.ok) {
			resetQuery({ kind: 'other', raw: paramsResult.error });
			return Promise.resolve();
		}
		return startFetch(paramsResult.snapshot);
	}

	if (getCurrentScope()) {
		onScopeDispose(() => {
			// 破棄前に渡した refetch() からの送信も止める。
			disposed = true;
			cancelInflight();
		}, true);
	}

	watch(
		source,
		(nextSource) => {
			watchedSource = nextSource;
			onSourceChange(...nextSource);
		},
		{ immediate: true },
	);

	return {
		data,
		error: computed(() => error.value),
		isPending: computed(() => pending.value),
		refetch,
	};
}

/** 必須の項目があるエンドポイントでは、オプションと `params` を省けない。 */
type QueryOptionsArgs<E extends JsonEndpoint, P, T> = Record<string, never> extends Misskey.Endpoints[E]['req']
	? [opts?: UseApiQueryOptions<P, T>]
	: [opts: UseApiQueryOptions<P, T> & { params: () => P }];

type IsUnion<T, Whole = T> = T extends unknown ? ([Whole] extends [T] ? false : true) : never;

/** endpoint と params の組み合わせを保証するため、呼び出し元で endpoint を絞り込む。 */
type SingleEndpoint<E extends JsonEndpoint> = E & (true extends IsUnion<E> ? never : unknown);

/**
 * POST で取得したデータと失敗を画面の状態として管理する。
 * 既定では有効になったときと取得条件が変わったときに取得する。失敗はダイアログを出さず `error` に入る。
 * `setup` などの effect scope 内で呼ぶ。scope の破棄時に監視を終了し、進行中の取得を中断する。
 */
export function useApiQuery<E extends JsonEndpoint, P extends Misskey.Endpoints[E]['req']>(
	endpoint: SingleEndpoint<E>,
	...[opts = {}]: QueryOptionsArgs<E, P, ApiResponse<E, P>>
): UseApiQueryReturn<ApiResponse<E, P>> {
	return useQuery('POST', endpoint, opts);
}

/** GET で取得する `useApiQuery`。ブラウザの既定のキャッシュ設定を使い、認証トークンは補完しない。 */
// TODO(api-error-types): GET 可能な24件に絞る
export function useApiGetQuery<E extends JsonEndpoint, P extends Misskey.Endpoints[E]['req']>(
	endpoint: SingleEndpoint<E>,
	...[opts = {}]: QueryOptionsArgs<E, P, ApiResponse<E, P>>
): UseApiQueryReturn<ApiResponse<E, P>> {
	return useQuery('GET', endpoint, opts);
}
