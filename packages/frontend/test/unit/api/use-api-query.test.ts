/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { effectScope, reactive, ref, watch } from 'vue';
import { useApiGetQuery, useApiQuery } from '@/composables/use-api-query.js';
import { i18n } from '@/i18n.js';
import type * as Misskey from 'misskey-js';
import type { EffectScope } from 'vue';
import type { ApiFailure, ApiResult, RequestApiOptions } from '@/utility/api/request.js';

const requestApiMock = vi.hoisted(() => vi.fn());
vi.mock('@/utility/api/request.js', () => ({ requestApi: requestApiMock }));

const resolveApiGuidanceSpy = vi.hoisted(() => ({ fn: null as null | ReturnType<typeof vi.fn> }));
vi.mock('@/utility/api/guidance.js', async (importOriginal) => {
	const actual = await importOriginal<typeof import('@/utility/api/guidance.js')>();
	resolveApiGuidanceSpy.fn = vi.fn(actual.resolveApiGuidance);
	return { ...actual, resolveApiGuidance: resolveApiGuidanceSpy.fn };
});

type Deferred<T> = { promise: Promise<T>; resolve: (v: T) => void };

function deferred<T>(): Deferred<T> {
	let resolve!: (v: T) => void;
	const promise = new Promise<T>((r) => { resolve = r; });
	return { promise, resolve };
}

type Call = {
	endpoint: string;
	params: Record<string, unknown>;
	opts: RequestApiOptions;
	respond: (result: ApiResult<unknown>) => void;
};

let calls: Call[] = [];
let scopes: EffectScope[] = [];

async function flush() {
	// 検査の前に、Vue の watch と応答後の状態更新が走るようマイクロタスクを進める。
	for (let i = 0; i < 10; i++) await Promise.resolve();
}

const apiFailure: ApiFailure = {
	kind: 'api',
	error: { code: 'NO_SUCH_NOTE', id: 'x', message: 'm' },
	raw: { code: 'NO_SUCH_NOTE', id: 'x', message: 'm' },
};

function ok<T>(data: T): ApiResult<T> {
	return { ok: true, data };
}

function fakeNote(v: Record<string, unknown>): Misskey.entities.Note {
	// 検査に使う項目だけのオブジェクトを Note 型として扱う。
	return v as unknown as Misskey.entities.Note;
}

function ng(failure: ApiFailure = apiFailure): ApiResult<never> {
	return { ok: false, failure };
}

function inScope<T>(fn: () => T): T & { scope: EffectScope } {
	const scope = effectScope();
	scopes.push(scope);
	const r = scope.run(fn)!;
	return { ...r, scope };
}

beforeEach(() => {
	calls = [];
	scopes = [];
	requestApiMock.mockReset().mockImplementation((endpoint: string, params: Record<string, unknown>, opts: RequestApiOptions) => {
		// 中断と応答の順序をテスト側で決めるため、signal では Promise を決着させない。
		const d = deferred<ApiResult<unknown>>();
		calls.push({ endpoint, params, opts, respond: d.resolve });
		return d.promise;
	});
	resolveApiGuidanceSpy.fn?.mockClear();
});

afterEach(() => {
	for (const s of scopes) s.stop();
	vi.restoreAllMocks();
});

describe('useApiQuery', () => {
	test('自動: 作成時に1回取得し、data に入れる', async () => {
		const q = inScope(() => useApiQuery('notes/show', { params: () => ({ noteId: 'a' }) }));

		expect(calls).toHaveLength(1);
		expect(calls[0].endpoint).toBe('notes/show');
		expect(calls[0].params).toEqual({ noteId: 'a' });
		expect(calls[0].opts.method).toBe('POST');
		expect(calls[0].opts.signal).toBeInstanceOf(AbortSignal);
		expect(q.isPending.value).toBe(true);
		expect(q.data.value).toBeUndefined();

		calls[0].respond(ok({ id: 'a' }));
		await flush();

		expect(q.data.value).toEqual({ id: 'a' });
		expect(q.error.value).toBeNull();
		expect(q.isPending.value).toBe(false);
		expect(calls).toHaveLength(1);
	});

	test('手動: 作成時も params の変化でも取得せず、refetch() でだけ取得する', async () => {
		const id = ref('a');
		const q = inScope(() => useApiQuery('notes/show', { params: () => ({ noteId: id.value }), manual: true }));
		await flush();
		expect(calls).toHaveLength(0);
		expect(q.isPending.value).toBe(false);

		id.value = 'b';
		await flush();
		expect(calls).toHaveLength(0);

		const p = q.refetch();
		expect(calls).toHaveLength(1);
		expect(calls[0].params).toEqual({ noteId: 'b' });
		calls[0].respond(ok({ id: 'b' }));
		await p;
		expect(q.data.value).toEqual({ id: 'b' });
	});

	test('params が変わると取り直し、取得開始時に前の data を消す', async () => {
		const id = ref('a');
		const q = inScope(() => useApiQuery('notes/show', { params: () => ({ noteId: id.value }) }));
		calls[0].respond(ok({ id: 'a' }));
		await flush();
		expect(q.data.value).toEqual({ id: 'a' });

		id.value = 'b';
		await flush();
		expect(calls).toHaveLength(2);
		expect(calls[1].params).toEqual({ noteId: 'b' });
		expect(q.data.value).toBeUndefined();
		expect(q.isPending.value).toBe(true);

		calls[1].respond(ok({ id: 'b' }));
		await flush();
		expect(q.data.value).toEqual({ id: 'b' });
	});

	test('params の値が同じなら監視が反応しても取り直さない', async () => {
		const state = reactive({ id: 'a', unrelated: 0 });
		inScope(() => useApiQuery('notes/show', { params: () => ({ noteId: state.id, _: state.unrelated > 100 ? 1 : 0 }) }));
		calls[0].respond(ok({ id: 'a' }));
		await flush();

		// watch を再評価させつつ、params の中身は同じ値に保つ。
		state.unrelated = 1;
		await flush();
		expect(calls).toHaveLength(1);
	});

	test('手動でも params が変わった時点で前の data を消す (refetch を待たない)', async () => {
		const id = ref('a');
		const q = inScope(() => useApiQuery('notes/show', { params: () => ({ noteId: id.value }), manual: true }));
		const p = q.refetch();
		calls[0].respond(ok({ id: 'a' }));
		await p;
		expect(q.data.value).toEqual({ id: 'a' });

		id.value = 'b';
		await flush();
		expect(q.data.value).toBeUndefined();
		expect(calls).toHaveLength(1);
	});

	test('手動で params が変わると、前の params の進行中の取得を中断する', async () => {
		const id = ref('a');
		const q = inScope(() => useApiQuery('notes/show', { params: () => ({ noteId: id.value }), manual: true }));
		const p = q.refetch();
		id.value = 'b';
		await flush();
		expect(calls[0].opts.signal?.aborted).toBe(true);
		expect(q.isPending.value).toBe(false);
		await p;

		calls[0].respond(ok({ id: 'a' }));
		await flush();
		expect(q.data.value).toBeUndefined();
	});

	test('手動で params が変わると、前の params の失敗の error を消す', async () => {
		const id = ref('a');
		const q = inScope(() => useApiQuery('notes/show', { params: () => ({ noteId: id.value }), manual: true }));
		const p = q.refetch();
		calls[0].respond({ ok: false, failure: apiFailure });
		await p;
		expect(q.error.value).not.toBeNull();

		id.value = 'b';
		await flush();
		expect(q.error.value).toBeNull();
		expect(calls).toHaveLength(1);
	});

	test('同じ params の refetch では data を残し、失敗したら data を残して error を立てる', async () => {
		const q = inScope(() => useApiQuery('notes/show', { params: () => ({ noteId: 'a' }) }));
		calls[0].respond(ok({ id: 'a', v: 1 }));
		await flush();

		const p1 = q.refetch();
		expect(q.data.value).toEqual({ id: 'a', v: 1 });
		expect(q.isPending.value).toBe(true);
		calls[1].respond(ok({ id: 'a', v: 2 }));
		await p1;
		expect(q.data.value).toEqual({ id: 'a', v: 2 });

		const p2 = q.refetch();
		calls[2].respond(ng());
		await p2;
		expect(q.data.value).toEqual({ id: 'a', v: 2 });
		expect(q.error.value?.failure).toEqual(apiFailure);
	});

	test('error は取得開始時に消え、guidance と failure を持つ', async () => {
		const q = inScope(() => useApiQuery('notes/show', { params: () => ({ noteId: 'a' }) }));
		calls[0].respond(ng());
		await flush();

		expect(q.error.value).toEqual({ guidance: { title: i18n.ts.notFound, text: i18n.ts.notFoundResourceDescription }, failure: apiFailure });
		expect(resolveApiGuidanceSpy.fn).toHaveBeenCalledWith('notes/show', apiFailure);
		expect(q.isPending.value).toBe(false);

		void q.refetch();
		expect(q.error.value).toBeNull();
		expect(q.isPending.value).toBe(true);
	});

	test('新しい取得を始めると前のリクエストを中断し、古い応答の成功・失敗は状態を書き換えない', async () => {
		const id = ref('a');
		const q = inScope(() => useApiQuery('notes/show', { params: () => ({ noteId: id.value }) }));

		id.value = 'b';
		await flush();
		expect(calls).toHaveLength(2);
		expect(calls[0].opts.signal?.aborted).toBe(true);

		calls[0].respond(ok({ id: 'a' }));
		await flush();
		expect(q.data.value).toBeUndefined();
		expect(q.isPending.value).toBe(true);

		id.value = 'c';
		await flush();
		expect(calls[1].opts.signal?.aborted).toBe(true);

		calls[1].respond(ng());
		await flush();
		expect(q.error.value).toBeNull();
		expect(q.isPending.value).toBe(true);

		calls[2].respond(ok({ id: 'c' }));
		await flush();
		expect(q.data.value).toEqual({ id: 'c' });
		expect(q.isPending.value).toBe(false);
	});

	test('enabled が偽の間は自動でも refetch でも送らず、data / error を消し、isPending は偽', async () => {
		const enabled = ref(false);
		const q = inScope(() => useApiQuery('notes/show', { params: () => ({ noteId: 'a' }), enabled: () => enabled.value }));
		await flush();
		expect(calls).toHaveLength(0);

		await q.refetch();
		expect(calls).toHaveLength(0);
		expect(q.data.value).toBeUndefined();
		expect(q.error.value).toBeNull();
		expect(q.isPending.value).toBe(false);

		enabled.value = true;
		await flush();
		calls[0].respond(ok({ id: 'a' }));
		await flush();
		const p = q.refetch();
		calls[1].respond(ng());
		await p;
		expect(q.data.value).toEqual({ id: 'a' });
		expect(q.error.value).not.toBeNull();

		enabled.value = false;
		await flush();
		expect(q.data.value).toBeUndefined();
		expect(q.error.value).toBeNull();
		expect(q.isPending.value).toBe(false);
	});

	test('enabled が真から偽になると進行中の取得を中断する', async () => {
		const enabled = ref(true);
		const q = inScope(() => useApiQuery('notes/show', { params: () => ({ noteId: 'a' }), enabled: () => enabled.value }));
		const p = q.refetch();
		expect(calls).toHaveLength(2);

		enabled.value = false;
		await flush();
		expect(calls[1].opts.signal?.aborted).toBe(true);
		expect(q.isPending.value).toBe(false);
		await p;

		calls[1].respond(ok({ id: 'a' }));
		await flush();
		expect(q.data.value).toBeUndefined();
		expect(q.isPending.value).toBe(false);
	});

	test('enabled が偽から真になると、自動なら取得する', async () => {
		const enabled = ref(false);
		const q = inScope(() => useApiQuery('notes/show', { params: () => ({ noteId: 'a' }), enabled: () => enabled.value }));
		await flush();
		expect(calls).toHaveLength(0);

		enabled.value = true;
		await flush();
		expect(calls).toHaveLength(1);
		calls[0].respond(ok({ id: 'a' }));
		await flush();
		expect(q.data.value).toEqual({ id: 'a' });

		enabled.value = false;
		// Vue が2回の変更をまとめないよう、無効になった時点で watch を走らせる。
		await flush();
		enabled.value = true;
		await flush();
		expect(calls).toHaveLength(2);
	});

	test('enabled が偽から真になっても、手動なら refetch を待つ', async () => {
		const enabled = ref(false);
		const q = inScope(() => useApiQuery('notes/show', { params: () => ({ noteId: 'a' }), enabled: () => enabled.value, manual: true }));
		enabled.value = true;
		await flush();
		expect(calls).toHaveLength(0);

		void q.refetch();
		expect(calls).toHaveLength(1);
	});

	test('initialData は enabled が初めて真になった時点で1回だけ採用し、その時点の取得を省く', async () => {
		const enabled = ref(false);
		const initialData = vi.fn(() => fakeNote({ id: 'init' }));
		const q = inScope(() => useApiQuery('notes/show', {
			params: () => ({ noteId: 'a' }),
			enabled: () => enabled.value,
			initialData,
		}));
		await flush();
		expect(initialData).not.toHaveBeenCalled();
		expect(q.data.value).toBeUndefined();

		enabled.value = true;
		await flush();
		expect(initialData).toHaveBeenCalledTimes(1);
		expect(q.data.value).toEqual({ id: 'init' });
		expect(calls).toHaveLength(0);
		expect(q.isPending.value).toBe(false);

		const p = q.refetch();
		expect(q.data.value).toEqual({ id: 'init' });
		calls[0].respond(ok({ id: 'a' }));
		await p;
		expect(q.data.value).toEqual({ id: 'a' });

		enabled.value = false;
		await flush();
		enabled.value = true;
		await flush();
		expect(initialData).toHaveBeenCalledTimes(1);
		expect(calls).toHaveLength(2);
	});

	test('initialData が undefined を返したら採用せず、通常どおり取得する', async () => {
		inScope(() => useApiQuery('notes/show', { params: () => ({ noteId: 'a' }), initialData: () => undefined }));
		expect(calls).toHaveLength(1);
	});

	test('initialData を採用したあと params が変わったら消して取得する', async () => {
		const id = ref('a');
		const q = inScope(() => useApiQuery('notes/show', {
			params: () => ({ noteId: id.value }),
			initialData: () => fakeNote({ id: 'init' }),
		}));
		expect(calls).toHaveLength(0);
		expect(q.data.value).toEqual({ id: 'init' });

		id.value = 'b';
		await flush();
		expect(q.data.value).toBeUndefined();
		expect(calls).toHaveLength(1);
		expect(calls[0].params).toEqual({ noteId: 'b' });
	});

	test('data は書き換えられ、次の取得の成功で上書きされる', async () => {
		const q = inScope(() => useApiQuery('notes/show', { params: () => ({ noteId: 'a' }) }));
		calls[0].respond(ok({ id: 'a', likes: 1 }));
		await flush();

		// 簡略化した応答の likes は Note 型にないため、テスト用の形に読み替える。
		(q.data.value as unknown as { likes: number }).likes = 2;
		expect(q.data.value).toEqual({ id: 'a', likes: 2 });
		q.data.value = fakeNote({ id: 'a', likes: 3 });
		expect(q.data.value).toEqual({ id: 'a', likes: 3 });

		// 書き換えは表示中の対象への更新なので、同じ params の取り直しでは消えない
		const p = q.refetch();
		expect(q.data.value).toEqual({ id: 'a', likes: 3 });
		calls[1].respond(ok({ id: 'a', likes: 10 }));
		await p;
		expect(q.data.value).toEqual({ id: 'a', likes: 10 });
	});

	test('画面の非同期処理は、開始時と完了時の data の同一性で対象の切り替えを判定できる', async () => {
		const id = ref('a');
		const q = inScope(() => useApiQuery('notes/show', { params: () => ({ noteId: id.value }) }));
		calls[0].respond(ok({ id: 'a' }));
		await flush();
		const target = q.data.value;

		void q.refetch();
		expect(q.data.value).toBe(target);

		id.value = 'b';
		await flush();
		calls[2].respond(ok({ id: 'b' }));
		await flush();
		expect(q.data.value).not.toBe(target);
	});

	test('入れ子の書き換えを拾う (params が返す配列をその場で書き換え)', async () => {
		const ids = reactive(['a']);
		const q = inScope(() => useApiQuery('users/show', { params: () => ({ userIds: ids }) }));
		expect(calls[0].params).toEqual({ userIds: ['a'] });
		calls[0].respond(ok([{ id: 'a' }]));
		await flush();
		expect(q.data.value).toEqual([{ id: 'a' }]);

		// 同じ配列参照を変更し、保存した前回値との比較で差を検出できるか確かめる。
		ids.push('b');
		await flush();
		expect(calls).toHaveLength(2);
		expect(calls[1].params).toEqual({ userIds: ['a', 'b'] });
		expect(q.data.value).toBeUndefined();

		calls[1].respond(ok([{ id: 'a' }, { id: 'b' }]));
		await flush();

		const p = q.refetch();
		expect(q.data.value).toEqual([{ id: 'a' }, { id: 'b' }]);
		calls[2].respond(ok([{ id: 'a' }, { id: 'b' }]));
		await p;
	});

	test('params の評価が throw したら、前の取得を無効にして data を消し、kind: other の error を立てる', async () => {
		const fail = ref(false);
		const boom = new Error('boom');
		const q = inScope(() => useApiQuery('notes/show', {
			params: () => {
				if (fail.value) throw boom;
				return { noteId: 'a' };
			},
		}));
		calls[0].respond(ok({ id: 'a' }));
		await flush();

		void q.refetch();
		expect(calls).toHaveLength(2);

		fail.value = true;
		await flush();
		expect(calls).toHaveLength(2);
		expect(calls[1].opts.signal?.aborted).toBe(true);
		expect(q.data.value).toBeUndefined();
		expect(q.isPending.value).toBe(false);
		expect(q.error.value?.failure).toEqual({ kind: 'other', raw: boom });
		expect(q.error.value?.guidance.text).toBe('boom');

		calls[1].respond(ok({ id: 'a' }));
		await flush();
		expect(q.data.value).toBeUndefined();

		await expect(q.refetch()).resolves.toBeUndefined();
		expect(q.error.value?.failure).toEqual({ kind: 'other', raw: boom });

		fail.value = false;
		await flush();
		expect(calls).toHaveLength(3);
		expect(q.error.value).toBeNull();
	});

	test('enabled の評価が throw したら、前の取得を無効にして data を消し、kind: other の error を立てる', async () => {
		const fail = ref(false);
		const boom = new Error('enabled threw');
		const q = inScope(() => useApiQuery('notes/show', {
			params: () => ({ noteId: 'a' }),
			enabled: () => {
				if (fail.value) throw boom;
				return true;
			},
		}));
		calls[0].respond(ok({ id: 'a' }));
		await flush();
		expect(q.data.value).toEqual({ id: 'a' });

		void q.refetch();
		expect(calls).toHaveLength(2);

		fail.value = true;
		await flush();
		expect(calls).toHaveLength(2);
		expect(calls[1].opts.signal?.aborted).toBe(true);
		expect(q.data.value).toBeUndefined();
		expect(q.isPending.value).toBe(false);
		expect(q.error.value?.failure).toEqual({ kind: 'other', raw: boom });

		let p: Promise<void> | undefined;
		expect(() => { p = q.refetch(); }).not.toThrow();
		await expect(p).resolves.toBeUndefined();
		expect(calls).toHaveLength(2);
		expect(q.error.value?.failure).toEqual({ kind: 'other', raw: boom });

		fail.value = false;
		await flush();
		expect(calls).toHaveLength(3);
		expect(q.error.value).toBeNull();
	});

	test('initialData が throw したら報告し、値がなかったものとして取得する', async () => {
		const reported = vi.spyOn(console, 'error').mockImplementation(() => {});
		const boom = new Error('initialData threw');
		const q = inScope(() => useApiQuery('notes/show', {
			params: () => ({ noteId: 'a' }),
			initialData: () => { throw boom; },
		}));
		expect(reported).toHaveBeenCalledExactlyOnceWith(boom);
		expect(calls).toHaveLength(1);
		calls[0].respond(ok({ id: 'a' }));
		await flush();
		expect(q.data.value).toEqual({ id: 'a' });
		expect(q.error.value).toBeNull();
	});

	test('refetch() は reject せず、取得の終了・置き換え・中断で解決する', async () => {
		const id = ref('a');
		const enabled = ref(true);
		const q = inScope(() => useApiQuery('notes/show', { params: () => ({ noteId: id.value }), enabled: () => enabled.value }));

		const pFail = q.refetch();
		calls[1].respond(ng());
		await expect(pFail).resolves.toBeUndefined();

		// 失敗を値で返す通常経路に加え、requestApi 自体の予期しない reject も試す。
		requestApiMock.mockRejectedValueOnce(new Error('unexpected'));
		await expect(q.refetch()).resolves.toBeUndefined();
		expect(q.error.value?.failure.kind).toBe('other');

		// 応答を返さず、置き換えだけで待機中の呼び元が進めるか確かめる。
		let replaced = false;
		const pReplaced = q.refetch().then(() => { replaced = true; });
		id.value = 'b';
		await flush();
		expect(replaced).toBe(true);
		await pReplaced;

		let aborted = false;
		const pAborted = q.refetch().then(() => { aborted = true; });
		enabled.value = false;
		await flush();
		expect(aborted).toBe(true);
		await pAborted;
	});

	test('scope の破棄で中断し、破棄後に届いた応答を無視する', async () => {
		const q = inScope(() => useApiQuery('notes/show', { params: () => ({ noteId: 'a' }) }));
		let settled = false;
		const p = q.refetch().then(() => { settled = true; });

		// 解決済みの応答も破棄後に反映されないよう、Promise の後続処理より先に scope を止める。
		calls[1].respond(ok({ id: 'a' }));
		q.scope.stop();
		expect(calls[1].opts.signal?.aborted).toBe(true);
		expect(calls[0].opts.signal?.aborted).toBe(true);
		await flush();

		expect(settled).toBe(true);
		await p;
		expect(q.data.value).toBeUndefined();
		expect(q.error.value).toBeNull();

		calls[0].respond(ng());
		await flush();
		expect(q.error.value).toBeNull();
		await q.refetch();
		expect(calls).toHaveLength(2);
	});

	test('呼び元の params オブジェクトに i が書き込まれない', async () => {
		const params = { noteId: 'a' };
		inScope(() => useApiQuery('notes/show', { params: () => params }));
		expect(calls[0].params).toEqual(params);
		expect(calls[0].params).not.toBe(params);

		// 送信側で認証トークンを補う処理を再現する。
		calls[0].params.i = 'token';
		expect(params).toEqual({ noteId: 'a' });
		calls[0].respond(ok({ id: 'a' }));
		await flush();
	});
});

describe('useApiQuery の失敗時の後始末', () => {
	test('条件の監視より先に届いても、旧条件の応答を公開しない', async () => {
		const id = ref('a');
		const q = inScope(() => useApiQuery('notes/show', { params: () => ({ noteId: id.value }) }));
		const published: string[] = [];
		q.scope.run(() => watch(q.data, (note) => {
			if (note) published.push(note.id);
		}, { flush: 'sync' }));

		calls[0].respond(ok({ id: 'a' }));
		await Promise.resolve().then(() => { id.value = 'b'; });
		await flush();

		expect(published).toEqual([]);
		expect(calls[1].params).toEqual({ noteId: 'b' });
		calls[1].respond(ok({ id: 'b' }));
		await flush();
		expect(published).toEqual(['b']);
	});

	test('一時的に条件が変わって監視前に戻った場合は元の取得を完了する', async () => {
		const id = ref('a');
		const q = inScope(() => useApiQuery('notes/show', { params: () => ({ noteId: id.value }), manual: true }));
		let settled = false;
		void q.refetch().then(() => { settled = true; });

		calls[0].respond(ok({ id: 'a' }));
		await Promise.resolve().then(() => {
			queueMicrotask(() => { id.value = 'a'; });
			id.value = 'b';
		});
		await flush();

		expect(calls).toHaveLength(1);
		expect(q.data.value?.id).toBe('a');
		expect(q.isPending.value).toBe(false);
		expect(settled).toBe(true);
	});

	test('監視の一時停止中に破棄した取得は、監視の再開時に取り直せる', async () => {
		const id = ref('a');
		const q = inScope(() => useApiQuery('notes/show', { params: () => ({ noteId: id.value }) }));

		q.scope.pause();
		id.value = 'b';
		calls[0].respond(ok({ id: 'a' }));
		await flush();
		expect(q.data.value).toBeUndefined();
		expect(q.isPending.value).toBe(false);

		id.value = 'a';
		q.scope.resume();
		await flush();
		expect(calls.map(call => call.params)).toEqual([{ noteId: 'a' }, { noteId: 'a' }]);
	});

	test('評価失敗の後始末で同期監視が始めた取得を保持する', async () => {
		const id = ref<string | null>('a');
		const q = inScope(() => useApiQuery('notes/show', {
			params: () => {
				if (id.value == null) throw new Error('missing ID');
				return { noteId: id.value };
			},
		}));
		q.scope.run(() => watch(q.isPending, (pending) => {
			if (pending) return;
			id.value = 'b';
			void q.refetch();
		}, { flush: 'sync', once: true }));

		id.value = null;
		await flush();

		expect(calls.map(call => call.params)).toEqual([{ noteId: 'a' }, { noteId: 'b' }]);
		expect(calls[1].opts.signal?.aborted).toBe(false);
		expect(q.error.value).toBeNull();
	});

	test.each(['isPending', 'data'] as const)('無効化後に %s の同期監視が再取得しても前のデータを残さない', async (observed) => {
		const enabled = ref(true);
		const q = inScope(() => useApiQuery('notes/show', {
			params: () => ({ noteId: 'a' }),
			enabled: () => enabled.value,
		}));
		calls[0].respond(ok({ id: 'a' }));
		await flush();
		const refresh = q.refetch();
		expect(q.data.value?.id).toBe('a');

		function restart() {
			enabled.value = true;
			void q.refetch();
		}

		q.scope.run(() => {
			if (observed === 'isPending') {
				watch(q.isPending, (pending) => {
					if (!pending) restart();
				}, { flush: 'sync', once: true });
			} else {
				watch(q.data, (data) => {
					if (data == null) restart();
				}, { flush: 'sync', once: true });
			}
		});

		enabled.value = false;
		await refresh;
		await flush();

		expect(q.data.value).toBeUndefined();
		expect(calls).toHaveLength(3);
		expect(calls[1].opts.signal?.aborted).toBe(true);
		expect(calls[2].opts.signal?.aborted).toBe(false);
		calls[2].respond(ng());
		await flush();
		expect(q.error.value).not.toBeNull();
		expect(q.data.value).toBeUndefined();
	});

	test('手動取得で旧条件のエラーを消した同期監視が始めた取得を保持する', async () => {
		const id = ref('a');
		const q = inScope(() => useApiQuery('notes/show', { params: () => ({ noteId: id.value }), manual: true }));
		const first = q.refetch();
		calls[0].respond(ng());
		await first;

		q.scope.run(() => watch(q.error, (error) => {
			if (error != null) return;
			id.value = 'c';
			void q.refetch();
		}, { flush: 'sync', once: true }));

		id.value = 'b';
		await flush();
		expect(calls[1].params).toEqual({ noteId: 'c' });
		expect(calls[1].opts.signal?.aborted).toBe(false);
		calls[1].respond(ok({ id: 'c' }));
		await flush();
		expect(q.data.value?.id).toBe('c');
	});

	test.each([undefined, fakeNote({ id: 'a' })])('initialData の評価中に破棄されたら送信もデータの反映もしない (%o)', async (initial) => {
		const enabled = ref(false);
		const scope = effectScope();
		scopes.push(scope);
		const q = scope.run(() => useApiQuery('notes/show', {
			params: () => ({ noteId: 'a' }),
			enabled: () => enabled.value,
			initialData: () => {
				scope.stop();
				return initial;
			},
		}))!;

		enabled.value = true;
		await flush();

		expect(calls).toHaveLength(0);
		expect(q.data.value).toBeUndefined();
	});

	test('isPending の同期の監視で scope を破棄されても、refetch() は解決し、送信もしない', async () => {
		const q = inScope(() => useApiQuery('notes/show', { params: () => ({ noteId: 'a' }), manual: true }));
		watch(q.isPending, (v) => {
			if (v) q.scope.stop();
		}, { flush: 'sync' });

		await q.refetch();
		expect(calls).toHaveLength(0);
		expect(q.isPending.value).toBe(false);
	});

	test('取得中の refetch() では、isPending を一時的にも偽にしない', async () => {
		const q = inScope(() => useApiQuery('notes/show', { params: () => ({ noteId: 'a' }), manual: true }));
		await flush();
		void q.refetch();
		const seen: boolean[] = [];
		watch(q.isPending, (v) => { seen.push(v); }, { flush: 'sync' });

		void q.refetch();
		expect(seen).toEqual([]);
		expect(calls).toHaveLength(2);
		expect(calls[0].opts.signal?.aborted).toBe(true);
	});

	test('error を消した時点の同期の監視で scope を破棄されたら、送信せずに解決し、isPending を偽のままにする', async () => {
		const q = inScope(() => useApiQuery('notes/show', { params: () => ({ noteId: 'a' }), manual: true }));
		await flush();
		void q.refetch();
		calls[0].respond({ ok: false, failure: apiFailure });
		await flush();
		watch(q.error, (v) => {
			if (v == null) q.scope.stop();
		}, { flush: 'sync' });

		await q.refetch();
		expect(calls).toHaveLength(1);
		expect(q.isPending.value).toBe(false);
	});

	test('error を消した時点の同期の監視で refetch() されたら、後の取得だけを進行中として残す', async () => {
		const q = inScope(() => useApiQuery('notes/show', { params: () => ({ noteId: 'a' }), manual: true }));
		await flush();
		void q.refetch();
		calls[0].respond({ ok: false, failure: apiFailure });
		await flush();
		let inner: Promise<void> | null = null;
		watch(q.error, (v) => {
			if (v == null && inner == null) inner = q.refetch();
		}, { flush: 'sync' });

		await q.refetch();
		expect(calls).toHaveLength(2);
		expect(calls[1].opts.signal?.aborted).toBe(false);
		expect(q.isPending.value).toBe(true);

		calls[1].respond(ok({ id: 'a' }));
		await inner;
		expect(q.data.value).toEqual({ id: 'a' });
		expect(q.isPending.value).toBe(false);
	});

	test('完了時の isPending の同期の監視で refetch() されたら、古い応答の失敗で error を立てない', async () => {
		const q = inScope(() => useApiQuery('notes/show', { params: () => ({ noteId: 'a' }), manual: true }));
		await flush();
		void q.refetch();
		let refetched = false;
		watch(q.isPending, (v) => {
			if (!v && !refetched) {
				refetched = true;
				void q.refetch();
			}
		}, { flush: 'sync' });

		calls[0].respond({ ok: false, failure: apiFailure });
		await flush();
		expect(calls).toHaveLength(2);
		expect(q.isPending.value).toBe(true);
		expect(q.error.value).toBeNull();
	});

	test('params の値の複製に失敗しても refetch() は throw せず、error に other を入れて送信しない', async () => {
		const q = inScope(() => useApiQuery('notes/show', {
			params: () => ({ get noteId(): string { throw new Error('boom'); } }),
			manual: true,
		}));
		await flush();
		expect(q.error.value?.failure.kind).toBe('other');

		await expect(q.refetch()).resolves.toBeUndefined();
		expect(q.error.value?.failure.kind).toBe('other');
		expect(calls).toHaveLength(0);
	});

	test('refetch() 中の params の評価で scope を破棄されたら、送信せずに解決する', async () => {
		let stopOnRead = false;
		const holder: { scope?: EffectScope } = {};
		const q = inScope(() => useApiQuery('notes/show', {
			params: () => ({
				get noteId() {
					if (stopOnRead) holder.scope?.stop();
					return 'a';
				},
			}),
			manual: true,
		}));
		holder.scope = q.scope;
		await flush();

		stopOnRead = true;
		await q.refetch();
		expect(calls).toHaveLength(0);
		expect(q.isPending.value).toBe(false);
	});

	test('refetch() 中の params の評価で scope を破棄してから throw しても、前の data を消さず error も出さない', async () => {
		let stopAndThrow = false;
		const holder: { scope?: EffectScope } = {};
		const q = inScope(() => useApiQuery('notes/show', {
			params: () => ({
				get noteId(): string {
					if (stopAndThrow) {
						holder.scope?.stop();
						throw new Error('boom');
					}
					return 'a';
				},
			}),
		}));
		holder.scope = q.scope;
		calls[0].respond(ok({ id: 'a' }));
		await flush();

		stopAndThrow = true;
		await q.refetch();
		expect(q.data.value).toEqual({ id: 'a' });
		expect(q.error.value).toBeNull();
		expect(calls).toHaveLength(1);
	});

	test('params の getter は1回の取得につき1回だけ評価する', async () => {
		let n = 0;
		const q = inScope(() => useApiQuery('notes/show', {
			params: () => ({ get noteId() { return `id${++n}`; } }),
			manual: true,
		}));
		await flush();
		const before = n;
		void q.refetch();
		expect(n - before).toBe(1);
		expect(calls[0].params).toEqual({ noteId: `id${n}` });
	});

	test('案内の組み立てが throw しても報告し、その他の案内で error を出して refetch() を解決する', async () => {
		const q = inScope(() => useApiQuery('notes/show', { params: () => ({ noteId: 'a' }), manual: true }));
		const p = q.refetch();
		resolveApiGuidanceSpy.fn!.mockImplementationOnce(() => { throw new Error('guidance boom'); });
		calls[0].respond(ng());
		await p;
		expect(q.isPending.value).toBe(false);
		expect(q.error.value?.failure).toEqual(apiFailure);
		expect(q.error.value?.guidance.text).toBe('guidance boom');
	});
});

describe('useApiGetQuery', () => {
	test('method: GET で requestApi を呼ぶ', async () => {
		const q = inScope(() => useApiGetQuery('hashtags/trend'));
		expect(calls).toHaveLength(1);
		expect(calls[0].endpoint).toBe('hashtags/trend');
		expect(calls[0].params).toEqual({});
		expect(calls[0].opts.method).toBe('GET');

		calls[0].respond(ok([{ tag: 'misskey' }]));
		await flush();
		expect(q.data.value).toEqual([{ tag: 'misskey' }]);
	});
});
