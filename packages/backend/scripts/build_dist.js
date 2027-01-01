/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */

/**
 * Rolldown の成果物と、それが実行時に必要とするものだけを集めた独立したパッケージを built/_backend_dist_ に出力する
 *
 * - バンドルされずに残った依存パッケージは、成果物を nf3 でトレースして node_modules に集める
 * - ディレクトリ構成は packages/backend に揃えてあるので、アセットは config.backendAssetsDir 経由で参照すればどちらでも動く
 * - ネイティブモジュールは実行中のプラットフォーム用のものが入るため、実行環境と同じプラットフォームで実行すること
 */

import { existsSync } from 'node:fs';
import { cp, glob, mkdir, readFile, readdir, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { dirname, join, relative, resolve } from 'node:path';
import { traceNodeModules } from 'nf3';

const backendDir = resolve(import.meta.dirname, '..');
const rootDir = resolve(backendDir, '../..');
const distDir = join(rootDir, 'built/_backend_dist_');
const require = createRequire(import.meta.url);

/** そのまま持っていくもの (packages/backend からの相対パス) */
const copyTargets = ['built', 'assets', 'migration', 'ormconfig.js', 'scripts/check_connect.js'];

/**
 * 実行時に必要だが、静的解析では見つからないパッケージ。中身を丸ごと含める
 *
 * rolldown.config.ts の external を増やしたときは、ここへの追加も必要ないか確認すること
 */
const untraceablePackages = [
	// importされず、ファイル置き場として使われる (ClientServerService)
	'@misskey-dev/emoji-assets',
	// file-typeが、バンドラーに見つからないよう隠して動的importしている
	'strtok3',
	// ネイティブモジュール。インストールされている (= 実行環境用の) ものだけを含める
	...(await readdir(join(backendDir, 'node_modules'))).filter(name => name.startsWith('slacc-')),
];

/** @param {string} pattern */
async function listFiles(pattern) {
	return (await Array.fromAsync(glob(pattern, { cwd: backendDir }))).map(file => join(backendDir, file));
}

/**
 * 複数バージョンある依存のうち、バックエンド自身が使うバージョンを node_modules 直下に置く
 *
 * nf3 は依存元の多いバージョンを直下に置くが、成果物からの import は packages/backend と同じバージョンに解決される必要がある
 * @param {import('nf3').TracedLayout} layout
 */
async function relinkDirectDependencies(layout) {
	for (const pkg of Object.values(layout.packages)) {
		const { name, versions } = pkg;
		if (Object.keys(versions).length < 2) continue;

		const expected = await realpath(join(backendDir, 'node_modules', name)).catch(() => null);
		if (expected == null) continue; // バックエンドが直接依存していないもの

		const version = JSON.parse(await readFile(join(expected, 'package.json'), 'utf8')).version;
		const target = versions[version];
		if (target == null || target.hoisted) continue;

		const link = join(distDir, 'node_modules', name);
		await rm(link, { recursive: true, force: true });
		await symlink(relative(dirname(link), join(distDir, target.outPath)), link, 'junction');
		pkg.hoisted = version;
	}
}

/**
 * トレースでは拾われないライセンス表記をコピーする
 * @param {import('nf3').TracedLayout} layout
 */
async function copyLicenses(layout) {
	for (const { versions } of Object.values(layout.packages)) {
		for (const { path, outPath } of Object.values(versions)) {
			for (const file of await readdir(path, { withFileTypes: true })) {
				if (!file.isFile() || !/^(?:licen[cs]es?|copying|notices?|copyright|third-party)(?:[._ -]|$)/i.test(file.name)) continue;
				await cp(join(path, file.name), join(distDir, outPath, file.name));
			}
		}
	}
}

await rm(distDir, { recursive: true, force: true });
await mkdir(distDir, { recursive: true });

const chunks = await listFiles('built/**/*.js');
if (chunks.length === 0) throw new Error('No build output found. Run `rolldown -c` first.');

const layout = await traceNodeModules([
	...chunks,
	...await listFiles('migration/**/*.js'),
	join(backendDir, 'ormconfig.js'),
	join(backendDir, 'scripts/check_connect.js'),
	// マイグレーションの実行に使う (scripts/start.mjs)
	require.resolve('typeorm/cli.js'),
], {
	rootDir: backendDir,
	outDir: distDir,
	// 既定ではファイルシステム全体が対象になり、systeminformation が参照する /proc や /sys などまで走査して終わらなくなる
	nft: { base: rootDir },
	traceInclude: untraceablePackages,
	fullTraceInclude: untraceablePackages,
});

for (const name of untraceablePackages) {
	if (!existsSync(join(distDir, 'node_modules', name))) throw new Error(`Package "${name}" is missing in the output`);
}

await relinkDirectDependencies(layout);
await copyLicenses(layout);

await Promise.all(copyTargets.map(target => cp(join(backendDir, target), join(distDir, target), { recursive: true })));

const { type, engines } = JSON.parse(await readFile(join(backendDir, 'package.json'), 'utf8'));
await writeFile(join(distDir, 'package.json'), JSON.stringify({
	name: 'misskey-backend-dist',
	private: true,
	type,
	engines,
	// 起動には不要だが、Sentryがイベントに付けるパッケージ一覧の取得などに使われる
	dependencies: Object.fromEntries(
		Object.values(layout.packages)
			.map(({ name, hoisted }) => [name, hoisted])
			.sort(([a], [b]) => a.localeCompare(b)),
	),
}, null, '\t') + '\n');

console.log(`Backend package has been written to ${distDir} (${Object.keys(layout.packages).length} packages traced)`);
