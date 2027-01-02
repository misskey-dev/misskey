/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import { afterEach, describe, expect, test, vi } from 'vitest';
import { cleanup, fireEvent, render } from '@testing-library/vue';
import MkAd from '@/components/global/MkAd.vue';

vi.mock('@/components/MkButton.vue', () => ({ default: { template: '<button />' } }));
vi.mock('@/i.js', () => ({ $i: null }));
vi.mock('@/instance.js', () => ({ instance: { ads: [] } }));
vi.mock('@/os.js', () => ({}));
vi.mock('@/store.js', () => ({ store: { s: { mutedAds: [] } } }));

afterEach(cleanup);

describe('MkAd', () => {
	const ad = {
		id: 'ad',
		url: 'https://example.com/',
		imageUrl: 'https://example.com/banner.png',
		imageWidth: null,
		imageHeight: null,
		place: 'horizontal',
		ratio: 1,
		dayOfWeek: 0,
	};

	test.each([
		['horizontal', 600, 80],
		['horizontal-big', 600, 250],
		['square', 300, 300],
	] as const)('実寸のない%s広告でも読み込み前から領域を確保する', async (place, width, height) => {
		const { getByRole } = render(MkAd, { props: { specify: { ...ad, place } } });
		const link = getByRole('link');
		expect(link.style.width).toBe(`${width}px`);
		expect(link.style.aspectRatio).toBe(`${width} / ${height}`);
		await fireEvent.load(getByRole('img'));
		expect(link.style.aspectRatio).toBe(`${width} / ${height}`);
	});

	test('実寸の縦横比を維持して表示形式の高さに収める', () => {
		const specify = { ...ad, imageWidth: 800, imageHeight: 200 };
		const { getByRole } = render(MkAd, { props: { specify } });
		const img = getByRole('img');
		expect(img.getAttribute('width')).toBe('800');
		expect(img.getAttribute('height')).toBe('200');
		const link = getByRole('link');
		expect(link.style.width).toBe('320px');
		expect(link.style.aspectRatio).toBe('800 / 200');
	});

	test('同じIDの広告が再取得されたら新しい画像と実寸を使う', async () => {
		const { getByRole, rerender } = render(MkAd, { props: { specify: ad } });
		const specify = { ...ad, imageUrl: 'https://example.com/new.png', imageWidth: 240, imageHeight: 60 };
		await rerender({ specify });
		expect(getByRole('img').getAttribute('src')).toBe(specify.imageUrl);
		expect(getByRole('link').style.width).toBe('240px');
		expect(getByRole('link').style.aspectRatio).toBe('240 / 60');
	});

	test('表示対象の広告がなければ空白を作らない', () => {
		const { container } = render(MkAd);
		expect(container.childElementCount).toBe(0);
	});
});
