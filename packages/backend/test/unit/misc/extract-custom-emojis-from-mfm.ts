/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import { describe, expect, test } from 'vitest';
import { extractCustomEmojisFromProfileFields } from '@/misc/extract-custom-emojis-from-mfm.js';
import { fieldNameSchema, fieldValueSchema } from '@/models/User.js';

describe('extractCustomEmojisFromProfileFields', () => {
	test('extracts emojis from names and values', () => {
		expect(extractCustomEmojisFromProfileFields([
			{ name: ':a:', value: ':b: :c:' },
			{ name: 'x', value: ':d:' },
		])).toEqual(['a', 'b', 'c', 'd']);
	});

	test('ignores emojis beyond the length limits in fields saved before the limits', () => {
		const name = 'x'.repeat(fieldNameSchema.maxLength - 3) + ':a:' + ':b:';
		const value = 'x'.repeat(fieldValueSchema.maxLength - 3) + ':c:' + ':d:'.repeat(100000);
		expect(extractCustomEmojisFromProfileFields([{ name, value }])).toEqual(['a', 'c']);
	});

	test('counts the length limits in code points', () => {
		expect(extractCustomEmojisFromProfileFields([
			{ name: '🌱'.repeat(127) + ':ok:', value: '🌱'.repeat(fieldValueSchema.maxLength - 4) + ':ng:' },
		])).toEqual(['ok', 'ng']);
		expect(extractCustomEmojisFromProfileFields([
			{ name: '🌱'.repeat(fieldNameSchema.maxLength - 3) + ':ok:', value: '' },
		])).toEqual([]);
	});
});
