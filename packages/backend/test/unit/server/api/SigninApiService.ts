/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import { Hono } from 'hono';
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
import type { ApiContext, ApiEnv } from '@/server/api/ApiServerTypes.js';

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

/** Honoのリクエスト越しにサインイン処理を呼び出し、返り値と、処理中に設定されたステータスを得る */
async function callSignin(signin: (ctx: ApiContext) => Promise<unknown>) {
	const app = new Hono<ApiEnv>();
	// ip / ips は本番ではServerServiceのmiddlewareが設定するため、テストでも同じように与える
	app.use(async (ctx, next) => {
		ctx.set('ip', '127.0.0.1');
		ctx.set('ips', ['127.0.0.1']);
		await next();
	});
	let res: unknown;
	app.post('/', async (ctx) => {
		res = await signin(ctx);
		// ctx.statusで設定されたステータスはそのまま応答に使われる
		return ctx.json(res ?? null);
	});

	const response = await app.request('/', { method: 'POST' });
	return { reply: { statusCode: response.status }, res };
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
		return await callSignin(ctx => service.signin(ctx, { username: 'alice' }));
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
		return await callSignin(ctx => service.signin(ctx, {
			credential: {} as never,
			context: '00000000-0000-4000-8000-000000000000',
		}));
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
