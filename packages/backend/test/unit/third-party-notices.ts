/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import { mkdirSync, mkdtempDisposableSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { build } from 'rolldown';
import { parseSync } from 'rolldown/utils';
import { describe, expect, test } from 'vitest';
import { thirdPartyNoticesPlugin } from '../../lib/third-party-notices.js';

async function bundle(files: Record<string, string>) {
	using dir = mkdtempDisposableSync(join(tmpdir(), 'misskey-notices-'));
	for (const [name, content] of Object.entries(files)) {
		const path = join(dir.path, name);
		mkdirSync(dirname(path), { recursive: true });
		writeFileSync(path, content);
	}
	const { output } = await build({
		cwd: dir.path,
		input: './entry.js',
		write: false,
		external: ['external'],
		plugins: [thirdPartyNoticesPlugin()],
		output: { format: 'esm', charset: 'ascii', minify: true, comments: false },
	});
	const notices = output.find(file => file.type === 'asset' && file.fileName === 'THIRD-PARTY-NOTICES.txt');
	if (notices?.type !== 'asset') throw new Error('Missing notices');
	expect(notices.source).not.toContain(dir.path);
	return { chunks: output.filter(file => file.type === 'chunk'), text: notices.source.toString() };
}

describe('thirdPartyNoticesPlugin', () => {
	test('ライセンスとソース固有の表記を集約し、JSにコメントを残さない', async () => {
		const { chunks, text } = await bundle({
			'entry.js': 'import "external"; export { a } from "@example/lib"; export const load = () => import("@example/lib/lazy.js");',
			'node_modules/@example/lib/package.json': '{"name":"@example/lib","version":"1.0.0","license":"MIT"}',
			'node_modules/@example/lib/LICENSE': 'Copyright © Example\nPermission is hereby granted',
			'node_modules/@example/lib/LICENSE-extra': 'Extra license',
			'node_modules/@example/lib/NOTICE.txt': 'Third-party notice',
			'node_modules/@example/lib/index.js': '/*! Wärting */\nexport const a = "/*! not a comment */";',
			'node_modules/@example/lib/lazy.js': '/*! Wärting */\n//! Héctor\nexport const b = 2;',
			'node_modules/@example/lib/unused.js': '/*! Unused */',
			'node_modules/external/package.json': '{"name":"external","version":"1.0.0","license":"MIT"}',
		});

		expect(chunks).toHaveLength(2);
		for (const chunk of chunks) {
			expect(parseSync(chunk.fileName, chunk.code).comments).toHaveLength(0);
			expect(chunk.code).not.toMatch(/\P{ASCII}/u);
		}
		expect(text.match(/@example\/lib@1\.0\.0 \(MIT\)/g)).toHaveLength(1);
		expect(text).toContain('Copyright © Example\nPermission is hereby granted');
		expect(text).toContain('Extra license');
		expect(text).toContain('Third-party notice');
		expect(text.match(/Wärting/g)).toHaveLength(1);
		expect(text).toContain('//! Héctor');
		expect(text).not.toMatch(/not a comment|Unused|external@/);
	});

	test('CommonJSだけのビルドでもRolldownのランタイム由来のesbuildの通知を収集する', async () => {
		const { text } = await bundle({
			'entry.js': 'import value from "./dep.cjs"; export default value;',
			'dep.cjs': 'module.exports = 42;',
		});

		expect(text).toContain('rolldown@');
		expect(text).not.toContain('@oxc-project/runtime@');
		expect(text).toContain('Copyright (c) 2020 Evan Wallace');
	});

	test('パッケージ自身のライセンスと第三者のライセンス・通知を両方収集する', async () => {
		const { text } = await bundle({
			'entry.js': 'import "lib";',
			'node_modules/lib/package.json': '{"name":"lib","version":"1.0.0","license":"MIT"}',
			'node_modules/lib/index.js': 'console.log(1);',
			'node_modules/lib/README.md': '## License\n\nCopyright Example',
			'node_modules/lib/THIRD-PARTY-LICENSES.md': 'Third-party licenses',
			'node_modules/lib/THIRD-PARTY-NOTICES.txt': 'Third-party notices',
		});

		expect(text).toContain('Copyright Example');
		expect(text).toContain('Third-party licenses');
		expect(text).toContain('Third-party notices');
	});

	test('同名の別バージョンを区別し、LICENSEがない場合はREADMEやパッケージ情報を使う', async () => {
		const { text } = await bundle({
			'entry.js': 'import "lib"; import "./nested/node_modules/lib/index.js";',
			'node_modules/lib/package.json': '{"name":"lib","version":"1.0.0","license":"ISC","author":{"name":"Alice"}}',
			'node_modules/lib/index.js': 'console.log(1);',
			'nested/node_modules/lib/package.json': '{"name":"lib","version":"2.0.0","license":"MIT"}',
			'nested/node_modules/lib/index.js': 'console.log(2);',
			'nested/node_modules/lib/README.md': '# Usage\n\n## License\n\nCopyright Bob\nLicense text\n\n## Bugs\n',
		});

		expect(text).toContain('lib@1.0.0 (ISC)');
		expect(text).toContain('Alice');
		expect(text).toContain('lib@2.0.0 (MIT)');
		expect(text).toContain('Copyright Bob\nLicense text');
		expect(text).not.toMatch(/Usage|Bugs/);
	});
});
