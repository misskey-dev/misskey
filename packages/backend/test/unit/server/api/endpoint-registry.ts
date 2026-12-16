/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import { mkdirSync, mkdtempDisposableSync, statSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, test } from 'vitest';
import names from '@/server/api/endpoint-list.json' with { type: 'json' };
import { endpointRegistry } from '@/server/api/endpoint-registry.generated.js';
import CreateNote, { meta, paramDef } from '@/server/api/endpoints/notes/create.js';
import { generateEndpointRegistry } from '../../../../scripts/generate-endpoint-registry.mjs';

function createFixture(json: string) {
	const dir = mkdtempDisposableSync(join(tmpdir(), 'misskey-endpoints-'));
	mkdirSync(join(dir.path, 'endpoints'));
	writeFileSync(join(dir.path, 'endpoints/ping.ts'), '');
	writeFileSync(join(dir.path, 'endpoint-list.json'), json);
	return dir;
}

describe('endpoint registry', () => {
	test('登録された全 API を名前順に列挙し、クラスと定義を直接参照する', () => {
		expect(endpointRegistry.map(ep => ep.name)).toEqual(names.toSorted());
		const create = endpointRegistry.find(ep => ep.name === 'notes/create');
		expect(create?.handler).toBe(CreateNote);
		expect(create?.meta).toBe(meta);
		expect(create?.params).toBe(paramDef);
	});

	test('生成結果が同じときは監視対象のファイルを更新しない', () => {
		using dir = createFixture('["ping"]');
		generateEndpointRegistry(dir.path);
		const output = join(dir.path, 'endpoint-registry.generated.ts');
		utimesSync(output, 1, 1);
		generateEndpointRegistry(dir.path);
		expect(statSync(output).mtimeMs).toBe(1000);
	});

	test.each([
		['{}', 'non-empty array'],
		['[]', 'non-empty array'],
		['[null]', 'Invalid endpoint name'],
		['["../ping"]', 'Invalid endpoint name'],
		['["ping", "ping"]', 'Duplicate endpoint'],
		['["missing"]', 'Missing endpoint'],
	])('不正な登録を拒否する %s', (json, error) => {
		using dir = createFixture(json);
		expect(() => generateEndpointRegistry(dir.path)).toThrow(error);
	});
});
