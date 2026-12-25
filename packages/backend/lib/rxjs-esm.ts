/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import { createRequire } from 'node:module';
import { dirname, resolve } from 'node:path';
import type { Plugin } from 'rolldown';

const require = createRequire(import.meta.url);

// RxJS 7 の exports は node 条件が es2015 より先に一致し、NestJS の import も CJS 版になる
// RxJS の各エントリで es2015 条件を選び、未使用のオペレーターを tree shaking で除外する
export function rxjsEsmPlugin(): Plugin {
	return {
		name: 'rxjs-esm',
		resolveId: {
			filter: { id: /^rxjs(?:\/|$)/ },
			async handler(source, importer, options) {
				if (options.kind !== 'import-statement' && options.kind !== 'dynamic-import') return null;

				const resolved = await this.resolve(source, importer, { ...options, skipSelf: true });
				if (!resolved?.packageJsonPath || resolved.external) return null;

				const pkg = require(resolved.packageJsonPath);
				const entry = pkg.exports?.[source.replace(/^rxjs/, '.')];
				if (pkg.name !== 'rxjs' || typeof entry?.node !== 'string' || typeof entry.es2015 !== 'string') return null;

				const dir = dirname(resolved.packageJsonPath);
				if (resolve(dir, entry.node) !== resolved.id) return null;

				return this.resolve(resolve(dir, entry.es2015), importer, { ...options, skipSelf: true });
			},
		},
	};
}
