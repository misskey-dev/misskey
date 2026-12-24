/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */

process.env.NODE_ENV = 'test';

import { describe, expect, test, vi } from 'vitest';
import type { AuthenticationResponseJSON } from '@simplewebauthn/server';
import type * as Redis from 'ioredis';
import type { Config } from '@/config.js';
import type { MiMeta, MiUserSecurityKey, UserSecurityKeysRepository } from '@/models/_.js';
import { WebAuthnService } from '@/core/WebAuthnService.js';
import { IdentifiableError } from '@/misc/identifiable-error.js';

// 2023.9.0 より前の形式 (0x04 || x || y を base64url にしたもの) の公開鍵
const legacyPublicKey = Buffer.concat([
	Buffer.from([0x04]),
	Buffer.from('4932eaacc657565705e4287e7870ce3aad55545d99d35a98a472dc52880cfc8f', 'hex'),
	Buffer.from('5ca68303bf2c0433473e3d5cb8586bc2c8c43a4945a496fce8dbeda8b23ab0b1', 'hex'),
]).toString('base64url');

function createService(initialKeys: Partial<MiUserSecurityKey>[]) {
	const keys = initialKeys.map(k => ({ ...k }));
	const userSecurityKeysRepository = {
		findOneBy: vi.fn(async (where: { id?: string; userId?: string }) => {
			return keys.find(k => (where.id === undefined || k.id === where.id) && (where.userId === undefined || k.userId === where.userId)) ?? null;
		}),
		update: vi.fn(async () => ({ affected: 1 })),
	};
	const redisClient = {
		getdel: vi.fn(async () => 'challenge'),
	};
	const config = { url: 'https://example.com', hostname: 'example.com', host: 'example.com' } as Config;
	const meta = { name: null, iconUrl: null } as MiMeta;

	const service = new WebAuthnService(
		config,
		meta,
		redisClient as unknown as Redis.Redis,
		userSecurityKeysRepository as unknown as UserSecurityKeysRepository,
	);

	return { service, userSecurityKeysRepository };
}

const keys: Partial<MiUserSecurityKey>[] = [
	{ id: 'legacy-key', userId: 'user', publicKey: legacyPublicKey, counter: 0 },
	{ id: 'other-key', userId: 'user', publicKey: 'pQECAyYgASFYIA', counter: 7 },
];

describe('WebAuthnService', () => {
	describe('verifyAuthentication', () => {
		test.each([
			{ label: 'id がない', response: {} },
			{ label: 'id が空文字列', response: { id: '' } },
			{ label: 'id が文字列でない', response: { id: 1 } },
		])('$label 応答は鍵を参照せずに拒否する', async ({ response }) => {
			const { service, userSecurityKeysRepository } = createService(keys);

			await expect(service.verifyAuthentication('user', response as unknown as AuthenticationResponseJSON)).rejects.toThrow(IdentifiableError);
			expect(userSecurityKeysRepository.findOneBy).not.toHaveBeenCalled();
			expect(userSecurityKeysRepository.update).not.toHaveBeenCalled();
		});

		test('検証に失敗したときは鍵を更新しない', async () => {
			const { service, userSecurityKeysRepository } = createService(keys);
			const response = {
				id: 'legacy-key',
				rawId: 'legacy-key',
				type: 'public-key',
				clientExtensionResults: {},
				response: {
					clientDataJSON: '',
					authenticatorData: '',
					signature: '',
				},
			} as AuthenticationResponseJSON;

			await expect(service.verifyAuthentication('user', response)).rejects.toThrow(IdentifiableError);
			expect(userSecurityKeysRepository.findOneBy).toHaveBeenCalledWith({ id: 'legacy-key', userId: 'user' });
			expect(userSecurityKeysRepository.update).not.toHaveBeenCalled();
		});
	});

	describe('verifySignInWithPasskeyAuthentication', () => {
		test('id がない応答は鍵を参照せずに拒否する', async () => {
			const { service, userSecurityKeysRepository } = createService(keys);

			await expect(service.verifySignInWithPasskeyAuthentication('context', {} as AuthenticationResponseJSON)).rejects.toThrow(IdentifiableError);
			expect(userSecurityKeysRepository.findOneBy).not.toHaveBeenCalled();
			expect(userSecurityKeysRepository.update).not.toHaveBeenCalled();
		});
	});
});
