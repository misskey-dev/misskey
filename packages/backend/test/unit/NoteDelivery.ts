/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import { setImmediate } from 'node:timers/promises';
import { Test } from '@nestjs/testing';
import { afterEach, beforeAll, beforeEach, describe, expect, test, vi } from 'vitest';
import { mockDeep } from 'vitest-mock-extended';
import { DataSource } from 'typeorm';
import { CacheService } from '@/core/CacheService.js';
import { FanoutTimelineService } from '@/core/FanoutTimelineService.js';
import { NotificationService } from '@/core/NotificationService.js';
import { NoteCreateService } from '@/core/NoteCreateService.js';
import { DI } from '@/di-symbols.js';
import { MiFollowing } from '@/models/Following.js';
import { MiNote } from '@/models/Note.js';
import { MiUserListMembership } from '@/models/UserListMembership.js';
import { entities } from '@/postgres.js';

describe('ノートの配信先', () => {
	const db = new DataSource({ type: 'postgres', entities });
	beforeAll(async () => {
		await db['buildMetadatas']();
	});

	const author = { id: 'author', username: 'author', host: null, isBot: false };
	const follower = { followerId: 'follower', withReplies: false };
	const list = { userListId: 'list', userListUserId: 'follower', withReplies: false };
	const notifications = vi.fn();
	const followers = vi.fn();
	const memberships = vi.fn();
	const notify = vi.fn();
	const push = vi.fn();
	const fetchMutes = vi.fn();
	const meta = { enableFanoutTimeline: true };
	let service: NoteCreateService;

	beforeEach(async () => {
		vi.resetAllMocks();
		vi.spyOn(Math, 'random').mockReturnValue(0.5);
		meta.enableFanoutTimeline = true;
		notifications.mockResolvedValue([follower]);
		followers.mockResolvedValue([follower]);
		memberships.mockResolvedValue([list]);
		// 実際の PostgreSQL 用 SQL を生成し、実行結果だけを差し替える。
		const runner = db.createQueryRunner();
		vi.spyOn(runner, 'query').mockImplementation(async (sql, params) => {
			const query = sql.includes('"user_list_membership"') ? memberships : sql.includes('"notify"') ? notifications : followers;
			return { records: await query(sql, params) };
		});
		const app = await Test.createTestingModule({
			providers: [
				NoteCreateService,
				{ provide: CacheService, useValue: { renoteMutingsCache: { fetch: fetchMutes } } },
				{ provide: NotificationService, useValue: { createNotification: notify } },
				{ provide: FanoutTimelineService, useValue: { push } },
				{ provide: DI.redisForTimelines, useValue: { pipeline: () => ({ exec: vi.fn() }) } },
				{ provide: DI.meta, useValue: meta },
				{ provide: DI.notesRepository, useValue: { find: async () => [], increment: vi.fn() } },
				{ provide: DI.channelFollowingsRepository, useValue: { find: vi.fn().mockResolvedValue([]) } },
				{ provide: DI.followingsRepository, useValue: {
					createQueryBuilder: (alias: string) => db.createQueryBuilder(MiFollowing, alias, runner),
				} },
				{ provide: DI.userListMembershipsRepository, useValue: {
					createQueryBuilder: (alias: string) => db.createQueryBuilder(MiUserListMembership, alias, runner),
				} },
			],
		}).useMocker(() => mockDeep()).compile();
		service = app.get(NoteCreateService);
		Object.defineProperties(service, {
			incNotesCountOfUser: { value: vi.fn() },
			incRenoteCount: { value: vi.fn() },
		});
		return () => app.close();
	});

	afterEach(() => {
		vi.restoreAllMocks();
	});

	async function post(data: Partial<MiNote> = {}) {
		const note = new MiNote({ id: 'note', userId: author.id, userHost: null, visibility: 'public', fileIds: [], ...data });
		await service['postNoteCreated'](note, { ...author, id: note.userId }, note, true, [], []);
		await setImmediate();
	}

	function recipients() {
		return push.mock.calls.map(([key]) => key).filter(key => /^(home|userList)Timeline:/.test(key));
	}

	test('投稿通知・ホーム・リストの検索で配信に必要な列だけを取得する', async () => {
		await post();

		const [notificationSql, notificationParams] = notifications.mock.calls[0];
		const [homeSql, homeParams] = followers.mock.calls[0];
		const [listSql, listParams] = memberships.mock.calls[0];
		const columns = (sql: string) => Array.from(sql.matchAll(/"([^"]+)" AS "([^"]+)"/g), ([, column, alias]) => [column, alias]);
		expect(columns(notificationSql)).toEqual([['followerId', 'followerId']]);
		expect(notificationSql).toContain('"followeeId" = $1');
		expect(notificationSql).toContain('"notify" = $2');
		expect(notificationParams).toEqual([author.id, 'normal']);
		expect(columns(homeSql)).toEqual([['followerId', 'followerId'], ['withReplies', 'withReplies']]);
		expect(homeSql).toContain('"followeeId" = $1');
		expect(homeSql).toContain('"followerHost" IS NULL');
		expect(homeSql).toContain('"isFollowerHibernated" = $2');
		expect(homeParams).toEqual([author.id, false]);
		expect(columns(listSql)).toEqual([['userListId', 'userListId'], ['userListUserId', 'userListUserId'], ['withReplies', 'withReplies']]);
		expect(listSql).toContain('"userId" = $1');
		expect(listParams).toEqual([author.id]);
		expect(notify).toHaveBeenCalledExactlyOnceWith(follower.followerId, 'note', { noteId: 'note' }, author.id, expect.any(MiNote));
		expect(recipients()).toEqual(['homeTimeline:follower', 'userListTimeline:list', 'homeTimeline:author']);
	});

	test('ダイレクト投稿では投稿通知先を検索せず、宛先のホームとリストだけに配信する', async () => {
		followers.mockResolvedValue([follower, { followerId: 'other', withReplies: true }]);
		memberships.mockResolvedValue([list, { ...list, userListId: 'other', userListUserId: 'other' }]);
		await post({ visibility: 'specified', visibleUserIds: [author.id, follower.followerId] });
		expect(notifications).not.toHaveBeenCalled();
		expect(notify).not.toHaveBeenCalled();
		expect(recipients()).toEqual(['homeTimeline:follower', 'userListTimeline:list']);
	});

	test('配信対象のフォロワーがいない場合、フォロワー限定投稿は投稿者自身のホームとリストだけに配信する', async () => {
		followers.mockResolvedValue([]);
		memberships.mockResolvedValue([list, { ...list, userListId: 'own', userListUserId: author.id }]);
		await post({ visibility: 'followers' });
		expect(recipients()).toEqual(['userListTimeline:own', 'homeTimeline:author']);
	});

	test('フォロワー限定の返信は、リストの所有者と各リストの返信表示設定に応じて配信する', async () => {
		memberships.mockResolvedValue([
			{ ...list, userListId: 'first', withReplies: true },
			{ ...list, userListId: 'second', withReplies: true },
			{ ...list, userListId: 'no-replies' },
			{ ...list, userListId: 'own', userListUserId: author.id, withReplies: true },
			{ ...list, userListId: 'other', userListUserId: 'other', withReplies: true },
		]);
		await post({ visibility: 'followers', reply: new MiNote({ id: 'reply' }), replyId: 'reply', replyUserId: 'target' });
		expect(recipients()).toEqual(['userListTimeline:first', 'userListTimeline:second', 'userListTimeline:own', 'homeTimeline:author']);
	});

	test('返信は宛先と返信表示設定に応じてホームとリストの配信先を決め、投稿通知は送らない', async () => {
		const target = { followerId: 'target', withReplies: false };
		followers.mockResolvedValue([follower, target, { followerId: 'opt-in', withReplies: true }]);
		memberships.mockResolvedValue([list, { ...list, userListId: 'target', userListUserId: 'target' }, { ...list, userListId: 'opt-in', withReplies: true }]);
		await post({ reply: new MiNote({ id: 'reply' }), replyId: 'reply', replyUserId: 'target' });
		expect(recipients()).toEqual(['homeTimeline:target', 'homeTimeline:opt-in', 'userListTimeline:target', 'userListTimeline:opt-in', 'homeTimeline:author']);
		expect(notify).not.toHaveBeenCalled();
		expect(notifications).not.toHaveBeenCalled();
	});

	test('ファンアウトが無効でも投稿通知を送り、引用を除くリノートにだけリノートミュートを適用する', async () => {
		meta.enableFanoutTimeline = false;
		notifications.mockResolvedValue([follower, { followerId: 'unmuted' }]);
		fetchMutes.mockImplementation(async (id: string) => id === follower.followerId ? new Set([author.id]) : new Set());
		const renote = new MiNote({ id: 'renote', userId: 'other' });
		await post({ renote });
		expect(notify.mock.calls.map(([id]) => id)).toEqual(['unmuted']);
		expect(fetchMutes.mock.calls).toEqual([['follower'], ['unmuted']]);

		notify.mockClear();
		fetchMutes.mockClear();
		await post({ renote, text: 'quote' });
		expect(notify.mock.calls.map(([id]) => id)).toEqual(['follower', 'unmuted']);

		notify.mockClear();
		await post();
		expect(notify.mock.calls.map(([id]) => id)).toEqual(['follower', 'unmuted']);
		expect(fetchMutes).not.toHaveBeenCalled();
		expect(followers).not.toHaveBeenCalled();
		expect(memberships).not.toHaveBeenCalled();
	});

	test('チャンネル投稿では通常のホームとリストの配信先を検索しない', async () => {
		await post({ channelId: 'channel' });
		expect(followers).not.toHaveBeenCalled();
		expect(memberships).not.toHaveBeenCalled();
		expect(push.mock.calls.map(([key]) => key)).toEqual(['channelTimeline:channel', 'userTimelineWithChannel:author']);
	});
});
