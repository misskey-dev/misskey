/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */

process.env.NODE_ENV = 'test';

import { afterAll, beforeAll, describe, test, expect, vi } from 'vitest';
import { Test } from '@nestjs/testing';
import { GlobalModule } from '@/GlobalModule.js';
import { DI } from '@/di-symbols.js';
import { MiMeta } from '@/models/Meta.js';
import { MetaService } from '@/core/MetaService.js';
import { CoreModule } from '@/core/CoreModule.js';
import type { Config } from '@/config.js';
import type { TestingModule } from '@nestjs/testing';
import type { Redis } from 'ioredis';
import type { DataSource } from 'typeorm';

describe('MetaService', () => {
	let app: TestingModule;
	let metaService: MetaService;

	beforeAll(async () => {
		app = await Test.createTestingModule({
			imports: [
				GlobalModule,
				CoreModule,
			],
		}).compile();

		app.enableShutdownHooks();

		metaService = app.get<MetaService>(MetaService, { strict: false });

		// Make it cached
		await metaService.fetch();
	});

	afterAll(async () => {
		await app.close();
	});

	test('fetch (cache)', async () => {
		const db = app.get<DataSource>(DI.db);
		const spy = vi.spyOn(db, 'transaction');

		const result = await metaService.fetch();

		expect(result.id).toBe('x');
		expect(spy).toHaveBeenCalledTimes(0);
	});

	test('fetch (force)', async () => {
		const db = app.get<DataSource>(DI.db);
		const spy = vi.spyOn(db, 'transaction');

		const result = await metaService.fetch(true);

		expect(result.id).toBe('x');
		expect(spy).toHaveBeenCalledTimes(1);
	});

	test('updates both the injected meta and the cached meta through a single Redis listener', async () => {
		const redis = app.get<Redis>(DI.redisForSub);
		const meta = app.get<MiMeta>(DI.meta);
		const after = { ...meta, name: 'Updated' };

		expect(redis.listenerCount('messageBuffer')).toBe(1);
		const channel = app.get<Config>(DI.config).redisEventChannels.internal;
		redis.emit('messageBuffer', Buffer.from(channel), Buffer.from(JSON.stringify({
			channel: 'internal',
			message: { type: 'metaUpdated', body: { after } },
		})));

		expect(meta.name).toBe('Updated');
		expect((await metaService.fetch()).name).toBe('Updated');
	});

	test('fetch(true) creates the initial record when meta is empty', async () => {
		const metas = app.get<DataSource>(DI.db).getRepository(MiMeta);
		await metas.clear();

		const result = await metaService.fetch(true);

		expect(result.id).toBe('x');
		expect(await metas.countBy({ id: 'x' })).toBe(1);
	});

	test('update creates the initial record with the requested settings when meta is empty', async () => {
		const metas = app.get<DataSource>(DI.db).getRepository(MiMeta);
		await metas.clear();

		await metaService.update({ name: 'test instance' });

		expect(await metas.findOneByOrFail({ id: 'x' })).toMatchObject({ name: 'test instance' });
	});
});
