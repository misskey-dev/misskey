/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import { describe, expect, test } from 'vitest';
import { mockDeep } from 'vitest-mock-extended';
import { SearchIndexMaintenanceProcessorService } from '@/queue/processors/SearchIndexMaintenanceProcessorService.js';
import type { Job } from 'bullmq';
import type { NotificationService } from '@/core/NotificationService.js';
import type { SearchService } from '@/core/SearchService.js';
import type { QueueLoggerService } from '@/queue/QueueLoggerService.js';
import type { SearchIndexMaintenanceQueue } from '@/queue/SearchIndexMaintenanceQueue.js';
import type { SearchIndexMaintenanceJobData } from '@/queue/types.js';

describe('SearchIndexMaintenanceProcessorService', () => {
	function setup() {
		const notifications = mockDeep<NotificationService>();
		const processor = new SearchIndexMaintenanceProcessorService(
			mockDeep<SearchService>(),
			mockDeep<SearchIndexMaintenanceQueue>(),
			notifications,
			mockDeep<QueueLoggerService>(),
		);
		return { processor, notifications };
	}

	test.each([
		['reindex', 'completed'],
		['reindex', 'failed'],
		['reset', 'completed'],
		['reset', 'failed'],
	] as const)('notifies the requester when %s is %s', (operation, status) => {
		const { processor, notifications } = setup();
		const job = mockDeep<Job<SearchIndexMaintenanceJobData>>({
			id: 'job-id',
			data: { operation, actor: { id: 'requester-id' } },
		});

		processor.notifyResult(job, status);

		expect(notifications.createNotification).toHaveBeenCalledExactlyOnceWith('requester-id', 'searchIndexMaintenance', {
			jobId: 'job-id',
			operation,
			status,
		});
	});

	test('skips notifications for CLI jobs and failure events without a job', () => {
		const { processor, notifications } = setup();
		const job = mockDeep<Job<SearchIndexMaintenanceJobData>>({
			id: 'job-id',
			data: { operation: 'reset', actor: null },
		});

		processor.notifyResult(job, 'completed');
		processor.notifyResult(undefined, 'failed');

		expect(notifications.createNotification).not.toHaveBeenCalled();
	});
});
