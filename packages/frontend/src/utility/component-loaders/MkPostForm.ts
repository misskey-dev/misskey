/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import { $i } from '@/i.js';
import { preloadable } from '@/utility/preloadable.js';

// NOTE: 起動チャンクに含めないため、起動時に読み込まれるモジュールからMkPostForm / MkPostFormDialogを静的にimportしないこと
export const mkPostFormLoader = preloadable(async () => {
	const [form, dialog] = await Promise.all([
		import('@/components/MkPostForm.vue'),
		import('@/components/MkPostFormDialog.vue'),
	]);
	return {
		MkPostForm: form.default,
		MkPostFormDialog: dialog.default,
	};
});

/** 投稿フォームを先読みする。投稿フォームはログイン中しか使わないため、未ログインなら何もしない */
export async function preloadMkPostForm(): Promise<void> {
	if ($i == null) return;
	await mkPostFormLoader.preload();
}
