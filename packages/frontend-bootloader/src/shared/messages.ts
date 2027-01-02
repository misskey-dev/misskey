/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import type { Locale } from 'i18n';

/** frontend-shared の storeBootloaderErrors が保存する文言 */
type StoredMessages = Locale['_bootErrors'] & { reload: Locale['reload'] };

export type MessageKey = Exclude<keyof StoredMessages, 'serverError'>;

export type Messages = Record<MessageKey, string>;

/** 文言を差し込む要素に付ける属性。実際の文言は表示時に fillMessages で入れる */
export function message(key: MessageKey) {
	return { 'data-message': key };
}

export function fillMessages(root: ParentNode, messages: Partial<Messages>) {
	for (const el of root.querySelectorAll<HTMLElement>('[data-message]')) {
		el.textContent = messages[el.dataset.message as MessageKey] ?? '';
	}
}
