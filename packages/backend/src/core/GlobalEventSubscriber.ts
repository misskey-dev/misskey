/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import { Inject, Injectable, type OnApplicationShutdown } from '@nestjs/common';
import type { Config } from '@/config.js';
import { bindThis } from '@/decorators.js';
import { DI } from '@/di-symbols.js';
import Logger from '@/logger.js';
import type { DeepReadonly } from '@/types.js';
import type { GlobalEvents } from './GlobalEventService.js';
import type { Redis } from 'ioredis';

type GlobalEvent = {
	[K in keyof GlobalEvents]: {
		readonly channel: GlobalEvents[K]['name'];
		readonly message: DeepReadonly<GlobalEvents[K]['payload']>;
	};
}[keyof GlobalEvents];

export type InternalEvent = Extract<GlobalEvent, { channel: 'internal' }>['message'];

type Listener<T> = (event: T) => void | Promise<void>;

const logger = new Logger('global-event');

/** Redis の購読接続ごとに一度だけ解析する。受信したオブジェクトは各購読者で共有するため変更しないこと。 */
@Injectable()
export class GlobalEventSubscriber implements OnApplicationShutdown {
	private readonly internalListeners = new Set<Listener<InternalEvent>>();
	private readonly streamListeners = new Set<Listener<GlobalEvent>>();
	private streamingSubscription: Promise<unknown> | null = null;

	constructor(
		@Inject(DI.redisForSub)
		private redisForSub: Redis,

		@Inject(DI.config)
		private config: Config,
	) {
		this.redisForSub.on('message', this.onMessage);
	}

	public subscribeInternal(listener: Listener<InternalEvent>): () => void {
		this.internalListeners.add(listener);
		return () => this.internalListeners.delete(listener);
	}

	/** ストリーミング API の起動時だけ追加購読する。接続の切断に必要な internal も配信する。 */
	public async subscribe(listener: Listener<GlobalEvent>): Promise<() => void> {
		const channel = this.config.redisEventChannels.streaming;
		this.streamListeners.add(listener);
		try {
			this.streamingSubscription ??= this.redisForSub.subscribe(channel);
			await this.streamingSubscription;
		} catch (err) {
			this.streamingSubscription = null;
			this.streamListeners.delete(listener);
			throw err;
		}

		return () => {
			if (this.streamListeners.delete(listener) && this.streamListeners.size === 0) {
				this.streamingSubscription = null;
				this.redisForSub.unsubscribe(channel).catch(this.onError);
			}
		};
	}

	@bindThis
	private onMessage(channel: string, data: string): void {
		const channels = this.config.redisEventChannels;
		const isInternal = channel === channels.internal;
		if (!isInternal && (channel !== channels.streaming || this.streamListeners.size === 0)) return;

		let event: GlobalEvent;
		try {
			event = JSON.parse(data);
		} catch {
			// JSON のパースエラーにはメッセージの一部が含まれることがあるため記録しない
			logger.warn('Invalid global event JSON');
			return;
		}

		if (typeof event?.channel !== 'string' || !('message' in event)) return;
		if (isInternal !== (event.channel === 'internal')) return;
		if (event.channel === 'internal') {
			if (typeof event.message?.type !== 'string') return;
			this.dispatch(this.internalListeners, event.message);
		}
		this.dispatch(this.streamListeners, event);
	}

	private dispatch<T>(listeners: Set<Listener<T>>, event: T): void {
		// ある購読者での失敗や完了待ちが、他の購読者への配信を妨げないようにする
		for (const listener of listeners) {
			try {
				listener(event)?.catch(this.onError);
			} catch (err) {
				this.onError(err);
			}
		}
	}

	@bindThis
	private onError(error: unknown): void {
		logger.error({ message: 'Failed to handle a global event', error });
	}

	public onApplicationShutdown(): void {
		this.redisForSub.off('message', this.onMessage);
		this.internalListeners.clear();
		this.streamListeners.clear();
	}
}
