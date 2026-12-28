/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import { afterEach, describe, expect, test, vi } from 'vitest';

describe('process dependencies', () => {
	afterEach(() => {
		vi.doUnmock('@/core/WebAuthnService.js');
		vi.doUnmock('@/core/activitypub/ApInboxService.js');
		vi.resetModules();
	});

	test('loading the queue worker does not load WebAuthn', async () => {
		const loadWebAuthn = vi.fn(() => ({ WebAuthnService: class {} }));
		vi.doMock('@/core/WebAuthnService.js', loadWebAuthn);

		await import('@/queue/QueueProcessorModule.js');
		expect(loadWebAuthn).not.toHaveBeenCalled();
	});

	test('loading the server does not load the ActivityPub inbox processor', async () => {
		const loadApInbox = vi.fn(() => ({ ApInboxService: class {} }));
		vi.doMock('@/core/activitypub/ApInboxService.js', loadApInbox);

		await import('@/MainModule.js');
		expect(loadApInbox).not.toHaveBeenCalled();
	});
});
