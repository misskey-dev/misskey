/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { RolldownMagicString } from 'rolldown';
import { parseSync, type ESTree } from 'rolldown/utils';
import type { Plugin } from 'rolldown';

const responseQuery = '?response-schema';

// import とリテラルだけで組み立てられる式に限り、別モジュールに移す。
// ローカル変数の初期化など、エンドポイントのトップレベルの処理を二重に実行しない
function canSplit(node: ESTree.Expression | ESTree.SpreadElement, imports: Set<string>): boolean {
	switch (node.type) {
		case 'Literal': return true;
		case 'Identifier': return imports.has(node.name);
		case 'TSAsExpression':
		case 'TSSatisfiesExpression': return canSplit(node.expression, imports);
		case 'SpreadElement': return canSplit(node.argument, imports);
		case 'ArrayExpression': return node.elements.every(e => e && canSplit(e, imports));
		case 'ObjectExpression': return node.properties.every(p => p.type === 'SpreadElement'
			? canSplit(p, imports)
			: !p.computed && canSplit(p.value, imports));
		case 'CallExpression': return canSplit(node.callee, imports) && node.arguments.every(a => canSplit(a, imports));
		default: return false;
	}
}

function splitResponseSchema(code: string, filename: string, responseOnly: boolean) {
	const { program, errors } = parseSync(filename, code);
	if (errors.length > 0) throw new Error(`${filename}: ${errors[0].message}`);
	for (const node of program.body) {
		if (node.type !== 'ExportNamedDeclaration' || node.declaration?.type !== 'VariableDeclaration') continue;
		const declaration = node.declaration.declarations.find(d => d.id.type === 'Identifier' && d.id.name === 'meta');
		if (!declaration) continue;

		let meta = declaration.init;
		while (meta?.type === 'TSAsExpression' || meta?.type === 'TSSatisfiesExpression') meta = meta.expression;
		// 展開や動的なキーがある場合は、プロパティの上書き順を変えないよう元の meta を使う
		if (meta?.type !== 'ObjectExpression' || meta.properties.some(p => p.type !== 'Property' || p.computed)) break;
		for (const [i, property] of meta.properties.entries()) {
			if (property.type !== 'Property' || property.kind !== 'init' || property.method) continue;
			const key = property.key.type === 'Identifier' ? property.key.name : property.key.type === 'Literal' ? property.key.value : null;
			if (key !== 'res') continue;
			const imports = program.body.filter(n => n.type === 'ImportDeclaration');
			const names = new Set(imports.flatMap(n => n.specifiers.map(s => s.local.name)));
			if (!canSplit(property.value, names)) break;

			const result = new RolldownMagicString(code);
			if (responseOnly) {
				const prelude = imports.map(n => code.slice(n.start, n.end)).join('\n');
				result.overwrite(0, property.value.start, prelude + '\nexport default ');
				result.overwrite(property.value.end, code.length, ';');
			} else {
				result.remove(property.start, meta.properties[i + 1]?.start ?? meta.end - 1);
			}
			return { code: result };
		}
	}
	return responseOnly ? { code: 'export default undefined;', map: null } : null;
}

/**
 * エンドポイントごとのモジュール名前空間と getter を保持せず、必要な値だけを直接参照する
 */
export function endpointRegistryPlugin(): Plugin {
	return {
		name: 'endpoint-registry',
		load: {
			filter: { id: /[\\/]src[\\/]server[\\/]api[\\/](?:endpoint-registry\.ts|openapi[\\/]response-schemas\.ts|endpoints[\\/].+\.ts\?response-schema)$/ },
			handler(id) {
				if (id.endsWith(responseQuery)) {
					const filename = id.slice(0, -responseQuery.length);
					this.addWatchFile(filename);
					return { code: readFileSync(filename, 'utf8'), moduleType: 'ts' };
				}

				const responses = id.endsWith('response-schemas.ts');
				const list = join(dirname(id), responses ? '..' : '.', 'endpoint-list.ts');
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
					if (responses) {
						imports.push(`import res${i} from ${JSON.stringify('../' + node.source.value + responseQuery)};`);
						entries.set(name, `[${JSON.stringify(name)}, res${i}]`);
						continue;
					}
					imports.push(`import Handler${i}, { meta as meta${i}, paramDef as params${i} } from ${JSON.stringify(node.source.value)};`);
					entries.set(name, `{ name: ${JSON.stringify(name)}, handler: Handler${i}, meta: meta${i} ?? {}, params: params${i} }`);
				}

				// import は宣言順のまま、一覧は Object.entries(モジュール名前空間) と同じ名前順にする
				const sorted = [...entries.keys()].sort().map(name => entries.get(name));
				if (responses) return `${imports.join('\n')}\nexport const responseSchemas = new Map([\n${sorted.join(',\n')}\n]);`;
				return `${imports.join('\n')}\nexport const endpointRegistry = [\n${sorted.join(',\n')}\n];`;
			},
		},
		transform: {
			filter: { id: /[\\/]src[\\/]server[\\/]api[\\/]endpoints[\\/].+\.ts(?:\?response-schema)?$/ },
			handler(code, id) {
				const responseOnly = id.endsWith(responseQuery);
				return splitResponseSchema(code, responseOnly ? id.slice(0, -responseQuery.length) : id, responseOnly);
			},
		},
	};
}
