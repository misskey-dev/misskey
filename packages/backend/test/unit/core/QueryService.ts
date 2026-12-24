/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */

process.env.NODE_ENV = 'test';

import { describe, expect, test, vi } from 'vitest';
import { QueryService } from '@/core/QueryService.js';
import type { PaginationCursor, PaginationParams } from '@/core/QueryService.js';
import type { ObjectLiteral, SelectQueryBuilder } from 'typeorm';

describe('QueryService', () => {
	describe('makePaginationQuery', () => {
		const queryService = new QueryService(
			{} as never,
			{} as never,
			{} as never,
			{} as never,
			{} as never,
			{} as never,
			{} as never,
			{} as never,
			{ gen: (time: number) => `id-of-${time}` } as never,
		);

		function createQueryBuilder() {
			const q = {
				alias: 'post',
				andWhere: vi.fn(() => q),
				orderBy: vi.fn(() => q),
			};
			return q;
		}

		function asQueryBuilder(q: ReturnType<typeof createQueryBuilder>) {
			return q as unknown as SelectQueryBuilder<ObjectLiteral>;
		}

		function applied(q: ReturnType<typeof createQueryBuilder>) {
			return { andWhere: q.andWhere.mock.calls, orderBy: q.orderBy.mock.calls };
		}

		test.each<PaginationCursor>([
			{},
			{ sinceId: 'a' },
			{ untilId: 'z' },
			{ sinceId: 'a', untilId: 'z' },
			{ sinceDate: 1000 },
			{ untilDate: 2000 },
			{ sinceDate: 1000, untilDate: 2000 },
			{ sinceId: 'a', sinceDate: 1000, untilDate: 2000 },
			{ sinceId: null, untilId: null, sinceDate: null, untilDate: null },
		])('カーソルをオブジェクトで渡しても、従来の引数で渡しても同じクエリになる: %j', (cursor) => {
			const byCursor = createQueryBuilder();
			const byPositional = createQueryBuilder();

			queryService.makePaginationQuery(asQueryBuilder(byCursor), cursor);
			queryService.makePaginationQuery(asQueryBuilder(byPositional), cursor.sinceId, cursor.untilId, cursor.sinceDate, cursor.untilDate);

			expect(applied(byCursor)).toEqual(applied(byPositional));
		});

		test('PaginationParams をそのまま渡せる。untilId を指定すると、それより前を降順で取得する', () => {
			const q = createQueryBuilder();
			const pagination: PaginationParams = { untilId: 'z', limit: 10 };

			queryService.makePaginationQuery(asQueryBuilder(q), pagination);

			expect(q.andWhere.mock.calls).toEqual([['post.id < :untilId', { untilId: 'z' }]]);
			expect(q.orderBy.mock.calls).toEqual([['post.id', 'DESC']]);
		});

		test('日時指定は ID に変換して絞り込む', () => {
			const q = createQueryBuilder();

			queryService.makePaginationQuery(asQueryBuilder(q), { sinceDate: 1000 });

			expect(q.andWhere.mock.calls).toEqual([['post.id > :sinceId', { sinceId: 'id-of-1000' }]]);
			expect(q.orderBy.mock.calls).toEqual([['post.id', 'ASC']]);
		});

		test('対象カラムはどちらの渡し方でも変更できる', () => {
			const byCursor = createQueryBuilder();
			const byPositional = createQueryBuilder();

			queryService.makePaginationQuery(asQueryBuilder(byCursor), { untilId: 'z' }, 'noteId');
			queryService.makePaginationQuery(asQueryBuilder(byPositional), null, 'z', null, null, 'noteId');

			expect(byCursor.andWhere.mock.calls).toEqual([['post.noteId < :untilId', { untilId: 'z' }]]);
			expect(applied(byCursor)).toEqual(applied(byPositional));
		});
	});
});
