/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import type { EventEmitter } from 'events';

/**
 * Redis Pub/Sub から受け取ったメッセージを、そのチャンネルを購読しているストリーミング接続にだけ配信する
 */
export class StreamingChannelFanout {
	/** 「チャンネル名 → 購読している接続」の対応 */
	readonly #subscribersByChannel = new Map<string, Set<EventEmitter>>();

	/**
	 * 接続のイベントエミッターを登録する。以降このエミッターでリスナーを登録・解除すると、索引に反映される
	 * @returns 登録を解除する関数。接続の終了時に呼ぶ
	 */
	public attach(ev: EventEmitter): () => void {
		const subscribedChannels = new Set<string>();

		const unsubscribe = (channel: string) => {
			subscribedChannels.delete(channel);
			const subscribers = this.#subscribersByChannel.get(channel);
			if (subscribers?.delete(ev) && subscribers.size === 0) {
				this.#subscribersByChannel.delete(channel);
			}
		};

		// newListener はリスナーが追加される前に発火する
		const onNewListener = (channel: string | symbol) => {
			if (typeof channel !== 'string' || channel === 'newListener' || channel === 'removeListener') return;

			let subscribers = this.#subscribersByChannel.get(channel);
			if (subscribers == null) {
				subscribers = new Set();
				this.#subscribersByChannel.set(channel, subscribers);
			}
			subscribers.add(ev);
			subscribedChannels.add(channel);
		};

		// removeListener はリスナーが取り除かれた後に発火する。同じチャンネルのリスナーが残っている間は購読を続ける
		const onRemoveListener = (channel: string | symbol) => {
			if (typeof channel !== 'string' || !subscribedChannels.has(channel)) return;
			if (ev.listenerCount(channel) > 0) return;
			unsubscribe(channel);
		};

		ev.on('newListener', onNewListener);
		ev.on('removeListener', onRemoveListener);

		return () => {
			ev.off('newListener', onNewListener);
			ev.off('removeListener', onRemoveListener);
			for (const channel of subscribedChannels) {
				unsubscribe(channel);
			}
		};
	}

	/**
	 * メッセージを、そのチャンネルを購読している接続に配信する
	 */
	public dispatch(channel: string, message: unknown): void {
		const subscribers = this.#subscribersByChannel.get(channel);
		if (subscribers == null) return;

		// 配信中にリスナーの登録・解除で購読者が変わってもよいように、配信先を固定してから配信する
		for (const subscriber of [...subscribers]) {
			subscriber.emit(channel, message);
		}
	}

	/**
	 * チャンネルを購読している接続の数を返す
	 */
	public getSubscriberCount(channel: string): number {
		return this.#subscribersByChannel.get(channel)?.size ?? 0;
	}
}
