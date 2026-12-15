/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import Fastify from 'fastify';
import { afterAll, beforeAll, describe, expect, test, vi } from 'vitest';
import { LogManager } from '@/logging/LogManager.js';
import type { ApiCallService } from '@/server/api/ApiCallService.js';
import { ApiServerService } from '@/server/api/ApiServerService.js';
import { registerHttpAccessLog } from '@/server/http-access-log.js';

vi.mock('@/server/api/endpoints.js', () => ({
	default: [
		{ name: 'emoji', meta: { allowGet: true }, params: {} },
		{ name: 'notes/create', meta: {}, params: {} },
		{ name: 'drive/files/create', meta: { requireFile: true }, params: {} },
	],
}));

describe('ApiServerService routing', () => {
	const fastify = Fastify();
	const writeAccess = vi.fn();
	const findOneBy = vi.fn().mockResolvedValue(null);

	beforeAll(async () => {
		const manager = new LogManager({ write: vi.fn(), writeAccess }, { isQuiet: () => false });
		manager.configure({ access: { statusClasses: ['2xx', '4xx'] } });
		registerHttpAccessLog(fastify, manager);

		const apiCallService: Pick<ApiCallService, 'handleRequest' | 'handleMultipartRequest'> = {
			async handleRequest(endpoint, request, reply) {
				reply.send({ handler: endpoint.exec(), input: request.method === 'GET' ? request.query : request.body });
			},
			async handleMultipartRequest(endpoint, request, reply) {
				const file = await request.file();
				reply.send({ handler: endpoint.exec(), size: (await file?.toBuffer())?.length });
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
		fastify.register(service.createServer, { prefix: '/api' });
		await fastify.ready();
	});

	afterAll(async () => {
		await fastify.close();
	});

	test('shares one route per method across endpoints', () => {
		for (const method of ['GET', 'HEAD', 'POST'] as const) {
			expect(fastify.hasRoute({ method, url: '/api/*' })).toBe(true);
			for (const url of ['/api/emoji', '/api/notes/create', '/api/drive/files/create']) {
				expect(fastify.hasRoute({ method, url })).toBe(false);
			}
		}
	});

	test('dispatches nested POST endpoints and logs the registered path without the query', async () => {
		const payload = { text: 'hello' };
		const response = await fastify.inject({ method: 'POST', url: '/api/notes/create?x=%2F', payload });
		expect(response.json()).toEqual({ handler: 'ep:notes/create', input: payload });
		expect(writeAccess).toHaveBeenLastCalledWith(expect.objectContaining({ route: '/api/notes/create' }));
	});

	test('honors allowGet and keeps HEAD responses empty', async () => {
		const get = await fastify.inject('/api/emoji?name=test');
		expect(get.json()).toEqual({ handler: 'ep:emoji', input: { name: 'test' } });
		const head = await fastify.inject({ method: 'HEAD', url: '/api/emoji' });
		expect(head.statusCode).toBe(200);
		expect(head.body).toBe('');
		for (const url of ['/api/notes/create', '/api/drive/files/create']) {
			expect((await fastify.inject(url)).statusCode).toBe(405);
		}
	});

	test('keeps the JSON limit separate from the multipart file limit', async () => {
		const data = 'x'.repeat(1024 * 1024 + 1);
		const json = await fastify.inject({ method: 'POST', url: '/api/notes/create', payload: { text: data } });
		expect(json.statusCode).toBe(413);
		const upload = await fastify.inject({
			method: 'POST',
			url: '/api/drive/files/create',
			headers: { 'content-type': 'multipart/form-data; boundary=test' },
			payload: '--test\r\nContent-Disposition: form-data; name="file"; filename="test.txt"\r\n\r\n' + data + '\r\n--test--\r\n',
		});
		expect(upload.json()).toEqual({ handler: 'ep:drive/files/create', size: data.length });
	});

	test('gives priority to static and parameterized routes', async () => {
		const clear = await fastify.inject({ method: 'POST', url: '/api/clear-browser-cache' });
		expect(clear.statusCode).toBe(204);
		const check = await fastify.inject({ method: 'POST', url: '/api/miauth/test-session/check' });
		expect(check.json()).toEqual({ ok: false });
		expect(findOneBy).toHaveBeenCalledWith({ session: 'test-session' });
		expect(writeAccess).toHaveBeenLastCalledWith(expect.objectContaining({ route: '/api/miauth/:session/check' }));
	});

	test.each(['GET', 'POST'] as const)('returns the API error and headers for an unknown %s path', async method => {
		const response = await fastify.inject({ method, url: '/api/unknown/private-value', payload: method === 'POST' ? {} : undefined });
		expect(response.statusCode).toBe(404);
		expect(response.json().error.code).toBe('UNKNOWN_API_ENDPOINT');
		expect(response.headers['access-control-allow-origin']).toBe('*');
		expect(response.headers['cache-control']).toBe('private, max-age=0, must-revalidate');
		expect(writeAccess).toHaveBeenLastCalledWith(expect.objectContaining({ route: '/api/*' }));
	});

	test('applies POST body parsing before dispatching unknown endpoints', async () => {
		const url = '/api/unknown';
		const invalid = await fastify.inject({ method: 'POST', url, headers: { 'content-type': 'application/json' }, payload: '{' });
		expect(invalid.statusCode).toBe(400);
		const unsupported = await fastify.inject({ method: 'POST', url, headers: { 'content-type': 'application/xml' }, payload: '<a/>' });
		expect(unsupported.statusCode).toBe(415);
	});

	test('does not interpret an encoded slash as an endpoint separator', async () => {
		const response = await fastify.inject({ method: 'POST', url: '/api/notes%2Fcreate' });
		expect(response.statusCode).toBe(404);
		expect(writeAccess).toHaveBeenLastCalledWith(expect.objectContaining({ route: '/api/*' }));
	});
});
