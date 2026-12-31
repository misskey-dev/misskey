/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import { ref, shallowRef } from 'vue';
import type { Ref, ShallowRef } from 'vue';

export type Preloadable<T> = {
	/** 読み込み済みの値。未読み込みなら null。読み込み済みであれば同期的に使える */
	readonly loaded: Readonly<ShallowRef<T | null>>;

	/** 読み込みに失敗したかどうか。再試行中に表示がちらつかないように、読み込みに成功するまで true のまま */
	readonly failed: Readonly<Ref<boolean>>;

	/** 読み込む。同時に複数回呼んでも読み込みは一度だけ行われ、失敗した場合は次の呼び出しで再試行する */
	load: () => Promise<T>;

	/** 先読みする。失敗してもログに残すだけで reject しない */
	preload: () => Promise<void>;
};

/**
 * dynamic importするモジュールの読み込みタイミングを、呼び出し側で制御できるようにする。
 *
 * defineAsyncComponentと異なり、読み込み済みなら同期的に描画できるため、
 * iOS等でユーザーアクティベーションを失わずにfocusする必要があるコンポーネントにも使える。
 */
export function preloadable<T extends object>(loader: () => Promise<T>): Preloadable<T> {
	const loaded = shallowRef(null) as ShallowRef<T | null>;
	const failed = ref(false);
	let promise: Promise<T> | null = null;

	function load(): Promise<T> {
		if (promise != null) return promise;

		promise = loader().then(value => {
			loaded.value = value;
			failed.value = false;
			return value;
		}, err => {
			promise = null;
			failed.value = true;
			throw err;
		});
		return promise;
	}

	async function preload(): Promise<void> {
		try {
			await load();
		} catch (err) {
			console.error('Failed to preload:', err);
		}
	}

	return { loaded, failed, load, preload };
}

/** ブラウザがアイドル状態になったら実行する */
export function runWhenIdle(callback: () => void): void {
	// SafariはrequestIdleCallbackに対応していない
	if ('requestIdleCallback' in window) {
		window.requestIdleCallback(() => callback(), { timeout: 3000 });
	} else {
		// 上の条件が window の型判定として認識され、下の window が never
		// になるので as Window が必要
		(window as Window).setTimeout(callback, 500);
	}
}
