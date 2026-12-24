/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { AuthenticateService } from '@/server/api/AuthenticateService.js';
import type { CacheService } from '@/core/CacheService.js';
import type { AccessTokensRepository, AppsRepository, MiAccessToken, UsersRepository } from '@/models/_.js';
import type { MiLocalUser } from '@/models/User.js';

function createUser(token: string, overrides: Partial<MiLocalUser> = {}): MiLocalUser {
	return {
		id: 'alice',
		host: null,
		token,
		isSuspended: false,
		isDeleted: false,
		...overrides,
	} as MiLocalUser;
}

describe('AuthenticateService', () => {
	/** トークンをキーとするキャッシュ (通常の API リクエストの認証と同じもの) */
	let userByNativeToken: Map<string, MiLocalUser>;
	/** ユーザー ID をキーとするキャッシュ */
	let userById: Map<string, MiLocalUser>;
	/** 存在するアクセストークンの ID */
	let accessTokenIds: Set<string>;
	let service: AuthenticateService;

	beforeEach(() => {
		userByNativeToken = new Map();
		userById = new Map();
		accessTokenIds = new Set();

		const cacheService = {
			localUserByNativeTokenCache: {
				fetch: vi.fn(async (token: string) => userByNativeToken.get(token) ?? null),
			},
			localUserByIdCache: {
				fetch: vi.fn(async (id: string) => userById.get(id) ?? null),
			},
		};
		const accessTokensRepository = {
			existsBy: vi.fn(async (where: { id: string }) => accessTokenIds.has(where.id)),
		};

		service = new AuthenticateService(
			{} as UsersRepository,
			accessTokensRepository as unknown as AccessTokensRepository,
			{} as AppsRepository,
			cacheService as unknown as CacheService,
		);
	});

	afterEach(() => {
		service.dispose();
	});

	describe('isCredentialValid', () => {
		test('accepts a native token which still belongs to the user', async () => {
			const user = createUser('aliceToken000000');
			userByNativeToken.set('aliceToken000000', user);

			expect(await service.isCredentialValid('aliceToken000000', user.id, null)).toBe(true);
		});

		test('rejects a native token which has been regenerated', async () => {
			const user = createUser('aliceToken000000');

			expect(await service.isCredentialValid('aliceToken000000', user.id, null)).toBe(false);
		});

		test('rejects a native token of a suspended or deleted user', async () => {
			const user = createUser('aliceToken000000');

			userByNativeToken.set('aliceToken000000', { ...user, isSuspended: true });
			expect(await service.isCredentialValid('aliceToken000000', user.id, null)).toBe(false);

			userByNativeToken.set('aliceToken000000', { ...user, isDeleted: true });
			expect(await service.isCredentialValid('aliceToken000000', user.id, null)).toBe(false);
		});

		test('checks whether the access token still exists', async () => {
			const user = createUser('aliceToken000000');
			userById.set('alice', user);
			const accessToken = { id: 'aliceApp' } as MiAccessToken;

			accessTokenIds.add('aliceApp');
			expect(await service.isCredentialValid('aliceAppToken', user.id, accessToken)).toBe(true);

			accessTokenIds.delete('aliceApp');
			expect(await service.isCredentialValid('aliceAppToken', user.id, accessToken)).toBe(false);
		});

		test('rejects an access token of a suspended or deleted user', async () => {
			const user = createUser('aliceToken000000');
			accessTokenIds.add('aliceApp');
			const accessToken = { id: 'aliceApp' } as MiAccessToken;

			userById.set('alice', { ...user, isSuspended: true });
			expect(await service.isCredentialValid('aliceAppToken', user.id, accessToken)).toBe(false);

			userById.set('alice', { ...user, isDeleted: true });
			expect(await service.isCredentialValid('aliceAppToken', user.id, accessToken)).toBe(false);
		});
	});
});
