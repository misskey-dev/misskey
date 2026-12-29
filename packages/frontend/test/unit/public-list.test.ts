/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import { cleanup, render, waitFor } from '@testing-library/vue';
import { afterEach, expect, test, vi } from 'vitest';
import { i18n } from '@/i18n.js';
import PublicList from '@/pages/list.vue';
import { pendingApiRequestsCount } from '@/utility/misskey-api.js';

vi.mock('@/i.js', () => ({ $i: null }));
vi.mock('@/os.js', () => ({}));
vi.mock('@/page.js', () => ({ definePage: vi.fn() }));
vi.mock('@/components/MkButton.vue', () => ({ default: { template: '<button />' } }));
vi.mock('@/components/MkUserCardMini.vue', () => ({ default: { props: ['user'], template: '<span>{{ user.id }}</span>' } }));

const ids = Array.from({ length: 101 }, (_, i) => `member-${i}`);

function renderList() {
	const slot = { template: '<div><slot /></div>' };
	return render(PublicList, {
		props: { listId: 'large' },
		global: {
			stubs: { PageWithHeader: slot, MkA: slot, MkResult: true },
			directives: { tooltip: {} },
		},
	});
}

afterEach(() => {
	cleanup();
	vi.restoreAllMocks();
});

test('公開リストのメンバーを100人ずつ取得し、リストの順序で表示する', async () => {
	const batches: string[][] = [];
	vi.spyOn(window, 'fetch').mockImplementation(async (url, init) => {
		if (String(url).endsWith('/users/lists/show')) return Response.json({ userIds: ids });
		const { userIds } = JSON.parse(init!.body as string) as { userIds: string[] };
		batches.push(userIds);
		return Response.json(userIds.map(id => ({ id, username: id })));
	});

	const page = renderList();
	await page.findByText('member-100');
	expect(batches).toEqual([ids.slice(0, 100), ids.slice(100)]);
	expect(page.getAllByText(/^member-/).map(el => el.textContent)).toEqual(ids);
});

test('空の公開リストに切り替えると表示済みのメンバーが消える', async () => {
	const empty = Promise.withResolvers<Response>();
	vi.spyOn(window, 'fetch')
		.mockResolvedValueOnce(Response.json({ userIds: ids }))
		.mockResolvedValueOnce(Response.json(ids.slice(0, 100).map(id => ({ id, username: id }))))
		.mockResolvedValueOnce(Response.json(ids.slice(100).map(id => ({ id, username: id }))))
		.mockReturnValueOnce(empty.promise);

	const page = renderList();
	await page.findByText('member-100');
	await page.rerender({ listId: 'empty' });
	expect.soft(page.queryByText(i18n.ts.members)).toBeNull();

	empty.resolve(Response.json({ userIds: [] }));
	await page.findByText(i18n.ts.members);
	expect(page.queryAllByText(/^member-/)).toHaveLength(0);
});

test('空の公開リストに切り替えるとすべての分割取得を中断し、古い応答を表示しない', async () => {
	const first = Promise.withResolvers<Response>();
	const last = Promise.withResolvers<Response>();
	const fetch = vi.spyOn(window, 'fetch')
		.mockResolvedValueOnce(Response.json({ userIds: ids }))
		.mockReturnValueOnce(first.promise)
		.mockReturnValueOnce(last.promise)
		.mockResolvedValueOnce(Response.json({ userIds: [] }));

	const page = renderList();
	await waitFor(() => expect(fetch).toHaveBeenCalledTimes(3));
	await page.rerender({ listId: 'empty' });
	for (const [, init] of fetch.mock.calls.slice(1, 3)) expect(init?.signal?.aborted).toBe(true);

	first.resolve(Response.json([{ id: 'old', username: 'old' }]));
	last.resolve(Response.json([]));
	await waitFor(() => expect(pendingApiRequestsCount.value).toBe(0));
	expect(fetch).toHaveBeenCalledTimes(4);
	expect(page.queryByText('old')).toBeNull();
});
