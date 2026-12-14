/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import { updateCurrentAccount } from '@/accounts.js';
import { useStream } from '@/stream.js';
import { store } from '@/store.js';
import * as os from '@/os.js';

/**
 * 未読通知のバッジのローカルでの状態を更新する
 * (WebSocket の readAllNotifications を取りこぼした場合や、リアルタイムモードがオフの場合にも未読が残らないようにする)
 */
export function markNotificationsReadLocally() {
	// 既に既読でも呼ぶ (取得中の i の古い未読数で上書きされないよう、accounts 側の世代番号を進めるため)
	updateCurrentAccount({
		hasUnreadNotification: false,
		unreadNotificationsCount: 0,
	});
}

/**
 * ストリーム経由でサーバーに通知の既読を伝える (リアルタイムモードのときのみ)
 * @returns 送信したかどうか
 */
export function sendReadNotification(): boolean {
	if (!store.s.realtimeMode) return false;
	useStream().send('readNotification');
	return true;
}

/**
 * すべての通知を既読にする (apiWithDialog)
 */
export async function markAllNotificationsAsRead() {
	await os.apiWithDialog('notifications/mark-all-as-read', {});
	markNotificationsReadLocally();
}
