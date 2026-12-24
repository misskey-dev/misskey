/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import { Hono } from 'hono';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { ApiCallService } from '@/server/api/ApiCallService.js';
import type { Config } from '@/config.js';
import type { ApiLoggerService } from '@/server/api/ApiLoggerService.js';
import type { AuthenticateService } from '@/server/api/AuthenticateService.js';
import type { RateLimiterService } from '@/server/api/RateLimiterService.js';
import type { RoleService } from '@/core/RoleService.js';
import type { TelemetryService } from '@/core/telemetry/TelemetryService.js';
import type { IEndpoint } from '@/server/api/endpoints.js';
import type { MiMeta, UserIpsRepository } from '@/models/_.js';
import type { MiLocalUser } from '@/models/User.js';
import type { ApiEnv } from '@/server/api/ApiServerTypes.js';

function createUser(overrides: Partial<MiLocalUser> = {}): MiLocalUser {
	return {
		id: 'alice',
		host: null,
		token: 'aliceToken',
		isSuspended: false,
		isDeleted: false,
		...overrides,
	} as MiLocalUser;
}

function createEndpoint(meta: { requireCredential: boolean; }) {
	return {
		name: 'test',
		meta,
		params: { type: 'object', properties: {}, required: [] },
		exec: vi.fn(async () => ({ ok: true })),
	} as unknown as IEndpoint & { exec: ReturnType<typeof vi.fn> };
}

describe('ApiCallService', () => {
	let currentUser: MiLocalUser | null;
	let service: ApiCallService;

	beforeEach(() => {
		currentUser = null;

		const authenticateService = {
			authenticate: vi.fn(async () => [currentUser, null]),
		};
		const apiLoggerService = {
			logger: {
				error: vi.fn(),
				warn: vi.fn(),
				info: vi.fn(),
				write: vi.fn(),
			},
		};
		const telemetryService = {
			startSpan: (_name: string, fn: () => unknown) => fn(),
		};

		service = new ApiCallService(
			{ enableIpLogging: false } as MiMeta,
			{} as Config,
			{} as UserIpsRepository,
			authenticateService as unknown as AuthenticateService,
			{} as RateLimiterService,
			{} as RoleService,
			apiLoggerService as unknown as ApiLoggerService,
			telemetryService as unknown as TelemetryService,
		);
	});

	afterEach(() => {
		service.dispose();
	});

	async function request(endpoint: ReturnType<typeof createEndpoint>) {
		const app = new Hono<ApiEnv>();
		// ip / ips は本番ではServerServiceのmiddlewareが設定するため、テストでも同じように与える
		app.use(async (ctx, next) => {
			ctx.set('ip', '127.0.0.1');
			ctx.set('ips', ['127.0.0.1']);
			await next();
		});
		app.post('/', ctx => service.handleRequest(endpoint, ctx, { i: 'aliceToken' }));

		const res = await app.request('/', { method: 'POST' });
		return {
			statusCode: res.status,
			body: res.status === 204 ? undefined : await res.json(),
		};
	}

	test('accepts a request from a user who is not deleted', async () => {
		currentUser = createUser();
		const endpoint = createEndpoint({ requireCredential: true });

		const reply = await request(endpoint);

		expect(endpoint.exec).toHaveBeenCalledOnce();
		expect(reply.body).toEqual({ ok: true });
	});

	test('rejects a request from a deleted user to an endpoint that requires credential', async () => {
		currentUser = createUser({ isDeleted: true });
		const endpoint = createEndpoint({ requireCredential: true });

		const reply = await request(endpoint);

		expect(endpoint.exec).not.toHaveBeenCalled();
		expect(reply.statusCode).toBe(403);
		expect(reply.body).toMatchObject({ error: { code: 'USER_IS_DELETED', id: 'e5b3b9f0-2b8f-4b9f-9c1f-8c5c1b2e1b1a' } });
	});

	test('rejects a request from a deleted user to an endpoint that does not require credential', async () => {
		currentUser = createUser({ isDeleted: true });
		const endpoint = createEndpoint({ requireCredential: false });

		const reply = await request(endpoint);

		expect(endpoint.exec).not.toHaveBeenCalled();
		expect(reply.statusCode).toBe(403);
		expect(reply.body).toMatchObject({ error: { code: 'USER_IS_DELETED' } });
	});
});
