/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import { describe, expect, test, vi } from 'vitest';
import * as Bull from 'bullmq';
import { EntityNotFoundError } from 'typeorm';
import { DeliverProcessorService } from '@/queue/processors/DeliverProcessorService.js';
import { MiUser, MiUserKeypair } from '@/models/_.js';

describe('DeliverProcessorService', () => {
	function setup(error: unknown) {
		const instance = { id: 'i', host: 'example.com', isNotResponding: false, notRespondingSince: null, suspensionState: 'none' };
		const federatedInstanceService = {
			fetch: vi.fn(async () => instance),
			fetchOrRegister: vi.fn(async () => instance),
			update: vi.fn(),
		};
		const utilityService = {
			isFederationAllowedUri: () => true,
			toPuny: (h: string) => h,
			isDeliverSuspendedSoftware: () => false,
		};
		const apRequestService = {
			signedPost: vi.fn(async () => {
				throw error;
			}),
		};
		const chart = { deliverFail: vi.fn(), deliverSucc: vi.fn(), deliverd: vi.fn(), requestSent: vi.fn() };
		const queueLoggerService = { logger: { createSubLogger: () => ({}) } };

		const service = new DeliverProcessorService(
			{ enableStatsForFederatedInstances: false, enableChartsForFederatedInstances: false } as any,
			{ find: async () => [] } as any,
			utilityService as any,
			federatedInstanceService as any,
			{} as any,
			apRequestService as any,
			chart as any,
			chart as any,
			chart as any,
			queueLoggerService as any,
		);

		const job = {
			data: {
				user: { id: 'deleted' },
				content: '{}',
				digest: 'x',
				to: 'https://example.com/inbox',
				isSharedInbox: true,
			},
		} as unknown as Bull.Job<any>;

		return { service, job, chart };
	}

	test('does not retry when the actor keypair no longer exists', async () => {
		const { service, job, chart } = setup(new EntityNotFoundError(MiUserKeypair, { userId: 'deleted' }));

		const result = service.process(job);
		await expect(result).rejects.toBeInstanceOf(Bull.UnrecoverableError);
		await expect(result).rejects.toThrow('user keypair not found: deleted');
		expect(chart.deliverFail).not.toHaveBeenCalled();
		expect(chart.deliverd).not.toHaveBeenCalled();
	});

	test('keeps the retryable path for a missing entity other than the keypair', async () => {
		const { service, job, chart } = setup(new EntityNotFoundError(MiUser, { id: 'x' }));

		const result = service.process(job);
		await expect(result).rejects.not.toBeInstanceOf(Bull.UnrecoverableError);
		await expect(result).rejects.toBeInstanceOf(EntityNotFoundError);
		expect(chart.deliverFail).toHaveBeenCalled();
	});

	test('keeps the retryable path for generic errors', async () => {
		const { service, job, chart } = setup(new Error('boom'));

		const result = service.process(job);
		await expect(result).rejects.not.toBeInstanceOf(Bull.UnrecoverableError);
		expect(chart.deliverFail).toHaveBeenCalled();
	});
});
