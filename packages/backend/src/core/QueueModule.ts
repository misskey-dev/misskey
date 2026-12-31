/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import { Inject, Module, OnApplicationShutdown } from '@nestjs/common';
import * as Bull from 'bullmq';
import { Redis } from 'ioredis';
import { DI } from '@/di-symbols.js';
import type { Config } from '@/config.js';
import { baseQueueOptions, QUEUE, queueRedisOptions } from '@/queue/const.js';
import { SearchIndexMaintenanceQueue } from '@/queue/SearchIndexMaintenanceQueue.js';
import { allSettled } from '@/misc/promise-tracker.js';
import {
	DeliverJobData,
	EndedPollNotificationJobData,
	InboxJobData,
	SearchIndexMaintenanceJobData,
	RelationshipJobData,
	UserWebhookDeliverJobData,
	SystemWebhookDeliverJobData,
	PostScheduledNoteJobData,
} from '../queue/types.js';
import type { Provider } from '@nestjs/common';

export type SystemQueue = Bull.Queue<Record<string, unknown>>;
export type EndedPollNotificationQueue = Bull.Queue<EndedPollNotificationJobData>;
export type PostScheduledNoteQueue = Bull.Queue<PostScheduledNoteJobData>;
export type DeliverQueue = Bull.Queue<DeliverJobData>;
export type InboxQueue = Bull.Queue<InboxJobData>;
export type DbQueue = Bull.Queue;
export type RelationshipQueue = Bull.Queue<RelationshipJobData>;
export type ObjectStorageQueue = Bull.Queue;
export type UserWebhookDeliverQueue = Bull.Queue<UserWebhookDeliverJobData>;
export type SystemWebhookDeliverQueue = Bull.Queue<SystemWebhookDeliverJobData>;

const $redisForQueueProducers: Provider = {
	provide: DI.redisForQueueProducers,
	useFactory: (config: Config) => {
		const { url, ...redisOptions } = queueRedisOptions(config);
		const options = {
			// 接続を自前で作る場合も BullMQ の RedisConnection と同じ間隔で再接続する
			retryStrategy: (times: number) => Math.max(1000, Math.min(Math.exp(times), 20000)),
			...redisOptions,
		};
		return url ? new Redis(url, options) : new Redis(options);
	},
	inject: [DI.config],
};

const queueProviders: Provider[] = Object.values(QUEUE).map(queueName => {
	// 配送と受信はコマンドが集中するため、それぞれ専用の接続を使う
	const dedicated = queueName === QUEUE.DELIVER || queueName === QUEUE.INBOX;
	return {
		provide: `queue:${queueName}`,
		useFactory: (config: Config, connection?: Redis) => new Bull.Queue(queueName, baseQueueOptions(config, queueName, connection)),
		inject: dedicated ? [DI.config] : [DI.config, DI.redisForQueueProducers],
	};
});

const $searchIndexMaintenance: Provider = {
	provide: SearchIndexMaintenanceQueue,
	useFactory: (config: Config, queue: Bull.Queue<SearchIndexMaintenanceJobData>) => new SearchIndexMaintenanceQueue(config, queue),
	inject: [DI.config, `queue:${QUEUE.SEARCH_INDEX_MAINTENANCE}`],
};

@Module({
	providers: [$redisForQueueProducers, ...queueProviders, $searchIndexMaintenance],
	exports: [...queueProviders, $searchIndexMaintenance],
})
export class QueueModule implements OnApplicationShutdown {
	private closing?: Promise<void>;

	constructor(
		@Inject(DI.redisForQueueProducers) private readonly sharedConnection: Redis,
		@Inject('queue:system') public systemQueue: SystemQueue,
		@Inject('queue:endedPollNotification') public endedPollNotificationQueue: EndedPollNotificationQueue,
		@Inject('queue:postScheduledNote') public postScheduledNoteQueue: PostScheduledNoteQueue,
		@Inject('queue:deliver') public deliverQueue: DeliverQueue,
		@Inject('queue:inbox') public inboxQueue: InboxQueue,
		@Inject('queue:db') public dbQueue: DbQueue,
		private readonly searchIndexMaintenance: SearchIndexMaintenanceQueue,
		@Inject('queue:relationship') public relationshipQueue: RelationshipQueue,
		@Inject('queue:objectStorage') public objectStorageQueue: ObjectStorageQueue,
		@Inject('queue:userWebhookDeliver') public userWebhookDeliverQueue: UserWebhookDeliverQueue,
		@Inject('queue:systemWebhookDeliver') public systemWebhookDeliverQueue: SystemWebhookDeliverQueue,
	) {}

	public dispose(): Promise<void> {
		return this.closing ??= this.closeQueues();
	}

	private async closeQueues(): Promise<void> {
		// Wait for all potential queue jobs
		await allSettled();
		// And then close all queues
		const results = await Promise.allSettled([
			this.systemQueue.close(),
			this.endedPollNotificationQueue.close(),
			this.postScheduledNoteQueue.close(),
			this.deliverQueue.close(),
			this.inboxQueue.close(),
			this.dbQueue.close(),
			this.searchIndexMaintenance.queue.close(),
			this.relationshipQueue.close(),
			this.objectStorageQueue.close(),
			this.userWebhookDeliverQueue.close(),
			this.systemWebhookDeliverQueue.close(),
		]);

		// BullMQ は外部から渡された接続を閉じない。再接続中は QUIT を待たずに切断
		if (this.sharedConnection.status === 'ready') {
			await this.sharedConnection.quit();
		} else {
			this.sharedConnection.disconnect();
		}

		const failure = results.find(result => result.status === 'rejected');
		if (failure) throw failure.reason;
	}

	async onApplicationShutdown(signal: string): Promise<void> {
		await this.dispose();
	}
}
