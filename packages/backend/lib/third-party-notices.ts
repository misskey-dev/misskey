/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import { readFileSync, readdirSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { parseSync } from 'rolldown/utils';
import type { Plugin } from 'rolldown';

const require = createRequire(import.meta.url);

function getPackageDir(id: string): string | undefined {
	// バンドラーが挿入するランタイムヘルパーには実ファイルのパスがない
	if (id === '\0rolldown/runtime.js') return dirname(require.resolve('rolldown/package.json'));
	if (id.startsWith('\0@oxc-project+runtime@')) return dirname(require.resolve('@oxc-project/runtime/package.json'));

	// pnpmの入れ子のnode_modulesでは最後のパッケージを使う。misskey-jsは独自にMITで配布される
	const path = id.replaceAll('\\', '/');
	return path.match(/^(.+\/node_modules\/(?:@[^/]+\/)?[^/]+)\//)?.[1]
		?? path.match(/^(.+\/packages\/misskey-js)\//)?.[1];
}

function readNotices(dir: string, author?: string): string[] {
	const files = readdirSync(dir, { withFileTypes: true }).filter(file => file.isFile()).map(file => file.name).sort();
	const read = (file: string) => readFileSync(join(dir, file), 'utf8').trim();
	const notices = files.filter(file => /^(?:licen[cs]es?|copying|notices?|copyright(?:notice)?)(?:[._ -]|$)/i.test(file)).map(read);

	// LICENSEを同梱せずREADMEにだけ記載しているパッケージもある
	if (notices.length === 0) {
		const readme = files.find(file => /^readme(?:\.md)?$/i.test(file));
		const text = readme ? read(readme) : '';
		const start = text.search(/^(?:#+\s+licen[cs]e\b|licen[cs]e\r?\n[-=]+|copyright\b)/im);
		if (start >= 0) notices.push(text.slice(start).split(/\n#/, 1)[0].trim());
		else if (author) notices.push(`Author: ${author}`);
	}

	// Rolldownのランタイムに含まれるesbuildなど、第三者の表記はパッケージ自身の表記に追加する
	const thirdParty = files.filter(file => /^third-party-(?:licen[cs]es?|notices?)(?:[._ -]|$)/i.test(file)).map(read);
	return [...notices, ...thirdParty];
}

/** 実際に出力されたチャンクの依存だけを対象に、ライセンスと著作権表示をまとめる */
export function thirdPartyNoticesPlugin(): Plugin {
	return {
		name: 'third-party-notices',
		generateBundle(_, bundle) {
			const packages = new Map<string, Set<string>>();
			const modules = new Set(Object.values(bundle).flatMap(file => file.type === 'chunk' ? file.moduleIds : []));
			for (const id of modules) {
				const dir = getPackageDir(id);
				if (!dir) continue;
				const notices = packages.get(dir) ?? new Set<string>();
				packages.set(dir, notices);

				// パッケージのLICENSEとは別に、取り込まれたコードに固有の表記も残す
				const code = this.getModuleInfo(id)?.code;
				if (!code || !/\/[*/]!|@license|@preserve|copyright/i.test(code)) continue;
				for (const { start, end, value } of parseSync(id, code).comments) {
					if (/^!|@license|@preserve|copyright/i.test(value)) notices.add(code.slice(start, end));
				}
			}

			const entries = new Set<string>();
			for (const [dir, comments] of packages) {
				const pkg = JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8'));
				const license = pkg.license ?? pkg.licenses?.map((item: { type: string }) => item.type).join(' OR ');
				const title = `${pkg.name}@${pkg.version}` + (license ? ` (${license})` : '');
				const author = typeof pkg.author === 'string' ? pkg.author : pkg.author?.name;
				const texts = readNotices(dir, author);
				entries.add([title, ...texts, ...[...comments].sort()].join('\n\n'));
			}

			this.emitFile({
				type: 'asset',
				fileName: 'THIRD-PARTY-NOTICES.txt',
				source: [...entries].sort().join('\n\n--------------------\n\n') + '\n',
			});
		},
	};
}
