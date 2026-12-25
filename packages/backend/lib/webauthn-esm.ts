/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import { createRequire } from 'node:module';
import { dirname, resolve } from 'node:path';
import type { Plugin } from 'rolldown';

const require = createRequire(import.meta.url);

// Node 向けビルドで main (CJS) が優先される WebAuthn の証明書関連ライブラリだけを ESM 版からバンドルする
export function webAuthnEsmPlugin(): Plugin {
	return {
		name: 'webauthn-esm',
		resolveId: {
			filter: { id: /^(?:@peculiar\/(?:asn1-[^/]+|x509)|asn1js|pvtsutils|pvutils|tsyringe)$/ },
			async handler(source, importer, options) {
				if (options.kind !== 'import-statement') return null;

				const resolved = await this.resolve(source, importer, { ...options, skipSelf: true });
				if (!resolved?.packageJsonPath || resolved.external) return null;

				const pkg = require(resolved.packageJsonPath);
				if (pkg.name !== source || pkg.exports != null || typeof pkg.main !== 'string' || typeof pkg.module !== 'string') return null;

				const dir = dirname(resolved.packageJsonPath);
				if (resolve(dir, pkg.main) !== resolved.id) return null;

				return this.resolve(resolve(dir, pkg.module), importer, { ...options, skipSelf: true });
			},
		},
	};
}
