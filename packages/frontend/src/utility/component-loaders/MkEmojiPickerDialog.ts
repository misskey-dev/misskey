/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import { $i } from '@/i.js';
import { preloadable } from '@/utility/preloadable.js';

// NOTE: 起動チャンクに含めないため、起動時に読み込まれるモジュールからMkEmojiPickerDialogを静的にimportしないこと
export const mkEmojiPickerDialogLoader = preloadable(() => import('@/components/MkEmojiPickerDialog.vue').then(x => x.default));

/** 絵文字ピッカーを先読みする。未ログインなら使う機会がほぼないため何もしない */
export async function preloadMkEmojiPickerDialog(): Promise<void> {
	if ($i == null) return;
	await mkEmojiPickerDialogLoader.preload();
}
