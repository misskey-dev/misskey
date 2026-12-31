/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import { EventEmitter } from 'node:events';
import { ContextIdFactory } from '@nestjs/core';
import { Test, type TestingModule } from '@nestjs/testing';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test, vi } from 'vitest';
import { mock } from 'vitest-mock-extended';
import { WebSocket } from 'ws';
import { GlobalEventSubscribeService } from '@/core/GlobalEventSubscribeService.js';
import { RoleService } from '@/core/RoleService.js';
import { DI } from '@/di-symbols.js';
import type { JsonObject } from '@/misc/json-value.js';
import type { MiAccessToken, MiMeta, MiRole, MiUser } from '@/models/_.js';
import Connection, { CREDENTIAL_REVALIDATION_DELAY, type ConnectionRequest } from '@/server/api/stream/Connection.js';
import type { AuthenticateService } from '@/server/api/AuthenticateService.js';
import type { CacheService } from '@/core/CacheService.js';
import type { ChannelFollowingService } from '@/core/ChannelFollowingService.js';
import type { ChannelMutingService } from '@/core/ChannelMutingService.js';
import type { NotificationService } from '@/core/NotificationService.js';
import type { ModuleRef } from '@nestjs/core';
import { HashtagChannel } from '@/server/api/stream/channels/hashtag.js';

describe('Connection.connectChannel', () => {
	const connected = { type: 'connected', body: { id: 'a' } };
	let app: TestingModule;

	beforeAll(async () => {
		app = await Test.createTestingModule({
			providers: [
				Connection,
				RoleService,
				HashtagChannel,
				{ provide: GlobalEventSubscribeService, useValue: { subscribeInternal: () => vi.fn() } },
				{ provide: DI.meta, useValue: { rootUserId: 'root' } },
			],
		}).useMocker(() => mock()).compile();
	});

	afterAll(async () => {
		await app.close();
	});

	async function connect(channel: string, userId: string | null, { permission, params }: { permission?: string[], params?: JsonObject } = {}) {
		const context = ContextIdFactory.create();
		app.registerRequestByContextId<ConnectionRequest>({
			user: userId == null ? null : mock<MiUser>({ id: userId }),
			token: permission && mock<MiAccessToken>({ permission }),
		}, context);
		const connection = await app.resolve(Connection, context);
		const ws = mock<WebSocket>({ readyState: WebSocket.OPEN, bufferedAmount: 0 });
		await connection.listen(new EventEmitter(), ws);
		try {
			await connection.connectChannel('a', params, channel, true);
			return ws.send.mock.calls.map(([data]) => JSON.parse(data.toString()));
		} finally {
			connection.dispose();
		}
	}

	describe.each([
		{ channel: 'admin', kind: 'read:admin:stream' },
		{ channel: 'queueStats', kind: 'read:admin:queue' },
		{ channel: 'serverStats', kind: 'read:admin:server-info' },
	])('$channel', ({ channel, kind }) => {
		test.each([
			{ user: null, allowed: false },
			{ user: 'member', allowed: false },
			{ user: 'moderator', allowed: true },
			{ user: 'administrator', allowed: true },
			{ user: 'root', allowed: true },
		])('user=$user, allowed=$allowed', async ({ user, allowed }) => {
			vi.spyOn(app.get(RoleService), 'getUserRoles').mockImplementation(async id => [
				mock<MiRole>({ isModerator: id === 'moderator', isAdministrator: id === 'administrator' }),
			]);

			const expected = allowed ? [connected] : [];
			expect(await connect(channel, user)).toEqual(expected);
			if (user != null) {
				expect(await connect(channel, user, { permission: ['read:account', kind] })).toEqual(expected);
				expect(await connect(channel, user, { permission: ['read:account'] })).toEqual([]);
			}
		});
	});

	test('allows anonymous access to public channels', async () => {
		expect(await connect('hashtag', null, { params: { q: [['test']] } })).toEqual([connected]);
	});

	test.each([
		{ channel: 'drive', event: 'driveStream:alice', message: { type: 'fileDeleted', body: 'file' } },
		{ channel: 'reversi', event: 'reversiStream:alice', message: { type: 'invited', body: { user: { id: 'bob' } } } },
	])('forwards $channel events and removes the listener on disconnect', async ({ channel, event, message }) => {
		const context = ContextIdFactory.create();
		app.registerRequestByContextId<ConnectionRequest>({ user: mock<MiUser>({ id: 'alice' }), token: null }, context);
		const connection = await app.resolve(Connection, context);
		const ws = mock<WebSocket>({ readyState: WebSocket.OPEN, bufferedAmount: 0 });
		const subscriber = new EventEmitter();
		await connection.listen(subscriber, ws);
		try {
			await connection.connectChannel('a', {}, channel);
			subscriber.emit(event, message);
			expect(ws.send.mock.calls.map(([data]) => JSON.parse(data.toString()))).toEqual([
				{ type: 'channel', body: { id: 'a', ...message } },
			]);

			connection.disconnectChannel('a');
			expect(subscriber.listenerCount(event)).toBe(0);
		} finally {
			connection.dispose();
		}
	});
});

describe('Connection credential revalidation and profile refresh', () => {
	let isCredentialValid: ReturnType<typeof vi.fn>;
	const connections: Connection[] = [];

	beforeEach(() => {
		vi.useFakeTimers();
		isCredentialValid = vi.fn(async () => true);
	});

	afterEach(() => {
		for (const connection of connections.splice(0)) connection.dispose();
		vi.useRealTimers();
	});

	function createConnection(request: ConnectionRequest) {
		const cache = <T>(value: T) => ({ fetch: vi.fn(async () => value) });
		const userProfileCache = cache({ mutedInstances: [] });
		const connection = new Connection(
			mock<ModuleRef>(),
			mock<NotificationService>(),
			mock<RoleService>(),
			{
				userProfileCache,
				userFollowingsCache: cache({}),
				userMutingsCache: cache(new Set()),
				userBlockedCache: cache(new Set()),
				renoteMutingsCache: cache(new Set()),
			} as unknown as CacheService,
			{ userFollowingChannelsCache: cache(new Set()) } as unknown as ChannelFollowingService,
			{ mutingChannelsCache: cache(new Set()) } as unknown as ChannelMutingService,
			{ isCredentialValid } as unknown as AuthenticateService,
			{ rootUserId: 'root' } as MiMeta,
			request,
		);
		connections.push(connection);
		const ws = mock<WebSocket>({ readyState: WebSocket.OPEN, bufferedAmount: 0 });
		return { connection, ws, userProfileCache };
	}

	async function connect(request: ConnectionRequest) {
		const { connection, ws } = createConnection(request);
		await connection.init();
		await connection.listen(new EventEmitter(), ws);
		return ws;
	}

	test('starts periodic profile refreshes on listen and stops them on dispose', async () => {
		const { connection, ws, userProfileCache } = createConnection({ user: mock<MiUser>({ id: 'alice' }), token: null });
		await connection.init();
		expect(userProfileCache.fetch).toHaveBeenCalledOnce();

		await vi.advanceTimersByTimeAsync(1000 * 10);
		expect(userProfileCache.fetch).toHaveBeenCalledOnce();

		await connection.listen(new EventEmitter(), ws);
		await vi.advanceTimersByTimeAsync(1000 * 10);
		expect(userProfileCache.fetch).toHaveBeenCalledTimes(2);

		connection.dispose();
		await vi.advanceTimersByTimeAsync(1000 * 10);
		expect(userProfileCache.fetch).toHaveBeenCalledTimes(2);
	});

	test('closes the connection when the credential is no longer valid', async () => {
		isCredentialValid.mockResolvedValue(false);
		const ws = await connect({ user: mock<MiUser>({ id: 'alice' }), token: null, credential: 'aliceToken' });

		await vi.advanceTimersByTimeAsync(CREDENTIAL_REVALIDATION_DELAY);

		expect(isCredentialValid).toHaveBeenCalledWith('aliceToken', 'alice', null);
		expect(ws.close).toHaveBeenCalledWith(1008);
	});

	test('checks the access token used for authentication', async () => {
		const token = mock<MiAccessToken>({ id: 'aliceApp' });
		const ws = await connect({ user: mock<MiUser>({ id: 'alice' }), token, credential: 'aliceAppToken' });

		await vi.advanceTimersByTimeAsync(CREDENTIAL_REVALIDATION_DELAY);

		expect(isCredentialValid).toHaveBeenCalledWith('aliceAppToken', 'alice', token);
		expect(ws.close).not.toHaveBeenCalled();
	});

	test('does not check before the delay elapses', async () => {
		await connect({ user: mock<MiUser>({ id: 'alice' }), token: null, credential: 'aliceToken' });

		await vi.advanceTimersByTimeAsync(CREDENTIAL_REVALIDATION_DELAY - 1000);

		expect(isCredentialValid).not.toHaveBeenCalled();
	});

	test('checks only once', async () => {
		await connect({ user: mock<MiUser>({ id: 'alice' }), token: null, credential: 'aliceToken' });

		await vi.advanceTimersByTimeAsync(CREDENTIAL_REVALIDATION_DELAY * 3);

		expect(isCredentialValid).toHaveBeenCalledOnce();
	});

	test('retries when the check fails', async () => {
		isCredentialValid
			.mockRejectedValueOnce(new Error('Connection terminated unexpectedly'))
			.mockResolvedValueOnce(false);
		const ws = await connect({ user: mock<MiUser>({ id: 'alice' }), token: null, credential: 'aliceToken' });

		await vi.advanceTimersByTimeAsync(CREDENTIAL_REVALIDATION_DELAY);
		expect(ws.close).not.toHaveBeenCalled();

		// 次回の定期処理で再試行する
		await vi.advanceTimersByTimeAsync(1000 * 10);
		expect(isCredentialValid).toHaveBeenCalledTimes(2);
		expect(ws.close).toHaveBeenCalledWith(1008);
	});
});
