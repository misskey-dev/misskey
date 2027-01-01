/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */

/**
 * バックエンドの管理用コマンドを実行するスクリプト
 *
 * ソースツリーでは packages/backend を、Docker イメージのように成果物しか無い環境では built/_backend_dist_ を使う
 * (追加したばかりのマイグレーションなどがビルドし直さなくても反映されるよう、ソースツリーを優先する)
 */

import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { createRequire } from 'node:module';
import { resolve } from 'node:path';

const sourceDir = resolve(import.meta.dirname, '../packages/backend');
const backendDir = existsSync(sourceDir) ? sourceDir : resolve(import.meta.dirname, '../built/_backend_dist_');

const typeorm = () => createRequire(resolve(backendDir, 'package.json')).resolve('typeorm/cli.js');

/** @type {Record<string, () => string[]>} */
const commands = {
	'migrate': () => [typeorm(), 'migration:run', '-d', 'ormconfig.js'],
	'revert': () => [typeorm(), 'migration:revert', '-d', 'ormconfig.js'],
	'check:connect': () => ['./scripts/check_connect.js'],
	'cli': () => ['./built/cli.js'],
};

const [command, ...args] = process.argv.slice(2);

if (command == null || !Object.hasOwn(commands, command)) {
	console.error(`Usage: node scripts/backend.mjs <${Object.keys(commands).join('|')}> [args...]`);
	process.exit(1);
}

const child = spawn(process.execPath, [...commands[command](), ...args], {
	cwd: backendDir,
	stdio: 'inherit',
});

for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP']) {
	process.on(signal, () => {
		// 端末からの SIGINT は子プロセスにも直接届く
		if (signal !== 'SIGINT') child.kill(signal);
	});
}

child.on('exit', code => {
	process.exit(code ?? 1);
});
