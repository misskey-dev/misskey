/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import { describe, expect, test, vi } from 'vitest';
import { SigninApiService } from '@/server/api/SigninApiService.js';
import { SigninWithPasskeyApiService } from '@/server/api/SigninWithPasskeyApiService.js';
import type { Config } from '@/config.js';
import type { IdService } from '@/core/IdService.js';
import type { LoggerService } from '@/core/LoggerService.js';
import type { CaptchaService } from '@/core/CaptchaService.js';
import type { UserAuthService } from '@/core/UserAuthService.js';
import type { WebAuthnService } from '@/core/WebAuthnService.js';
import type { RateLimiterService } from '@/server/api/RateLimiterService.js';
import type { SigninService } from '@/server/api/SigninService.js';
import type { MiMeta, SigninsRepository, UserProfilesRepository, UserSecurityKeysRepository, UsersRepository } from '@/models/_.js';
import type { MiLocalUser } from '@/models/User.js';
import type { FastifyReply, FastifyRequest } from 'fastify';

function createUser(overrides: Partial<MiLocalUser> = {}): MiLocalUser {
	return {
		id: 'alice',
		username: 'alice',
		usernameLower: 'alice',
		host: null,
		isSuspended: false,
		isDeleted: false,
		...overrides,
	} as MiLocalUser;
}

function createReply() {
	const reply = {
		statusCode: 200,
		code: vi.fn((code: number) => {
			reply.statusCode = code;
			return reply;
		}),
		header: vi.fn(() => reply),
	};
	return reply;
}

const config = { url: 'https://example.com', enableIpRateLimit: false } as Config;
const loggerService = {
	getLogger: () => ({ debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() }),
} as unknown as LoggerService;

describe('SigninApiService', () => {
	function createService(user: MiLocalUser | null) {
		const usersRepository = { findOneBy: vi.fn(async () => user) };
		const userProfilesRepository = { findOneByOrFail: vi.fn(async () => ({ userId: user?.id, twoFactorEnabled: false })) };
		const userSecurityKeysRepository = { countBy: vi.fn(async () => 0) };

		return new SigninApiService(
			config,
			{} as MiMeta,
			usersRepository as unknown as UsersRepository,
			userProfilesRepository as unknown as UserProfilesRepository,
			userSecurityKeysRepository as unknown as UserSecurityKeysRepository,
			{} as SigninsRepository,
			loggerService,
			{} as IdService,
			{} as RateLimiterService,
			{} as SigninService,
			{} as UserAuthService,
			{} as WebAuthnService,
			{} as CaptchaService,
		);
	}

	async function signin(service: SigninApiService) {
		const reply = createReply();
		const res = await service.signin({
			body: { username: 'alice' },
			headers: {},
			ip: '127.0.0.1',
		} as unknown as Parameters<SigninApiService['signin']>[0], reply as unknown as FastifyReply);
		return { reply, res };
	}

	test('proceeds to the next step for a user who is not deleted', async () => {
		const { reply, res } = await signin(createService(createUser()));

		expect(reply.statusCode).toBe(200);
		expect(res).toEqual({ finished: false, next: 'captcha' });
	});

	test('treats a deleted user as nonexistent', async () => {
		const { reply, res } = await signin(createService(createUser({ isDeleted: true })));

		expect(reply.statusCode).toBe(404);
		expect(res).toEqual({ error: { id: '6cc579cc-885d-43d8-95c2-b8c7fc963280' } });
	});
});

describe('SigninWithPasskeyApiService', () => {
	function createService(user: MiLocalUser | null) {
		const usersRepository = { findOneBy: vi.fn(async () => user) };
		const userProfilesRepository = { findOneByOrFail: vi.fn(async () => ({ userId: user?.id, usePasswordLessLogin: false })) };
		const signinsRepository = { insert: vi.fn(async () => {}) };
		const idService = { gen: vi.fn(() => 'signinId') };
		const webAuthnService = { verifySignInWithPasskeyAuthentication: vi.fn(async () => user?.id ?? null) };

		return new SigninWithPasskeyApiService(
			config,
			usersRepository as unknown as UsersRepository,
			userProfilesRepository as unknown as UserProfilesRepository,
			signinsRepository as unknown as SigninsRepository,
			idService as unknown as IdService,
			{} as RateLimiterService,
			{} as SigninService,
			webAuthnService as unknown as WebAuthnService,
			loggerService,
		);
	}

	async function signin(service: SigninWithPasskeyApiService) {
		const reply = createReply();
		const res = await service.signin({
			body: {
				credential: {},
				context: '00000000-0000-4000-8000-000000000000',
			},
			headers: {},
			ip: '127.0.0.1',
		} as unknown as FastifyRequest<{ Body: { credential?: never; context?: string; } }>, reply as unknown as FastifyReply);
		return { reply, res };
	}

	test('proceeds past the user check for a user who is not deleted', async () => {
		const { reply, res } = await signin(createService(createUser()));

		// パスワードレスログインが無効なため、ユーザーの確認を通過した先で拒否される
		expect(reply.statusCode).toBe(403);
		expect(res).toEqual({ error: { id: '2d84773e-f7b7-4d0b-8f72-bb69b584c912' } });
	});

	test('treats a deleted user as nonexistent', async () => {
		const { reply, res } = await signin(createService(createUser({ isDeleted: true })));

		expect(reply.statusCode).toBe(403);
		expect(res).toEqual({ error: { id: '652f899f-66d4-490e-993e-6606c8ec04c3' } });
	});
});
