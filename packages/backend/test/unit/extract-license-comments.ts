/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import { build } from 'rolldown';
import { describe, expect, test } from 'vitest';
import { extractLicenseCommentsPlugin } from '../../lib/extract-license-comments.js';

async function bundle(entries: Record<string, string>) {
	const { output } = await build({
		input: Object.keys(entries),
		write: false,
		plugins: [
			{
				name: 'test-entries',
				resolveId: id => id,
				load: id => entries[id],
			},
			extractLicenseCommentsPlugin(),
		],
		experimental: { nativeMagicString: true },
		output: { format: 'esm', charset: 'ascii', minify: true },
	});
	return output;
}

describe('extractLicenseCommentsPlugin', () => {
	test('複数チャンクの非ASCIIライセンス表記を重複なく別ファイルに保存する', async () => {
		const output = await bundle({
			'a.js': '/*! MIT License. Wärting */\nexport const a = 1;\n//! Héctor\nexport const b = 2;',
			'b.js': '/*! MIT License. Wärting */\nexport const c = 3;\n/** @license © Example */\nexport const d = 4;',
		});

		const chunks = output.filter(file => file.type === 'chunk');
		expect(chunks).toHaveLength(2);
		for (const chunk of chunks) {
			expect(chunk.code).not.toMatch(/\P{ASCII}/u);
			expect(chunk.code).toContain('THIRD-PARTY-NOTICES.txt');
		}
		const notices = output.find(file => file.type === 'asset');
		expect(notices?.fileName).toBe('THIRD-PARTY-NOTICES.txt');
		expect(notices?.source).toBe('/*! MIT License. Wärting */\n\n/** @license © Example */\n\n//! Héctor\n');
	});

	test('ASCIIのライセンス表記や文字列内のコメント風のテキストだけなら別ファイルを生成しない', async () => {
		const output = await bundle({
			'entry.js': '/*! MIT License */\nexport const text = "/*! © Example */";',
		});

		expect(output).toHaveLength(1);
		const chunk = output.find(file => file.type === 'chunk');
		expect(chunk?.code).toContain('/*! MIT License */');
		expect(chunk?.code).toContain('Example');
	});
});
