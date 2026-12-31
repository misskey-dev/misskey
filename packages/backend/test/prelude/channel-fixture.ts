/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import { IdService } from '@/core/IdService.js';
import { DI } from '@/di-symbols.js';
import type { ChannelsRepository, DriveFilesRepository, UserProfilesRepository, UsersRepository } from '@/models/_.js';
import type { TestingModule } from '@nestjs/testing';

export async function createChannelFixture(app: TestingModule) {
	const ids = app.get(IdService);
	const users = app.get<UsersRepository>(DI.usersRepository);
	const profiles = app.get<UserProfilesRepository>(DI.userProfilesRepository);
	const files = app.get<DriveFilesRepository>(DI.driveFilesRepository);
	const channels = app.get<ChannelsRepository>(DI.channelsRepository);

	async function createUser(username: string) {
		const id = ids.gen();
		await users.insert({ id, username, usernameLower: username });
		await profiles.insert({ userId: id });
		return { ...await users.findOneByOrFail({ id }), host: null, uri: null };
	}

	async function createBanner() {
		const id = ids.gen();
		await files.insert({ id, md5: 'md5', name: 'name', size: 0, type: 'type', storedInternal: false, url: 'url' });
		return files.findOneByOrFail({ id });
	}

	const alice = await createUser('alice');
	const bob = await createUser('bob');
	const driveFile1 = await createBanner();
	const driveFile2 = await createBanner();

	async function createChannel(name: string, bannerId: string) {
		const id = ids.gen();
		await channels.insert({ id, name, userId: alice.id, bannerId });
		return channels.findOneByOrFail({ id });
	}

	const channel1 = await createChannel('channel1', driveFile1.id);
	const channel2 = await createChannel('channel2', driveFile2.id);
	const channel3 = await createChannel('channel3', driveFile2.id);
	return { alice, bob, channel1, channel2, channel3, driveFile1, driveFile2 };
}

export async function clearChannelFixture(app: TestingModule) {
	await app.get<ChannelsRepository>(DI.channelsRepository).deleteAll();
	await app.get<DriveFilesRepository>(DI.driveFilesRepository).deleteAll();
	await app.get<UserProfilesRepository>(DI.userProfilesRepository).deleteAll();
	await app.get<UsersRepository>(DI.usersRepository).deleteAll();
}
