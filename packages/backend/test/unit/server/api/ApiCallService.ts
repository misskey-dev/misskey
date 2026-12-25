/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */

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
import type { FastifyReply, FastifyRequest } from 'fastify';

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

function createReply() {
	const reply = {
		statusCode: 200,
		body: undefined as unknown,
		code: vi.fn((code: number) => {
			reply.statusCode = code;
			return reply;
		}),
		header: vi.fn(() => reply),
		send: vi.fn((body?: unknown) => {
			reply.body = body;
			return reply;
		}),
	};
	return reply;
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
		const reply = createReply();
		await service.handleRequest(endpoint, {
			method: 'POST',
			body: { i: 'aliceToken' },
			query: {},
			headers: {},
			ip: '127.0.0.1',
		} as unknown as FastifyRequest<{ Body: Record<string, unknown> | undefined, Querystring: Record<string, unknown> }>, reply as unknown as FastifyReply);
		return reply;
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
