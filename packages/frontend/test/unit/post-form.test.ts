/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import { afterEach, describe, expect, test, vi } from 'vitest';
import { cleanup, render } from '@testing-library/vue';
import { components } from '@/components/index.js';
import { directives } from '@/directives/index.js';
import MkPostForm from '@/components/MkPostForm.vue';
import { miLocalStorage } from '@/local-storage.js';

vi.mock('@/i.js', async importOriginal => ({
	...await importOriginal<typeof import('@/i.js')>(),
	ensureSignin: () => ({ id: 'me' }),
}));

describe('MkPostForm', () => {
	afterEach(() => {
		cleanup();
		miLocalStorage.removeItem('drafts');
		vi.restoreAllMocks();
	});

	test.each([100, 101])('ローカル下書きの宛先%d件を100件ずつ取得して復元する', async count => {
		const visibleUserIds = Array.from({ length: count }, (_, i) => `user${i}`);
		miLocalStorage.setItemAsJson('drafts', {
			'note:me': { data: { text: 'draft', visibility: 'specified', visibleUserIds } },
		});

		const requests: string[][] = [];
		vi.spyOn(window, 'fetch').mockImplementation(async (input, init) => {
			const { pathname } = new URL(input instanceof Request ? input.url : input, window.location.href);
			if (pathname !== '/api/users/show') throw new Error(`Unexpected request: ${pathname}`);
			const { userIds } = JSON.parse(init!.body as string) as { userIds: string[] };
			requests.push(userIds);
			return Response.json(userIds.map(id => ({ id, username: id, host: null })));
		});

		const form = render(MkPostForm, { props: { initialVisibility: 'public' }, global: { directives, components } });
		const recipients = await form.findAllByText(/^@user\d+$/);
		expect(recipients.map(el => el.textContent)).toEqual(visibleUserIds.map(id => `@${id}`));
		expect(requests.map(ids => ids.length)).toEqual(count === 100 ? [100] : [100, 1]);
	});
});
