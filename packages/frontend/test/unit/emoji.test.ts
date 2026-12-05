/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import { describe, test, assert, afterEach } from 'vitest';
import { render, cleanup, type RenderResult } from '@testing-library/vue';
import { preferState } from '../setup.unit.js';
import { getEmojiName, isSupportedEmoji, normalizeEmojiOrReaction } from '@@/js/emojilist.js';
import { components } from '@/components/index.js';
import { directives } from '@/directives/index.js';
import MkEmoji from '@/components/global/MkEmoji.vue';

describe('Emoji', () => {
	const renderEmoji = (emoji: string): RenderResult => {
		return render(MkEmoji, {
			props: { emoji },
			global: { directives, components },
		});
	};

	afterEach(() => {
		cleanup();
		preferState.emojiStyle = '';
	});

	describe('MkEmoji', () => {
		test('Should render selector-less heart with color in native mode', async () => {
			preferState.emojiStyle = 'native';
			const mkEmoji = await renderEmoji('\u2764'); // monochrome heart
			assert.ok(mkEmoji.queryByText('\u2764\uFE0F')); // colored heart
			assert.ok(!mkEmoji.queryByText('\u2764'));
		});
	});

	describe('Emoji list', () => {
		test('Should get the name of the heart', () => {
			assert.strictEqual(getEmojiName('\u2764'), 'heart');
		});

		test('Should resolve the legacy form of eye in speech bubble', () => {
			assert.strictEqual(getEmojiName('\u{1F441}\u{200D}\u{1F5E8}'), 'eye_in_speech_bubble');
			assert.ok(isSupportedEmoji('\u{1F441}\u{200D}\u{1F5E8}'));
		});
	});

	describe('normalizeEmojiOrReaction', () => {
		test('Should add the local host to custom emoji reactions', () => {
			assert.strictEqual(normalizeEmojiOrReaction(':custom:'), ':custom@.:');
			assert.strictEqual(normalizeEmojiOrReaction(':custom@example.com:'), ':custom@example.com:');
		});

		test('Should remove variation selectors from non-ZWJ emoji', () => {
			assert.strictEqual(normalizeEmojiOrReaction('\u2764\uFE0F'), '\u2764');
		});

		test('Should canonicalize the legacy form of eye in speech bubble', () => {
			assert.strictEqual(normalizeEmojiOrReaction('\u{1F441}\u{200D}\u{1F5E8}'), '\u{1F441}\u{FE0F}\u{200D}\u{1F5E8}\u{FE0F}');
			assert.strictEqual(normalizeEmojiOrReaction('\u{1F441}\u{FE0F}\u{200D}\u{1F5E8}'), '\u{1F441}\u{FE0F}\u{200D}\u{1F5E8}\u{FE0F}');
			assert.strictEqual(normalizeEmojiOrReaction('\u{1F441}\u{FE0F}\u{200D}\u{1F5E8}\u{FE0F}'), '\u{1F441}\u{FE0F}\u{200D}\u{1F5E8}\u{FE0F}');
		});
	});
});
