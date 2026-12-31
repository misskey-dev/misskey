/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import { randomUUID } from 'node:crypto';
import { MeilisearchApiError } from 'meilisearch';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { mockDeep } from 'vitest-mock-extended';
import { loadConfig } from '@/config.js';
import { SearchIndexMaintenanceQueue } from '@/queue/SearchIndexMaintenanceQueue.js';
import { SearchIndexMaintenanceProcessorService } from '@/queue/processors/SearchIndexMaintenanceProcessorService.js';
import type { NotificationService } from '@/core/NotificationService.js';
import type { SearchService } from '@/core/SearchService.js';
import type { QueueLoggerService } from '@/queue/QueueLoggerService.js';

describe('SearchIndexMaintenanceQueue', () => {
	let maintenance: SearchIndexMaintenanceQueue;

	async function startJob(operation: 'reset' | 'reindex') {
		const { jobId } = await maintenance.enqueue({ operation }, null);
		const job = (await maintenance.queue.getJob(jobId))!;
		const client = await maintenance.queue.getBackend().client;
		const lockKey = maintenance.queue.toKey(`${jobId}:lock`);
		job.token = randomUUID();
		await client.set(lockKey, job.token);
		const search = mockDeep<SearchService>();
		const logger = mockDeep<QueueLoggerService>();
		logger.logger.createSubLogger.mockReturnValue(logger.logger);
		const processor = new SearchIndexMaintenanceProcessorService(search, maintenance, mockDeep<NotificationService>(), logger);
		const finish = async () => {
			await client.del(lockKey);
			await job.remove();
		};
		return { job, search, processor, finish };
	}

	function apiError(status: number, code: string) {
		return new MeilisearchApiError(new Response(null, { status }), { code, message: code, type: 'auth', link: '' });
	}

	beforeEach(() => {
		const base = loadConfig();
		maintenance = new SearchIndexMaintenanceQueue({
			...base,
			fulltextSearch: { provider: 'meilisearch' },
			meilisearch: { host: '127.0.0.1', port: '57712', index: 'test', apiKey: '', scope: 'local', ssl: false },
			redisForJobQueue: { ...base.redisForJobQueue, prefix: `test-maintenance-${randomUUID()}` },
		});
	});

	afterEach(async () => {
		await maintenance.queue.obliterate({ force: true });
		const client = await maintenance.queue.getBackend().client;
		await client.del(maintenance.queue.toKey('pending-mutation'));
		await maintenance.queue.close();
	});

	test.each([
		[401, 'missing_authorization_header'], [403, 'invalid_api_key'],
		[400, 'missing_payload'], [400, 'malformed_payload'], [413, 'payload_too_large'],
		[415, 'invalid_content_type'], [415, 'missing_content_type'],
	] as const)('リセットの明示的な拒否（%i %s）後に再要求できる', async (status, code) => {
		const { job, processor, search, finish } = await startJob('reset');
		const error = apiError(status, code);
		search.clearNoteIndex.mockImplementation(async run => (await run(async () => { throw error; })).taskUid);
		await expect(processor.process(job)).rejects.toBe(error);
		expect(await maintenance.getPendingMutation()).toBeNull();
		await finish();
		await expect(maintenance.enqueue({ operation: 'reindex' }, null)).resolves.toHaveProperty('jobId');
	});

	test.each([
		new Error('Connection reset'), apiError(500, 'invalid_api_key'), apiError(403, 'unknown'), apiError(408, 'timeout'),
	])('送信結果が不明な場合は予約を維持する (%s)', async error => {
		const { job, processor, search, finish } = await startJob('reset');
		search.clearNoteIndex.mockImplementation(async run => (await run(async () => { throw error; })).taskUid);
		await expect(processor.process(job)).rejects.toBe(error);
		await finish();
		await expect(maintenance.enqueue({ operation: 'reset' }, null)).rejects.toMatchObject({ code: 'SEARCH_INDEX_RECOVERY_REQUIRED' });
	});

	test.each([undefined, null, '', '0', -1, 1.5, Number.MAX_SAFE_INTEGER + 1])('不正なタスクID（%s）は記録せず、未確認の予約を維持する', async taskUid => {
		const { job, processor, search, finish } = await startJob('reset');
		const submit = vi.fn().mockResolvedValue(taskUid);
		search.clearNoteIndex.mockImplementation(async run => (await run(submit)).taskUid);

		await expect(processor.process(job)).rejects.toThrow(/invalid Meilisearch task/i);
		const client = await maintenance.queue.getBackend().client;
		expect(await client.hget(maintenance.queue.toKey('pending-mutation'), 'taskUid')).toBeNull();
		await expect(processor.process(job)).rejects.toThrow('may have been submitted');
		expect(submit).toHaveBeenCalledOnce();
		expect(search.waitForMeilisearchTask).not.toHaveBeenCalled();
		await finish();
		await expect(maintenance.enqueue({ operation: 'reset' }, null)).rejects.toMatchObject({ code: 'SEARCH_INDEX_RECOVERY_REQUIRED' });
	});

	test.each(['', '   '])('既存の空のタスクID（"%s"）をタスク0として再開しない', async taskUid => {
		const { job, processor, search, finish } = await startJob('reset');
		const mutation = await maintenance.beginMutation(job);
		const client = await maintenance.queue.getBackend().client;
		await client.hset(maintenance.queue.toKey('pending-mutation'), { taskUid });

		await expect(processor.process(job)).rejects.toThrow('may have been submitted');
		expect(search.waitForMeilisearchTask).not.toHaveBeenCalled();
		expect(search.clearNoteIndex).not.toHaveBeenCalled();
		expect(await maintenance.getPendingMutation()).toMatchObject({ id: mutation.id, taskUid: undefined });
		await finish();
		await expect(maintenance.enqueue({ operation: 'reindex' }, null)).rejects.toMatchObject({ code: 'SEARCH_INDEX_RECOVERY_REQUIRED' });
	});

	test('タスクIDの記録に失敗しても送信済みの予約を解除しない', async () => {
		const { job, processor, search } = await startJob('reset');
		search.clearNoteIndex.mockImplementation(async run => (await run(async () => 42)).taskUid);
		const error = apiError(403, 'invalid_api_key');
		vi.spyOn(maintenance, 'recordTask').mockRejectedValueOnce(error);
		await expect(processor.process(job)).rejects.toBe(error);
		expect(await maintenance.getPendingMutation()).toMatchObject({ jobId: job.id, taskUid: undefined });
	});

	test('送信前にロックを失って中断された場合は未送信の予約を解除する', async () => {
		const { job, processor, search, finish } = await startJob('reset');
		const controller = new AbortController();
		const submit = vi.fn().mockResolvedValue(42);
		search.clearNoteIndex.mockImplementation(async run => (await run(submit)).taskUid);
		const begin = maintenance.beginMutation.bind(maintenance);
		vi.spyOn(maintenance, 'beginMutation').mockImplementationOnce(async (...args) => {
			const reservation = await begin(...args);
			await finish();
			controller.abort(new Error('Lost lock'));
			return reservation;
		});

		await expect(processor.process(job, controller.signal)).rejects.toThrow('Lost lock');
		expect(submit).not.toHaveBeenCalled();
		expect(await maintenance.getPendingMutation()).toBeNull();
	});

	test('再インデックスの書き込み拒否は未送信の予約を解除する', async () => {
		const { job, processor, search } = await startJob('reindex');
		const error = apiError(403, 'invalid_api_key');
		search.reIndexNotes.mockImplementation(async ({ runMutation }) => {
			await runMutation(async () => { throw error; }, ['note']);
			return 1;
		});
		await expect(processor.process(job)).rejects.toBe(error);
		expect(await maintenance.getPendingMutation()).toBeNull();
	});

	test.each(['DB照合失敗', '後処理の書き込み拒否'])('%sの後は次のジョブが成功済みバッチの照合を引き継ぐ', async failure => {
		const { job, processor, search, finish } = await startJob('reindex');
		search.reIndexNotes.mockImplementation(async ({ runMutation }) => {
			await runMutation(async () => 0, ['note']);
			return 1;
		});
		const error = failure === 'DB照合失敗' ? new Error('Database disconnected') : apiError(403, 'invalid_api_key');
		search.reconcileIndexedNotes.mockImplementation(async (_, cleanup) => {
			if (failure === 'DB照合失敗') throw error;
			await cleanup(async () => { throw error; });
			return 0;
		});
		await expect(processor.process(job)).rejects.toBe(error);
		expect(await maintenance.getPendingMutation()).toMatchObject({
			jobId: job.id, taskUid: 0, noteIds: ['note'], batchSucceeded: true, cleanup: false,
		});
		await finish();
		const next = await startJob('reindex');
		next.search.reconcileIndexedNotes.mockResolvedValue(1);
		next.search.reIndexNotes.mockResolvedValue(0);
		await next.processor.process(next.job);
		expect(next.search.waitForMeilisearchTask).not.toHaveBeenCalled();
		expect(next.search.reconcileIndexedNotes).toHaveBeenCalledExactlyOnceWith(['note'], expect.any(Function));
		expect(await maintenance.getPendingMutation()).toBeNull();
	});

	test('BullMQのロックとジョブを失っても、結果が未確定の書き込みとの競合を防ぐ', async () => {
		const { jobId } = await maintenance.enqueue({ operation: 'reset' }, null);
		const job = (await maintenance.queue.getJob(jobId))!;
		const client = await maintenance.queue.getBackend().client;
		await client.set(maintenance.queue.toKey(`${jobId}:lock`), 'original-token');
		job.token = 'original-token';
		const mutation = await maintenance.beginMutation(job);
		await client.del(maintenance.queue.toKey(`${jobId}:lock`));
		await job.remove();

		await expect(maintenance.enqueue({ operation: 'reindex' }, null)).rejects.toMatchObject({ code: 'SEARCH_INDEX_RECOVERY_REQUIRED', jobId });
		await expect(maintenance.beginMutation(job)).rejects.toThrow(/lost.*lock/i);
		await maintenance.recordTask(mutation, 0);
		expect(await maintenance.getPendingMutation()).toMatchObject({ ...mutation, taskUid: 0 });
		await expect(maintenance.releaseMutation(job, mutation)).rejects.toThrow(/lost.*lock/i);
		await expect(maintenance.enqueue({ operation: 'reindex' }, null)).rejects.toMatchObject({ code: 'SEARCH_INDEX_RECOVERY_REQUIRED' });
	});

	test('ロックを失った実行は後任の照合中も後処理中も予約を変更できない', async () => {
		const { jobId } = await maintenance.enqueue({ operation: 'reindex' }, null);
		const job = (await maintenance.queue.getJob(jobId))!;
		const client = await maintenance.queue.getBackend().client;
		const lockKey = maintenance.queue.toKey(`${jobId}:lock`);
		job.token = 'first';
		await client.set(lockKey, job.token);
		const batch = await maintenance.beginMutation(job, ['note']);
		await maintenance.recordTask(batch, 0);
		const next = (await maintenance.queue.getJob(jobId))!;
		next.token = 'second';
		await client.set(lockKey, next.token);

		await expect(maintenance.markBatchSucceeded(job, batch, 0)).rejects.toThrow(/lost.*lock/i);
		await expect(maintenance.markBatchSucceeded(next, batch, 1)).rejects.toThrow();
		await maintenance.markBatchSucceeded(next, batch, 0);
		await expect(maintenance.releaseMutation(job, batch)).rejects.toThrow(/lost.*lock/i);
		await maintenance.releaseUnsubmittedMutation(batch);
		expect(await maintenance.getPendingMutation()).toMatchObject({ id: batch.id, batchSucceeded: true });

		const cleanup = await maintenance.beginCleanup(next, batch);
		await expect(maintenance.releaseMutation(job, batch)).rejects.toThrow(/lost.*lock/i);
		await expect(maintenance.releaseMutation(next, batch)).rejects.toThrow();
		await maintenance.releaseUnsubmittedMutation(cleanup);
		expect(await maintenance.getPendingMutation()).toMatchObject({ id: cleanup.id, cleanup: true });
	});

	test('実行中の予約は重複扱いとなり、正常終了直後には新しい要求を受け付ける', async () => {
		const { jobId } = await maintenance.enqueue({ operation: 'reset' }, null);
		const job = (await maintenance.queue.getJob(jobId))!;
		const client = await maintenance.queue.getBackend().client;
		const lockKey = maintenance.queue.toKey(`${jobId}:lock`);
		job.token = 'owner';
		await client.set(lockKey, job.token);
		const mutation = await maintenance.beginMutation(job);
		await maintenance.recordTask(mutation, 0);
		await expect(maintenance.enqueue({ operation: 'reset' }, null)).rejects.toMatchObject({ code: 'ALREADY_RUNNING', jobId });

		// Queue completion immediately after the first Redis read. A second read would
		// see no deduplication key and incorrectly report a stale reservation.
		const request = maintenance.enqueue({ operation: 'reset' }, null);
		await Promise.resolve();
		await Promise.all([
			expect(request).rejects.toMatchObject({ code: 'ALREADY_RUNNING', jobId }),
			client.del(maintenance.queue.toKey('pending-mutation'), `${maintenance.queue.keys.de}:${job.deduplicationId}`, lockKey),
		]);
		await job.remove();
		await expect(maintenance.enqueue({ operation: 'reset' }, null)).resolves.toHaveProperty('jobId');
	});

	test('タスクIDがあっても再インデックスの書き込みが未確認なら新しいジョブを拒否する', async () => {
		const { jobId } = await maintenance.enqueue({ operation: 'reindex' }, null);
		const job = (await maintenance.queue.getJob(jobId))!;
		const client = await maintenance.queue.getBackend().client;
		const lockKey = maintenance.queue.toKey(`${jobId}:lock`);
		job.token = 'original-token';
		await client.set(lockKey, job.token);
		const mutation = await maintenance.beginMutation(job, ['note']);
		await maintenance.recordTask(mutation, 0);
		await client.del(lockKey);
		await job.remove();

		await expect(maintenance.enqueue({ operation: 'reset' }, null)).rejects.toMatchObject({ code: 'SEARCH_INDEX_RECOVERY_REQUIRED', jobId });
	});

	test('別のジョブが後処理を引き継いでも、元の再インデックスジョブのIDを保持する', async () => {
		const { jobId } = await maintenance.enqueue({ operation: 'reset' }, null);
		const job = (await maintenance.queue.getJob(jobId))!;
		const client = await maintenance.queue.getBackend().client;
		const mutationKey = maintenance.queue.toKey('pending-mutation');
		const lockKey = maintenance.queue.toKey(`${jobId}:lock`);
		job.token = 'replacement-worker';
		await client.set(lockKey, job.token);

		try {
			const original = { jobId: 'previous-reindex', id: randomUUID(), taskUid: 0, noteIds: ['deleted'] };
			await client.hset(mutationKey, { ...original, noteIds: JSON.stringify(original.noteIds) });

			const cleanup = await maintenance.beginCleanup(job, original);

			expect(cleanup.jobId).toBe(original.jobId);
			expect(await maintenance.getPendingMutation()).toMatchObject({
				jobId: original.jobId, noteIds: original.noteIds, cleanup: true, taskUid: undefined,
			});
		} finally {
			await client.del(lockKey);
		}
	});
});
