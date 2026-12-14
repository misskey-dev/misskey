/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { ApDbResolverService } from '@/core/activitypub/ApDbResolverService.js';

describe('ApDbResolverService public key cache', () => {
	const uri = 'https://remote.example/users/actor';
	const user = { id: 'user-1', isDeleted: false };
	const key = { userId: user.id, keyId: `${uri}#main-key`, keyPem: 'public key' };

	let service: ApDbResolverService;
	const findOneBy = vi.fn();

	beforeEach(() => {
		findOneBy.mockReset();
		service = new ApDbResolverService(
			{} as never,
			{} as never,
			{} as never,
			{ findOneBy } as never,
			{ findUserById: vi.fn().mockResolvedValue(user) } as never,
			{ resolvePerson: vi.fn().mockResolvedValue(user) } as never,
			{} as never,
		);
	});

	afterEach(() => {
		service.dispose();
	});

	test('key ID lookups skip null misses and cache a key once it exists', async () => {
		findOneBy.mockResolvedValueOnce(null).mockResolvedValueOnce(key);

		expect(await service.getAuthUserFromKeyId(key.keyId)).toBeNull();
		expect([...service['publicKeyCache'].entries]).toEqual([]);
		expect(await service.getAuthUserFromKeyId(key.keyId)).toEqual({ user, key });
		expect(await service.getAuthUserFromKeyId(key.keyId)).toEqual({ user, key });
		expect(findOneBy.mock.calls).toEqual([[{ keyId: key.keyId }], [{ keyId: key.keyId }]]);
	});

	test('actor lookups return a null key on miss and cache a key once it exists', async () => {
		findOneBy.mockResolvedValueOnce(null).mockResolvedValueOnce(key);

		expect(await service.getAuthUserFromApId(uri)).toEqual({ user, key: null });
		expect([...service['publicKeyByUserIdCache'].entries]).toEqual([]);
		expect(await service.getAuthUserFromApId(uri)).toEqual({ user, key });
		expect(await service.getAuthUserFromApId(uri)).toEqual({ user, key });
		expect(findOneBy.mock.calls).toEqual([[{ userId: user.id }], [{ userId: user.id }]]);
	});
});
