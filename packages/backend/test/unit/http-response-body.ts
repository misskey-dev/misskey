/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import { once } from 'node:events';
import { createServer } from 'node:http';
import { Gunzip, gzipSync } from 'node:zlib';
import { afterEach, beforeAll, beforeEach, describe, expect, test, vi } from 'vitest';
import { ApRequestService } from '@/core/activitypub/ApRequestService.js';
import { validateContentTypeSetAsActivityPub } from '@/core/activitypub/misc/validator.js';
import { discardResponseBody, HttpRequestService } from '@/core/HttpRequestService.js';
import { LoggerService } from '@/core/LoggerService.js';
import { UtilityService } from '@/core/UtilityService.js';
import { genRsaKeyPair } from '@/misc/gen-key-pair.js';
import type { Config } from '@/config.js';
import type { UserKeypairService } from '@/core/UserKeypairService.js';
import type { MiMeta } from '@/models/Meta.js';
import type { IncomingMessage, Server, ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';

describe('HTTP response body lifecycle', () => {
	const payload = { message: 'hello' };
	const gzip = gzipSync(JSON.stringify(payload));
	const largeGzip = gzipSync(Buffer.alloc(4 * 1024 * 1024, 97));
	const config = { url: 'https://local.example', userAgent: 'Misskey test' } as Config;
	const utilityService = new UtilityService(config, {} as MiMeta);
	let keypair: Awaited<ReturnType<typeof genRsaKeyPair>>;
	let service: HttpRequestService;
	let server: Server;
	let url: string;
	let connections: number;
	let closed: Set<string>;

	beforeAll(async () => {
		keypair = await genRsaKeyPair();
	});

	function handleRequest(req: IncomingMessage, res: ServerResponse) {
		req.resume();
		res.setHeader('Content-Encoding', 'gzip');
		res.setHeader('Content-Type', 'application/json');
		const path = req.url!;
		if (path.startsWith('/stall/')) {
			res.statusCode = Number(path.split('/').at(-1));
			res.once('close', () => closed.add(path));
			// Leave the response pending after sending gzip data, so reuse would block.
			res.write(largeGzip.subarray(0, -8));
		} else if (path === '/invalid-gzip') {
			res.end('invalid gzip data');
		} else {
			res.statusCode = path === '/not-ok' ? 503 : 200;
			res.end(gzip);
		}
	}

	beforeEach(async () => {
		connections = 0;
		closed = new Set();
		server = createServer(handleRequest);
		server.on('connection', () => connections++);
		server.listen(0, '127.0.0.1');
		await once(server, 'listening');
		url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
		service = new HttpRequestService(config);
		service.httpAgent.maxSockets = 1;
	});

	afterEach(async () => {
		service.httpAgent.destroy();
		const stopped = once(server, 'close');
		server.close();
		server.closeAllConnections();
		await stopped;
	});

	function createApService() {
		const userKeypairService = {
			getUserKeypair: async userId => ({ ...keypair, userId, user: null }),
		} as UserKeypairService;
		return new ApRequestService(config, userKeypairService, service, new LoggerService(), utilityService);
	}

	async function expectDiscarded(path: string, origin = url) {
		await vi.waitFor(() => expect(closed.has(path)).toBe(true));
		const next = await service.send(origin, { timeout: 1000 });
		expect(await next.json()).toEqual(payload);
		expect(connections).toBe(2);
	}

	test('discardResponseBody closes the Gunzip stream and releases the agent slot', async () => {
		const path = '/stall/200';
		const res = await service.send(url + path);
		const body = res.body as Gunzip;
		expect(body).toBeInstanceOf(Gunzip);
		const done = once(body, 'close');
		discardResponseBody(res);
		await done;
		expect(body.destroyed).toBe(true);
		expect(body.readableEnded).toBe(false);
		await expectDiscarded(path);
	});

	test('discarding a malformed gzip response does not emit an unhandled error', async () => {
		const res = await service.send(url + '/invalid-gzip');
		const body = res.body as Gunzip;
		const done = new Promise<void>(resolve => body.once('close', resolve));
		discardResponseBody(res);
		await done;
		expect(body.destroyed).toBe(true);
		expect(await (await service.send(url)).text()).toBe(JSON.stringify(payload));
	});

	test('signedPost discards the response after accepting its status', async () => {
		const path = '/stall/202';
		await expect(createApService().signedPost({ id: 'sender' }, url + path, payload)).resolves.toBeUndefined();
		await expectDiscarded(path);
	});

	test('signedGet discards the response when its content type is invalid', async () => {
		const path = '/stall/200';
		await expect(createApService().signedGet(url + path, { id: 'sender' })).rejects.toThrow('Validate content type of AP response');
		await expectDiscarded(path);
	});

	test.each([500, 503, 404])('send releases the connection when it throws HTTP %i', async status => {
		const path = `/stall/${status}`;
		await expect(service.send(url + path)).rejects.toMatchObject({ statusCode: status });
		await expectDiscarded(path);
	});

	test('send releases the connection when a validator throws', async () => {
		const path = '/stall/200';
		await expect(service.send(url + path, {}, {
			throwErrorWhenResponseNotOk: true,
			validators: [validateContentTypeSetAsActivityPub],
		})).rejects.toThrow('Validate content type of AP response');
		await expectDiscarded(path);
	});

	test('reports a stable error code for a blocked target', async () => {
		vi.stubEnv('NODE_ENV', 'production');
		try {
			await expect(service.send(url)).rejects.toMatchObject({ name: 'FetchError', code: 'MISSKEY_BLOCKED_ADDRESS' });
		} finally {
			vi.unstubAllEnvs();
		}
	});

	test('callers can read JSON and text and reuse the connection', async () => {
		const json = await service.send(url);
		expect(await json.json()).toEqual(payload);
		const text = await service.send(url);
		expect(await text.text()).toBe(JSON.stringify(payload));
		expect(connections).toBe(1);
	});

	test('callers can read non-2xx bodies after opting out of status errors', async () => {
		const res = await service.send(url + '/not-ok', {}, { throwErrorWhenResponseNotOk: false });
		expect(res.status).toBe(503);
		expect(await res.json()).toEqual(payload);
	});

	test('the deadline stays active after headers while reading a stalled body', async () => {
		const res = await service.send(url + '/stall/200', { timeout: 1000 });
		await expect(res.text()).rejects.toMatchObject({ name: 'AbortError' });
		await expectDiscarded('/stall/200');
	});

	test.each(['consumed', 'discarded', 'status error', 'fetch error'] as const)('clears the request timer when the response is %s', async outcome => {
		const scheduled = vi.spyOn(globalThis, 'setTimeout');
		const cleared = vi.spyOn(globalThis, 'clearTimeout');
		const timeout = 30_123;
		if (outcome === 'fetch error') {
			await expect(service.send('invalid URL', { timeout })).rejects.toThrow();
		} else if (outcome === 'status error') {
			await expect(service.send(url + '/stall/500', { timeout })).rejects.toMatchObject({ statusCode: 500 });
		} else {
			const res = await service.send(url + (outcome === 'discarded' ? '/stall/200' : ''), { timeout });
			const done = once(res.body!, 'close');
			if (outcome === 'discarded') discardResponseBody(res);
			else await res.text();
			await done;
		}

		const timerIndex = scheduled.mock.calls.findIndex(([, ms]) => ms === timeout);
		expect(timerIndex).toBeGreaterThanOrEqual(0);
		expect(cleared).toHaveBeenCalledWith(scheduled.mock.results[timerIndex].value);
	});
});
