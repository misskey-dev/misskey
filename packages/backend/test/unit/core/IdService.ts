/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import { describe, expect, test } from 'vitest';
import { IdService } from '@/core/IdService.js';
import type { Config } from '@/config.js';
import { aidRegExp } from '@/misc/id/aid.js';
import { aidxRegExp } from '@/misc/id/aidx.js';
import { meidRegExp } from '@/misc/id/meid.js';
import { meidgRegExp } from '@/misc/id/meidg.js';
import { objectIdRegExp } from '@/misc/id/object-id.js';
import { ulidRegExp } from '@/misc/id/ulid.js';

const methods = [
	{ method: 'aid', regExp: aidRegExp, epochMs: 946684800000 }, // AID の起点は 2000-01-01
	{ method: 'aidx', regExp: aidxRegExp, epochMs: 946684800000 }, // AIDX の起点は 2000-01-01
	{ method: 'meid', regExp: meidRegExp, epochMs: 0 },
	{ method: 'meidg', regExp: meidgRegExp, epochMs: 0 },
	{ method: 'objectid', regExp: objectIdRegExp, epochMs: 0 },
	{ method: 'ulid', regExp: ulidRegExp, epochMs: 1 },
] as const;

describe('IdService', () => {
	test.each(methods)('$method: gen(0) は形式どおりのエポック時点のIDを返す', ({ method, regExp, epochMs }) => {
		const idService = new IdService({ id: method } as unknown as Config);
		const id = idService.gen(0);

		expect(id).toMatch(regExp);
		expect(idService.parse(id).date.getTime()).toBe(epochMs);
		// 現在日時のIDより小さい（= 日時境界として使える）
		expect(id < idService.gen(Date.now() - 1000)).toBe(true);
	});

	test('gen() は省略時に現在日時のIDを返す', () => {
		const idService = new IdService({ id: 'aidx' } as unknown as Config);
		const id = idService.gen();

		expect(idService.parse(id).date.getTime()).toBeLessThanOrEqual(Date.now());
		expect(idService.parse(id).date.getTime()).toBeGreaterThan(Date.now() - 1000);
	});
});
