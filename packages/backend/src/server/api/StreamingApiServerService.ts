/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import { EventEmitter } from 'events';
import { Injectable } from '@nestjs/common';
import * as WebSocket from 'ws';
import type { MiAccessToken } from '@/models/_.js';
import { bindThis } from '@/decorators.js';
import type { MiLocalUser } from '@/models/User.js';
import { UserService } from '@/core/UserService.js';
import { GlobalEventSubscribeService, type InternalEvent } from '@/core/GlobalEventSubscribeService.js';
import { AuthenticateService, AuthenticationError } from './AuthenticateService.js';
import MainStreamConnection, { ConnectionRequest } from './stream/Connection.js';
import { StreamingChannelFanout } from './stream/StreamingChannelFanout.js';
import type * as http from 'node:http';
import { ContextIdFactory, ModuleRef } from '@nestjs/core';

@Injectable()
export class StreamingApiServerService {
	#wss: WebSocket.WebSocketServer;
	#unsubscribe: (() => void) | null = null;
	#connections = new Map<WebSocket.WebSocket, number>();
	#cleanConnectionsIntervalId: NodeJS.Timeout | null = null;
	#activeUsers = new Map<MiLocalUser['id'], { connections: number; intervalId: NodeJS.Timeout; }>();
	#userConnections = new Map<MiLocalUser['id'], Map<WebSocket.WebSocket, { user: MiLocalUser; app: MiAccessToken | null; }>>();

	constructor(
		private globalEventSubscribeService: GlobalEventSubscribeService,
		private moduleRef: ModuleRef,
		private authenticateService: AuthenticateService,
		private usersService: UserService,
	) {
	}

	@bindThis
	public async attach(server: http.Server): Promise<void> {
		this.#wss = new WebSocket.WebSocketServer({
			noServer: true,
			maxPayload: 1024 * 1024, // 1MiB
			perMessageDeflate: false,
		});

		server.on('upgrade', async (request, socket, head) => {
			if (request.url == null) {
				socket.write('HTTP/1.1 400 Bad Request\r\n\r\n');
				socket.destroy();
				return;
			}

			const q = new URL(request.url, `http://${request.headers.host}`).searchParams;

			let user: MiLocalUser | null = null;
			let app: MiAccessToken | null = null;

			// https://datatracker.ietf.org/doc/html/rfc6750.html#section-2.1
			// Note that the standard WHATWG WebSocket API does not support setting any headers,
			// but non-browser apps may still be able to set it.
			const token = request.headers.authorization?.startsWith('Bearer ')
				? request.headers.authorization.slice(7)
				: q.get('i');

			try {
				[user, app] = await this.authenticateService.authenticate(token);

				if (app !== null && !app.permission.some(p => p === 'read:account')) {
					throw new AuthenticationError('Your app does not have necessary permissions to use websocket API.');
				}
			} catch (e) {
				if (e instanceof AuthenticationError) {
					socket.write([
						'HTTP/1.1 401 Unauthorized',
						'WWW-Authenticate: Bearer realm="Misskey", error="invalid_token", error_description="Failed to authenticate"',
					].join('\r\n') + '\r\n\r\n');
				} else {
					socket.write('HTTP/1.1 500 Internal Server Error\r\n\r\n');
				}
				socket.destroy();
				return;
			}

			if (user?.isSuspended || user?.isDeleted) {
				socket.write('HTTP/1.1 403 Forbidden\r\n\r\n');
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

			this.#wss.handleUpgrade(request, socket, head, (ws) => {
				this.#wss.emit('connection', ws, request, {
					stream, user, app,
				});
			});
		});

		const fanout = new StreamingChannelFanout();

		this.#unsubscribe = await this.globalEventSubscribeService.subscribe(({ channel, message }) => {
			if (channel === 'internal') {
				this.onInternalEvent(message);
			}
			fanout.dispatch(channel, message);
		}, channel => fanout.getSubscriberCount(channel) > 0);

		this.#wss.on('connection', async (connection: WebSocket.WebSocket, request: http.IncomingMessage, ctx: {
			stream: MainStreamConnection,
			user: MiLocalUser | null;
			app: MiAccessToken | null;
		}) => {
			const { stream, user, app } = ctx;

			const ev = new EventEmitter();

			// チャンネルの購読 (ev へのリスナー登録) を索引に反映するため、listen より前に登録する
			const detachFromFanout = fanout.attach(ev);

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
	private onInternalEvent(message: InternalEvent): void {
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
		this.#unsubscribe?.();
		this.#unsubscribe = null;
		if (this.#cleanConnectionsIntervalId) {
			clearInterval(this.#cleanConnectionsIntervalId);
			this.#cleanConnectionsIntervalId = null;
		}
		return new Promise((resolve) => {
			this.#wss.close(() => resolve());
		});
	}
}
