/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import { cleanup, fireEvent, render, waitFor } from '@testing-library/vue';
import { afterEach, expect, test, vi } from 'vitest';
import { computed, ref } from 'vue';
import type { DirectiveBinding } from 'vue';
import type { MisskeyEntity } from '@/utility/paginator.js';
import MkPagination from '@/components/MkPagination.vue';
import { misskeyApi } from '@/utility/misskey-api.js';
import { Paginator } from '@/utility/paginator.js';

vi.mock('@/utility/misskey-api.js', () => ({ misskeyApi: vi.fn() }));
vi.mock('@/preferences.js', () => ({ prefer: { s: {}, r: { enableInfiniteScroll: { value: true } } } }));
vi.mock('@/os.js', () => ({}));
vi.mock('@/components/MkPaginationControl.vue', () => ({ default: {} }));
vi.mock('@/components/MkPullToRefresh.vue', () => ({ default: {} }));
vi.mock('@/components/MkButton.vue', async () => {
	const { defineComponent, h } = await import('vue');
	return {
		default: defineComponent({
			setup: (_, { slots }) => () => h('button', slots.default?.()),
		}),
	};
});

const api = vi.mocked(misskeyApi);
const rateLimitError = { status: 429, code: 'RATE_LIMIT_EXCEEDED' };

function page(id: string): MisskeyEntity[] {
	return [{ id, createdAt: '2026-01-01T00:00:00Z' }];
}

afterEach(() => {
	cleanup();
	api.mockReset();
});

test.each(['newest', 'oldest'] as const)('MkPagination ignores a queued appearance callback after 429 and resumes after a manual retry (%s first)', async (order) => {
	api.mockResolvedValueOnce(page('04')).mockRejectedValueOnce(rateLimitError).mockResolvedValueOnce(page('03')).mockResolvedValueOnce(page('02'));
	const paginator = new Paginator('notes/search-by-tag', { order, params: { tag: 'test' } });
	const appear = vi.fn<(_element: HTMLElement, binding: DirectiveBinding<(() => void) | null>) => void>();
	const view = render(MkPagination, {
		props: { paginator, direction: order === 'oldest' ? 'up' : 'down' },
		global: {
			directives: { appear: { mounted: appear } },
			stubs: { MkLoading: true, MkError: true, MkResult: true },
		},
	});

	await view.findByRole('button');
	const loadOnAppear = appear.mock.lastCall?.[1].value;
	expect(loadOnAppear).toBeTypeOf('function');
	loadOnAppear?.();

	await waitFor(() => {
		expect(paginator.fetchOlderFailed.value).toBe(true);
		expect(appear.mock.lastCall?.[1].value).toBeNull();
	});
	// The throttled directive can still invoke the callback from the unmounted button.
	loadOnAppear?.();
	expect(api).toHaveBeenCalledTimes(2);
	await fireEvent.click(view.getByRole('button'));

	await waitFor(() => {
		expect(paginator.fetchOlderFailed.value).toBe(false);
		expect(appear.mock.lastCall?.[1].value).toBeTypeOf('function');
	});
	expect(api).toHaveBeenNthCalledWith(3, 'notes/search-by-tag', expect.objectContaining({ untilId: '04' }));
	appear.mock.lastCall?.[1].value?.();
	await waitFor(() => expect(paginator.items.value.map(item => item.id)).toEqual(
		order === 'oldest' ? ['02', '03', '04'] : ['04', '03', '02'],
	));
	expect(api).toHaveBeenNthCalledWith(4, 'notes/search-by-tag', expect.objectContaining({ untilId: '03' }));
});

test.each([
	{ method: 'fetchOlder', direction: 'older', loading: 'fetchingOlder', canFetch: 'canFetchOlder' },
	{ method: 'fetchNewer', direction: 'newer', loading: 'fetchingNewer', canFetch: 'canFetchNewer' },
] as const)('ignores a previous tab’s late 429 from $method', async ({ method, direction, loading, canFetch }) => {
	const tag = ref('old');
	const paginator = new Paginator('notes/search-by-tag', {
		computedParams: computed(() => ({ tag: tag.value })),
		initialDirection: direction,
	});
	const previousPage = Promise.withResolvers<MisskeyEntity[]>();
	const currentPage = Promise.withResolvers<MisskeyEntity[]>();
	api.mockResolvedValueOnce(page('02')).mockReturnValueOnce(previousPage.promise)
		.mockResolvedValueOnce(page('04')).mockReturnValueOnce(currentPage.promise);
	await paginator.init();
	const previousFetch = paginator[method]();

	tag.value = 'new';
	await paginator.reload();
	expect(paginator[loading].value).toBe(false);
	const currentFetch = paginator[method]();
	expect(api).toHaveBeenNthCalledWith(4, 'notes/search-by-tag', expect.objectContaining({ tag: 'new' }));

	previousPage.reject(rateLimitError);
	await previousFetch;
	expect(paginator.fetchOlderFailed.value).toBe(false);
	expect(paginator[loading].value).toBe(true);
	expect(paginator[canFetch].value).toBe(true);
	expect(paginator.items.value).toEqual(page('04'));

	currentPage.resolve(page(direction === 'older' ? '03' : '05'));
	await currentFetch;
	expect(paginator[loading].value).toBe(false);
	expect(paginator.items.value.map(item => item.id)).toEqual(direction === 'older' ? ['04', '03'] : ['05', '04']);
});

test.each(['fetchOlder', 'fetchNewer'] as const)('ignores a successful %s response from a previous tab', async (method) => {
	const paginator = new Paginator('notes/search-by-tag', { params: { tag: 'test' } });
	const previousPage = Promise.withResolvers<MisskeyEntity[]>();
	api.mockResolvedValueOnce(page('02')).mockReturnValueOnce(previousPage.promise).mockResolvedValueOnce(page('04'));
	await paginator.init();
	const previousFetch = method === 'fetchNewer' ? paginator.fetchNewer({ toQueue: true }) : paginator.fetchOlder();
	await paginator.reload();

	previousPage.resolve(page('03'));
	await previousFetch;
	expect(paginator.items.value).toEqual(page('04'));
	expect(paginator.queuedAheadItemsCount.value).toBe(0);
});

test.each(['resolve', 'reject'] as const)('ignores a stale init when the previous request completes with %s', async (settle) => {
	const paginator = new Paginator('notes/search-by-tag', { params: { tag: 'test' } });
	const previousPage = Promise.withResolvers<MisskeyEntity[]>();
	const currentPage = Promise.withResolvers<MisskeyEntity[]>();
	api.mockReturnValueOnce(previousPage.promise).mockReturnValueOnce(currentPage.promise);
	const previousInit = paginator.init();
	const currentInit = paginator.reload();

	if (settle === 'resolve') {
		previousPage.resolve(page('02'));
	} else {
		previousPage.reject(rateLimitError);
	}
	await previousInit;
	expect(paginator.fetching.value).toBe(true);
	expect(paginator.error.value).toBe(false);
	expect(paginator.items.value).toEqual([]);

	currentPage.resolve(page('04'));
	await currentInit;
	expect(paginator.fetching.value).toBe(false);
	expect(paginator.items.value).toEqual(page('04'));
});

test('removeItem removes an item waiting in the queue', async () => {
	api.mockResolvedValueOnce(page('01'));
	const paginator = new Paginator('notes/timeline', {});
	await paginator.init();

	const [queued1] = page('02');
	const [queued2] = page('03');
	paginator.enqueue(queued1 as Parameters<typeof paginator.enqueue>[0]);
	paginator.enqueue(queued2 as Parameters<typeof paginator.enqueue>[0]);
	paginator.removeItem('02');
	expect(paginator.queuedAheadItemsCount.value).toBe(1);

	paginator.releaseQueue();
	expect(paginator.items.value.map(x => x.id)).toEqual(['03', '01']);
});
