/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import { describe, expect, test } from 'vitest';
import { isValidEmailSender } from '@/core/email/email-sender.js';

describe('isValidEmailSender', () => {
	test.each([
		{ name: 'Example', email: 'misskey@example.com' },
		{ name: 'Example', email: 'misskey@localhost' },
		{ name: null, email: 'misskey@example.com' },
		{ name: null, email: 'Example <misskey@example.com>' },
	])('送信できる設定を受け付ける: $name / $email', async (settings) => {
		expect(await isValidEmailSender(settings)).toBe(true);
	});

	test.each([
		{ name: 'Example', email: null },
		{ name: 'Example', email: '' },
		{ name: 'Example', email: 'Example <misskey@example.com>' },
		{ name: 'Example', email: 'misskey@example.com,' },
		{ name: null, email: null },
		{ name: null, email: '' },
		{ name: null, email: ' ' },
		{ name: null, email: 'misskey@example.com Example' },
	])('送信に失敗する設定を拒否する: $name / $email', async (settings) => {
		expect(await isValidEmailSender(settings)).toBe(false);
	});
});
