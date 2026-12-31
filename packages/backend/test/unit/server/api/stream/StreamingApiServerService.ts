/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import { EventEmitter } from 'events';
import * as http from 'node:http';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import * as WebSocket from 'ws';
import { loadConfig } from '@/config.js';
import { GlobalEventSubscribeService } from '@/core/GlobalEventSubscribeService.js';
import { StreamingApiServerService } from '@/server/api/StreamingApiServerService.js';
import type { AuthenticateService } from '@/server/api/AuthenticateService.js';
import type { UserService } from '@/core/UserService.js';
import type { MiAccessToken } from '@/models/_.js';
import type { MiLocalUser } from '@/models/User.js';
import type { ModuleRef } from '@nestjs/core';
import type * as Redis from 'ioredis';

type Credential = [MiLocalUser | null, MiAccessToken | null];

function createUser(id: string, token: string, overrides: Partial<MiLocalUser> = {}): MiLocalUser {
	return {
		id,
		host: null,
		token,
		isSuspended: false,
		isDeleted: false,
		...overrides,
	} as MiLocalUser;
}

function createAccessToken(id: string): MiAccessToken {
	return {
		id,
		permission: ['read:account'],
	} as MiAccessToken;
}

describe('StreamingApiServerService', () => {
	const config = loadConfig();
	let redisForSub: Redis.Redis;
	let subscriber: GlobalEventSubscribeService;
	let credentials: Map<string, Credential>;
	let moduleRef: { registerRequestByContextId: ReturnType<typeof vi.fn>; create: ReturnType<typeof vi.fn> };
	let server: http.Server;
	let service: StreamingApiServerService;
	let port: number;
	const clients: WebSocket.WebSocket[] = [];

	beforeEach(async () => {
		redisForSub = new EventEmitter() as Redis.Redis;
		redisForSub.subscribe = vi.fn().mockResolvedValue(2);
		redisForSub.unsubscribe = vi.fn().mockResolvedValue(1);
		subscriber = new GlobalEventSubscribeService(redisForSub, config);
		credentials = new Map();

		moduleRef = {
			registerRequestByContextId: vi.fn(),
			create: vi.fn(async () => ({
				init: async () => {},
				listen: async () => {},
				dispose: () => {},
			})),
		};
		const authenticateService = {
			authenticate: vi.fn(async (token: string | null | undefined): Promise<Credential> => {
				if (token == null) return [null, null];
				return credentials.get(token) ?? [null, null];
			}),
		};
		const userService = {
			updateLastActiveDate: vi.fn(),
		};

		service = new StreamingApiServerService(
			subscriber,
			moduleRef as unknown as ModuleRef,
			authenticateService as unknown as AuthenticateService,
			userService as unknown as UserService,
		);

		server = http.createServer();
		await service.attach(server);
		await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
		port = (server.address() as { port: number }).port;
	});

	afterEach(async () => {
		await Promise.all(clients.splice(0).map(client => new Promise<void>(resolve => {
			if (client.readyState === WebSocket.WebSocket.CLOSED) return resolve();
			client.once('close', () => resolve());
			client.terminate();
		})));
		await service.detach();
		subscriber.onApplicationShutdown();
		await new Promise<void>(resolve => server.close(() => resolve()));
	});

	async function connect(token: string | null): Promise<WebSocket.WebSocket> {
		const client = new WebSocket.WebSocket(`ws://127.0.0.1:${port}/streaming${token == null ? '' : `?i=${token}`}`);
		clients.push(client);
		await new Promise<void>((resolve, reject) => {
			client.once('open', () => resolve());
			client.once('error', reject);
		});
		// サーバー側の connection ハンドラで接続が登録されるのを待つ
		await new Promise(resolve => setTimeout(resolve, 50));
		return client;
	}

	function publishInternalEvent(type: string, body: unknown) {
		redisForSub.emit('messageBuffer', Buffer.from(config.redisEventChannels.internal), Buffer.from(JSON.stringify({
			channel: 'internal',
			message: { type, body },
		})));
	}

	function publishStreamEvent(channel: string, message: unknown) {
		redisForSub.emit('messageBuffer', Buffer.from(config.redisEventChannels.streaming), Buffer.from(channel + '\n' + JSON.stringify(message)));
	}

	function waitForClose(client: WebSocket.WebSocket): Promise<number> {
		return new Promise(resolve => client.once('close', (code: number) => resolve(code)));
	}

	async function expectStillOpen(client: WebSocket.WebSocket) {
		await new Promise(resolve => setTimeout(resolve, 100));
		expect(client.readyState).toBe(WebSocket.WebSocket.OPEN);
	}

	test('forwards stream events to subscribed connections and stops on detach', async () => {
		expect(redisForSub.subscribe).toHaveBeenCalledExactlyOnceWith(config.redisEventChannels.streaming);
		const onNote = vi.fn();
		moduleRef.create.mockResolvedValueOnce({
			init: async () => {},
			listen: async (ev: EventEmitter) => {
				ev.on('notesStream', onNote);
			},
			dispose: () => {},
		});
		const client = await connect(null);
		publishStreamEvent('notesStream', { id: 'note' });
		expect(onNote).toHaveBeenCalledExactlyOnceWith({ id: 'note' });

		const detached = service.detach();
		expect(redisForSub.unsubscribe).toHaveBeenCalledExactlyOnceWith(config.redisEventChannels.streaming);
		publishStreamEvent('notesStream', { id: 'note' });
		expect(onNote).toHaveBeenCalledTimes(1);
		client.close();
		await detached;
	});

	test('parses only channels currently subscribed to by a connection', async () => {
		const onNote = vi.fn();
		moduleRef.create.mockResolvedValueOnce({
			init: async () => {},
			listen: async (ev: EventEmitter) => {
				ev.once('noteStream:one', onNote);
			},
			dispose: () => {},
		});
		await connect(null);

		const emit = (id: string) => publishStreamEvent(`noteStream:${id}`, { type: 'updated', body: { id } });
		const parse = vi.spyOn(JSON, 'parse');
		emit('two');
		expect(parse).not.toHaveBeenCalled();
		emit('one');
		expect(onNote).toHaveBeenCalledExactlyOnceWith({ type: 'updated', body: { id: 'one' } });
		emit('one');
		expect(parse).toHaveBeenCalledTimes(1);
	});

	test('closes all connections of a user when the user is suspended', async () => {
		const alice = createUser('alice', 'aliceToken');
		const bob = createUser('bob', 'bobToken');
		credentials.set('aliceToken', [alice, null]);
		credentials.set('aliceAppToken', [alice, createAccessToken('aliceApp')]);
		credentials.set('bobToken', [bob, null]);

		const aliceNative = await connect('aliceToken');
		const aliceApp = await connect('aliceAppToken');
		const bobNative = await connect('bobToken');

		const closed = Promise.all([waitForClose(aliceNative), waitForClose(aliceApp)]);
		publishInternalEvent('userChangeSuspendedState', { id: 'alice', isSuspended: true });

		expect(await closed).toEqual([1008, 1008]);
		await expectStillOpen(bobNative);
	});

	test('does not close connections when the user is unsuspended', async () => {
		const alice = createUser('alice', 'aliceToken');
		credentials.set('aliceToken', [alice, null]);

		const client = await connect('aliceToken');
		publishInternalEvent('userChangeSuspendedState', { id: 'alice', isSuspended: false });

		await expectStillOpen(client);
	});

	test('closes all connections of a user when the user is deleted', async () => {
		const alice = createUser('alice', 'aliceToken');
		credentials.set('aliceToken', [alice, null]);

		const client = await connect('aliceToken');
		const closed = waitForClose(client);
		publishInternalEvent('userChangeDeletedState', { id: 'alice', isDeleted: true });

		expect(await closed).toBe(1008);
	});

	test('closes only connections authenticated with a native token when the token is regenerated', async () => {
		const alice = createUser('alice', 'aliceOldToken');
		credentials.set('aliceOldToken', [alice, null]);
		credentials.set('aliceAppToken', [alice, createAccessToken('aliceApp')]);

		const native = await connect('aliceOldToken');
		const app = await connect('aliceAppToken');

		const closed = waitForClose(native);
		publishInternalEvent('userTokenRegenerated', { id: 'alice', oldToken: 'aliceOldToken', newToken: 'aliceNewToken' });

		expect(await closed).toBe(1008);
		await expectStillOpen(app);
	});

	test('closes connections authenticated with a native token even if the token of the cached user differs from the old token', async () => {
		// 再発行が重なり、旧トークンで得たキャッシュ上のユーザーが、すでに新しいトークンを持っている場合
		credentials.set('aliceOldToken', [createUser('alice', 'aliceNewToken'), null]);
		credentials.set('aliceAppToken', [createUser('alice', 'aliceNewToken'), createAccessToken('aliceApp')]);

		const native = await connect('aliceOldToken');
		const app = await connect('aliceAppToken');

		const closed = waitForClose(native);
		publishInternalEvent('userTokenRegenerated', { id: 'alice', oldToken: 'aliceOldToken', newToken: 'aliceNewToken' });

		expect(await closed).toBe(1008);
		await expectStillOpen(app);
	});

	test('closes only connections authenticated with the revoked access token', async () => {
		const alice = createUser('alice', 'aliceToken');
		credentials.set('aliceToken', [alice, null]);
		credentials.set('aliceAppToken1', [alice, createAccessToken('aliceApp1')]);
		credentials.set('aliceAppToken2', [alice, createAccessToken('aliceApp2')]);

		const native = await connect('aliceToken');
		const app1 = await connect('aliceAppToken1');
		const app2 = await connect('aliceAppToken2');

		const closed = waitForClose(app1);
		publishInternalEvent('accessTokenRevoked', { id: 'aliceApp1', userId: 'alice' });

		expect(await closed).toBe(1008);
		await expectStillOpen(native);
		await expectStillOpen(app2);
	});

	test('rejects connections of a deleted user', async () => {
		const alice = createUser('alice', 'aliceToken', { isDeleted: true });
		credentials.set('aliceToken', [alice, null]);

		const client = new WebSocket.WebSocket(`ws://127.0.0.1:${port}/streaming?i=aliceToken`);
		clients.push(client);
		const statusCode = await new Promise<number | undefined>(resolve => {
			client.once('unexpected-response', (_req, res) => resolve(res.statusCode));
			client.once('error', () => resolve(undefined));
		});

		expect(statusCode).toBe(403);
	});

	test('passes the token used for authentication to the connection', async () => {
		const alice = createUser('alice', 'aliceToken');
		const app = createAccessToken('aliceApp');
		credentials.set('aliceAppToken', [alice, app]);

		await connect('aliceAppToken');

		expect(moduleRef.registerRequestByContextId).toHaveBeenCalledWith({ user: alice, token: app, credential: 'aliceAppToken' }, expect.anything());
	});
});
