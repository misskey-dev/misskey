/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import { randomUUID } from 'node:crypto';
import { Queue } from 'bullmq';
import { QUEUE, baseQueueOptions } from './const.js';
import type { Config } from '@/config.js';
import type { Job, RedisClient } from 'bullmq';
import type { SearchIndexMaintenanceJobData, SearchIndexMaintenanceRequest, ThinUser } from './types.js';

export class SearchIndexMaintenanceError extends Error {
	constructor(
		public readonly code: 'MEILISEARCH_NOT_ACTIVE' | 'ALREADY_RUNNING' | 'INVALID_PARAM' | 'SEARCH_INDEX_RECOVERY_REQUIRED',
		message: string,
		public readonly jobId?: string,
	) {
		super(message);
	}
}

export type SearchIndexMutation = {
	jobId: string;
	id: string;
	taskUid?: number;
	noteIds?: string[];
	cleanup?: boolean;
	batchSucceeded?: boolean;
};

const deduplicationId = 'meilisearch-note-index-maintenance';
const mutationFields = ['jobId', 'id', 'taskUid', 'noteIds', 'cleanup', 'batchSucceeded'];

function isValidTaskUid(uid: number): boolean {
	return Number.isSafeInteger(uid) && uid >= 0;
}

// Completion releases the reservation before BullMQ removes its deduplication key.
// Read both together so an already completed write never looks unresolved.
const readMaintenanceState = `
return {redis.call('GET', KEYS[2]), redis.call('HMGET', KEYS[1], unpack(ARGV))}
`;

// Check the BullMQ lease and reserve the write in one Redis operation. The reservation
// has no expiry: even a stalled worker can resume immediately before sending the request.
const beginMutation = `
if redis.call('GET', KEYS[2]) ~= ARGV[1] then return -1 end
if ARGV[5] == '' then
  if redis.call('EXISTS', KEYS[1]) ~= 0 then return 0 end
  redis.call('HSET', KEYS[1], 'jobId', ARGV[2], 'id', ARGV[3])
  if ARGV[4] ~= '' then redis.call('HSET', KEYS[1], 'noteIds', ARGV[4]) end
else
  if redis.call('HGET', KEYS[1], 'id') ~= ARGV[5] then return 0 end
  redis.call('HSET', KEYS[1], 'id', ARGV[3], 'cleanup', '1')
  redis.call('HDEL', KEYS[1], 'taskUid', 'batchSucceeded')
end
return 1
`;

const recordTask = `
if redis.call('HGET', KEYS[1], 'id') ~= ARGV[1] then return 0 end
redis.call('HSET', KEYS[1], 'taskUid', ARGV[2])
return 1
`;

const rollbackCleanup = `
if redis.call('HGET', KEYS[1], 'id') ~= ARGV[1] or
   redis.call('HGET', KEYS[1], 'cleanup') ~= '1' or
   redis.call('HEXISTS', KEYS[1], 'taskUid') ~= 0 then return 0 end
redis.call('HSET', KEYS[1], 'id', ARGV[2], 'taskUid', ARGV[3], 'batchSucceeded', '1')
redis.call('HDEL', KEYS[1], 'cleanup')
return 1
`;

const markBatchSucceeded = `
if redis.call('GET', KEYS[2]) ~= ARGV[1] then return -1 end
if redis.call('HGET', KEYS[1], 'id') ~= ARGV[2] or
   redis.call('HGET', KEYS[1], 'taskUid') ~= ARGV[3] or
   redis.call('HEXISTS', KEYS[1], 'noteIds') == 0 or
   redis.call('HGET', KEYS[1], 'cleanup') == '1' then return 0 end
redis.call('HSET', KEYS[1], 'batchSucceeded', '1')
return 1
`;

const releaseMutation = `
if redis.call('GET', KEYS[2]) ~= ARGV[1] then return -1 end
if redis.call('HGET', KEYS[1], 'id') ~= ARGV[2] then return 0 end
return redis.call('DEL', KEYS[1])
`;

// Only the submitter knows that no request was accepted, even if it has lost its lock.
const releaseUnsubmittedMutation = `
if redis.call('HGET', KEYS[1], 'id') ~= ARGV[1] or
   redis.call('HGET', KEYS[1], 'cleanup') == '1' or
   redis.call('HEXISTS', KEYS[1], 'taskUid') ~= 0 then return 0 end
return redis.call('DEL', KEYS[1])
`;

export class SearchIndexMaintenanceQueue {
	private readonly mutationKey: string;
	private redisClient?: Promise<RedisClient>;

	constructor(
		private readonly config: Config,
		public readonly queue = new Queue<SearchIndexMaintenanceJobData>(QUEUE.SEARCH_INDEX_MAINTENANCE, baseQueueOptions(config, QUEUE.SEARCH_INDEX_MAINTENANCE)),
	) {
		this.mutationKey = queue.toKey('pending-mutation');
	}

	public static forCli(config: Config): SearchIndexMaintenanceQueue {
		const options = baseQueueOptions(config, QUEUE.SEARCH_INDEX_MAINTENANCE);
		const queue = new Queue<SearchIndexMaintenanceJobData>(QUEUE.SEARCH_INDEX_MAINTENANCE, {
			...options,
			connection: {
				...config.redisForJobQueue,
				keyPrefix: undefined,
				connectTimeout: 5_000,
				commandTimeout: 5_000,
				socketTimeout: 5_000,
				enableOfflineQueue: false,
				retryStrategy: () => null,
			},
		});
		return new SearchIndexMaintenanceQueue(config, queue);
	}

	public async enqueue(request: SearchIndexMaintenanceRequest, actor: ThinUser | null): Promise<{ jobId: string }> {
		if (this.config.fulltextSearch?.provider !== 'meilisearch' || !this.config.meilisearch) {
			throw new SearchIndexMaintenanceError('MEILISEARCH_NOT_ACTIVE', 'Meilisearch provider is not active.');
		}

		if (request.operation === 'reindex') {
			const { sinceDate, untilDate } = request;
			const isValidDate = (date: number | null | undefined) => date == null
				|| (Number.isSafeInteger(date) && Math.abs(date) <= 8_640_000_000_000_000);
			if (!isValidDate(sinceDate) || !isValidDate(untilDate) || (sinceDate != null && untilDate != null && sinceDate >= untilDate)) {
				throw new SearchIndexMaintenanceError('INVALID_PARAM', 'Provide valid timestamps with sinceDate earlier than untilDate.');
			}
		}

		const client = await this.getClient();
		const [current, fields]: [string | null, (string | null)[]] = await client.runCommand('misskeyReadSearchMaintenanceState', [
			this.mutationKey, `${this.queue.keys.de}:${deduplicationId}`, ...mutationFields,
		]);
		if (current != null) throw this.alreadyRunning(current);

		const pending = this.parseMutation(fields);
		if (pending != null && !pending.batchSucceeded) {
			throw new SearchIndexMaintenanceError(
				'SEARCH_INDEX_RECOVERY_REQUIRED',
				'A previous Meilisearch write could not be verified. See docs/meilisearch-maintenance.md before retrying.',
				pending.jobId,
			);
		}

		const jobId = randomUUID();
		const job = await this.queue.add(request.operation === 'reset' ? 'resetNoteIndex' : 'reIndexNotes', {
			...request,
			actor: actor == null ? null : { id: actor.id },
		}, {
			jobId,
			deduplication: { id: deduplicationId },
			removeOnComplete: { age: 3600 * 24 * 7 },
			removeOnFail: { age: 3600 * 24 * 30 },
		});
		if (job.id !== jobId) throw this.alreadyRunning(job.id);

		return { jobId };
	}

	private alreadyRunning(jobId: string | undefined): SearchIndexMaintenanceError {
		return new SearchIndexMaintenanceError('ALREADY_RUNNING', 'A Meilisearch maintenance job is already queued or running.', jobId);
	}

	private getClient(): Promise<RedisClient> {
		return this.redisClient ??= this.queue.getBackend().client.then(client => {
			client.defineCommand('misskeyReadSearchMaintenanceState', { numberOfKeys: 2, lua: readMaintenanceState });
			client.defineCommand('misskeyBeginSearchMutation', { numberOfKeys: 2, lua: beginMutation });
			client.defineCommand('misskeyRecordSearchTask', { numberOfKeys: 1, lua: recordTask });
			client.defineCommand('misskeyRollbackSearchCleanup', { numberOfKeys: 1, lua: rollbackCleanup });
			client.defineCommand('misskeyMarkSearchBatchSucceeded', { numberOfKeys: 2, lua: markBatchSucceeded });
			client.defineCommand('misskeyReleaseSearchMutation', { numberOfKeys: 2, lua: releaseMutation });
			client.defineCommand('misskeyReleaseUnsubmittedSearchMutation', { numberOfKeys: 1, lua: releaseUnsubmittedMutation });
			return client;
		});
	}

	public async getPendingMutation(): Promise<SearchIndexMutation | null> {
		const client = await this.getClient();
		return this.parseMutation(await client.hmget(this.mutationKey, ...mutationFields));
	}

	private parseMutation([jobId, id, taskUid, noteIds, cleanup, batchSucceeded]: (string | null)[]): SearchIndexMutation | null {
		if (jobId == null && id == null && taskUid == null) return null;
		// Older workers could store an absent ID as an empty string. Task 0 is a real task.
		const uid = taskUid == null || taskUid.trim() === '' ? undefined : Number(taskUid);
		if (!jobId || !id || (uid != null && (!isValidTaskUid(uid) || String(uid) !== taskUid))) {
			throw new Error('Invalid Meilisearch write reservation. Check the pending-mutation Redis hash.');
		}

		const ids: unknown = noteIds == null ? undefined : JSON.parse(noteIds);
		if (ids != null && (!Array.isArray(ids) || !ids.every((id: unknown): id is string => typeof id === 'string'))) {
			throw new Error('Invalid note IDs in the pending Meilisearch write reservation.');
		}

		return {
			jobId,
			id,
			taskUid: uid,
			noteIds: ids ?? undefined,
			cleanup: cleanup === '1',
			batchSucceeded: batchSucceeded === '1' && cleanup !== '1' && uid != null && ids != null,
		};
	}

	public async beginMutation(job: Job<SearchIndexMaintenanceJobData>, noteIds?: string[]): Promise<SearchIndexMutation> {
		return await this.reserveMutation(job, noteIds);
	}

	public async beginCleanup(job: Job<SearchIndexMaintenanceJobData>, previous: SearchIndexMutation): Promise<SearchIndexMutation> {
		return await this.reserveMutation(job, previous.noteIds, previous);
	}

	private async reserveMutation(job: Job<SearchIndexMaintenanceJobData>, noteIds?: string[], previous?: SearchIndexMutation): Promise<SearchIndexMutation> {
		if (job.id == null || !job.token) throw new Error('Lost the BullMQ job lock before sending a Meilisearch write.');

		const client = await this.getClient();
		const mutation: SearchIndexMutation = { jobId: previous?.jobId ?? job.id, id: randomUUID(), noteIds, cleanup: previous != null };
		const result = await client.runCommand('misskeyBeginSearchMutation', [
			this.mutationKey, this.queue.toKey(`${job.id}:lock`), job.token, job.id, mutation.id,
			noteIds == null ? '' : JSON.stringify(noteIds), previous?.id ?? '',
		]);
		if (result === -1) throw new Error('Lost the BullMQ job lock before sending a Meilisearch write.');
		if (result !== 1) throw new Error('A previous Meilisearch write is still unresolved.');

		return mutation;
	}

	public async rollbackUnsubmittedCleanup(cleanup: SearchIndexMutation, batchTaskUid: number): Promise<void> {
		const client = await this.getClient();
		// Preserve the batch's job and note IDs, and keep the older reservation IDs fenced.
		await client.runCommand('misskeyRollbackSearchCleanup', [this.mutationKey, cleanup.id, randomUUID(), batchTaskUid]);
	}

	public async recordTask(mutation: SearchIndexMutation, taskUid: number): Promise<void> {
		// An invalid receipt leaves submission uncertain. Keep the reservation without a task ID.
		if (!isValidTaskUid(taskUid)) throw new Error('Invalid Meilisearch task ID. See docs/meilisearch-maintenance.md before retrying.');

		const client = await this.getClient();
		const result = await client.runCommand('misskeyRecordSearchTask', [this.mutationKey, mutation.id, taskUid]);
		if (result !== 1) throw new Error(`Lost the Meilisearch write reservation for task ${taskUid}.`);
	}

	public async releaseUnsubmittedMutation(mutation: SearchIndexMutation): Promise<void> {
		const client = await this.getClient();
		await client.runCommand('misskeyReleaseUnsubmittedSearchMutation', [this.mutationKey, mutation.id]);
	}

	public async markBatchSucceeded(job: Job<SearchIndexMaintenanceJobData>, mutation: SearchIndexMutation, taskUid: number): Promise<void> {
		await this.updateOwnedMutation(job, mutation, 'misskeyMarkSearchBatchSucceeded', taskUid);
	}

	public async releaseMutation(job: Job<SearchIndexMaintenanceJobData>, mutation: SearchIndexMutation): Promise<void> {
		await this.updateOwnedMutation(job, mutation, 'misskeyReleaseSearchMutation');
	}

	private async updateOwnedMutation(
		job: Job<SearchIndexMaintenanceJobData>, mutation: SearchIndexMutation,
		command: 'misskeyMarkSearchBatchSucceeded' | 'misskeyReleaseSearchMutation', taskUid?: number,
	): Promise<void> {
		if (job.id == null || !job.token) throw new Error('Lost the BullMQ job lock during Meilisearch maintenance.');
		const client = await this.getClient();
		const result = await client.runCommand(command, [
			this.mutationKey, this.queue.toKey(`${job.id}:lock`), job.token, mutation.id, taskUid ?? '',
		]);
		if (result === -1) throw new Error('Lost the BullMQ job lock during Meilisearch maintenance.');
		if (result !== 1) throw new Error('Lost the Meilisearch write reservation.');
	}
}
