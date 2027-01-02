/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */

/* eslint-disable */

import { afterEach, beforeEach, describe, expect, beforeAll, afterAll, test, vi } from 'vitest';
import { Test, TestingModule } from '@nestjs/testing';
import { createChannelFixture, clearChannelFixture } from '../prelude/channel-fixture.js';
import { GlobalModule } from '@/GlobalModule.js';
import { GlobalEventPublishService } from '@/core/GlobalEventPublishService.js';
import { IdService } from '@/core/IdService.js';
import {
	type ChannelFollowingsRepository,
	MiChannel,
	MiChannelFollowing,
	MiDriveFile,
} from '@/models/_.js';
import { DI } from '@/di-symbols.js';
import { ChannelFollowingService } from "@/core/ChannelFollowingService.js";
import type { MiLocalUser } from '@/models/User.js';

describe('ChannelFollowingService', () => {
	let app: TestingModule;
	let service: ChannelFollowingService;
	let channelFollowingsRepository: ChannelFollowingsRepository;
	let idService: IdService;

	let alice: MiLocalUser;
	let bob: MiLocalUser;
	let channel1: MiChannel;
	let channel2: MiChannel;
	let channel3: MiChannel;
	let driveFile1: MiDriveFile;
	let driveFile2: MiDriveFile;

	async function createChannelFollowing(data: Partial<MiChannelFollowing> = {}) {
		return await channelFollowingsRepository
			.insert({
				id: idService.gen(),
				...data,
			})
			.then(x => channelFollowingsRepository.findOneByOrFail(x.identifiers[0]));
	}

	async function fetchChannelFollowing() {
		return await channelFollowingsRepository.findBy({});
	}

	beforeAll(async () => {
		app = await Test.createTestingModule({
			imports: [GlobalModule],
			providers: [
				GlobalEventPublishService,
				IdService,
				ChannelFollowingService,
			],
		}).compile();

		app.enableShutdownHooks();

		service = app.get<ChannelFollowingService>(ChannelFollowingService);
		idService = app.get<IdService>(IdService);
		channelFollowingsRepository = app.get<ChannelFollowingsRepository>(DI.channelFollowingsRepository);
	});

	afterAll(async () => {
		await app.close();
	});

	beforeEach(async () => {
		({ alice, bob, channel1, channel2, channel3, driveFile1, driveFile2 } = await createChannelFixture(app));
	});

	afterEach(async () => {
		await channelFollowingsRepository.deleteAll();
		await clearChannelFixture(app);
	});

	describe('list', () => {
		test('default', async () => {
			await createChannelFollowing({ followerId: alice.id, followeeId: channel1.id });
			await createChannelFollowing({ followerId: alice.id, followeeId: channel2.id });
			await createChannelFollowing({ followerId: bob.id, followeeId: channel3.id });

			const followings = await service.list({ requestUserId: alice.id });

			expect(followings).toHaveLength(2);
			expect(followings[0].id).toBe(channel1.id);
			expect(followings[0].userId).toBe(alice.id);
			expect(followings[0].user).toBeFalsy();
			expect(followings[0].bannerId).toBe(driveFile1.id);
			expect(followings[0].banner).toBeFalsy();
			expect(followings[1].id).toBe(channel2.id);
			expect(followings[1].userId).toBe(alice.id);
			expect(followings[1].user).toBeFalsy();
			expect(followings[1].bannerId).toBe(driveFile2.id);
			expect(followings[1].banner).toBeFalsy();
		});

		test('idOnly', async () => {
			await createChannelFollowing({ followerId: alice.id, followeeId: channel1.id });
			await createChannelFollowing({ followerId: alice.id, followeeId: channel2.id });
			await createChannelFollowing({ followerId: bob.id, followeeId: channel3.id });

			const followings = await service.list({ requestUserId: alice.id }, { idOnly: true });

			expect(followings).toHaveLength(2);
			expect(followings[0].id).toBe(channel1.id);
			expect(followings[1].id).toBe(channel2.id);
		});

		test('joinUser', async () => {
			await createChannelFollowing({ followerId: alice.id, followeeId: channel1.id });
			await createChannelFollowing({ followerId: alice.id, followeeId: channel2.id });
			await createChannelFollowing({ followerId: bob.id, followeeId: channel3.id });

			const followings = await service.list({ requestUserId: alice.id }, { joinUser: true });

			expect(followings).toHaveLength(2);
			expect(followings[0].id).toBe(channel1.id);
			expect(followings[0].user).toEqual(alice);
			expect(followings[0].banner).toBeFalsy();
			expect(followings[1].id).toBe(channel2.id);
			expect(followings[1].user).toEqual(alice);
			expect(followings[1].banner).toBeFalsy();
		});

		test('joinBannerFile', async () => {
			await createChannelFollowing({ followerId: alice.id, followeeId: channel1.id });
			await createChannelFollowing({ followerId: alice.id, followeeId: channel2.id });
			await createChannelFollowing({ followerId: bob.id, followeeId: channel3.id });

			const followings = await service.list({ requestUserId: alice.id }, { joinBannerFile: true });

			expect(followings).toHaveLength(2);
			expect(followings[0].id).toBe(channel1.id);
			expect(followings[0].user).toBeFalsy();
			expect(followings[0].banner).toEqual(driveFile1);
			expect(followings[1].id).toBe(channel2.id);
			expect(followings[1].user).toBeFalsy();
			expect(followings[1].banner).toEqual(driveFile2);
		});
	});

	describe('follow', () => {
		test('default', async () => {
			await service.follow(alice, channel1);

			const followings = await fetchChannelFollowing();

			expect(followings).toHaveLength(1);
			expect(followings[0].followeeId).toBe(channel1.id);
			expect(followings[0].followerId).toBe(alice.id);

			// Redisの購読経由でキャッシュが更新されてからテストデータを削除
			await vi.waitFor(async () => {
				expect(await service.userFollowingChannelsCache.get(alice.id)).toEqual(new Set([channel1.id]));
			});
		});
	});

	describe('unfollow', () => {
		test('default', async () => {
			await createChannelFollowing({ followerId: alice.id, followeeId: channel1.id });
			await service.userFollowingChannelsCache.fetch(alice.id);

			await service.unfollow(alice, channel1);

			const followings = await fetchChannelFollowing();

			expect(followings).toHaveLength(0);
			await vi.waitFor(async () => {
				expect(await service.userFollowingChannelsCache.get(alice.id)).toBeUndefined();
			});
		});
	});
});
