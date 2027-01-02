/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import { cleanup, render } from '@testing-library/vue';
import { afterEach, expect, test, vi } from 'vitest';
import { ref } from 'vue';
import Navbar from '@/ui/_common_/navbar.vue';

vi.mock('@/ui/_common_/common.js', () => ({ openInstanceMenu: vi.fn() }));
vi.mock('@/os.js', () => ({}));
vi.mock('@/navbar.js', () => ({ navbarItemDef: {} }));
vi.mock('@/instance.js', () => ({ instance: {} }));
vi.mock('@/i.js', () => ({ $i: null }));
vi.mock('@/accounts.js', () => ({ getAccountMenu: vi.fn() }));
vi.mock('@/router.js', () => ({ useRouter: () => ({}) }));
vi.mock('@/store.js', () => ({ store: { r: { menuDisplay: ref('sideFull'), realtimeMode: ref(true) } } }));
vi.mock('@/preferences.js', () => ({ prefer: { r: { menu: ref([]), showNavbarSubButtons: ref(false) } } }));

afterEach(() => {
	cleanup();
	vi.restoreAllMocks();
});

test('closing the navigation drawer releases its resize listener', () => {
	const readWidth = vi.spyOn(window, 'innerWidth', 'get');
	for (let i = 0; i < 10; i++) {
		const view = render(Navbar, {
			props: { asDrawer: true },
			global: {
				directives: { tooltip: {} },
				stubs: { MkA: true, MkAvatar: true, MkAcct: true },
			},
		});
		readWidth.mockClear();
		window.dispatchEvent(new Event('resize'));
		expect(readWidth).toHaveBeenCalledTimes(1);
		view.unmount();
	}
	readWidth.mockClear();
	window.dispatchEvent(new Event('resize'));
	expect(readWidth).not.toHaveBeenCalled();
});
