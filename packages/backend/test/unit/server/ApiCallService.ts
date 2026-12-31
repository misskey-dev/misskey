/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { PassThrough } from 'node:stream';
import Fastify from 'fastify';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import multipart from '@fastify/multipart';
import { ApiCallService } from '@/server/api/ApiCallService.js';
import { meta as reindexMeta, paramDef as reindexParams } from '@/server/api/endpoints/admin/search/reindex.js';
import { meta as resetMeta, paramDef as resetParams } from '@/server/api/endpoints/admin/search/reset.js';
import { AuthenticationError } from '@/server/api/AuthenticateService.js';
import * as temp from '@/misc/create-temp.js';
import Logger from '@/logger.js';
import { envOption } from '@/env.js';
import { logManager } from '@/logging/logging-runtime.js';
import { PrettyConsoleBackend } from '@/logging/PrettyConsoleBackend.js';
import type { LogBackend } from '@/logging/LogBackend.js';
import type { LogRecord } from '@/logging/types.js';
import type { MiLocalUser } from '@/models/User.js';

/** API失敗ログを確認するための最小Fastify応答を作成します。 */
function createReply() {
	return {
		code: vi.fn(),
		header: vi.fn(),
		send: vi.fn(),
	};
}

/** APIサービスの依存関係を最小限の仮実装へ差し替えます。 */
function createService(auth: [unknown, unknown] = [null, null], roles: unknown[] = []) {
	const authenticateService = {
		authenticate: vi.fn().mockResolvedValue(auth),
	};
	const telemetryService = {
		startSpan: vi.fn((_name: string, callback: () => unknown) => callback()),
		captureMessage: vi.fn(),
	};
	const limit = vi.fn().mockResolvedValue(null);
	const apiLoggerService = { logger: new Logger('api') };

	const service = new ApiCallService(
		{} as never,
		{} as never,
		{} as never,
		authenticateService as never,
		{ limit } as never,
		{ getUserPolicies: async () => ({ rateLimitFactor: 1 }), getUserRoles: vi.fn().mockResolvedValue(roles) } as never,
		apiLoggerService as never,
		telemetryService as never,
	);
	return { service, telemetryService, authenticate: authenticateService.authenticate, limit };
}

describe('ApiCallService structured error logging', () => {
	test('redacts API credentials and serializes the endpoint error', async () => {
		const write = vi.fn<LogBackend['write']>();
		logManager.setBackend({ write });
		const previousQuiet = envOption.quiet;
		envOption.quiet = false;
		const { service, telemetryService } = createService();
		try {
			const reply = createReply();
			const endpoint = {
				name: 'notes/show',
				meta: {},
				params: {},
				exec: vi.fn().mockRejectedValue(new TypeError('broken endpoint')),
			};
			const request = {
				method: 'POST',
				body: {
					i: 'native-token',
					password: 'password',
					options: { visible: true },
				},
				query: {},
				headers: {},
				ip: '127.0.0.1',
			};

			await service.handleRequest(endpoint as never, request as never, reply as never);

			const record = write.mock.calls[0][0] as LogRecord;
			expect(record).toMatchObject({
				eventName: 'api.endpoint.failed',
				attributes: {
					'api.endpoint': 'notes/show',
					'api.params': {
						i: '[REDACTED]',
						password: '[REDACTED]',
						options: { visible: true },
					},
				},
				error: { type: 'TypeError', message: 'broken endpoint' },
			});
			expect(record.attributes?.['error.id']).toEqual(expect.any(String));
			expect(telemetryService.captureMessage.mock.calls[0][1].extra).not.toHaveProperty('ps');
		} finally {
			service.dispose();
			envOption.quiet = previousQuiet;
			logManager.setBackend(new PrettyConsoleBackend({ output: () => undefined }));
		}
	});
});

describe.each([
	['admin/search/reindex', reindexMeta, reindexParams],
	['admin/search/reset', resetMeta, resetParams],
] as const)('%s authorization', (name, meta, params) => {
	const user = { id: 'test-user' };
	const request = { method: 'POST', headers: {}, body: {}, ip: '127.0.0.1' };

	test.each([
		{ auth: [null, null], roles: [], status: 400, code: 'ACCESS_DENIED' },
		{ auth: [user, null], roles: [], status: 403, code: 'ROLE_PERMISSION_DENIED' },
		{ auth: [user, null], roles: [{ isModerator: true, isAdministrator: false }], status: 403, code: 'ROLE_PERMISSION_DENIED' },
		{ auth: [user, { permission: [] }], roles: [{ isAdministrator: true }], status: 400, code: 'ACCESS_DENIED' },
	] as const)('管理者アカウントによる認証要件を満たさないリクエストを拒否する（%j）', async ({ auth, roles, status, code }) => {
		const { service } = createService([...auth], [...roles]);
		const reply = createReply();
		const exec = vi.fn();
		try {
			await service.handleRequest({ name, meta, params, exec } as never, request as never, reply as never);
			expect(exec).not.toHaveBeenCalled();
			expect(reply.code).toHaveBeenCalledWith(status);
			expect(reply.send).toHaveBeenCalledWith({ error: expect.objectContaining({ code }) });
		} finally {
			service.dispose();
		}
	});
});

describe('ApiCallService IP logging', () => {
	const values = vi.fn();
	let service: ApiCallService;
	let histories: Map<string, Set<string>>;

	function logIp(userId: string, ip: string) {
		service['logIp']({ ip } as FastifyRequest, { id: userId } as MiLocalUser);
	}

	function insertedIps() {
		return values.mock.calls.map(([value]) => `${value.userId}/${value.ip}`);
	}

	beforeEach(() => {
		values.mockReset();
		histories = new Map();
		const queryBuilder = {
			insert: () => queryBuilder,
			values: (value: unknown) => {
				values(value);
				return queryBuilder;
			},
			orIgnore: () => queryBuilder,
			execute: () => Promise.resolve(),
		};
		service = Object.assign(Object.create(ApiCallService.prototype) as ApiCallService, {
			meta: { enableIpLogging: true },
			userIpHistories: histories,
			userIpsRepository: { createQueryBuilder: () => queryBuilder },
		});
	});

	test('records each IP of a user only once while it is remembered', () => {
		logIp('alice', '192.0.2.1');
		logIp('alice', '192.0.2.1');
		logIp('alice', '192.0.2.2');

		expect(insertedIps()).toEqual(['alice/192.0.2.1', 'alice/192.0.2.2']);
	});

	test('does nothing when IP logging is disabled', () => {
		Object.assign(service, { meta: { enableIpLogging: false } });

		logIp('alice', '192.0.2.1');

		expect(values).not.toHaveBeenCalled();
		expect(histories.size).toBe(0);
	});

	test('remembers at most 32 IPs per user, forgetting the oldest first', () => {
		for (let i = 0; i < 33; i++) logIp('alice', `192.0.2.${i}`);

		expect(histories.get('alice')!.size).toBe(32);
		expect(histories.get('alice')!.has('192.0.2.0')).toBe(false);

		// 忘れたIPは再度INSERTされる (ユニーク制約とorIgnoreにより記録内容は変わらない)
		logIp('alice', '192.0.2.0');
		expect(insertedIps().filter(x => x === 'alice/192.0.2.0')).toHaveLength(2);
	});

	test('remembers at most 20000 users, forgetting the oldest first', () => {
		for (let i = 0; i < 20_001; i++) logIp(`user-${i}`, '192.0.2.1');

		expect(histories.size).toBe(20_000);
		expect(histories.has('user-0')).toBe(false);
		expect(histories.has('user-20000')).toBe(true);
	});
});

describe('ApiCallService multipart requests', () => {
	const BOUNDARY = 'boundary';

	type Part = { name: string; value: string; filename?: string };

	function createBody(parts: Part[], end = true): Buffer {
		const chunks = parts.map(({ name, value, filename }) => filename != null
			? `--${BOUNDARY}\r\nContent-Disposition: form-data; name="${name}"; filename="${filename}"\r\nContent-Type: application/octet-stream\r\n\r\n${value}\r\n`
			: `--${BOUNDARY}\r\nContent-Disposition: form-data; name="${name}"\r\n\r\n${value}\r\n`);
		if (end) chunks.push(`--${BOUNDARY}--\r\n`);
		return Buffer.from(chunks.join(''));
	}

	const file: Part = { name: 'file', value: 'x', filename: 'a.bin' };

	// ファイルの終わりを確定させるため、次のパートの値の手前までを先に送り、残りを遅らせる
	function splitAfterFile(before: Part[], after: Part[]): [Buffer, Buffer] {
		const body = createBody([...before, file, ...after]).toString();
		const index = body.indexOf('\r\n\r\n', body.indexOf(`name="${after[0].name}"`, body.indexOf('name="file"'))) + 4;
		return [Buffer.from(body.slice(0, index)), Buffer.from(body.slice(index))];
	}

	let service: ApiCallService;
	let authenticate: ReturnType<typeof vi.fn>;
	let limit: ReturnType<typeof vi.fn>;
	let exec: ReturnType<typeof vi.fn>;
	let app: FastifyInstance;

	beforeEach(async () => {
		({ service, authenticate, limit } = createService());
		authenticate.mockImplementation(async token => {
			if (token == null) return [null, null];
			if (token !== 'token') throw new AuthenticationError('invalid token');
			return [{ id: 'alice' }, null];
		});
		exec = vi.fn(async () => ({ ok: true }));
		vi.spyOn(temp, 'createTemp');

		app = Fastify();
		await app.register(multipart, {
			limits: { fileSize: 1024, files: 1, fields: 3, fieldSize: 8, parts: 4 },
		});
		app.post('/upload', async (request, reply) => {
			await service.handleMultipartRequest({
				name: 'drive/files/create',
				meta: { requireCredential: true, requireFile: true, kind: 'write:drive', limit: { max: 120, duration: 3600000 } },
				params: {},
				exec,
			} as never, request as never, reply);
			return reply;
		});
	});

	afterEach(async () => {
		await app.close();
		service.dispose();
	});

	async function post(body: Buffer, delayedBody?: Buffer, authorization?: string) {
		const payload = new PassThrough();
		payload.write(body);
		if (delayedBody == null) {
			payload.end();
		} else {
			setTimeout(() => payload.end(delayedBody), 50);
		}
		return await app.inject({
			method: 'POST',
			url: '/upload',
			headers: { 'content-type': `multipart/form-data; boundary=${BOUNDARY}`, ...(authorization ? { authorization } : {}) },
			payload,
		});
	}

	test.each([
		['missing', createBody([file]), undefined],
		['after the file', createBody([file, { name: 'i', value: 'token' }]), undefined],
		['after the file in a later chunk', ...splitAfterFile([], [{ name: 'i', value: 'token' }])],
	])('no credentials before the file: %s', async (_, body, delayedBody) => {
		const res = await post(body, delayedBody);

		expect(res.statusCode).toBe(401);
		expect(res.json().error.code).toBe('CREDENTIAL_REQUIRED');
		expect(res.headers['www-authenticate']).toBe('Bearer realm="Misskey"');
		expect(temp.createTemp).not.toHaveBeenCalled();
		expect(exec).not.toHaveBeenCalled();
	});

	test('invalid Bearer takes precedence over a valid form token', async () => {
		const res = await post(createBody([{ name: 'i', value: 'token' }, file]), undefined, 'Bearer invalid');

		expect(res.statusCode).toBe(401);
		expect(res.json().error.code).toBe('AUTHENTICATION_FAILED');
		expect(temp.createTemp).not.toHaveBeenCalled();
		expect(exec).not.toHaveBeenCalled();
	});

	test('invalid form token is rejected before creating a temporary file', async () => {
		const res = await post(createBody([{ name: 'i', value: 'invalid' }, file]));

		expect(res.statusCode).toBe(401);
		expect(temp.createTemp).not.toHaveBeenCalled();
		expect(exec).not.toHaveBeenCalled();
	});

	test('rate-limited uploads do not create a temporary file', async () => {
		limit.mockResolvedValue({ info: { resetMs: Date.now() + 60000 } });
		const res = await post(createBody([file]), undefined, 'Bearer token');

		expect(res.statusCode).toBe(429);
		expect(res.headers['retry-after']).toBeDefined();
		expect(temp.createTemp).not.toHaveBeenCalled();
		expect(exec).not.toHaveBeenCalled();
	});

	test('missing drive permission is rejected before creating a temporary file', async () => {
		authenticate.mockResolvedValue([{ id: 'alice' }, { permission: [] }]);
		const res = await post(createBody([file]), undefined, 'Bearer token');

		expect(res.statusCode).toBe(403);
		expect(temp.createTemp).not.toHaveBeenCalled();
		expect(exec).not.toHaveBeenCalled();
	});

	test('Bearer authentication takes precedence and the rate limit is applied once', async () => {
		const res = await post(createBody([file, { name: 'i', value: 'invalid' }]), undefined, 'Bearer token');

		expect(res.statusCode).toBe(200);
		expect(authenticate).toHaveBeenCalledExactlyOnceWith('token');
		expect(limit).toHaveBeenCalledOnce();
		expect(exec).toHaveBeenCalledOnce();
	});

	test('fields sent after the file are passed to the endpoint', async () => {
		const res = await post(...splitAfterFile([{ name: 'i', value: 'token' }], [{ name: 'name', value: 'a.png' }, { name: 'comment', value: 'hello' }]));

		expect(res.statusCode).toBe(200);
		expect(exec).toHaveBeenCalledOnce();
		expect(exec.mock.calls[0][0]).toEqual({ i: 'token', name: 'a.png', comment: 'hello' });
	});

	test.each([
		['before', createBody([{ name: 'comment', value: 'x'.repeat(9) }, file]), undefined],
		['after', ...splitAfterFile([], [{ name: 'comment', value: 'x'.repeat(9) }])],
	])('too long field %s the file', async (_, body, delayedBody) => {
		const res = await post(body, delayedBody, 'Bearer token');

		expect(res.statusCode).toBe(413);
		expect(exec).not.toHaveBeenCalled();
	});

	test.each([
		['before', [...Array.from({ length: 4 }, (_, i) => ({ name: `f${i}`, value: 'x' })), file]],
		['after', [file, ...Array.from({ length: 4 }, (_, i) => ({ name: `f${i}`, value: 'x' }))]],
	])('too many fields %s the file', async (_, parts) => {
		const res = await post(createBody(parts), undefined, 'Bearer token');

		expect(res.statusCode).toBe(413);
		expect(exec).not.toHaveBeenCalled();
	});

	test('oversized file', async () => {
		const res = await post(createBody([{ ...file, value: 'x'.repeat(1025) }]), undefined, 'Bearer token');

		expect(res.statusCode).toBe(413);
		expect(exec).not.toHaveBeenCalled();
	});

	test('a second form token after the file cannot change the authenticated user', async () => {
		const res = await post(...splitAfterFile([{ name: 'i', value: 'token' }], [{ name: 'i', value: 'other' }]));

		expect(res.statusCode).toBe(400);
		expect(authenticate).toHaveBeenCalledExactlyOnceWith('token');
		expect(exec).not.toHaveBeenCalled();
	});

	test('too many files', async () => {
		const res = await post(createBody([file, { ...file, name: 'file2' }]), undefined, 'Bearer token');

		expect(res.statusCode).toBe(413);
		expect(exec).not.toHaveBeenCalled();
	});

	test.each([
		['no file', createBody([{ name: 'i', value: 'token' }])],
		['unterminated body', createBody([file, { name: 'name', value: 'a' }], false)],
	])('malformed request: %s', async (_, body) => {
		const res = await post(body, undefined, 'Bearer token');

		expect(res.statusCode).toBe(400);
		expect(exec).not.toHaveBeenCalled();
	});
});
