/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import { describe, expect, test, vi } from 'vitest';
import { mock } from 'vitest-mock-extended';
import type { ChainableCommander, Redis } from 'ioredis';
import { AntennaService } from '@/core/AntennaService.js';
import type { CacheService } from '@/core/CacheService.js';
import type { FanoutTimelineService } from '@/core/FanoutTimelineService.js';
import type { GlobalEventPublishService } from '@/core/GlobalEventPublishService.js';
import type { GlobalEventSubscribeService } from '@/core/GlobalEventSubscribeService.js';
import type { UtilityService } from '@/core/UtilityService.js';
import { logManager } from '@/logging/logging-runtime.js';
import { MiAntenna } from '@/models/Antenna.js';
import { MiNote } from '@/models/Note.js';
import type { AntennasRepository, UserListMembershipsRepository } from '@/models/_.js';

describe('AntennaService.addNoteToAntennas', () => {
	const author = { id: 'author', username: 'author', host: null, isBot: false };
	const note = new MiNote({ id: 'note', userId: author.id, visibility: 'public', text: 'Misskey' });

	function antenna(id: string, overrides: Partial<MiAntenna> = {}): MiAntenna {
		return Object.assign(new MiAntenna(), { id, src: 'all', keywords: [['Misskey']], excludeKeywords: [] }, overrides);
	}

	function setup(antennas: MiAntenna[]) {
		const repository = mock<AntennasRepository>();
		repository.findBy.mockResolvedValue(antennas);
		const memberships = mock<UserListMembershipsRepository>();
		const redis = mock<Redis>();
		const pipeline = mock<ChainableCommander>();
		redis.pipeline.mockReturnValue(pipeline);
		const timeline = mock<FanoutTimelineService>();
		const log = vi.spyOn(logManager, 'write').mockImplementation(() => {});
		const service = new AntennaService(
			redis, repository, memberships, mock<CacheService>(), mock<UtilityService>(),
			mock<GlobalEventPublishService>(), timeline, mock<GlobalEventSubscribeService>(),
		);
		return { service, memberships, timeline, pipeline, log };
	}

	test('一部のリスト判定が失敗しても、一致したアンテナだけを一括保存して返す', async () => {
		const { service, memberships, timeline, pipeline, log } = setup([
			antenna('a'),
			antenna('b', { src: 'list', userListId: 'list-b' }),
			antenna('c', { keywords: [['other']] }),
			antenna('d', { src: 'list', userListId: 'list-d' }),
			antenna('e', { src: 'list', userListId: 'list-e' }),
		]);
		const firstError = new Error('timeout');
		memberships.exists
			.mockRejectedValueOnce(firstError)
			.mockRejectedValueOnce(new Error('failed'))
			.mockResolvedValueOnce(true);

		const matched = await service.addNoteToAntennas(note, author);

		expect(matched.map(a => a.id)).toEqual(['a', 'e']);
		expect(timeline.push).toHaveBeenCalledTimes(2);
		expect(timeline.push).toHaveBeenCalledWith('antennaTimeline:a', note.id, 200, pipeline);
		expect(timeline.push).toHaveBeenCalledWith('antennaTimeline:e', note.id, 200, pipeline);
		expect(pipeline.exec).toHaveBeenCalledOnce();
		expect(log).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
			level: 'warn',
			eventName: 'antenna.match.failed',
			attributes: { 'note.id': note.id, 'antenna.failure_count': 2 },
			error: firstError,
		}));
	});

	test('全件失敗しても次のノートの判定やログに影響しない', async () => {
		const { service, memberships, timeline, log } = setup([antenna('a', { src: 'list', userListId: 'list' })]);
		memberships.exists.mockRejectedValueOnce(new Error('timeout')).mockResolvedValueOnce(true);

		expect(await service.addNoteToAntennas(note, author)).toEqual([]);
		expect(timeline.push).not.toHaveBeenCalled();
		expect(log).toHaveBeenCalledOnce();

		const nextNote = new MiNote({ ...note, id: 'next' });
		const matched = await service.addNoteToAntennas(nextNote, author);
		expect(matched.map(a => a.id)).toEqual(['a']);
		expect(log).toHaveBeenCalledOnce();
	});
});
