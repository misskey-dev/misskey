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
type ChannelFilter = (channel: string) => boolean;

const logger = new Logger('global-event');

// GlobalEventService.publish が先頭に出力するチャンネル名だけを読む。
// エスケープを含む名前や異なるキー順・空白の場合は通常の JSON.parse に任せる
const channelPrefix = '{"channel":"';

function peekStreamChannel(data: string): string | undefined {
	if (!data.startsWith(channelPrefix)) return undefined;
	const end = data.indexOf('"', channelPrefix.length);
	if (end < 0 || !data.startsWith(',"message":', end + 1)) return undefined;
	const channel = data.slice(channelPrefix.length, end);
	return channel.includes('\\') ? undefined : channel;
}

function parseEvent(data: string): GlobalEvent | undefined {
	try {
		const event: GlobalEvent = JSON.parse(data);
		if (typeof event?.channel === 'string' && 'message' in event) return event;
	} catch {
		// JSON のパースエラーにはメッセージの一部が含まれることがあるため記録しない
		logger.warn('Invalid global event JSON');
	}
	return undefined;
}

/** Redis の購読接続ごとに一度だけ解析する。受信したオブジェクトは各購読者で共有するため変更しないこと。 */
@Injectable()
export class GlobalEventSubscriber implements OnApplicationShutdown {
	private readonly internalListeners = new Set<Listener<InternalEvent>>();
	private readonly streamListeners = new Map<Listener<GlobalEvent>, ChannelFilter | undefined>();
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

	/** 接続の切断に必要な internal はチャンネルの購読状況にかかわらず配信する。 */
	public async subscribe(listener: Listener<GlobalEvent>, hasSubscribers?: ChannelFilter): Promise<() => void> {
		const channel = this.config.redisEventChannels.streaming;
		this.streamListeners.set(listener, hasSubscribers);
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
		if (channel === channels.internal) {
			if (this.internalListeners.size === 0 && this.streamListeners.size === 0) return;
			const event = parseEvent(data);
			if (event?.channel !== 'internal' || typeof event.message?.type !== 'string') return;
			this.dispatch(this.internalListeners, event.message);
			this.dispatch(this.streamListeners.keys(), event);
		} else if (channel === channels.streaming && this.streamListeners.size > 0) {
			this.dispatchStream(data);
		}
	}

	private dispatchStream(data: string): void {
		let channel = peekStreamChannel(data);
		let event: GlobalEvent | undefined;
		if (channel == null) {
			event = parseEvent(data);
			if (event == null) return;
			channel = event.channel;
		}
		if (channel === 'internal') return;

		for (const [listener, hasSubscribers] of this.streamListeners) {
			try {
				if (hasSubscribers && !hasSubscribers(channel)) continue;
				// 最初の配信先が見つかったときだけ解析し、以降の配信先でも共有する
				event ??= parseEvent(data);
				if (event?.channel !== channel) return;
				listener(event)?.catch(this.onError);
			} catch (err) {
				this.onError(err);
			}
		}
	}

	private dispatch<T>(listeners: Iterable<Listener<T>>, event: T): void {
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
