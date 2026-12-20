/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import { describe, expect, test } from 'vitest';
import {
	canonicalizeUnicodeEmoji,
	getLegacyUnicodeEmojiAliases,
	normalizeUnicodeEmoji,
} from '@/misc/normalize-unicode-emoji.js';

// eye in speech bubble
const EYE_SPEECH_FQ = '\u{1F441}\u{FE0F}\u{200D}\u{1F5E8}\u{FE0F}';
const EYE_SPEECH_LEGACY = '\u{1F441}\u{200D}\u{1F5E8}';
const EYE_SPEECH_MINIMALLY_QUALIFIED = '\u{1F441}\u{FE0F}\u{200D}\u{1F5E8}';
const EYE_SPEECH_TRAILING_FE0F = '\u{1F441}\u{200D}\u{1F5E8}\u{FE0F}';

describe('misc:normalize-unicode-emoji', () => {
	describe('normalizeUnicodeEmoji', () => {
		test('fully-qualified の eye in speech bubble はそのまま', () => {
			expect(normalizeUnicodeEmoji(EYE_SPEECH_FQ)).toBe(EYE_SPEECH_FQ);
		});

		test('fe0f なしの eye in speech bubble は fully-qualified にする', () => {
			expect(normalizeUnicodeEmoji(EYE_SPEECH_LEGACY)).toBe(EYE_SPEECH_FQ);
		});

		test('末尾にだけ fe0f がある eye in speech bubble は fully-qualified にする', () => {
			expect(normalizeUnicodeEmoji(EYE_SPEECH_TRAILING_FE0F)).toBe(EYE_SPEECH_FQ);
		});

		test('minimally-qualified の eye in speech bubble は fully-qualified にする', () => {
			expect(normalizeUnicodeEmoji(EYE_SPEECH_MINIMALLY_QUALIFIED)).toBe(EYE_SPEECH_FQ);
		});

		test('合字を含む絵文字は異体字セレクタを除去しない', () => {
			expect(normalizeUnicodeEmoji('\u{1F3F3}\u{FE0F}\u{200D}\u{1F308}')).toBe('\u{1F3F3}\u{FE0F}\u{200D}\u{1F308}');
		});

		test('合字を含まない絵文字は異体字セレクタを除去する', () => {
			expect(normalizeUnicodeEmoji('\u{2764}\u{FE0F}')).toBe('\u{2764}');
		});

		test('絵文字が無ければ null', () => {
			expect(normalizeUnicodeEmoji('unknown')).toBeNull();
		});
	});

	describe('canonicalizeUnicodeEmoji', () => {
		test('別名を正規形にする', () => {
			expect(canonicalizeUnicodeEmoji(EYE_SPEECH_LEGACY)).toBe(EYE_SPEECH_FQ);
			expect(canonicalizeUnicodeEmoji(EYE_SPEECH_MINIMALLY_QUALIFIED)).toBe(EYE_SPEECH_FQ);
			expect(canonicalizeUnicodeEmoji(EYE_SPEECH_TRAILING_FE0F)).toBe(EYE_SPEECH_FQ);
		});

		test('別名でなければそのまま', () => {
			expect(canonicalizeUnicodeEmoji('\u{1F441}')).toBe('\u{1F441}');
			expect(canonicalizeUnicodeEmoji(':custom@.:')).toBe(':custom@.:');
		});
	});

	describe('getLegacyUnicodeEmojiAliases', () => {
		test('正規形から別名を引ける', () => {
			const aliases = getLegacyUnicodeEmojiAliases(EYE_SPEECH_FQ);
			expect(aliases).toHaveLength(3);
			expect(aliases).toEqual(expect.arrayContaining([EYE_SPEECH_LEGACY, EYE_SPEECH_MINIMALLY_QUALIFIED, EYE_SPEECH_TRAILING_FE0F]));
		});

		test('別名が無ければ空配列', () => {
			expect(getLegacyUnicodeEmojiAliases('\u{1F44D}')).toEqual([]);
		});
	});
});
