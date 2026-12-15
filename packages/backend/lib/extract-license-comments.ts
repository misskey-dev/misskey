/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import { RolldownMagicString } from 'rolldown';
import { parseSync } from 'rolldown/utils';
import type { Plugin } from 'rolldown';

const fileName = 'THIRD-PARTY-NOTICES.txt';
const nonAscii = /\P{ASCII}/u;

/**
 * charset: 'ascii' でもライセンスコメントはエスケープされず、Node.js がチャンク全体の
 * ソースを2バイト文字列で保持することがある。該当するコメントの原文は別ファイルに残す。
 */
export function extractLicenseCommentsPlugin(): Plugin {
	const notices = new Set<string>();

	return {
		name: 'extract-license-comments',
		renderStart() {
			notices.clear();
		},
		renderChunk(code, chunk, _, meta) {
			if (!nonAscii.test(code)) return null;

			// 文字列リテラルなどに含まれるコメント風のテキストは変更しない。
			const { comments } = parseSync(chunk.fileName, code);
			const licenses = comments.filter(({ value }) => nonAscii.test(value) && /^!|@license|@preserve/.test(value));
			if (licenses.length === 0) return null;

			const magicString = meta.magicString ?? new RolldownMagicString(code);
			for (const { start, end } of licenses) {
				notices.add(code.slice(start, end));
				magicString.overwrite(start, end, `/*! See ${fileName} */`);
			}
			return magicString;
		},
		generateBundle() {
			if (notices.size === 0) return;
			this.emitFile({
				type: 'asset',
				fileName,
				source: [...notices].sort().join('\n\n') + '\n',
			});
		},
	};
}
