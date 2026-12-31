/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import { afterEach, describe, expect, test, vi } from 'vitest';
import { cleanup, render, waitFor } from '@testing-library/vue';
import { nextTick } from 'vue';
import type * as Misskey from 'misskey-js';
import { preferState } from '../setup.unit.js';
import MkAvatar from '@/components/global/MkAvatar.vue';

const user = {
	username: 'alice',
	host: null,
	avatarUrl: '/avatar.png',
	avatarBlurhash: 'LEHV6nWB2yk8pyo0adR*.7kCMdnj',
} as Misskey.entities.User;

function renderAvatar(placeholders = true) {
	preferState.enableHighQualityImagePlaceholders = placeholders;
	return render(MkAvatar, {
		props: { user },
		global: { directives: { userPreview: {} } },
	});
}

afterEach(() => {
	cleanup();
	vi.restoreAllMocks();
	delete preferState.enableHighQualityImagePlaceholders;
});

describe('MkAvatar', () => {
	test('shows the average color without a canvas until the avatar is decoded', async () => {
		const decoded = Promise.withResolvers<void>();
		vi.spyOn(HTMLImageElement.prototype, 'decode').mockReturnValue(decoded.promise);
		const { container } = renderAvatar();
		const image = container.querySelector('img')!;
		const placeholder = container.querySelector<HTMLElement>('span > span')!;
		expect(container.querySelector('canvas')).toBeNull();
		expect(placeholder.style.backgroundColor).toBe('#979695');
		expect(image.style.display).toBe('none');

		decoded.resolve();
		await waitFor(() => expect(placeholder.isConnected).toBe(false));
		expect(image.style.display).toBe('');
	});

	test('keeps the fallback color if a replacement avatar has no hash and fails to decode', async () => {
		vi.spyOn(HTMLImageElement.prototype, 'decode').mockResolvedValueOnce().mockRejectedValueOnce(new DOMException('Invalid image', 'EncodingError'));
		const { container, rerender } = renderAvatar();
		await waitFor(() => expect(container.querySelector('img')!.style.display).toBe(''));

		await rerender({ user: { ...user, avatarUrl: '/missing.png', avatarBlurhash: null } });
		await nextTick();
		expect(container.querySelector<HTMLElement>('span > span')!.style.backgroundColor).toBe('#888');
		expect(container.querySelector('img')!.style.display).toBe('none');
	});

	test('ignores a previous avatar finishing decoding after the URL changed', async () => {
		const previous = Promise.withResolvers<void>();
		const current = Promise.withResolvers<void>();
		const decode = vi.spyOn(HTMLImageElement.prototype, 'decode').mockReturnValueOnce(previous.promise).mockReturnValueOnce(current.promise);
		const { container, rerender } = renderAvatar();
		await waitFor(() => expect(decode).toHaveBeenCalledTimes(1));
		await rerender({ user: { ...user, avatarUrl: '/new.png' } });
		expect(decode).toHaveBeenCalledTimes(2);
		const image = container.querySelector('img')!;
		previous.resolve();
		await previous.promise;
		await nextTick();
		expect(image.style.display).toBe('none');

		current.resolve();
		await current.promise;
		await nextTick();
		expect(image.style.display).toBe('');
	});

	test('shows the image directly when placeholders are disabled', () => {
		const decode = vi.spyOn(HTMLImageElement.prototype, 'decode');
		const { container } = renderAvatar(false);
		expect(container.querySelector('img')!.style.display).toBe('');
		expect(container.querySelector('span > span')).toBeNull();
		expect(decode).not.toHaveBeenCalled();
	});
});
