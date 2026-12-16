/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import * as fs from 'node:fs';
import { Hono } from 'hono';
import { beforeAll, describe, expect, test, vi } from 'vitest';
import { LogManager } from '@/logging/LogManager.js';
import type { ApiCallService } from '@/server/api/ApiCallService.js';
import { ApiServerService } from '@/server/api/ApiServerService.js';
import type { ApiEnv } from '@/server/api/ApiServerTypes.js';
import { registerHttpAccessLog } from '@/server/http-access-log.js';

vi.mock('@/server/api/endpoints.js', () => ({
	default: [
		{ name: 'emoji', meta: { allowGet: true }, params: {} },
		{ name: 'notes/create', meta: {}, params: {} },
		{ name: 'drive/files/create', meta: { requireFile: true }, params: {} },
	],
}));

describe('ApiServerService routing', () => {
	const app = new Hono<ApiEnv>();
	const writeAccess = vi.fn();
	const findOneBy = vi.fn().mockResolvedValue(null);
	let api: Hono<ApiEnv>;

	beforeAll(() => {
		const manager = new LogManager({ write: vi.fn(), writeAccess }, { isQuiet: () => false });
		manager.configure({ access: { statusClasses: ['2xx', '4xx'] } });
		registerHttpAccessLog(app, manager);

		const apiCallService: Pick<ApiCallService, 'handleRequest' | 'handleMultipartRequest'> = {
			async handleRequest(endpoint, ctx, body) {
				return ctx.json({ handler: endpoint.exec(), input: ctx.req.method === 'GET' ? ctx.req.query() : body });
			},
			async handleMultipartRequest(endpoint, ctx, multipartData) {
				const size = multipartData == null ? undefined : (await fs.promises.stat(multipartData.path)).size;
				multipartData?.cleanup();
				return ctx.json({ handler: endpoint.exec(), size });
			},
		};
		const service = new ApiServerService(
			{ get: (key: string) => ({ exec: () => key }) } as never,
			{ maxFileSize: 2 * 1024 * 1024 } as never,
			{} as never,
			{ findOneBy } as never,
			{} as never,
			apiCallService as ApiCallService,
			{} as never,
			{} as never,
			{} as never,
		);
		api = service.createServer();
		app.route('/api', api);
	});

	test('shares one route per method across endpoints', () => {
		for (const method of ['GET', 'POST'] as const) {
			expect(api.routes.some(route => route.method === method && route.path === '/*')).toBe(true);
			for (const path of ['/emoji', '/notes/create', '/drive/files/create']) {
				expect(api.routes.some(route => route.path === path)).toBe(false);
			}
		}
	});

	test('dispatches nested POST endpoints and logs the registered path without the query', async () => {
		const payload = { text: 'hello' };
		const response = await app.request('/api/notes/create?x=%2F', {
			method: 'POST',
			headers: { 'content-type': 'application/json' },
			body: JSON.stringify(payload),
		});
		expect(await response.json()).toEqual({ handler: 'ep:notes/create', input: payload });
		expect(writeAccess).toHaveBeenLastCalledWith(expect.objectContaining({ route: '/api/notes/create' }));
	});

	test('honors allowGet and keeps HEAD responses empty', async () => {
		const get = await app.request('/api/emoji?name=test');
		expect(await get.json()).toEqual({ handler: 'ep:emoji', input: { name: 'test' } });
		const head = await app.request('/api/emoji', { method: 'HEAD' });
		expect(head.status).toBe(200);
		expect(await head.text()).toBe('');
		for (const url of ['/api/notes/create', '/api/drive/files/create']) {
			expect((await app.request(url)).status).toBe(405);
		}
	});

	test('keeps the JSON limit separate from the multipart file limit', async () => {
		const data = 'x'.repeat(1024 * 1024 + 1);
		const json = await app.request('/api/notes/create', {
			method: 'POST',
			headers: { 'content-type': 'application/json' },
			body: JSON.stringify({ text: data }),
		});
		expect(json.status).toBe(413);
		const upload = await app.request('/api/drive/files/create', {
			method: 'POST',
			headers: { 'content-type': 'multipart/form-data; boundary=test' },
			body: '--test\r\nContent-Disposition: form-data; name="file"; filename="test.txt"\r\n\r\n' + data + '\r\n--test--\r\n',
		});
		expect(await upload.json()).toEqual({ handler: 'ep:drive/files/create', size: data.length });
	});

	test('gives priority to static and parameterized routes', async () => {
		const clear = await app.request('/api/clear-browser-cache', { method: 'POST' });
		expect(clear.status).toBe(204);
		const check = await app.request('/api/miauth/test-session/check', { method: 'POST' });
		expect(await check.json()).toEqual({ ok: false });
		expect(findOneBy).toHaveBeenCalledWith({ session: 'test-session' });
		expect(writeAccess).toHaveBeenLastCalledWith(expect.objectContaining({ route: '/api/miauth/:session/check' }));
	});

	test.each(['GET', 'POST'] as const)('returns the API error and headers for an unknown %s path', async method => {
		const response = await app.request('/api/unknown/private-value', {
			method,
			...(method === 'POST' ? { headers: { 'content-type': 'application/json' }, body: '{}' } : {}),
		});
		expect(response.status).toBe(404);
		expect((await response.json() as { error: { code: string } }).error.code).toBe('UNKNOWN_API_ENDPOINT');
		expect(response.headers.get('access-control-allow-origin')).toBe('*');
		expect(response.headers.get('cache-control')).toBe('private, max-age=0, must-revalidate');
		expect(writeAccess).toHaveBeenLastCalledWith(expect.objectContaining({ route: '/api/*' }));
	});

	// Honoでは本文の解析をhandler内で行うため、未知のエンドポイントへの本文は読まずに404を返す
	test('returns 404 for unknown endpoints without parsing the body', async () => {
		const url = '/api/unknown';
		const invalid = await app.request(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{' });
		expect(invalid.status).toBe(404);
		const unsupported = await app.request(url, { method: 'POST', headers: { 'content-type': 'application/xml' }, body: '<a/>' });
		expect(unsupported.status).toBe(404);
	});

	test('does not interpret an encoded slash as an endpoint separator', async () => {
		const response = await app.request('/api/notes%2Fcreate', { method: 'POST' });
		expect(response.status).toBe(404);
		expect(writeAccess).toHaveBeenLastCalledWith(expect.objectContaining({ route: '/api/*' }));
	});
});
