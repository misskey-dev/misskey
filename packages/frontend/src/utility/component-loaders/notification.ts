/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import { $i } from '@/i.js';
import { preloadable } from '@/utility/preloadable.js';

// NOTE: 起動チャンクに含めないため、起動時に読み込まれるモジュールから通知のポップアップを静的にimportしないこと
export const notificationLoader = preloadable(() => import('@/ui/_common_/notification.vue').then(x => x.default));

/** 通知のポップアップを先読みする。未ログインなら通知は届かないため何もしない */
export async function preloadNotification(): Promise<void> {
	if ($i == null) return;
	await notificationLoader.preload();
}
