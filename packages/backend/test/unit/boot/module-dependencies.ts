/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import { afterEach, describe, expect, test, vi } from 'vitest';

describe('process dependencies', () => {
	const serverOnlyModules = [
		'@/core/WebAuthnService.js',
		'@/core/ChatService.js',
		'@/core/entities/ChatEntityService.js',
		'@/core/ReversiService.js',
		'@/core/entities/ReversiGameEntityService.js',
		'misskey-reversi',
		'@/models/ServerRepositoryModule.js',
	];

	afterEach(() => {
		for (const id of serverOnlyModules) vi.doUnmock(id);
		vi.doUnmock('@/core/activitypub/ApInboxService.js');
		vi.resetModules();
	});

	test('loading the queue worker does not load server-only dependencies', async () => {
		for (const id of serverOnlyModules) {
			vi.doMock(id, () => {
				throw new Error(`Queue worker imported ${id}`);
			});
		}

		await import('@/queue/QueueProcessorModule.js');
	});

	test('loading the server does not load the ActivityPub inbox processor', async () => {
		const loadApInbox = vi.fn(() => ({ ApInboxService: class {} }));
		vi.doMock('@/core/activitypub/ApInboxService.js', loadApInbox);

		await import('@/MainModule.js');
		expect(loadApInbox).not.toHaveBeenCalled();
	});
});
