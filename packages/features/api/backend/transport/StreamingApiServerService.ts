/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import { EventEmitter } from 'events';
import type { Duplex } from 'node:stream';
import { Inject, Injectable } from '@nestjs/common';
import * as Redis from 'ioredis';
import * as WebSocket from 'ws';
import { DI } from '@/di-symbols.js';
import type { MiAccessToken } from '@features/persistence/backend/repositories/models.js';
import { bindThis } from '@features/runtime/backend/decorators.js';
import type { MiLocalUser } from '@features/users/backend/models/User.js';
import type { GlobalEvents } from '@features/runtime/backend/services/GlobalEventPublishService.js';
import { UserService } from '@features/users/backend/services/UserService.js';
import { AuthenticateService, AuthenticationError } from '@features/auth/backend/transport/AuthenticateService.js';
import { GlobalEventSubscribeService, type InternalEvent } from '@features/runtime/backend/services/GlobalEventSubscribeService.js';
import MainStreamConnection, { ConnectionRequest } from './stream/Connection.js';
import { StreamingChannelFanout } from './stream/StreamingChannelFanout.js';
import type * as http from 'node:http';
import { ContextIdFactory, ModuleRef } from '@nestjs/core';

@Injectable()
export class StreamingApiServerService {
	#wss: WebSocket.WebSocketServer | undefined;
	#stopping = false;
	#detaching: Promise<void> | undefined;
	#upgrades = new Set<Promise<void>>();
	#stopUpgrades: (() => void) | undefined;
	#stopRedis: (() => void) | undefined;
	#connections = new Map<WebSocket.WebSocket, number>();
	#cleanConnectionsIntervalId: NodeJS.Timeout | null = null;
	#activeUsers = new Map<MiLocalUser['id'], { connections: number; intervalId: NodeJS.Timeout; }>();
	#userConnections = new Map<MiLocalUser['id'], Map<WebSocket.WebSocket, { user: MiLocalUser; app: MiAccessToken | null; }>>();

	constructor(
		private globalEventSubscriber: GlobalEventSubscribeService,
		private moduleRef: ModuleRef,
		private authenticateService: AuthenticateService,
		private usersService: UserService,
	) {
	}

	@bindThis
	public async attach(server: http.Server): Promise<void> {
		const wss = this.#wss = new WebSocket.WebSocketServer({
			noServer: true,
			maxPayload: 1024 * 1024, // 1MiB
			perMessageDeflate: false,
		});

		const upgrade = async (request: http.IncomingMessage, socket: Duplex, head: Buffer) => {
			if (this.#stopping) { socket.destroy(); return; }
			if (request.url == null) {
				socket.write('HTTP/1.1 400 Bad Request\r\n\r\n');
				socket.destroy();
				return;
			}

			const q = new URL(request.url, `http://${request.headers.host}`).searchParams;

			let user: MiLocalUser | null = null;
			let app: MiAccessToken | null = null;
			let browserSession: ConnectionRequest['browserSession'];

			// https://datatracker.ietf.org/doc/html/rfc6750.html#section-2.1
			// Note that the standard WHATWG WebSocket API does not support setting any headers,
			// but non-browser apps may still be able to set it.
			const token = request.headers.authorization?.startsWith('Bearer ')
				? request.headers.authorization.slice(7)
				: q.get('i');

			try {
				[user, app, browserSession] = await this.authenticateService.authenticate(token);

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

			if (this.#stopping) { socket.destroy(); return; }

			if (user?.isSuspended || user?.isDeleted) {
				socket.write('HTTP/1.1 403 Forbidden\r\n\r\n');
				socket.destroy();
				return;
			}

			const contextId = ContextIdFactory.create();
			this.moduleRef.registerRequestByContextId<ConnectionRequest>({
				user,
				token: app,
				browserSession,
				// 9k: ブラウザーセッション (bs_) のトークンはネイティブトークンとして再確認できないため、
				// 定期再確認の対象にしない（失効は checkBrowserSession() と browserSessionRevoked で扱う）
				credential: browserSession ? null : token,
			}, contextId);
			const stream = await this.moduleRef.create(MainStreamConnection, contextId);

			await stream.init();
			if (this.#stopping || !await stream.checkBrowserSession()) { stream.dispose(); socket.destroy(); return; }

			wss.handleUpgrade(request, socket, head, (ws) => {
				wss.emit('connection', ws, request, {
					stream, user, app,
				});
			});
		};
		const onUpgrade = (request: http.IncomingMessage, socket: Duplex, head: Buffer) => {
			const task = upgrade(request, socket, head);
			this.#upgrades.add(task);
			void task.then(() => this.#upgrades.delete(task), error => {
				this.#upgrades.delete(task);
				socket.destroy();
				console.error('WebSocket upgrade failed:', error);
			});
		};
		server.on('upgrade', onUpgrade);
		this.#stopUpgrades = () => server.off('upgrade', onUpgrade);

		const fanout = new StreamingChannelFanout();

		this.#stopRedis = await this.globalEventSubscriber.subscribe(({ channel, message }) => {
			if (channel === 'internal') {
				this.onInternalEvent(message as InternalEvent);
			}
			fanout.dispatch(channel, message);
		}, channel => fanout.getSubscriberCount(channel) > 0);

		wss.on('connection', async (connection: WebSocket.WebSocket, request: http.IncomingMessage, ctx: {
			stream: MainStreamConnection,
			user: MiLocalUser | null;
			app: MiAccessToken | null
		}) => {
			const { stream, user, app } = ctx;

			const ev = new EventEmitter();

			// チャンネルの購読 (ev へのリスナー登録) を索引に反映するため、listen より前に登録する
			const detachFromFanout = fanout.attach(ev);

			this.#connections.set(connection, Date.now());

			if (user) this.onUserConnected(user, connection, app);

			connection.once('close', () => {
				ev.removeAllListeners();
				stream.dispose();
				detachFromFanout();
				this.#connections.delete(connection);
				if (user) this.onUserDisconnected(user, connection);
			});

			await stream.listen(ev, connection);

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
				if ('isSuspended' in message.body && message.body.isSuspended) {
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
		return this.#detaching ??= (async () => {
			this.#stopping = true;
			this.#stopUpgrades?.();
			if (this.#cleanConnectionsIntervalId) clearInterval(this.#cleanConnectionsIntervalId);
			this.#cleanConnectionsIntervalId = null;
			// Authentication/context initialization must finish before infrastructure closes.
			await Promise.allSettled([...this.#upgrades]);
			const wss = this.#wss;
			if (!wss) return;
			const closed = new Promise<void>(resolve => wss.close(() => resolve()));
			for (const connection of wss.clients) connection.close(1001, 'Server shutting down');
			const timer = setTimeout(() => {
				for (const connection of wss.clients) connection.terminate();
			}, 1000);
			try { await closed; } finally {
				clearTimeout(timer);
				this.#stopRedis?.();
			}
		})();
	}
}
