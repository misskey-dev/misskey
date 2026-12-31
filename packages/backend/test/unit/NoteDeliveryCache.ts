/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import { setImmediate } from 'node:timers/promises';
import { Test, type TestingModule } from '@nestjs/testing';
import { afterEach, beforeAll, beforeEach, describe, expect, test, vi } from 'vitest';
import { mockDeep } from 'vitest-mock-extended';
import { DataSource } from 'typeorm';
import { CacheService } from '@/core/CacheService.js';
import { GlobalEventPublishService } from '@/core/GlobalEventPublishService.js';
import { GlobalEventSubscribeService, type InternalEvent } from '@/core/GlobalEventSubscribeService.js';
import { FanoutTimelineService } from '@/core/FanoutTimelineService.js';
import { NotificationService } from '@/core/NotificationService.js';
import { NoteCreateService } from '@/core/NoteCreateService.js';
import { RoleService } from '@/core/RoleService.js';
import { UserEntityService } from '@/core/entities/UserEntityService.js';
import { UserFollowingService } from '@/core/UserFollowingService.js';
import { UserListService } from '@/core/UserListService.js';
import { UserService } from '@/core/UserService.js';
import { DI } from '@/di-symbols.js';
import { MiFollowing } from '@/models/Following.js';
import { MiNote } from '@/models/Note.js';
import { MiUser, type MiLocalUser } from '@/models/User.js';
import { MiUserList } from '@/models/UserList.js';
import { MiUserListMembership } from '@/models/UserListMembership.js';
import { entities } from '@/postgres.js';
import { QueueLoggerService } from '@/queue/QueueLoggerService.js';
import { DeleteAccountProcessorService } from '@/queue/processors/DeleteAccountProcessorService.js';
import { GetterService } from '@/server/api/GetterService.js';
import UpdateFollowing from '@/server/api/endpoints/following/update.js';
import UpdateAllFollowings from '@/server/api/endpoints/following/update-all.js';
import DeleteList from '@/server/api/endpoints/users/lists/delete.js';

describe('ノートの配信先とキャッシュ', () => {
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
	const findUsers = vi.fn();
	const meta = { enableFanoutTimeline: true };
	const me = new MiUser({ id: follower.followerId, host: null, uri: null }) as MiLocalUser;
	const target = new MiUser({ ...author, uri: null });
	const userList = Object.assign(new MiUserList(), { id: list.userListId, userId: me.id });
	const updateFollowings = vi.fn();
	let app: TestingModule;
	let cache: CacheService;
	let service: NoteCreateService;
	let emit: (event: InternalEvent) => Promise<void>;

	beforeEach(async () => {
		vi.resetAllMocks();
		vi.spyOn(Math, 'random').mockReturnValue(0.5);
		meta.enableFanoutTimeline = true;
		notifications.mockResolvedValue([follower]);
		followers.mockResolvedValue([follower]);
		memberships.mockResolvedValue([list]);
		findUsers.mockResolvedValue([]);
		// 実際の PostgreSQL 用 SQL を生成し、実行結果だけを差し替える。
		const runner = db.createQueryRunner();
		vi.spyOn(runner, 'query').mockImplementation(async (sql, params) => {
			const query = sql.includes('"user_list_membership"') ? memberships : sql.includes('"notify"') ? notifications : followers;
			return { records: await query(sql, params) };
		});
		const listeners = new Set<typeof emit>();
		emit = async event => {
			await Promise.all([...listeners].map(listener => listener(event)));
		};
		app = await Test.createTestingModule({
			providers: [
				CacheService,
				NoteCreateService,
				UserFollowingService,
				UserListService,
				UserService,
				UpdateFollowing,
				UpdateAllFollowings,
				DeleteList,
				DeleteAccountProcessorService,
				{ provide: QueueLoggerService, useValue: { logger: { createSubLogger: () => mockDeep() } } },
				GlobalEventPublishService,
				{ provide: DI.config, useValue: { redisEventChannels: { internal: 'internal', streaming: 'streaming' } } },
				{ provide: DI.redisForPub, useValue: {
					publish: (channel: string, data: string) => {
						if (channel === 'internal') return emit(JSON.parse(data).message);
					},
				} },
				{ provide: GlobalEventSubscribeService, useValue: {
					subscribeInternal: (listener: typeof emit) => {
						listeners.add(listener);
						return () => listeners.delete(listener);
					},
				} },
				{ provide: NotificationService, useValue: { createNotification: notify } },
				{ provide: RoleService.name, useValue: { getUserPolicies: async () => ({ userEachUserListsLimit: 10 }) } },
				{ provide: UserEntityService, useValue: {
					isLocalUser: () => true,
					isRemoteUser: () => false,
					pack: async () => ({}),
				} },
				{ provide: FanoutTimelineService, useValue: { push } },
				{ provide: DI.redisForTimelines, useValue: { pipeline: () => ({ exec: vi.fn() }) } },
				{ provide: DI.meta, useValue: meta },
				{ provide: GetterService, useValue: { getUser: async () => target } },
				{ provide: DI.usersRepository, useValue: {
					find: findUsers,
					findOneBy: async () => me,
					update: vi.fn(),
					decrement: vi.fn(),
					delete: vi.fn(),
					createQueryBuilder: () => ({
						update() { return this; },
						set() { return this; },
						where() { return this; },
						returning() { return this; },
						execute: async () => ({ raw: [{ isHibernated: true }] }),
					}),
				} },
				{ provide: DI.userProfilesRepository, useValue: { findOneByOrFail: async () => ({}) } },
				{ provide: DI.notesRepository, useValue: { find: async () => [], increment: vi.fn() } },
				{ provide: DI.driveFilesRepository, useValue: { find: async () => [] } },
				{ provide: DI.pagesRepository, useValue: { find: async () => [] } },
				{ provide: DI.userListsRepository, useValue: { findOneBy: async () => userList, delete: vi.fn() } },
				{ provide: DI.channelFollowingsRepository, useValue: { find: vi.fn().mockResolvedValue([]) } },
				{ provide: DI.followingsRepository, useValue: {
					createQueryBuilder: (alias: string) => db.createQueryBuilder(MiFollowing, alias, runner),
					findOneBy: async () => ({ id: 'following' }),
					findOne: async () => ({ id: 'following', follower: me, followee: target }),
					delete: vi.fn(),
					insert: vi.fn().mockResolvedValue({}),
					update: updateFollowings,
				} },
				{ provide: DI.userListMembershipsRepository, useValue: {
					createQueryBuilder: (alias: string) => db.createQueryBuilder(MiUserListMembership, alias, runner),
					findOneBy: async () => ({ id: 'membership' }),
					countBy: async () => 0,
					insert: vi.fn(),
					delete: vi.fn(),
					update: vi.fn(),
				} },
			],
		}).useMocker(() => mockDeep()).compile();
		cache = app.get(CacheService);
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

	function expectQueries(count: number) {
		expect(notifications).toHaveBeenCalledTimes(count);
		expect(followers).toHaveBeenCalledTimes(count);
		expect(memberships).toHaveBeenCalledTimes(count);
	}

	test('同じ投稿者の公開・ホーム投稿では、投稿通知・ホーム・リストの配信先を再利用する', async () => {
		await post();
		await post({ visibility: 'home' });
		expectQueries(1);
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
		expect(notify).toHaveBeenCalledTimes(2);
		expect(push.mock.calls.filter(([key]) => key === 'homeTimeline:follower')).toHaveLength(2);
		expect(push.mock.calls.filter(([key]) => key === 'userListTimeline:list')).toHaveLength(2);
		await post({ userId: 'other' });
		expectQueries(2);
	});

	test('同時投稿では配信先の検索を共有し、結果が空でも有効期限が切れるまで再検索しない', async () => {
		const clock = vi.spyOn(Date, 'now').mockReturnValue(0);
		notifications.mockResolvedValue([]);
		followers.mockResolvedValue([]);
		memberships.mockResolvedValue([]);
		await Promise.all([post(), post()]);
		await post();
		expectQueries(1);
		clock.mockReturnValue(30_001);
		await post();
		expectQueries(2);
	});

	test('投稿者が256人を超えると、最も古い投稿者のキャッシュを削除する', async () => {
		await post();
		for (let i = 0; i < 256; i++) await post({ userId: String(i) });
		await post({ userId: '255' });
		expectQueries(257);
		await post();
		expectQueries(258);
	});

	test('ホームの配信先が1,500件なら次の投稿でも検索結果を再利用する', async () => {
		followers.mockResolvedValue(Array.from({ length: 1500 }, (_, i) => ({ followerId: String(i), withReplies: false })));
		await post();
		await post();
		expect(followers).toHaveBeenCalledTimes(1);
	});

	test('配信先が1,500件を超えても全員に配信し、その検索結果はキャッシュに残さない', async () => {
		followers.mockResolvedValue(Array.from({ length: 1501 }, (_, i) => ({ followerId: String(i), withReplies: false })));
		await post();
		expect(recipients()).toContain('homeTimeline:1500');
		await post();
		expect(followers).toHaveBeenCalledTimes(2);
		expect(memberships).toHaveBeenCalledTimes(1);
	});

	test('3種類の配信先の合計が131,072行を超えると、最後に使ってから最も時間が経った検索結果を削除する', async () => {
		const note = { userId: author.id, visibility: 'public' } as const;
		const home = vi.fn(async () => Array.from({ length: 1024 }, () => follower));
		const notification = vi.fn(async () => [follower]);
		const lists = vi.fn(async () => Array.from({ length: 1023 }, () => list));
		const recipients = cache.noteRecipients;
		await recipients.fetch('notifications', note, notification);
		await recipients.fetch('lists', note, lists);
		for (let i = 0; i < 127; i++) {
			await recipients.fetch('home', { ...note, userId: String(i) }, home);
		}
		// 上限ちょうどで通知先を再利用すると、次に削除されるのはリスト。
		await recipients.fetch('notifications', note, notification);
		await recipients.fetch('home', note, async () => [follower]);
		await recipients.fetch('notifications', note, notification);
		await recipients.fetch('home', { ...note, userId: '0' }, home);
		await recipients.fetch('lists', note, lists);
		expect(notification).toHaveBeenCalledTimes(1);
		expect(home).toHaveBeenCalledTimes(127);
		expect(lists).toHaveBeenCalledTimes(2);
	});

	test('総行数が上限を超えたら、最近参照しても期限が切れた別のキャッシュの結果から削除する', async () => {
		const clock = vi.spyOn(Date, 'now').mockReturnValue(0);
		const recipients = cache.noteRecipients;
		const note = { userId: author.id, visibility: 'public' } as const;
		const notification = vi.fn(async () => [follower]);
		const home = vi.fn(async () => Array.from({ length: 1024 }, () => follower));
		await recipients.fetch('notifications', note, notification);
		clock.mockReturnValue(10_000);
		for (let i = 0; i < 127; i++) {
			await recipients.fetch('home', { ...note, userId: String(i) }, home);
		}
		await recipients.fetch('notifications', note, notification);
		clock.mockReturnValue(30_001);
		await recipients.fetch('home', note, home);
		await recipients.fetch('home', { ...note, userId: '0' }, home);
		expect(home).toHaveBeenCalledTimes(128);
		expect(notification).toHaveBeenCalledTimes(1);
	});

	test('無効化前の検索が遅れて完了しても、新しい検索結果の参照順は変わらない', async () => {
		const recipients = cache.noteRecipients;
		const note = { userId: author.id, visibility: 'public' } as const;
		const pending = Promise.withResolvers<typeof follower[]>();
		const first = recipients.fetch('home', note, () => pending.promise);
		recipients.invalidate('home', author.id);
		const home = vi.fn(async () => [follower]);
		await recipients.fetch('home', note, home);
		for (let i = 0; i < 255; i++) {
			await recipients.fetch('home', { ...note, userId: String(i) }, home);
		}
		pending.resolve([]);
		await first;
		await recipients.fetch('home', { ...note, userId: '255' }, home);
		await recipients.fetch('home', note, home);
		expect(home).toHaveBeenCalledTimes(258);
	});

	test('取得中に無効化した検索が完了しても、保持行数に加算せず他の配信先を追い出さない', async () => {
		const recipients = cache.noteRecipients;
		const note = { userId: author.id, visibility: 'public' } as const;
		const pending = Promise.withResolvers<typeof follower[]>();
		const first = recipients.fetch('notifications', note, () => pending.promise);
		recipients.invalidate('notifications', author.id);

		const home = vi.fn(async () => Array.from({ length: 1024 }, () => follower));
		for (let i = 0; i < 128; i++) {
			await recipients.fetch('home', { ...note, userId: String(i) }, home);
		}
		pending.resolve([follower]);
		await first;
		await recipients.fetch('home', { ...note, userId: '0' }, home);
		expect(home).toHaveBeenCalledTimes(128);
	});

	test('フォロワー限定・ダイレクト投稿ではキャッシュがあっても最新の配信先を取得する', async () => {
		await post();
		const current = { followerId: 'current', withReplies: true };
		notifications.mockResolvedValue([current]);
		followers.mockResolvedValue([current]);
		memberships.mockResolvedValue(['author', 'follower', 'current', 'other'].map(id => ({
			userListId: id, userListUserId: id, withReplies: true,
		})));
		push.mockClear();
		notify.mockClear();
		await post({ visibility: 'followers' });
		expect(recipients()).toEqual(['homeTimeline:current', 'userListTimeline:author', 'userListTimeline:current', 'homeTimeline:author']);
		expect(notify).toHaveBeenCalledExactlyOnceWith('current', 'note', { noteId: 'note' }, author.id, expect.any(MiNote));

		push.mockClear();
		notify.mockClear();
		followers.mockResolvedValue([current, { followerId: 'other', withReplies: true }]);
		await post({ visibility: 'specified', visibleUserIds: ['author', 'follower', 'current'] });
		expect(recipients()).toEqual(['homeTimeline:current', 'userListTimeline:author', 'userListTimeline:follower', 'userListTimeline:current']);
		expect(notify).not.toHaveBeenCalled();
		expect(notifications).toHaveBeenCalledTimes(2);
		expect(followers).toHaveBeenCalledTimes(3);
		expect(memberships).toHaveBeenCalledTimes(3);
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
		const fetchMutes = vi.spyOn(cache.renoteMutingsCache, 'fetch')
			.mockImplementation(async id => id === follower.followerId ? new Set([author.id]) : new Set());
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
		expect(notifications).toHaveBeenCalledTimes(1);
		expect(followers).not.toHaveBeenCalled();
		expect(memberships).not.toHaveBeenCalled();
	});

	test('チャンネル投稿では通常のホームとリストの配信先を検索しない', async () => {
		await post({ channelId: 'channel' });
		expect(followers).not.toHaveBeenCalled();
		expect(memberships).not.toHaveBeenCalled();
		expect(push.mock.calls.map(([key]) => key)).toEqual(['channelTimeline:channel', 'userTimelineWithChannel:author']);
	});

	test('休眠判定の対象を抽出しても、キャッシュ内のフォロワーの順序は変わらない', async () => {
		followers.mockResolvedValue([follower, { followerId: 'other', withReplies: true }]);
		vi.mocked(Math.random).mockReturnValue(0);
		await post();
		expect(findUsers).toHaveBeenCalledTimes(1);
		await expect(followers.mock.results[0].value).resolves.toEqual([follower, { followerId: 'other', withReplies: true }]);
		push.mockClear();
		await post();
		expect(recipients().slice(0, 2)).toEqual(['homeTimeline:follower', 'homeTimeline:other']);
		expect(followers).toHaveBeenCalledTimes(1);
	});

	test('フォロー時は対象の投稿者の投稿通知とホームの配信先だけを再取得する', async () => {
		await post();
		await post({ userId: 'other' });
		await emit({ type: 'follow', body: { followeeId: author.id, followerId: 'follower' } });
		await post();
		await post({ userId: 'other' });
		expect(notifications).toHaveBeenCalledTimes(3);
		expect(followers).toHaveBeenCalledTimes(3);
		expect(memberships).toHaveBeenCalledTimes(2);
	});

	test('フォロー解除時は対象の投稿者の投稿通知とホームの配信先だけを再取得する', async () => {
		await post();
		await post({ userId: 'other' });
		notifications.mockResolvedValue([]);
		followers.mockResolvedValue([]);
		vi.spyOn(cache.userFollowingsCache, 'refresh').mockResolvedValue();
		await app.get(UserFollowingService).unfollow(me, target);
		notify.mockClear();
		push.mockClear();
		await post();
		expect(notify).not.toHaveBeenCalled();
		expect(recipients()).not.toContain('homeTimeline:follower');
		expect(recipients()).toContain('userListTimeline:list');
		await post({ userId: 'other' });
		expect(notify).toHaveBeenCalledTimes(1);
		expect(recipients()).toContain('homeTimeline:follower');
		expect(notifications).toHaveBeenCalledTimes(3);
		expect(followers).toHaveBeenCalledTimes(3);
		expect(memberships).toHaveBeenCalledTimes(2);
	});

	test('リストのメンバーを追加・削除すると、そのメンバーの所属リストだけを再取得する', async () => {
		const lists = app.get(UserListService);
		await lists.onModuleInit();
		memberships.mockResolvedValueOnce([]);
		await post();
		await post({ userId: 'other' });
		await lists.addMember(target, userList, me);
		push.mockClear();
		await post();
		expect(recipients()).toContain('userListTimeline:list');
		await post({ userId: 'other' });
		expect(memberships).toHaveBeenCalledTimes(3);

		memberships.mockResolvedValue([]);
		await lists.removeMember(target, userList);
		push.mockClear();
		await post();
		expect(recipients()).not.toContain('userListTimeline:list');
		await post({ userId: 'other' });
		expect(recipients()).toContain('userListTimeline:list');
		expect(memberships).toHaveBeenCalledTimes(4);
		expect(followers).toHaveBeenCalledTimes(2);
		expect(notifications).toHaveBeenCalledTimes(2);
	});

	test('フォロー成立後にプロフィールの取得に失敗しても、投稿通知とホームの配信先を再取得する', async () => {
		await post();
		vi.spyOn(cache.userFollowingsCache, 'refresh').mockResolvedValue();
		vi.spyOn(cache.userProfileCache, 'fetch').mockRejectedValue(new Error('profile failed'));
		const following = app.get(UserFollowingService);
		await expect(following['insertFollowingDoc'](target, me)).rejects.toThrow('profile failed');
		await post();
		expect(notifications).toHaveBeenCalledTimes(2);
		expect(followers).toHaveBeenCalledTimes(2);
		expect(memberships).toHaveBeenCalledTimes(1);
	});

	test('フォロー先の投稿通知と返信表示の設定を変更すると、その投稿者の配信だけに反映する', async () => {
		await post();
		await post({ userId: 'other' });
		notifications.mockResolvedValue([]);
		followers.mockResolvedValue([{ ...follower, withReplies: true }]);
		await app.get(UpdateFollowing).exec({ userId: author.id, notify: 'none', withReplies: true }, me, null);
		expect(updateFollowings).toHaveBeenCalledExactlyOnceWith({ id: 'following' }, { notify: null, withReplies: true });
		notify.mockClear();
		push.mockClear();
		await post();
		expect(notify).not.toHaveBeenCalled();
		await post({ reply: new MiNote({ id: 'reply' }), replyId: 'reply', replyUserId: 'target' });
		expect(recipients().filter(key => key === 'homeTimeline:follower')).toHaveLength(2);
		await post({ userId: 'other' });
		expect(notifications).toHaveBeenCalledTimes(3);
		expect(followers).toHaveBeenCalledTimes(3);
		expect(memberships).toHaveBeenCalledTimes(2);
	});

	test('フォロー設定を一括変更すると、複数の投稿者の投稿通知とホームの配信先を再取得する', async () => {
		await post();
		await post({ userId: 'other' });
		await app.get(UpdateAllFollowings).exec({ notify: 'none', withReplies: true }, me, null);
		await post();
		await post({ userId: 'other' });
		expect(notifications).toHaveBeenCalledTimes(4);
		expect(followers).toHaveBeenCalledTimes(4);
		expect(memberships).toHaveBeenCalledTimes(2);
	});

	test('フォロー設定の一括変更が成功するまで配信先のキャッシュを維持する', async () => {
		await post();
		const endpoint = app.get(UpdateAllFollowings);
		updateFollowings.mockRejectedValueOnce(new Error('update failed'));
		await expect(endpoint.exec({ notify: 'none' }, me, null)).rejects.toThrow('update failed');
		await post();
		expectQueries(1);

		const pending = Promise.withResolvers<void>();
		updateFollowings.mockReturnValueOnce(pending.promise);
		const updating = endpoint.exec({ notify: 'none' }, me, null);
		await post();
		expectQueries(1);
		pending.resolve();
		await updating;
		await post();
		expect(notifications).toHaveBeenCalledTimes(2);
		expect(followers).toHaveBeenCalledTimes(2);
	});

	test('リストの返信表示設定を変更すると、対象メンバーの配信だけに反映する', async () => {
		await post();
		await post({ userId: 'other' });
		memberships.mockResolvedValue([{ ...list, withReplies: true }]);
		await app.get(UserListService).updateMembership(target, userList, { withReplies: true });
		push.mockClear();
		await post({ reply: new MiNote({ id: 'reply' }), replyId: 'reply', replyUserId: 'target' });
		expect(recipients()).toContain('userListTimeline:list');
		await post({ userId: 'other' });
		expect(memberships).toHaveBeenCalledTimes(3);
		expect(notifications).toHaveBeenCalledTimes(2);
		expect(followers).toHaveBeenCalledTimes(2);
	});

	test('休眠したフォロワーをホームの配信先から外し、復帰したら再び配信する', async () => {
		await post();
		findUsers.mockResolvedValue([me]);
		followers.mockResolvedValue([]);
		await service.checkHibernation([follower]);
		push.mockClear();
		await post();
		expect(recipients()).not.toContain('homeTimeline:follower');
		followers.mockResolvedValue([follower]);
		await app.get(UserService).updateLastActiveDate(new MiUser({ id: me.id, isHibernated: true }));
		await post();
		expect(recipients()).toContain('homeTimeline:follower');
		expect(followers).toHaveBeenCalledTimes(3);
		expect(notifications).toHaveBeenCalledTimes(1);
		expect(memberships).toHaveBeenCalledTimes(1);
	});

	test('リストを削除すると所属リストを再取得し、削除したリストへの配信を止める', async () => {
		await post();
		memberships.mockResolvedValue([]);
		await app.get(DeleteList).exec({ listId: userList.id }, me, null);
		push.mockClear();
		await post();
		expect(recipients()).not.toContain('userListTimeline:list');
		expect(memberships).toHaveBeenCalledTimes(2);
		expect(followers).toHaveBeenCalledTimes(1);
		expect(notifications).toHaveBeenCalledTimes(1);
	});

	test.each([true, false])('アカウントを物理削除した場合だけ配信先のキャッシュを無効化する（論理削除 %s）', async soft => {
		await post();
		notifications.mockResolvedValue([]);
		followers.mockResolvedValue([]);
		memberships.mockResolvedValue([]);
		const processor = app.get(DeleteAccountProcessorService);
		await processor.process({ data: { user: { id: me.id }, soft } } as Parameters<typeof processor.process>[0]);
		notify.mockClear();
		push.mockClear();
		await post();
		expectQueries(soft ? 1 : 2);
		if (soft) return;
		expect(notify).not.toHaveBeenCalled();
		expect(recipients()).toEqual(['homeTimeline:author']);
	});

	test('ホームの配信先を取得できなかった場合は、リストの取得結果を再利用してホームだけ再検索する', async () => {
		const note = new MiNote({ id: 'note', visibility: 'public', userId: author.id, fileIds: [] });
		followers.mockRejectedValueOnce(new Error('failed'));
		await expect(service['pushToTl'](note, author)).rejects.toThrow('failed');
		await service['pushToTl'](note, author);
		expect(followers).toHaveBeenCalledTimes(2);
		expect(memberships).toHaveBeenCalledTimes(1);
		expect(recipients()).toContain('homeTimeline:follower');
	});

	test.each(['success', 'failure'])('無効化前の検索が遅れて完了しても新しいキャッシュを維持する（先の検索結果 %s）', async outcome => {
		const note = new MiNote({ id: 'note', visibility: 'public', userId: author.id, fileIds: [] });
		const pending = Promise.withResolvers<typeof follower[]>();
		followers.mockReturnValueOnce(pending.promise).mockResolvedValue([]);
		const first = service['pushToTl'](note, author);
		await emit({ type: 'unfollow', body: { followeeId: author.id, followerId: 'follower' } });
		await service['pushToTl'](note, author);
		if (outcome === 'failure') {
			pending.reject(new Error('failed'));
			await expect(first).rejects.toThrow('failed');
		} else {
			pending.resolve([follower]);
			await first;
		}
		push.mockClear();
		await service['pushToTl'](note, author);
		expect(followers).toHaveBeenCalledTimes(2);
		expect(recipients()).not.toContain('homeTimeline:follower');
	});
});
