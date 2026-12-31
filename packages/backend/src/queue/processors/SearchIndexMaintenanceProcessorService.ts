/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import { Injectable } from '@nestjs/common';
import { MeilisearchApiError } from 'meilisearch';
import { MeilisearchTaskFailedError, SearchService } from '@/core/SearchService.js';
import { NotificationService } from '@/core/NotificationService.js';
import { bindThis } from '@/decorators.js';
import { SearchIndexMaintenanceQueue } from '../SearchIndexMaintenanceQueue.js';
import { QueueLoggerService } from '../QueueLoggerService.js';
import type { Job } from 'bullmq';
import type { RunSearchIndexMutation } from '@/core/SearchService.js';
import type Logger from '@/logger.js';
import type { SearchIndexMutation } from '../SearchIndexMaintenanceQueue.js';
import type { SearchIndexMaintenanceJobData } from '../types.js';

function isResetMutationForJob(mutation: SearchIndexMutation, job: Job<SearchIndexMaintenanceJobData>): boolean {
	return job.data.operation === 'reset' && mutation.jobId === job.id && mutation.noteIds == null && !mutation.cleanup;
}

// Only accept explicit Meilisearch rejections before a task could have been queued.
// A proxy error or an interrupted response does not establish that the write was rejected.
function isSubmissionRejected(error: unknown): boolean {
	if (!(error instanceof MeilisearchApiError)) return false;
	const code = error.cause?.code;
	switch (error.response.status) {
		case 400: return code === 'missing_payload' || code === 'malformed_payload';
		case 401: return code === 'missing_authorization_header';
		case 403: return code === 'invalid_api_key';
		case 413: return code === 'payload_too_large';
		case 415: return code === 'invalid_content_type' || code === 'missing_content_type';
		default: return false;
	}
}

@Injectable()
export class SearchIndexMaintenanceProcessorService {
	private readonly logger: Logger;

	constructor(
		private searchService: SearchService,
		private maintenanceQueue: SearchIndexMaintenanceQueue,
		private notificationService: NotificationService,
		queueLoggerService: QueueLoggerService,
	) {
		this.logger = queueLoggerService.logger.createSubLogger('meilisearch-maintenance');
	}

	@bindThis
	public async process(job: Job<SearchIndexMaintenanceJobData>, signal?: AbortSignal): Promise<string> {
		const data = job.data;
		const jobId = String(job.id);
		this.logger.info(`Starting ${job.name} (${jobId}, actor=${data.actor?.id ?? 'CLI'})`);

		signal?.throwIfAborted();
		const pending = await this.maintenanceQueue.getPendingMutation();
		if (pending != null) {
			if (pending.taskUid == null) {
				throw new Error('A Meilisearch write may have been submitted. See docs/meilisearch-maintenance.md before retrying.');
			}
			await this.finishMutation(job, pending, pending.taskUid, signal);
		}

		if (data.operation === 'reset') {
			const taskUid = pending?.taskUid != null && isResetMutationForJob(pending, job)
				? pending.taskUid
				: await this.resetIndex(job, signal);
			return `Cleared the Meilisearch note index (task ${taskUid}).`;
		}

		const indexedCount = await this.searchService.reIndexNotes({
			sinceDate: data.sinceDate,
			untilDate: data.untilDate,
			runMutation: (submit, noteIds) => this.runMutation(job, submit, signal, noteIds),
			onBatch: async count => await job.updateProgress({ indexedCount: count }),
		});
		return `Re-indexed ${indexedCount} notes.`;
	}

	public notifyResult(job: Job<SearchIndexMaintenanceJobData> | undefined, status: 'completed' | 'failed'): void {
		if (job?.id == null || job.data.actor == null) return;
		this.notificationService.createNotification(job.data.actor.id, 'searchIndexMaintenance', {
			jobId: job.id,
			operation: job.data.operation,
			status,
		});
	}

	private async resetIndex(job: Job<SearchIndexMaintenanceJobData>, signal?: AbortSignal): Promise<number> {
		if (job.data.taskUid != null) {
			await this.searchService.waitForMeilisearchTask(job.data.taskUid, signal);
			return job.data.taskUid;
		}

		if (job.attemptsStarted > 1) {
			throw new Error('The Meilisearch reset was interrupted before its task was recorded.');
		}

		return await this.searchService.clearNoteIndex(submit => this.runMutation(job, submit, signal));
	}

	private async runMutation(
		job: Job<SearchIndexMaintenanceJobData>, submit: () => Promise<number>, signal?: AbortSignal, noteIds?: string[],
	): ReturnType<RunSearchIndexMutation> {
		signal?.throwIfAborted();
		const mutation = await this.maintenanceQueue.beginMutation(job, noteIds);
		const taskUid = await this.submitMutation(mutation, submit, signal);
		const indexedCount = await this.finishMutation(job, mutation, taskUid, signal);
		return { taskUid, indexedCount };
	}

	private async submitMutation(
		mutation: SearchIndexMutation, submit: () => Promise<number>, signal?: AbortSignal, batchTaskUid?: number,
	): Promise<number> {
		const rollback = () => batchTaskUid == null
			? this.maintenanceQueue.releaseUnsubmittedMutation(mutation)
			: this.maintenanceQueue.rollbackUnsubmittedCleanup(mutation, batchTaskUid);

		// Cancellation is only proof of non-submission before calling submit().
		if (signal?.aborted) {
			await rollback();
			signal.throwIfAborted();
		}

		let taskUid: number;
		try {
			taskUid = await submit();
		} catch (err) {
			if (isSubmissionRejected(err)) {
				await rollback().catch(rollbackError => {
					this.logger.error('Failed to roll back a rejected Meilisearch write.', { rollbackError });
				});
			}
			throw err;
		}
		await this.maintenanceQueue.recordTask(mutation, taskUid);
		return taskUid;
	}

	private async finishMutation(job: Job<SearchIndexMaintenanceJobData>, mutation: SearchIndexMutation, taskUid: number, signal?: AbortSignal): Promise<number | undefined> {
		if (isResetMutationForJob(mutation, job)) {
			// If the job stalls after releasing the reservation, its next owner can still find the original reset.
			await job.updateData({ ...job.data, taskUid });
		}

		try {
			if (!mutation.batchSucceeded) {
				await this.searchService.waitForMeilisearchTask(taskUid, signal);
			}
		} catch (err) {
			// A failed cleanup leaves the deleted documents unreconciled.
			if (err instanceof MeilisearchTaskFailedError && !mutation.cleanup) {
				await this.maintenanceQueue.releaseMutation(job, mutation);
			}
			throw err;
		}
		let indexedCount: number | undefined;
		let completed = mutation;
		if (mutation.noteIds != null && !mutation.cleanup) {
			if (!mutation.batchSucceeded) {
				await this.maintenanceQueue.markBatchSucceeded(job, mutation, taskUid);
			}
			indexedCount = await this.searchService.reconcileIndexedNotes(mutation.noteIds, async submit => {
				signal?.throwIfAborted();
				const cleanup = await this.maintenanceQueue.beginCleanup(job, mutation);
				const cleanupTaskUid = await this.submitMutation(cleanup, submit, signal, taskUid);
				await this.searchService.waitForMeilisearchTask(cleanupTaskUid, signal);
				completed = cleanup;
				return { taskUid: cleanupTaskUid };
			});
		}
		await this.maintenanceQueue.releaseMutation(job, completed);
		return indexedCount;
	}
}
