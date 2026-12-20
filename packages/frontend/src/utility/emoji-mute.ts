/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import { computed, toValue } from 'vue';
import type { MaybeRefOrGetter } from 'vue';
import { normalizeCustomEmojiName } from '@@/js/emoji-name.js';
import { normalizeEmojiOrReaction } from '@@/js/emojilist.js';
import { prefer } from '@/preferences.js';

// custom絵文字の情報からキーを作成する
export function makeEmojiMuteKey(props: { name: string; host?: string | null }) {
	return props.name.startsWith(':') ? props.name : `:${props.name}${props.host ? `@${props.host}` : ''}:`;
}

export function extractCustomEmojiName (name:string) {
	return normalizeCustomEmojiName(name).split('@')[0];
}

export function extractCustomEmojiHost (name:string) {
	// nameは:emojiName@host:の形式
	// 取り出したい部分はhostなので、@以降を取り出す
	const index = name.indexOf('@');
	if (index === -1) {
		return null;
	}
	const host = name.substring(index + 1, name.length - 1);
	if (host === '' || host === '.') {
		return null;
	}
	return host;
}

// Unicode 絵文字は過去の別名・異体字セレクタの有無を問わず同じキーで照合できるよう、表示側と同じ正規形に揃える
function toEmojiMuteKey(emoji: string) {
	const isCustomEmoji = emoji.startsWith(':') && emoji.endsWith(':');
	return isCustomEmoji ?
		makeEmojiMuteKey({ name: extractCustomEmojiName(emoji), host: extractCustomEmojiHost(emoji) }) :
		normalizeEmojiOrReaction(emoji);
}

// 保存済みのミュート値 (旧表記で保存されている可能性がある) を照合用の形に揃える
function normalizeSavedEmojiMuteKey(key: string) {
	return key.startsWith(':') ? key : normalizeEmojiOrReaction(key);
}

const normalizedMutingEmojis = computed(() => new Set(prefer.r.mutingEmojis.value.map(normalizeSavedEmojiMuteKey)));

export function mute(emoji: string) {
	const emojiMuteKey = toEmojiMuteKey(emoji);
	const mutedEmojis = prefer.r.mutingEmojis.value;
	if (!normalizedMutingEmojis.value.has(emojiMuteKey)) {
		return prefer.commit('mutingEmojis', [...mutedEmojis, emojiMuteKey]);
	}
	throw new Error('Emoji is already muted', { cause: `${emojiMuteKey} is Already Muted` });
}

export function unmute(emoji:string) {
	const emojiMuteKey = toEmojiMuteKey(emoji);
	const mutedEmojis = prefer.r.mutingEmojis.value;
	console.log('unmute', emoji, emojiMuteKey);
	console.log('mutedEmojis', mutedEmojis);
	prefer.commit('mutingEmojis', mutedEmojis.filter((e) => normalizeSavedEmojiMuteKey(e) !== emojiMuteKey));
}

// 絵文字が変化しうる呼び出し元 (MFM のプレビュー等) のために ref / getter も受け付ける
export function checkMuted(emoji: MaybeRefOrGetter<string>) {
	return computed(() => normalizedMutingEmojis.value.has(toEmojiMuteKey(toValue(emoji))));
}
