/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import { EventEmitter } from 'node:events';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { mock, mockDeep } from 'vitest-mock-extended';
import { LessThan, type UpdateResult } from 'typeorm';
import type { Redis } from 'ioredis';
import type { FanoutTimelineService } from '@/core/FanoutTimelineService.js';
import type { AntennasRepository, MiNote, RoleAssignmentsRepository } from '@/models/_.js';
import type { MiLocalUser } from '@/models/User.js';
import type { QueueLoggerService } from '@/queue/QueueLoggerService.js';
import { loadConfig } from '@/config.js';
import { AntennaService } from '@/core/AntennaService.js';
import { GlobalEventPublishService } from '@/core/GlobalEventPublishService.js';
import { GlobalEventSubscribeService } from '@/core/GlobalEventSubscribeService.js';
import { CleanProcessorService } from '@/queue/processors/CleanProcessorService.js';
import { MiAntenna } from '@/models/Antenna.js';
import AntennaNotes from '@/server/api/endpoints/antennas/notes.js';

describe('アンテナの自動停止と再開', () => {
	const config = { ...loadConfig() };

	const note = mock<MiNote>({ id: 'note', visibility: 'public', replyId: null, channel: null });
	const author = { id: 'author', username: 'alice', host: null, isBot: false };

	const stopped = Object.assign(new MiAntenna(), {
		id: 'stopped',
		isActive: true,
		src: 'all',
		keywords: [],
		excludeKeywords: [],
	});
	const active = Object.assign(new MiAntenna(), { ...stopped, id: 'active' });
	const inactive = { ...stopped, isActive: false };

	const antennas = mock<AntennasRepository>();
	const fanout = mock<FanoutTimelineService>();
	const redis = new EventEmitter() as Redis;
	const publisher = new GlobalEventPublishService(config, redis);

	let subscriber: GlobalEventSubscribeService;
	let service: AntennaService;

	function clean() {
		const roles = mockDeep<RoleAssignmentsRepository>();
		roles.createQueryBuilder.mockReturnValue(mockDeep());
		const query = roles.createQueryBuilder();
		vi.mocked(query.where).mockReturnThis();
		vi.mocked(query.andWhere).mockReturnThis();
		vi.mocked(query.getMany).mockResolvedValue([]);

		const logger = mockDeep<QueueLoggerService>();
		logger.logger.createSubLogger.mockReturnValue(mock());

		return new CleanProcessorService(mock(), roles, logger, mock(), service).process();
	}

	beforeEach(() => {
		vi.resetAllMocks();
		config.deactivateAntennaThreshold = 1000;

		redis.publish = vi.fn(async (channel, payload) => {
			redis.emit('messageBuffer', Buffer.from(channel), Buffer.from(payload));
			return 1;
		});
		subscriber = new GlobalEventSubscribeService(redis, config);

		antennas.findBy.mockResolvedValue([stopped, active]);
		antennas.update.mockResolvedValue({ affected: 1, raw: [inactive], generatedMaps: [] });

		const timelines = mock<Redis>();
		timelines.pipeline.mockReturnValue(mock());

		service = new AntennaService(config, timelines, antennas, mock(), mock(), mock(), publisher, fanout, subscriber);
	});

	afterEach(() => {
		service.dispose();
		subscriber.onApplicationShutdown();
		vi.restoreAllMocks();
	});

	test.each([0, -1])('自動停止の閾値が %i のときはアンテナを停止しない', async threshold => {
		config.deactivateAntennaThreshold = threshold;

		await service.deactivateUnusedAntennas();

		expect(antennas.update).not.toHaveBeenCalled();
		expect(redis.publish).not.toHaveBeenCalled();
	});

	test('最終利用日時が基準日時より前のアクティブなアンテナだけを停止する', async () => {
		vi.spyOn(Date, 'now').mockReturnValue(5000);

		await service.deactivateUnusedAntennas();

		expect(antennas.update).toHaveBeenCalledExactlyOnceWith({
			isActive: true,
			lastUsedAt: LessThan(new Date(4000)),
		}, { isActive: false }, { returning: '*' });
	});

	test('一括更新の完了後、停止したアンテナごとに antennaUpdated を発行する', async () => {
		const pending = Promise.withResolvers<UpdateResult>();
		antennas.update.mockReturnValue(pending.promise);

		const cleaning = service.deactivateUnusedAntennas();
		expect(redis.publish).not.toHaveBeenCalled();

		const rows = [inactive, { ...inactive, id: 'another' }];
		pending.resolve({ affected: rows.length, raw: rows, generatedMaps: [] });
		await cleaning;

		expect(redis.publish).toHaveBeenCalledTimes(rows.length);
		for (const body of rows) {
			expect(redis.publish).toHaveBeenCalledWith(config.redisEventChannels.internal, JSON.stringify({
				channel: 'internal',
				message: { type: 'antennaUpdated', body },
			}));
		}
		expect(antennas.findBy).not.toHaveBeenCalled();
	});

	test('停止したアンテナがないときは通知しない', async () => {
		antennas.update.mockResolvedValue({ affected: 0, raw: [], generatedMaps: [] });

		await service.deactivateUnusedAntennas();

		expect(redis.publish).not.toHaveBeenCalled();
	});

	test('自動停止の更新に失敗したときは通知せず、エラーを呼び出し元に返す', async () => {
		const error = new Error('update failed');
		antennas.update.mockRejectedValue(error);

		await expect(clean()).rejects.toBe(error);
		expect(redis.publish).not.toHaveBeenCalled();
	});

	test('一覧を再取得せずに、停止したアンテナをノートの判定・配信対象から除外する', async () => {
		expect(await service.getAntennas()).toEqual([stopped, active]);

		await clean();

		const check = vi.spyOn(service, 'checkHitAntenna');
		expect(await service.addNoteToAntennas(note, author)).toEqual([active]);

		expect(antennas.findBy).toHaveBeenCalledExactlyOnceWith({ isActive: true });
		expect(check).toHaveBeenCalledExactlyOnceWith(active, note, author, expect.anything());
		expect(fanout.push).toHaveBeenCalledExactlyOnceWith('antennaTimeline:active', note.id, 200, expect.anything());
	});

	test('一覧の取得中に自動停止した場合は、キャッシュの有効期限が切れた後に一覧を再取得する', async () => {
		const now = vi.spyOn(Date, 'now').mockReturnValue(0);
		const pending = Promise.withResolvers<MiAntenna[]>();
		antennas.findBy.mockReturnValueOnce(pending.promise).mockResolvedValue([active]);

		// 自動停止前の一覧が、停止通知の後に返ってくる状況を再現する
		const first = service.getAntennas();
		await clean();
		pending.resolve([stopped, active]);
		await first;

		expect(antennas.findBy).toHaveBeenCalledTimes(1);

		now.mockReturnValue(1000 * 60 * 60 + 1);
		expect(await service.getAntennas()).toEqual([active]);
		expect(antennas.findBy).toHaveBeenCalledTimes(2);
	});

	test('停止通知でアンテナをキャッシュから除外し、同じ通知を再度受けても追加しない', async () => {
		await service.getAntennas();

		publisher.publishInternalEvent('antennaUpdated', inactive);
		expect(await service.getAntennas()).toEqual([active]);

		publisher.publishInternalEvent('antennaUpdated', inactive);
		expect(await service.getAntennas()).toEqual([active]);
	});

	test('一覧を再取得せずに、再開したアンテナを重複なく配信対象に追加する', async () => {
		antennas.findBy.mockResolvedValue([]);
		await service.getAntennas();

		const edited = { ...stopped, name: 'edited', lastUsedAt: new Date() };
		publisher.publishInternalEvent('antennaUpdated', edited);
		publisher.publishInternalEvent('antennaUpdated', edited);

		expect(await service.addNoteToAntennas(note, author)).toMatchObject([
			{ id: edited.id, name: edited.name, isActive: true, lastUsedAt: edited.lastUsedAt },
		]);
		expect(antennas.findBy).toHaveBeenCalledTimes(1);
		expect(fanout.push).toHaveBeenCalledExactlyOnceWith('antennaTimeline:stopped', note.id, 200, expect.anything());
	});

	test('一覧を再取得せずに、アンテナの作成・更新・削除をキャッシュに反映する', async () => {
		antennas.findBy.mockResolvedValue([]);
		await service.getAntennas();

		const created = { ...active, lastUsedAt: new Date(1000) };
		publisher.publishInternalEvent('antennaCreated', created);
		expect(await service.getAntennas()).toMatchObject([{ id: active.id, lastUsedAt: created.lastUsedAt }]);

		publisher.publishInternalEvent('antennaUpdated', { ...created, name: 'renamed' });
		expect(await service.getAntennas()).toMatchObject([{ id: active.id, name: 'renamed' }]);

		publisher.publishInternalEvent('antennaDeleted', created);
		expect(await service.getAntennas()).toEqual([]);

		expect(antennas.findBy).toHaveBeenCalledTimes(1);
	});

	test('一覧の取得に失敗した場合は次の呼び出しで再試行する', async () => {
		antennas.findBy.mockRejectedValueOnce(new Error('read failed'));

		await expect(service.getAntennas()).rejects.toThrow('read failed');

		expect(await service.getAntennas()).toEqual([stopped, active]);
		expect(antennas.findBy).toHaveBeenCalledTimes(2);
	});

	describe('アンテナのノート取得（antennas/notes）', () => {
		const owner = mock<MiLocalUser>({ id: 'owner' });
		const criteria = { id: stopped.id, userId: owner.id };
		const restarted = {
			...stopped,
			...criteria,
			name: 'edited',
			lastUsedAt: new Date(),
			user: null,
			userList: null,
		};

		const noMatch: UpdateResult = { affected: 0, raw: [], generatedMaps: [] };
		const success: UpdateResult = { affected: 1, raw: [restarted], generatedMaps: [] };

		let endpoint: AntennaNotes;

		function read(antennaId = stopped.id, user = owner) {
			return endpoint.exec({ antennaId }, user, null);
		}

		beforeEach(() => {
			endpoint = new AntennaNotes(mock(), service, mock(), mock(), mock(), fanout, mock());
			fanout.get.mockResolvedValue([]);
		});

		test('閲覧と自動停止が重なり、停止が先に完了した場合は保存済みの設定で一度だけ再開する', async () => {
			await service.getAntennas();

			// 閲覧による最終利用日時の更新を保留し、先に自動停止を完了させる
			const refresh = Promise.withResolvers<UpdateResult>();
			const restart = Promise.withResolvers<UpdateResult>();
			antennas.update.mockReturnValueOnce(refresh.promise);

			const reading = read();
			await clean();
			expect(await service.getAntennas()).toEqual([active]);

			// 停止済みのため更新対象は0件となり、再開処理に進む
			antennas.update.mockReturnValueOnce(restart.promise);
			refresh.resolve(noMatch);
			await Promise.resolve();

			expect(redis.publish).toHaveBeenCalledTimes(1);
			expect(fanout.get).not.toHaveBeenCalled();

			restart.resolve(success);
			await expect(reading).resolves.toEqual([]);

			expect(await service.getAntennas()).toMatchObject([
				active,
				{ ...criteria, isActive: true, name: 'edited' },
			]);
			expect(antennas.findBy).toHaveBeenCalledTimes(1);

			const lastUsedAt = expect.any(Date);
			expect(antennas.update).toHaveBeenNthCalledWith(1, { ...criteria, isActive: true }, { lastUsedAt });
			expect(antennas.update).toHaveBeenNthCalledWith(3, criteria, { isActive: true, lastUsedAt }, { returning: '*' });

			expect(redis.publish).toHaveBeenCalledTimes(2);
			expect(redis.publish).toHaveBeenLastCalledWith(config.redisEventChannels.internal, JSON.stringify({
				channel: 'internal',
				message: { type: 'antennaUpdated', body: restarted },
			}));
		});

		test('アクティブなアンテナを開いたときは最終利用日時だけを更新する', async () => {
			antennas.update.mockResolvedValueOnce(success);

			await expect(read()).resolves.toEqual([]);

			expect(antennas.update).toHaveBeenCalledExactlyOnceWith(
				{ ...criteria, isActive: true },
				{ lastUsedAt: expect.any(Date) },
			);
			expect(redis.publish).not.toHaveBeenCalled();
			expect(fanout.get).toHaveBeenCalledExactlyOnceWith('antennaTimeline:stopped', null, null);
		});

		test.each([
			{ antennaId: stopped.id, userId: 'other' },
			{ antennaId: 'missing', userId: owner.id },
		])('ユーザー $userId が所有していないアンテナ $antennaId を開くと NO_SUCH_ANTENNA を返す', async ({ antennaId, userId }) => {
			antennas.update.mockResolvedValue(noMatch);

			await expect(read(antennaId, mock<MiLocalUser>({ id: userId }))).rejects.toMatchObject({
				code: 'NO_SUCH_ANTENNA',
			});

			expect(antennas.update).toHaveBeenNthCalledWith(
				1,
				{ id: antennaId, userId, isActive: true },
				{ lastUsedAt: expect.any(Date) },
			);
			expect(antennas.update).toHaveBeenNthCalledWith(
				2,
				{ id: antennaId, userId },
				{ isActive: true, lastUsedAt: expect.any(Date) },
				{ returning: '*' },
			);

			expect(redis.publish).not.toHaveBeenCalled();
			expect(fanout.get).not.toHaveBeenCalled();
		});

		test('再開処理の完了を待ち、失敗したときは通知せずにエラーを呼び出し元に返す', async () => {
			const pending = Promise.withResolvers<UpdateResult>();
			antennas.update.mockResolvedValueOnce(noMatch).mockReturnValueOnce(pending.promise);

			const reading = read();
			await Promise.resolve();

			expect(redis.publish).not.toHaveBeenCalled();
			expect(fanout.get).not.toHaveBeenCalled();

			const error = new Error('reactivation failed');
			pending.reject(error);

			await expect(reading).rejects.toBe(error);
			expect(redis.publish).not.toHaveBeenCalled();
			expect(fanout.get).not.toHaveBeenCalled();
		});
	});
});
