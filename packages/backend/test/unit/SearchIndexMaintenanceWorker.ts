/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import { randomUUID } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { mockDeep } from 'vitest-mock-extended';
import { loadConfig } from '@/config.js';
import { TelemetryService } from '@/core/telemetry/TelemetryService.js';
import { createSearchIndexMaintenanceWorker } from '@/queue/QueueProcessorService.js';
import { SearchIndexMaintenanceQueue } from '@/queue/SearchIndexMaintenanceQueue.js';
import { SearchIndexMaintenanceProcessorService } from '@/queue/processors/SearchIndexMaintenanceProcessorService.js';
import type { QueueLoggerService } from '@/queue/QueueLoggerService.js';
import type { SearchService } from '@/core/SearchService.js';
import type { NotificationService } from '@/core/NotificationService.js';

describe('SearchIndexMaintenanceWorker', () => {
	const search = mockDeep<SearchService>();
	const telemetry = new TelemetryService();
	let maintenance: SearchIndexMaintenanceQueue;
	let processor: SearchIndexMaintenanceProcessorService;
	let worker: ReturnType<typeof createSearchIndexMaintenanceWorker>;

	beforeEach(async () => {
		const base = loadConfig();
		const config = {
			...base,
			fulltextSearch: { provider: 'meilisearch' as const },
			meilisearch: { host: '127.0.0.1', port: '57712', index: 'test', apiKey: '', scope: 'local' as const, ssl: false },
			redisForJobQueue: { ...base.redisForJobQueue, prefix: `test-maintenance-${randomUUID()}` },
		};
		search.waitForMeilisearchTask.mockReset();
		search.reIndexNotes.mockResolvedValue(0);
		vi.spyOn(telemetry, 'captureMessage').mockImplementation(() => {});
		maintenance = new SearchIndexMaintenanceQueue(config);
		const logger = mockDeep<QueueLoggerService>();
		logger.logger.createSubLogger.mockReturnValue(logger.logger);
		processor = new SearchIndexMaintenanceProcessorService(search, maintenance, mockDeep<NotificationService>(), logger);
		worker = createSearchIndexMaintenanceWorker(config, processor, telemetry, logger.logger);
		await worker.waitUntilReady();
	});

	afterEach(async () => {
		await worker.close();
		await maintenance.queue.obliterate({ force: true });
		const client = await maintenance.queue.getBackend().client;
		await client.del(maintenance.queue.toKey('pending-mutation'));
		await maintenance.queue.close();
	});

	// Drive BullMQ's real stalled-job checks without waiting for the lock and check timers.
	async function stall(jobId: string) {
		const backend = worker.getBackend();
		const client = await backend.client;
		await client.del(worker.keys['stalled-check']);
		await backend.moveStalledJobsToWait();
		await client.del(worker.keys['stalled-check'], worker.toKey(`${jobId}:lock`));
		expect(await backend.moveStalledJobsToWait()).toEqual([jobId]);
	}

	test.each([2, 5, 6])('同一ジョブの停滞が%i回発生した場合の再開上限と失敗通知', async count => {
		const { jobId } = await maintenance.enqueue({ operation: 'reindex' }, null);
		for (let i = 0; i < count; i++) {
			const job = (await worker.getNextJob(randomUUID(), { block: false }))!;
			expect(job.id).toBe(jobId);
			if (i === 0) {
				const mutation = await maintenance.beginMutation(job, ['note']);
				await maintenance.recordTask(mutation, 42);
			}
			await stall(jobId);
		}

		const job = (await worker.getNextJob('owner', { block: false }))!;
		await worker.processJob(job, 'owner', () => false);
		if (count <= 5) {
			expect(search.waitForMeilisearchTask).toHaveBeenCalledExactlyOnceWith(42, expect.any(AbortSignal));
			expect(await maintenance.getPendingMutation()).toBeNull();
			expect(telemetry.captureMessage).not.toHaveBeenCalled();
			expect(await job.getState()).toBe('completed');
		} else {
			expect(search.waitForMeilisearchTask).not.toHaveBeenCalled();
			expect(await job.getState()).toBe('failed');
			expect(telemetry.captureMessage).toHaveBeenCalledOnce();
			await expect(maintenance.enqueue({ operation: 'reset' }, null)).rejects.toMatchObject({ code: 'SEARCH_INDEX_RECOVERY_REQUIRED' });
		}
	});

	test.each(['completed', 'failed'] as const)('ロック喪失後は後任の結果（%s）だけを報告する', async status => {
		const { jobId } = await maintenance.enqueue({ operation: 'reindex' }, { id: 'admin' });
		const first = (await worker.getNextJob('first', { block: false }))!;
		const batch = await maintenance.beginMutation(first, ['note']);
		await maintenance.recordTask(batch, 42);
		vi.spyOn(processor, 'notifyResult');
		search.waitForMeilisearchTask.mockImplementationOnce(async (_, signal) => {
			await stall(jobId);
			worker.emit('lockRenewalFailed', [jobId]);
			signal?.throwIfAborted();
		});

		await worker.processJob(first, 'first', () => false);
		expect(search.waitForMeilisearchTask.mock.calls[0][1]?.aborted).toBe(true);
		expect(processor.notifyResult).not.toHaveBeenCalled();
		expect(telemetry.captureMessage).not.toHaveBeenCalled();

		const next = (await worker.getNextJob('next', { block: false }))!;
		if (status === 'failed') search.reIndexNotes.mockRejectedValueOnce(new Error('test failure'));
		await worker.processJob(next, 'next', () => false);
		expect(await next.getState()).toBe(status);
		expect(processor.notifyResult).toHaveBeenCalledExactlyOnceWith(next, status);
		expect(telemetry.captureMessage).toHaveBeenCalledTimes(status === 'failed' ? 1 : 0);
	});

	test.each([null, { id: 'admin' }])('実行者が%sのジョブの失敗を一度だけ報告する', async actor => {
		const { jobId } = await maintenance.enqueue({ operation: 'reset' }, actor);
		const job = (await worker.getNextJob('owner', { block: false }))!;
		vi.spyOn(processor, 'notifyResult');
		search.clearNoteIndex.mockRejectedValueOnce(new Error('test failure'));
		await worker.processJob(job, 'owner', () => false);
		expect(telemetry.captureMessage).toHaveBeenCalledExactlyOnceWith(expect.stringContaining('resetNoteIndex'), {
			level: 'error', extra: { jobId, error: 'Error' },
		});
		expect(processor.notifyResult).toHaveBeenCalledExactlyOnceWith(job, 'failed');
	});
});
