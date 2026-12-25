/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import { Inject, Injectable, type OnApplicationShutdown } from '@nestjs/common';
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
	private readonly listeners = new Set<Listener<GlobalEvent>>();

	constructor(
		@Inject(DI.redisForSub)
		private redisForSub: Redis,
	) {
		this.redisForSub.on('message', this.onMessage);
	}

	public subscribeInternal(listener: Listener<InternalEvent>): () => void {
		this.internalListeners.add(listener);
		return () => this.internalListeners.delete(listener);
	}

	/** ストリーミング用。接続の切断に必要な internal も含めて配信する。 */
	public subscribe(listener: Listener<GlobalEvent>): () => void {
		this.listeners.add(listener);
		return () => this.listeners.delete(listener);
	}

	@bindThis
	private onMessage(_: string, data: string): void {
		let event: GlobalEvent;
		try {
			event = JSON.parse(data);
		} catch {
			// JSON のパースエラーにはメッセージの一部が含まれることがあるため記録しない
			logger.warn('Invalid global event JSON');
			return;
		}

		if (typeof event?.channel !== 'string' || !('message' in event)) return;
		if (event.channel === 'internal') {
			if (typeof event.message?.type !== 'string') return;
			this.dispatch(this.internalListeners, event.message);
		}
		this.dispatch(this.listeners, event);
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
		this.listeners.clear();
	}
}
