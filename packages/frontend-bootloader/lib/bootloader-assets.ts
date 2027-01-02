/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import { Buffer } from 'node:buffer';
import { readFile } from 'node:fs/promises';
import { transform } from 'lightningcss';
import { rolldown } from 'rolldown';
import type { Plugin } from 'rolldown';

const queryRegex = /\?(?:inline|html)$/;

// rolldown.config.ts の target (es2020) に相当するバージョン
const cssTargets = {
	chrome: 80 << 16,
	firefox: 74 << 16,
	safari: (13 << 16) | (1 << 8),
};

async function buildCss(file: string, minify: boolean): Promise<string> {
	const { code } = transform({
		filename: file,
		code: await readFile(file),
		minify,
		targets: cssTargets,
	});
	return Buffer.from(code).toString('utf-8');
}

/** TSXのdefault exportをビルド時に評価し、HTML文字列にする */
async function renderHtml(file: string): Promise<{ html: string; watchFiles: string[] }> {
	await using bundle = await rolldown({
		input: file,
		platform: 'browser',
	});
	const { output } = await bundle.generate({ format: 'esm' });
	// data URLにすることで、watch時にも変更後の内容が必ず評価される
	const module = await import(`data:text/javascript;base64,${Buffer.from(output[0].code).toString('base64')}`);
	return {
		html: String(await module.default()),
		watchFiles: await bundle.watchFiles,
	};
}

/**
 * ブートローダー用のアセットを扱うプラグイン。
 *
 * - `*.css?inline`: CSSを文字列としてimportする
 * - `*.tsx?html`: ビルド時に評価したHTMLを文字列としてimportする (JSXのランタイムは成果物に含まれない)
 * - `style` に指定したCSSを style.css として出力する
 */
export function bootloaderAssetsPlugin(options: { style: string; minify: boolean }): Plugin {
	return {
		name: 'bootloader-assets',
		async buildStart() {
			this.addWatchFile(options.style);
			this.emitFile({
				type: 'asset',
				fileName: 'style.css',
				source: await buildCss(options.style, options.minify),
			});
		},
		resolveId: {
			filter: { id: queryRegex },
			async handler(source, importer) {
				const [path, query] = source.split('?');
				const resolved = await this.resolve(path, importer);
				return resolved && `${resolved.id}?${query}`;
			},
		},
		load: {
			filter: { id: queryRegex },
			async handler(id) {
				const [file, query] = id.split('?');
				let content: string;
				if (query === 'html') {
					const { html, watchFiles } = await renderHtml(file);
					for (const watchFile of watchFiles) this.addWatchFile(watchFile);
					content = html;
				} else {
					this.addWatchFile(file);
					content = await buildCss(file, options.minify);
				}
				return { code: `export default ${JSON.stringify(content)};`, moduleType: 'js' };
			},
		},
		generateBundle(_, bundle) {
			// エスケープなしでHTMLに埋め込まれるため、タグが途中で閉じられる内容を弾く
			for (const file of Object.values(bundle)) {
				const content = file.type === 'chunk' ? file.code : file.source.toString();
				if (/<\/(?:script|style)|<!--/i.test(content)) {
					this.error(`${file.fileName} contains a sequence that cannot be embedded in HTML`);
				}
			}
		},
	};
}
