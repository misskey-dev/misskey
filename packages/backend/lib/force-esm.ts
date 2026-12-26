/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import { existsSync } from 'node:fs';
import type { Plugin } from 'rolldown';

type ForceEsmTarget = {
	/** 対象のimport元 */
	source: RegExp;
	/** 解決結果のうち、CJS版を指す部分（区切り文字は`/`） */
	cjs: string;
	/** `cjs`を置き換えるESM版のパス */
	esm: string;
};

/**
 * ESM版を同梱しているのに、Node向けの解決ではCJS版が選ばれてしまうパッケージの一覧
 *
 * - CJSからrequireされた場合もESM版になるため、default exportを`module.exports`として使うCJSの依存がある場合は追加しないこと
 * - ESM版がCJS版を再エクスポートしているだけのパッケージ（typeorm、wsなど）は、追加しても効果がない
 */
const targets: ForceEsmTarget[] = [
	// exportsのnode条件がCJS版を指している
	{ source: /^rxjs(?:\/|$)/, cjs: '/dist/cjs/', esm: '/dist/esm/' },

	// exportsのnode条件やmainがCJS版を指している
	{ source: /^@(?:aws-sdk|smithy)\//, cjs: '/dist-cjs/', esm: '/dist-es/' },

	// exportsが無く、ESM版がmoduleフィールドでしか示されていない
	{ source: /^bullmq$/, cjs: '/dist/cjs/', esm: '/dist/esm/' },
	{ source: /^json5$/, cjs: '/lib/index.js', esm: '/dist/index.mjs' },
	{ source: /^reconnecting-websocket$/, cjs: '/dist/reconnecting-websocket-cjs.js', esm: '/dist/reconnecting-websocket-mjs.js' },

	// 同上（@simplewebauthn/serverの依存）
	{ source: /^@peculiar\/x509$/, cjs: '/build/x509.cjs.js', esm: '/build/x509.es.js' },
	{ source: /^@peculiar\/asn1-[^/]+$/, cjs: '/build/cjs/', esm: '/build/es2015/' },
	{ source: /^asn1js$/, cjs: '/build/index.js', esm: '/build/index.es.js' },
	{ source: /^pvtsutils$/, cjs: '/build/index.js', esm: '/build/index.es.js' },
	{ source: /^pvutils$/, cjs: '/build/utils.js', esm: '/build/utils.es.js' },
	{ source: /^tsyringe$/, cjs: '/dist/cjs/', esm: '/dist/esm2015/' },
];

/**
 * `targets`に挙げたパッケージを強制的にESM版へ解決し、tree-shakingが効くようにするプラグイン
 *
 * resolve.conditionNamesやresolve.mainFieldsの変更は他の依存の解決にも影響するため、対象を個別に指定している。
 */
export function forceEsmPlugin(): Plugin {
	const applied = new Set<ForceEsmTarget>();

	return {
		name: 'force-esm',
		buildStart() {
			applied.clear();
		},
		resolveId: {
			filter: { id: targets.map(({ source }) => source) },
			async handler(source, importer, options) {
				const target = targets.find(target => target.source.test(source));
				if (target == null) return null;

				const resolved = await this.resolve(source, importer, { ...options, skipSelf: true });
				if (resolved == null || resolved.external) return resolved;

				const id = resolved.id.replaceAll('\\', '/');
				const index = id.lastIndexOf(target.cjs);
				if (index === -1) return resolved;

				const esm = id.slice(0, index) + target.esm + id.slice(index + target.cjs.length);
				if (!existsSync(esm)) return resolved;

				applied.add(target);
				// 絶対パスで解決し直し、OSごとのパス表記とpackage.jsonのsideEffectsを正しく反映させる
				return this.resolve(esm, importer, { ...options, skipSelf: true });
			},
		},
		buildEnd(error) {
			if (error != null) return;
			for (const target of targets) {
				if (!applied.has(target)) {
					this.warn(`${target.source} was not redirected to its ESM build. Check the package layout, or remove it from the list if it is no longer needed.`);
				}
			}
		},
	};
}
