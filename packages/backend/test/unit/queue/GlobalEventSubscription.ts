/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import { Test } from '@nestjs/testing';
import { expect, test, vi } from 'vitest';
import type { Config } from '@/config.js';
import { GlobalEventPublishService } from '@/core/GlobalEventPublishService.js';
import { GlobalEventSubscribeService } from '@/core/GlobalEventSubscribeService.js';
import { DI } from '@/di-symbols.js';
import { QueueProcessorModule } from '@/queue/QueueProcessorModule.js';
import type { Redis } from 'ioredis';

test('the queue worker receives only internal events from Redis', async () => {
	const app = await Test.createTestingModule({ imports: [QueueProcessorModule] }).compile();
	try {
		await app.init();
		const publisher = app.get(GlobalEventPublishService);
		const received = vi.fn();
		const internal = vi.fn();
		app.get<Redis>(DI.redisForSub).on('messageBuffer', received);
		app.get(GlobalEventSubscribeService).subscribeInternal(internal);

		// 同じ接続で順に発行し、後続の内部イベントが届いた時点で Redis からの受信内容を確認する。
		const body = { id: 'token', userId: 'alice' };
		publisher.publishMainStream('alice', 'readAllNotifications');
		publisher.publishInternalEvent('accessTokenRevoked', body);

		await vi.waitFor(() => expect(internal).toHaveBeenCalledExactlyOnceWith({ type: 'accessTokenRevoked', body }));
		expect(received).toHaveBeenCalledExactlyOnceWith(Buffer.from(app.get<Config>(DI.config).redisEventChannels.internal), expect.any(Buffer));
	} finally {
		await app.close();
	}
});
