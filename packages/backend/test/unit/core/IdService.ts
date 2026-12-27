/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import { describe, expect, test } from 'vitest';
import { IdService } from '@/core/IdService.js';
import type { Config } from '@/config.js';

describe('IdService', () => {
	test.each(['aid', 'aidx', 'meid', 'meidg', 'objectid', 'ulid'])('%s: gen(0) は現在日時ではなくエポック時点のIDを返す', (method) => {
		const idService = new IdService({ id: method } as unknown as Config);

		// 0 は省略時とみなされず、現在日時のIDより小さい（= エポック時点の）IDになる
		expect(idService.gen(0) < idService.gen(Date.now() - 1000)).toBe(true);
	});

	test('gen() は省略時に現在日時のIDを返す', () => {
		const idService = new IdService({ id: 'aidx' } as unknown as Config);
		const id = idService.gen();

		expect(idService.parse(id).date.getTime()).toBeLessThanOrEqual(Date.now());
		expect(idService.parse(id).date.getTime()).toBeGreaterThan(Date.now() - 1000);
	});
});
