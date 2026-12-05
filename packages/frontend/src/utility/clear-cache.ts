/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import { unisonReload } from '@/utility/unison-reload.js';
import { misskeyApiGet } from '@/utility/misskey-api.js';
import * as os from '@/os.js';
import { miLocalStorage } from '@/local-storage.js';
import { clearCustomEmojisCache, fetchCustomEmojis } from '@/custom-emojis.js';
import { fetchInstance } from '@/instance.js';
import { clearAppliedThemeCache } from '@/theme.js';

const CLEAR_CACHE_TIMEOUT_MS = 5000;

export async function clearCache() {
	os.waiting();
	const controller = new AbortController();
	let timeout: number | undefined;
	const timedOut = new Promise<void>(resolve => {
		timeout = window.setTimeout(() => {
			controller.abort();
			resolve();
		}, CLEAR_CACHE_TIMEOUT_MS);
	});

	miLocalStorage.removeItem('instance');
	miLocalStorage.removeItem('instanceCachedAt');
	clearAppliedThemeCache();

	const refetchCustomEmojis = async () => {
		// 削除や再取得が失敗・未完了でも、clearCustomEmojisCache() が立てる無効化フラグによりリロード後の起動時に取得し直される
		await clearCustomEmojisCache();
		await fetchCustomEmojis(true, controller.signal);
	};

	// ここでの再取得はリロード後すぐに最新の状態にするためのものなので、失敗やタイムアウトがあってもリロードする
	await Promise.race([
		Promise.allSettled([
			misskeyApiGet('clear-browser-cache', {}, controller.signal),
			fetchInstance(true, controller.signal),
			refetchCustomEmojis(),
		]),
		timedOut,
	]);

	window.clearTimeout(timeout);
	unisonReload();
}
