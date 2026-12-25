/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import { Test } from '@nestjs/testing';
import { expect, test } from 'vitest';
import { IdService } from '@/core/IdService.js';
import { DI } from '@/di-symbols.js';
import type { ReversiGamesRepository, UsersRepository } from '@/models/_.js';
import { QueueProcessorModule } from '@/queue/QueueProcessorModule.js';
import { CleanProcessorService } from '@/queue/processors/CleanProcessorService.js';

test('the queue worker cleans only unstarted Reversi games older than ten minutes', async () => {
	const app = await Test.createTestingModule({ imports: [QueueProcessorModule] }).compile();
	try {
		await app.init();
		const ids = app.get(IdService);
		const games = app.get<ReversiGamesRepository>(DI.reversiGamesRepository);
		const users = app.get<UsersRepository>(DI.usersRepository);
		const players = ['alice', 'bob'].map(username => ({ id: ids.gen(), username, usernameLower: username }));
		await users.insert(players);

		const game = { user1Id: players[0].id, user2Id: players[1].id, map: [], bw: 'random' };
		const now = Date.now();
		const expired = ids.gen(now - 11 * 60 * 1000);
		const started = ids.gen(now - 12 * 60 * 1000);
		const recent = ids.gen(now - 9 * 60 * 1000);
		await games.insert([
			{ ...game, id: expired },
			{ ...game, id: started, isStarted: true },
			{ ...game, id: recent },
		]);

		await app.get(CleanProcessorService).process();

		expect(await games.existsBy({ id: expired })).toBe(false);
		expect(await games.existsBy({ id: started })).toBe(true);
		expect(await games.existsBy({ id: recent })).toBe(true);
	} finally {
		await app.close();
	}
});
