/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import { existsSync } from 'node:fs';
import type { Plugin } from 'rolldown';

// Node 向けの解決順は他の依存に影響するため変更せず、SDK の ESM 版を tree shaking する。
export function awsSdkEsmPlugin(): Plugin {
	return {
		name: 'aws-sdk-esm',
		async resolveId(source, importer, options) {
			if (!source.startsWith('@aws-sdk/') && !source.startsWith('@smithy/')) return null;

			const resolved = await this.resolve(source, importer, { ...options, skipSelf: true });
			if (!resolved || resolved.external) return null;

			const esm = resolved.id.replace(/([\\/])dist-cjs([\\/])/, '$1dist-es$2');
			return esm !== resolved.id && existsSync(esm) ? esm : null;
		},
	};
}
