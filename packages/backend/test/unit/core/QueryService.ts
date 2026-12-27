/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import { describe, expect, test } from 'vitest';
import type { SelectQueryBuilder } from 'typeorm';
import { QueryService } from '@/core/QueryService.js';
import { IdService } from '@/core/IdService.js';
import type { Config } from '@/config.js';

function setup() {
	const idService = new IdService({ id: 'aidx' } as unknown as Config);
	const queryService = new QueryService(
		{} as never,
		{} as never,
		{} as never,
		{} as never,
		{} as never,
		{} as never,
		{} as never,
		{} as never,
		idService,
	);

	const wheres: { sql: string; params: Record<string, unknown> }[] = [];
	const orders: { column: string; order: string }[] = [];
	const q = {
		alias: 'favorite',
		andWhere: (sql: string, params?: Record<string, unknown>) => {
			wheres.push({ sql, params: params ?? {} });
			return q;
		},
		orderBy: (column: string, order: string) => {
			orders.push({ column, order });
			return q;
		},
	};

	return { queryService, q: q as unknown as SelectQueryBuilder<any>, wheres, orders };
}

describe('QueryService.makePaginationQuery', () => {
	test('untilDate: 0 は日時境界として扱われる', () => {
		const { queryService, q, wheres, orders } = setup();

		queryService.makePaginationQuery(q, undefined, undefined, undefined, 0);

		expect(wheres).toHaveLength(1);
		expect(wheres[0].sql).toBe('favorite.id < :untilId');
		// aidx のエポック時点のIDは時刻部分が 00000000 になる
		expect(wheres[0].params.untilId).toMatch(/^00000000/);
		expect(orders).toEqual([{ column: 'favorite.id', order: 'DESC' }]);
	});

	test('sinceDate: 0 は日時境界として扱われる', () => {
		const { queryService, q, wheres, orders } = setup();

		queryService.makePaginationQuery(q, undefined, undefined, 0, undefined);

		expect(wheres).toHaveLength(1);
		expect(wheres[0].sql).toBe('favorite.id > :sinceId');
		expect(wheres[0].params.sinceId).toMatch(/^00000000/);
		expect(orders).toEqual([{ column: 'favorite.id', order: 'ASC' }]);
	});

	test('sinceDate: 0, untilDate: 0 は両方の日時境界が付く', () => {
		const { queryService, q, wheres, orders } = setup();

		queryService.makePaginationQuery(q, undefined, undefined, 0, 0);

		expect(wheres).toHaveLength(2);
		expect(wheres[0].sql).toBe('favorite.id > :sinceId');
		expect(wheres[1].sql).toBe('favorite.id < :untilId');
		expect(orders).toEqual([{ column: 'favorite.id', order: 'DESC' }]);
	});

	test('日時を省略した場合は日時条件が付かない', () => {
		const { queryService, q, wheres, orders } = setup();

		queryService.makePaginationQuery(q, undefined, undefined, undefined, undefined);

		expect(wheres).toHaveLength(0);
		expect(orders).toEqual([{ column: 'favorite.id', order: 'DESC' }]);
	});
});
