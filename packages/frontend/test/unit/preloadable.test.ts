/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import { afterEach, describe, expect, test, vi } from 'vitest';
import { preloadable } from '@/utility/preloadable.js';

describe('preloadable', () => {
	afterEach(() => {
		vi.restoreAllMocks();
	});

	test('load するまで読み込まず、読み込み後は loaded から同期的に取得できる', async () => {
		const value = {};
		const loader = vi.fn(async () => value);
		const target = preloadable(loader);

		expect(loader).not.toHaveBeenCalled();
		expect(target.loaded.value).toBeNull();

		await expect(target.load()).resolves.toBe(value);
		expect(target.loaded.value).toBe(value);
	});

	test('複数回呼んでも読み込みは一度だけ', async () => {
		const loader = vi.fn(async () => ({}));
		const target = preloadable(loader);

		await Promise.all([target.load(), target.preload(), target.load()]);
		await target.load();

		expect(loader).toHaveBeenCalledTimes(1);
	});

	test('失敗した場合は次の呼び出しで再試行する', async () => {
		const value = {};
		const loader = vi.fn<() => Promise<object>>()
			.mockRejectedValueOnce(new Error('failed'))
			.mockResolvedValueOnce(value);
		const target = preloadable(loader);

		expect(target.failed.value).toBe(false);
		await expect(target.load()).rejects.toThrow('failed');
		expect(target.loaded.value).toBeNull();
		expect(target.failed.value).toBe(true);

		const retrying = target.load();
		expect(target.failed.value).toBe(true);
		await expect(retrying).resolves.toBe(value);
		expect(target.failed.value).toBe(false);
	});

	test('preload は失敗しても reject しない', async () => {
		const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {});
		const target = preloadable(async () => {
			throw new Error('failed');
		});

		await expect(target.preload()).resolves.toBeUndefined();
		expect(consoleError).toHaveBeenCalledOnce();
	});
});
