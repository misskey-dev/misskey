/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import * as mfm from 'mfm-js';
import { unique } from '@/misc/prelude/array.js';
import { fieldNameSchema, fieldValueSchema } from '@/models/User.js';
import { sliceCodePoints } from '@/misc/slice-code-points.js';

export function extractCustomEmojisFromMfm(nodes: mfm.MfmNode[]): string[] {
	const emojiNodes = mfm.extract(nodes, (node) => {
		return (node.type === 'emojiCode' && node.props.name.length <= 100);
	}) as mfm.MfmEmojiCode[];

	return unique(emojiNodes.map(x => x.props.name));
}

// 上限導入前に保存されたものがあるため、上限を超える部分は解析しない
export function extractCustomEmojisFromProfileFields(fields: { name: string; value: string }[]): string[] {
	return fields.flatMap(field => [
		...extractCustomEmojisFromMfm(mfm.parseSimple(sliceCodePoints(field.name, fieldNameSchema.maxLength))),
		...extractCustomEmojisFromMfm(mfm.parseSimple(sliceCodePoints(field.value, fieldValueSchema.maxLength))),
	]);
}
