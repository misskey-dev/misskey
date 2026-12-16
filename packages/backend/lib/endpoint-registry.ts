/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import type { Plugin } from 'rolldown';

/**
 * エンドポイントごとのモジュール名前空間と getter を保持せず、必要な値だけを直接参照する
 */
export function endpointRegistryPlugin(): Plugin {
	return {
		name: 'endpoint-registry',
		load: {
			filter: { id: /[\\/]src[\\/]server[\\/]api[\\/]endpoint-registry\.ts$/ },
			handler(id) {
				const list = join(dirname(id), 'endpoint-list.ts');
				this.addWatchFile(list);
				const ast = this.parse(readFileSync(list, 'utf8'), { sourceType: 'module' });
				const imports: string[] = [];
				const entries = new Map<string, string>();
				for (const [i, node] of ast.body.entries()) {
					if (node.type !== 'ExportAllDeclaration' || !node.exported) {
						this.error('Expected export * as \'name\' from \'./endpoints/…\' in endpoint-list.ts');
					}
					const name = node.exported.type === 'Identifier' ? node.exported.name : node.exported.value;
					if (entries.has(name)) this.error(`Duplicate endpoint in endpoint-list.ts: ${name}`);
					imports.push(`import Handler${i}, { meta as meta${i}, paramDef as params${i} } from ${JSON.stringify(node.source.value)};`);
					entries.set(name, `{ name: ${JSON.stringify(name)}, handler: Handler${i}, meta: meta${i} ?? {}, params: params${i} }`);
				}

				// import は宣言順のまま、一覧は Object.entries(モジュール名前空間) と同じ名前順にする
				const sorted = [...entries.keys()].sort().map(name => entries.get(name));
				return `${imports.join('\n')}\nexport const endpointRegistry = [\n${sorted.join(',\n')}\n];`;
			},
		},
	};
}
