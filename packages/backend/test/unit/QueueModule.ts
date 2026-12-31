/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import { Test } from '@nestjs/testing';
import { Redis } from 'ioredis';
import { beforeEach, describe, expect, test, vi } from 'vitest';
import { QueueModule } from '@/core/QueueModule.js';
import { SearchIndexMaintenanceQueue } from '@/queue/SearchIndexMaintenanceQueue.js';
import { DI } from '@/di-symbols.js';
import { QUEUE } from '@/queue/const.js';
import type { TestingModule } from '@nestjs/testing';
import type { Queue } from 'bullmq';

describe('QueueModule', () => {
	let app: TestingModule;
	let queueModule: QueueModule;

	beforeEach(async () => {
		// BullMQ による接続の生成・共有・終了は実際に行い、Redis との通信だけを差し替える。
		vi.spyOn(Redis.prototype, 'connect').mockImplementation(async function (this: Redis) {
			this.status = 'ready';
		});
		vi.spyOn(Redis.prototype, 'info').mockResolvedValue('redis_version:7.2.0\r\n');
		vi.spyOn(Redis.prototype, 'hset').mockResolvedValue(1);
		vi.spyOn(Redis.prototype, 'quit').mockResolvedValue('OK');

		app = await Test.createTestingModule({ imports: [QueueModule] })
			.useMocker(token => {
				if (token === DI.config) {
					return { redisForJobQueue: { prefix: 'test', keyPrefix: 'test:', db: 3, protocol: 2 } };
				}
			})
			.compile();
		queueModule = app.get(QueueModule);
	});

	test('keeps deliver and inbox independent and shares one connection among the other queues', async () => {
		const queues = Object.values(QUEUE).map(name => app.get<Queue>(`queue:${name}`));
		expect(app.get(SearchIndexMaintenanceQueue).queue).toBe(app.get(`queue:${QUEUE.SEARCH_INDEX_MAINTENANCE}`));
		const clients = await Promise.all(queues.map(queue => queue.getBackend().client));
		const shared = await queueModule.systemQueue.getBackend().client;

		expect(Redis.prototype.connect).toHaveBeenCalledTimes(3);
		expect(new Set(clients).size).toBe(3);
		expect(clients.filter(client => client === shared)).toHaveLength(queues.length - 2);
		for (const [i, queue] of queues.entries()) {
			expect(clients[i] === shared).toBe(queue.name !== 'deliver' && queue.name !== 'inbox');
			expect(queue.toKey('wait')).toBe(`test:queue:${queue.name}:${queue.name}:wait`);
			expect(clients[i].options.db).toBe(3);
			expect(clients[i].options.protocol).toBe(2);
			expect(clients[i].options.keyPrefix).toBeFalsy();
		}

		const dedicated = await queueModule.deliverQueue.getBackend().client;
		for (const attempt of [1, 8, 20]) {
			expect(shared.options.retryStrategy(attempt)).toBe(dedicated.options.retryStrategy(attempt));
		}

		await app.close();
		await queueModule.dispose();
		expect(Redis.prototype.quit).toHaveBeenCalledTimes(3);
	});

	test('disconnects the shared client even if it is reconnecting and a queue fails to close', async () => {
		const failure = new Error('close failed');
		vi.spyOn(queueModule.systemQueue, 'close').mockRejectedValue(failure);
		const sharedConnection = app.get<Redis>(DI.redisForQueueProducers);
		const disconnect = vi.spyOn(sharedConnection, 'disconnect').mockImplementation(() => {});
		sharedConnection.status = 'reconnecting';

		await expect(queueModule.dispose()).rejects.toBe(failure);
		expect(disconnect).toHaveBeenCalledOnce();
		expect(Redis.prototype.quit).toHaveBeenCalledTimes(2);
	});
});
