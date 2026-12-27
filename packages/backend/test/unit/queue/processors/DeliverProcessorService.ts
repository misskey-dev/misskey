/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import { describe, expect, test, vi } from 'vitest';
import * as Bull from 'bullmq';
import { EntityNotFoundError } from 'typeorm';
import { DeliverProcessorService } from '@/queue/processors/DeliverProcessorService.js';
import { MiUserKeypair } from '@/models/_.js';

describe('DeliverProcessorService', () => {
	test('does not retry when the actor keypair no longer exists', async () => {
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
				throw new EntityNotFoundError(MiUserKeypair, { userId: 'deleted' });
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

		await expect(service.process(job)).rejects.toBeInstanceOf(Bull.UnrecoverableError);
	});
});
