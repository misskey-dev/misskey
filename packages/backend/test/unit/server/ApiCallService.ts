/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import * as fs from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Hono } from 'hono';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { ApiCallService } from '@/server/api/ApiCallService.js';
import Logger from '@/logger.js';
import { envOption } from '@/env.js';
import { logManager } from '@/logging/logging-runtime.js';
import { PrettyConsoleBackend } from '@/logging/PrettyConsoleBackend.js';
import type { LogBackend } from '@/logging/LogBackend.js';
import type { LogRecord } from '@/logging/types.js';
import { parseMultipartBody } from '@/server/api/parse-multipart-body.js';
import type { MiLocalUser } from '@/models/User.js';
import type { ApiEnv, ApiMultipartData } from '@/server/api/ApiServerTypes.js';
import type { IEndpoint } from '@/server/api/endpoints.js';

type TestEndpoint = IEndpoint & { exec: unknown };

const defaultQuiet = envOption.quiet;
const services: ApiCallService[] = [];

/** APIサービスの依存関係を最小限の仮実装へ差し替えます。 */
function createService() {
	const authenticateService = {
		authenticate: vi.fn().mockResolvedValue([null, null]),
	};
	const telemetryService = {
		startSpan: vi.fn((_name: string, callback: () => unknown) => callback()),
		captureMessage: vi.fn(),
	};
	const apiLoggerService = { logger: new Logger('api') };

	const service = new ApiCallService(
		{} as never,
		{} as never,
		{} as never,
		authenticateService as never,
		{} as never,
		{} as never,
		apiLoggerService as never,
		telemetryService as never,
	);
	services.push(service);
	return { service, telemetryService };
}

/** テスト対象のエンドポイントを、既定値付きで組み立てます。 */
function createEndpoint(exec: unknown, meta: Record<string, unknown> = {}): TestEndpoint {
	return { name: 'notes/show', meta, params: {}, exec } as unknown as TestEndpoint;
}

/**
 * ApiCallServiceをHonoのContext越しに呼び出す、最小のAPIサーバーを作成します。
 * requestとresponseはWeb標準のものがそのまま使われるため、偽のreply/requestは必要ありません。
 */
function createApp(service: ApiCallService, endpoint: TestEndpoint, multipartData?: ApiMultipartData): Hono<ApiEnv> {
	const app = new Hono<ApiEnv>();

	// ip / ips は本番ではServerServiceのmiddlewareが設定するため、テストでも同じように与えます。
	app.use(async (ctx, next) => {
		ctx.set('ip', '127.0.0.1');
		ctx.set('ips', ['127.0.0.1']);
		await next();
	});

	const path = `/api/${endpoint.name}`;
	app.get(path, ctx => service.handleRequest(endpoint as never, ctx));
	// ApiServerServiceと同じく、multipartかどうかで呼び分けます。
	app.post(path, async ctx => (ctx.req.header('content-type')?.startsWith('multipart/form-data')
		? service.handleMultipartRequest(endpoint as never, ctx, multipartData ?? null)
		: service.handleRequest(endpoint as never, ctx, await ctx.req.json())));

	return app;
}

/** JSONの本文を持つAPIリクエストを送ります。 */
async function postJson(app: Hono<ApiEnv>, endpoint: TestEndpoint, body: Record<string, unknown>): Promise<Response> {
	return app.request(`/api/${endpoint.name}`, {
		method: 'POST',
		headers: { 'content-type': 'application/json' },
		body: JSON.stringify(body),
	});
}

afterEach(() => {
	for (const service of services.splice(0)) {
		service.dispose();
	}
	envOption.quiet = defaultQuiet;
	logManager.setBackend(new PrettyConsoleBackend({ output: () => undefined }));
});

describe('ApiCallService', () => {
	describe('handleRequest', () => {
		test('returns the endpoint result as JSON', async () => {
			const { service } = createService();
			const endpoint = createEndpoint(vi.fn().mockResolvedValue({ id: 'abc', text: 'hello' }));

			const res = await postJson(createApp(service, endpoint), endpoint, { noteId: 'abc' });

			expect(res.status).toBe(200);
			expect(res.headers.get('content-type')).toContain('application/json');
			expect(await res.json()).toEqual({ id: 'abc', text: 'hello' });
		});

		test('returns 204 when the endpoint has no result', async () => {
			const { service } = createService();
			const endpoint = createEndpoint(vi.fn().mockResolvedValue(undefined));

			const res = await postJson(createApp(service, endpoint), endpoint, {});

			expect(res.status).toBe(204);
			expect(await res.text()).toBe('');
		});

		test('caches anonymous GET responses when the endpoint allows it', async () => {
			const { service } = createService();
			const endpoint = createEndpoint(vi.fn().mockResolvedValue({ ok: true }), { cacheSec: 60 });

			const res = await createApp(service, endpoint).request(`/api/${endpoint.name}`);

			expect(res.status).toBe(200);
			expect(res.headers.get('cache-control')).toBe('public, max-age=60');
		});

		test('redacts API credentials and serializes the endpoint error', async () => {
			const write = vi.fn<LogBackend['write']>();
			logManager.setBackend({ write });
			envOption.quiet = false;
			const { service, telemetryService } = createService();
			const endpoint = createEndpoint(vi.fn().mockRejectedValue(new TypeError('broken endpoint')));

			const res = await postJson(createApp(service, endpoint), endpoint, {
				i: 'native-token',
				password: 'password',
				options: { visible: true },
			});

			expect(res.status).toBe(500);
			expect(await res.json()).toMatchObject({
				error: {
					code: 'INTERNAL_ERROR',
					kind: 'server',
					info: { e: { code: 'TypeError', message: 'broken endpoint' } },
				},
			});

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
		});
	});

	describe('handleMultipartRequest', () => {
		test('writes the uploaded body to a temporary file', async () => {
			const { service } = createService();
			const exec = vi.fn(async (_data: unknown, _user: unknown, _token: unknown, file: { name: string; path: string }) => ({
				name: file.name,
				content: await fs.promises.readFile(file.path, 'utf8'),
			}));
			const endpoint = createEndpoint(exec);
			// parseMultipartBodyが書き出した一時ファイルの代わりに、テスト用のファイルを渡します。
			const dir = await fs.promises.mkdtemp(join(tmpdir(), 'misskey-test-'));
			const filePath = join(dir, 'upload');
			await fs.promises.writeFile(filePath, 'uploaded body');
			const cleanup = vi.fn();
			const app = createApp(service, endpoint, {
				filename: 'note.txt',
				path: filePath,
				cleanup,
				fields: { comment: 'hi' },
			});

			const res = await app.request(`/api/${endpoint.name}`, {
				method: 'POST',
				headers: { 'content-type': 'multipart/form-data; boundary=----test' },
				body: '------test--\r\n',
			});

			expect(res.status).toBe(200);
			expect(await res.json()).toEqual({ name: 'note.txt', content: 'uploaded body' });
			expect(exec.mock.calls[0][0]).toEqual({ comment: 'hi' });
			expect(cleanup).toHaveBeenCalledOnce();
			await fs.promises.rm(dir, { recursive: true, force: true });
		});

		test('returns 400 when multipart data is missing', async () => {
			const { service } = createService();
			const exec = vi.fn();
			const endpoint = createEndpoint(exec);

			const res = await createApp(service, endpoint).request(`/api/${endpoint.name}`, {
				method: 'POST',
				headers: { 'content-type': 'multipart/form-data; boundary=----test' },
				body: '------test--\r\n',
			});

			expect(res.status).toBe(400);
			expect(exec).not.toHaveBeenCalled();
		});
	});
});

describe('ApiCallService IP logging', () => {
	const values = vi.fn();
	let service: ApiCallService;
	let histories: Map<string, Set<string>>;

	function logIp(userId: string, ip: string) {
		service['logIp'](ip, { id: userId } as MiLocalUser);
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

	let service: ApiCallService;
	let call: ReturnType<typeof vi.fn>;
	let app: Hono<ApiEnv>;

	beforeEach(() => {
		service = createService().service;
		call = vi.fn(async () => ({ ok: true }));
		Object.defineProperty(service, 'call', { value: call });

		// ApiServerServiceと同じく、parseMultipartBodyで解釈してからApiCallServiceへ渡す
		app = new Hono<ApiEnv>();
		app.use(async (ctx, next) => {
			ctx.set('ip', '127.0.0.1');
			ctx.set('ips', ['127.0.0.1']);
			await next();
		});
		app.post('/upload', async (ctx) => {
			const multipartData = await parseMultipartBody(ctx, { fileSize: 1024, fields: 3, fieldSize: 8 });
			if (multipartData instanceof Response) return multipartData;
			return await service.handleMultipartRequest({ name: 'drive/files/create', meta: {}, params: {}, exec: vi.fn() } as never, ctx, multipartData);
		});
	});

	async function post(body: Buffer) {
		return await app.request('/upload', {
			method: 'POST',
			headers: { 'content-type': `multipart/form-data; boundary=${BOUNDARY}` },
			body: new Uint8Array(body),
		});
	}

	test('fields sent after the file are passed to the endpoint', async () => {
		const res = await post(createBody([{ name: 'i', value: 'token' }, file, { name: 'name', value: 'a.png' }, { name: 'comment', value: 'hello' }]));

		expect(res.status).toBe(200);
		expect(call).toHaveBeenCalledOnce();
		expect(call.mock.calls[0][3]).toEqual({ i: 'token', name: 'a.png', comment: 'hello' });
	});

	test.each([
		['before', createBody([{ name: 'comment', value: 'x'.repeat(9) }, file])],
		['after', createBody([file, { name: 'comment', value: 'x'.repeat(9) }])],
	])('too long field %s the file', async (_, body) => {
		const res = await post(body);

		expect(res.status).toBe(413);
		expect(call).not.toHaveBeenCalled();
	});

	test.each([
		['before', [...Array.from({ length: 4 }, (_, i) => ({ name: `f${i}`, value: 'x' })), file]],
		['after', [file, ...Array.from({ length: 4 }, (_, i) => ({ name: `f${i}`, value: 'x' }))]],
	])('too many fields %s the file', async (_, parts) => {
		const res = await post(createBody(parts));

		expect(res.status).toBe(413);
		expect(call).not.toHaveBeenCalled();
	});

	test('too many files', async () => {
		const res = await post(createBody([file, { ...file, name: 'file2' }]));

		expect(res.status).toBe(413);
		expect(call).not.toHaveBeenCalled();
	});

	test('too large file', async () => {
		const res = await post(createBody([{ ...file, value: 'x'.repeat(1025) }]));

		expect(res.status).toBe(413);
		expect(call).not.toHaveBeenCalled();
	});

	test.each([
		['no file', createBody([{ name: 'i', value: 'token' }])],
		['unterminated body', createBody([file, { name: 'name', value: 'a' }], false)],
	])('malformed request: %s', async (_, body) => {
		const res = await post(body);

		expect(res.status).toBe(400);
		expect(call).not.toHaveBeenCalled();
	});
});
