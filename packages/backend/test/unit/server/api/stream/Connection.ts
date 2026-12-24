/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import { EventEmitter } from 'node:events';
import { ContextIdFactory } from '@nestjs/core';
import { Test, type TestingModule } from '@nestjs/testing';
import { afterAll, beforeAll, describe, expect, test, vi } from 'vitest';
import { mock } from 'vitest-mock-extended';
import { WebSocket } from 'ws';
import { RoleService } from '@/core/RoleService.js';
import { DI } from '@/di-symbols.js';
import type { JsonObject } from '@/misc/json-value.js';
import type { MiAccessToken, MiRole, MiUser } from '@/models/_.js';
import Connection, { type ConnectionRequest } from '@/server/api/stream/Connection.js';
import { HashtagChannel } from '@/server/api/stream/channels/hashtag.js';

describe('Connection.connectChannel', () => {
	const connected = { type: 'connected', body: { id: 'a' } };
	let app: TestingModule;

	beforeAll(async () => {
		app = await Test.createTestingModule({
			providers: [Connection, RoleService, HashtagChannel, { provide: DI.meta, useValue: { rootUserId: 'root' } }],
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
});
