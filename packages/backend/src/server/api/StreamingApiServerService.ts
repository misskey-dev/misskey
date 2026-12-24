/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import { EventEmitter } from 'events';
import { Inject, Injectable } from '@nestjs/common';
import * as Redis from 'ioredis';
import * as WebSocket from 'ws';
import * as net from 'node:net';
import { DI } from '@/di-symbols.js';
import type { MiAccessToken } from '@/models/_.js';
import { bindThis } from '@/decorators.js';
import type { MiLocalUser } from '@/models/User.js';
import { UserService } from '@/core/UserService.js';
import type { GlobalEvents } from '@/core/GlobalEventService.js';
import { AuthenticateService, AuthenticationError } from './AuthenticateService.js';
import MainStreamConnection, { ConnectionRequest } from './stream/Connection.js';
import { StreamingChannelFanout } from './stream/StreamingChannelFanout.js';
import type * as http from 'node:http';
import { ContextIdFactory, ModuleRef } from '@nestjs/core';

type StreamingContext = {
	stream: MainStreamConnection;
	user: MiLocalUser | null;
	app: MiAccessToken | null;
};

@Injectable()
export class StreamingApiServerService {
	#wss: WebSocket.WebSocketServer | null = null;
	#connections = new Map<WebSocket.WebSocket, number>();
	#pendingConnections = new WeakMap<http.IncomingMessage, StreamingContext>();
	#cleanConnectionsIntervalId: NodeJS.Timeout | null = null;
	#activeUsers = new Map<MiLocalUser['id'], { connections: number; intervalId: NodeJS.Timeout; }>();
	#userConnections = new Map<MiLocalUser['id'], Map<WebSocket.WebSocket, { user: MiLocalUser; app: MiAccessToken | null; }>>();
	#fanout = new StreamingChannelFanout();
	#initialized = false;

	constructor(
		@Inject(DI.redisForSub)
		private redisForSub: Redis.Redis,

		private moduleRef: ModuleRef,
		private authenticateService: AuthenticateService,
		private usersService: UserService,
	) {
	}

	@bindThis
	public createWebSocketServer(): WebSocket.WebSocketServer {
		this.initialize();
		return this.#wss!;
	}

	@bindThis
	public async handleUpgrade(req: http.IncomingMessage, socket: net.Socket, head: Buffer): Promise<void> {
		this.initialize();

		const url = new URL(req.url ?? '', `http://${req.headers['host'] ?? 'localhost'}`);

		// https://datatracker.ietf.org/doc/html/rfc6750.html#section-2.1
		// Note that the standard WHATWG WebSocket API does not support setting any headers,
		// but non-browser apps may still be able to set it.
		const authorization = req.headers['authorization'];
		const token = (typeof authorization === 'string' && authorization.startsWith('Bearer '))
			? authorization.slice(7)
			: url.searchParams.get('i');

		let user: MiLocalUser | null = null;
		let app: MiAccessToken | null = null;

		try {
			[user, app] = await this.authenticateService.authenticate(token);

			if (app !== null && !app.permission.some(p => p === 'read:account')) {
				socket.write(
					'HTTP/1.1 401 Unauthorized\r\n' +
					'WWW-Authenticate: Bearer realm="Misskey", error="invalid_token", error_description="Your app does not have necessary permissions to use websocket API."\r\n' +
					'Connection: close\r\n\r\n'
				);
				socket.destroy();
				return;
			}
		} catch (e) {
			if (e instanceof AuthenticationError) {
				socket.write(
					'HTTP/1.1 401 Unauthorized\r\n' +
					'WWW-Authenticate: Bearer realm="Misskey", error="invalid_token", error_description="Failed to authenticate"\r\n' +
					'Connection: close\r\n\r\n'
				);
			} else {
				socket.write('HTTP/1.1 500 Internal Server Error\r\nConnection: close\r\n\r\n');
			}
			socket.destroy();
			return;
		}

		if (user?.isSuspended || user?.isDeleted) {
			socket.write('HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n');
			socket.destroy();
			return;
		}

		const contextId = ContextIdFactory.create();
		this.moduleRef.registerRequestByContextId<ConnectionRequest>({
			user,
			token: app,
			credential: token,
		}, contextId);
		const stream = await this.moduleRef.create(MainStreamConnection, contextId);
		await stream.init();

		this.#pendingConnections.set(req, {
			stream,
			user,
			app,
		});

		this.#wss!.handleUpgrade(req, socket, head, (ws) => {
			this.#wss!.emit('connection', ws, req);
		});
	}

	@bindThis
	private initialize(): void {
		if (this.#initialized) {
			return;
		}

		this.#initialized = true;
		this.#wss = new WebSocket.WebSocketServer({
			noServer: true,
			maxPayload: 1024 * 1024, // 1MiB
			perMessageDeflate: false,
		});
		this.redisForSub.on('message', (_: string, data: string) => {
			const parsed = JSON.parse(data);
			if (parsed.channel === 'internal') {
				this.onInternalEvent(parsed.message);
			}
			this.#fanout.dispatch(parsed.channel, parsed.message);
		});

		this.#wss.on('connection', async (connection: WebSocket.WebSocket, request: http.IncomingMessage) => {
			const ctx = this.#pendingConnections.get(request);
			if (ctx == null) {
				connection.close();
				return;
			}

			this.#pendingConnections.delete(request);

			const { stream, user, app } = ctx;

			const ev = new EventEmitter();

			// チャンネルの購読 (ev へのリスナー登録) を索引に反映するため、listen より前に登録する
			const detachFromFanout = this.#fanout.attach(ev);

			await stream.listen(ev, connection);

			this.#connections.set(connection, Date.now());

			if (user) this.onUserConnected(user, connection, app);

			connection.once('close', () => {
				ev.removeAllListeners();
				stream.dispose();
				detachFromFanout();
				this.#connections.delete(connection);
				if (user) this.onUserDisconnected(user, connection);
			});

			connection.on('pong', () => {
				this.#connections.set(connection, Date.now());
			});
		});

		// 一定期間通信が無いコネクションは実際には切断されている可能性があるため定期的にterminateする
		this.#cleanConnectionsIntervalId = setInterval(() => {
			const now = Date.now();
			for (const [connection, lastActive] of this.#connections.entries()) {
				if (now - lastActive > 1000 * 60 * 2) {
					connection.terminate();
					this.#connections.delete(connection);
				} else {
					connection.ping();
				}
			}
		}, 1000 * 60);
	}

	@bindThis
	private onInternalEvent(message: GlobalEvents['internal']['payload']): void {
		switch (message.type) {
			case 'userChangeSuspendedState': {
				if (message.body.isSuspended) {
					this.closeUserConnections(message.body.id, () => true);
				}
				break;
			}
			case 'userChangeDeletedState': {
				if (message.body.isDeleted) {
					this.closeUserConnections(message.body.id, () => true);
				}
				break;
			}
			case 'userTokenRegenerated': {
				// ネイティブトークンで認証された接続をすべて切断する
				this.closeUserConnections(message.body.id, ({ app }) => app == null);
				break;
			}
			case 'accessTokenRevoked': {
				const { id } = message.body;
				this.closeUserConnections(message.body.userId, ({ app }) => app != null && app.id === id);
				break;
			}
			default:
				break;
		}
	}

	@bindThis
	private closeUserConnections(
		userId: MiLocalUser['id'],
		predicate: (ctx: { user: MiLocalUser; app: MiAccessToken | null; }) => boolean,
	): void {
		const connections = this.#userConnections.get(userId);
		if (!connections) return;

		for (const [connection, ctx] of connections) {
			if (!predicate(ctx)) continue;
			// close 後 (CLOSING) は ws が送信を破棄し、受信は Connection 側の readyState チェックで無視される
			connection.close(1008);
		}
	}

	@bindThis
	private onUserConnected(user: MiLocalUser, connection: WebSocket.WebSocket, app: MiAccessToken | null): void {
		let connections = this.#userConnections.get(user.id);
		if (!connections) {
			connections = new Map();
			this.#userConnections.set(user.id, connections);
		}
		connections.set(connection, { user, app });

		const activeUser = this.#activeUsers.get(user.id);
		if (activeUser) {
			activeUser.connections++;
			return;
		}

		this.usersService.updateLastActiveDate(user);
		this.#activeUsers.set(user.id, {
			connections: 1,
			intervalId: setInterval(() => {
				this.usersService.updateLastActiveDate(user);
			}, 1000 * 60 * 5),
		});
	}

	@bindThis
	private onUserDisconnected(user: MiLocalUser, connection: WebSocket.WebSocket): void {
		const connections = this.#userConnections.get(user.id);
		if (connections) {
			connections.delete(connection);
			if (connections.size === 0) this.#userConnections.delete(user.id);
		}

		const activeUser = this.#activeUsers.get(user.id);
		if (!activeUser) return;

		activeUser.connections--;
		if (activeUser.connections <= 0) {
			clearInterval(activeUser.intervalId);
			this.#activeUsers.delete(user.id);
		}
	}

	@bindThis
	public detach(): Promise<void> {
		if (this.#wss == null) {
			return Promise.resolve();
		}

		if (this.#cleanConnectionsIntervalId) {
			clearInterval(this.#cleanConnectionsIntervalId);
			this.#cleanConnectionsIntervalId = null;
		}
		return new Promise((resolve) => {
			this.#wss!.close(() => resolve());
		});
	}
}
