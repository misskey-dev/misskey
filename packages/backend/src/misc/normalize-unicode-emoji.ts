/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import { legacyUnicodeEmojiAliases } from '@misskey-dev/emoji-data/aliases';
import { emojiRegex } from '@/misc/emoji-regex.js';

/**
 * 過去に正規形 (fully-qualified) 以外の形で保存・送受信されてきた Unicode 絵文字の別名 → 正規形
 * (例: Twemoji の都合で fe0f なしの形で保存された eye in speech bubble)
 */
const canonicalByLegacyAlias = new Map<string, string>(
	Object.entries(legacyUnicodeEmojiAliases).flatMap(([canonical, aliases]) => aliases.map(alias => [alias, canonical] as const)),
);

/**
 * 過去の別名で表された Unicode 絵文字を正規形に変換する。別名でなければそのまま返す。
 */
export function canonicalizeUnicodeEmoji(emoji: string): string {
	return canonicalByLegacyAlias.get(emoji) ?? emoji;
}

/**
 * 正規形の Unicode 絵文字に対応する過去の別名の一覧を返す。
 */
export function getLegacyUnicodeEmojiAliases(emoji: string): readonly string[] {
	return Object.hasOwn(legacyUnicodeEmojiAliases, emoji) ? legacyUnicodeEmojiAliases[emoji] : [];
}

/**
 * 文字列中の最初の Unicode 絵文字 (合字を含む1つの絵文字) を取り出し、保存用の形に正規化する。
 * - 過去の別名は正規形に変換する
 * - 合字を含まない絵文字は異体字セレクタを除去する
 *
 * @returns 絵文字が見つからなければ null
 */
export function normalizeUnicodeEmoji(str: string): string | null {
	const match = emojiRegex.exec(str);
	if (match == null) return null;

	const unicode = canonicalizeUnicodeEmoji(match[0]);

	// 異体字セレクタ除去
	return unicode.includes('\u200d') ? unicode : unicode.replace(/\ufe0f/g, '');
}
