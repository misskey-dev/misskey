/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import { Inject, Injectable } from '@nestjs/common';
import * as Redis from 'ioredis';
import type { BlockingsRepository, FollowingsRepository, MutingsRepository, RenoteMutingsRepository, MiUserProfile, UserProfilesRepository, UsersRepository, MiFollowing, MiUserListMembership } from '@/models/_.js';
import { MemoryKVCache, RedisKVCache } from '@/misc/cache.js';
import type { MiLocalUser, MiUser } from '@/models/User.js';
import { DI } from '@/di-symbols.js';
import { UserEntityService } from '@/core/entities/UserEntityService.js';
import { bindThis } from '@/decorators.js';
import { GlobalEventSubscribeService, type InternalEvent } from '@/core/GlobalEventSubscribeService.js';
import type { OnApplicationShutdown } from '@nestjs/common';

const NOTE_RECIPIENT_CACHE_TTL_MS = 30_000;
const NOTE_RECIPIENT_CACHE_MAX_AUTHORS = 256;

function createNoteRecipientCache<T>() {
	return new MemoryKVCache<Promise<T[]>>(NOTE_RECIPIENT_CACHE_TTL_MS, NOTE_RECIPIENT_CACHE_MAX_AUTHORS);
}

function clearCache(cache: MemoryKVCache<unknown>): void {
	for (const [key] of cache.entries) cache.delete(key);
}

@Injectable()
export class CacheService implements OnApplicationShutdown {
	private readonly unsubscribe: () => void;
	public userByIdCache: MemoryKVCache<MiUser>;
	public localUserByNativeTokenCache: MemoryKVCache<MiLocalUser | null>;
	public localUserByIdCache: MemoryKVCache<MiLocalUser>;
	public uriPersonCache: MemoryKVCache<MiUser | null>;
	public userProfileCache: RedisKVCache<MiUserProfile>;
	public userMutingsCache: RedisKVCache<Set<string>>;
	public userBlockingCache: RedisKVCache<Set<string>>;
	public userBlockedCache: RedisKVCache<Set<string>>; // NOTE: 「被」Blockキャッシュ
	public renoteMutingsCache: RedisKVCache<Set<string>>;
	public userFollowingsCache: RedisKVCache<Record<string, Pick<MiFollowing, 'withReplies'> | undefined>>;
	public readonly noteNotificationFollowersCache = createNoteRecipientCache<Pick<MiFollowing, 'followerId'>>();
	public readonly noteTimelineFollowersCache = createNoteRecipientCache<Pick<MiFollowing, 'followerId' | 'withReplies'>>();
	public readonly noteListMembershipsCache = createNoteRecipientCache<Pick<MiUserListMembership, 'userListId' | 'userListUserId' | 'withReplies'>>();

	constructor(
		@Inject(DI.redis)
		private redisClient: Redis.Redis,

		@Inject(DI.usersRepository)
		private usersRepository: UsersRepository,

		@Inject(DI.userProfilesRepository)
		private userProfilesRepository: UserProfilesRepository,

		@Inject(DI.mutingsRepository)
		private mutingsRepository: MutingsRepository,

		@Inject(DI.blockingsRepository)
		private blockingsRepository: BlockingsRepository,

		@Inject(DI.renoteMutingsRepository)
		private renoteMutingsRepository: RenoteMutingsRepository,

		@Inject(DI.followingsRepository)
		private followingsRepository: FollowingsRepository,

		private userEntityService: UserEntityService,
		globalEventSubscribeService: GlobalEventSubscribeService,
	) {
		this.userByIdCache = new MemoryKVCache<MiUser>(1000 * 60 * 5); // 5m
		this.localUserByNativeTokenCache = new MemoryKVCache<MiLocalUser | null>(1000 * 60 * 5); // 5m
		this.localUserByIdCache = new MemoryKVCache<MiLocalUser>(1000 * 60 * 5); // 5m
		this.uriPersonCache = new MemoryKVCache<MiUser | null>(1000 * 60 * 5); // 5m

		this.userProfileCache = new RedisKVCache<MiUserProfile>(this.redisClient, 'userProfile', {
			lifetime: 1000 * 60 * 30, // 30m
			memoryCacheLifetime: 1000 * 60, // 1m
			fetcher: (key) => this.userProfilesRepository.findOneByOrFail({ userId: key }),
			toRedisConverter: (value) => JSON.stringify(value),
			fromRedisConverter: (value) => JSON.parse(value), // TODO: date型の考慮
		});

		this.userMutingsCache = new RedisKVCache<Set<string>>(this.redisClient, 'userMutings', {
			lifetime: 1000 * 60 * 30, // 30m
			memoryCacheLifetime: 1000 * 60, // 1m
			fetcher: (key) => this.mutingsRepository.find({
				where: { muterId: key },
				select: { muteeId: true },
			}).then(xs => new Set(xs.map(x => x.muteeId))),
			toRedisConverter: (value) => JSON.stringify(Array.from(value)),
			fromRedisConverter: (value) => new Set(JSON.parse(value)),
		});

		this.userBlockingCache = new RedisKVCache<Set<string>>(this.redisClient, 'userBlocking', {
			lifetime: 1000 * 60 * 30, // 30m
			memoryCacheLifetime: 1000 * 60, // 1m
			fetcher: (key) => this.blockingsRepository.find({
				where: { blockerId: key },
				select: { blockeeId: true },
			}).then(xs => new Set(xs.map(x => x.blockeeId))),
			toRedisConverter: (value) => JSON.stringify(Array.from(value)),
			fromRedisConverter: (value) => new Set(JSON.parse(value)),
		});

		this.userBlockedCache = new RedisKVCache<Set<string>>(this.redisClient, 'userBlocked', {
			lifetime: 1000 * 60 * 30, // 30m
			memoryCacheLifetime: 1000 * 60, // 1m
			fetcher: (key) => this.blockingsRepository.find({
				where: { blockeeId: key },
				select: { blockerId: true },
			}).then(xs => new Set(xs.map(x => x.blockerId))),
			toRedisConverter: (value) => JSON.stringify(Array.from(value)),
			fromRedisConverter: (value) => new Set(JSON.parse(value)),
		});

		this.renoteMutingsCache = new RedisKVCache<Set<string>>(this.redisClient, 'renoteMutings', {
			lifetime: 1000 * 60 * 30, // 30m
			memoryCacheLifetime: 1000 * 60, // 1m
			fetcher: (key) => this.renoteMutingsRepository.find({
				where: { muterId: key },
				select: { muteeId: true },
			}).then(xs => new Set(xs.map(x => x.muteeId))),
			toRedisConverter: (value) => JSON.stringify(Array.from(value)),
			fromRedisConverter: (value) => new Set(JSON.parse(value)),
		});

		this.userFollowingsCache = new RedisKVCache<Record<string, Pick<MiFollowing, 'withReplies'> | undefined>>(this.redisClient, 'userFollowings', {
			lifetime: 1000 * 60 * 30, // 30m
			memoryCacheLifetime: 1000 * 60, // 1m
			fetcher: (key) => this.followingsRepository.find({
				where: { followerId: key },
				select: { followeeId: true, withReplies: true },
			}).then(xs => {
				const obj: Record<string, Pick<MiFollowing, 'withReplies'> | undefined> = {};
				for (const x of xs) {
					obj[x.followeeId] = { withReplies: x.withReplies };
				}
				return obj;
			}),
			toRedisConverter: (value) => JSON.stringify(value),
			fromRedisConverter: (value) => JSON.parse(value),
		});

		// NOTE: チャンネルのフォロー状況キャッシュはChannelFollowingServiceで行っている

		this.unsubscribe = globalEventSubscribeService.subscribeInternal(this.onInternalEvent);
	}

	private invalidateNoteFollowers(authorId: string | null): void {
		if (authorId == null) {
			clearCache(this.noteNotificationFollowersCache);
			clearCache(this.noteTimelineFollowersCache);
			return;
		}
		this.noteNotificationFollowersCache.delete(authorId);
		this.noteTimelineFollowersCache.delete(authorId);
	}

	@bindThis
	private async onInternalEvent({ type, body }: InternalEvent): Promise<void> {
		switch (type) {
			case 'userChangeSuspendedState':
			case 'userChangeDeletedState':
			case 'remoteUserUpdated':
			case 'localUserUpdated': {
				const user = await this.usersRepository.findOneBy({ id: body.id });
				if (user == null) {
					this.userByIdCache.delete(body.id);
					this.localUserByIdCache.delete(body.id);
					for (const [k, v] of this.uriPersonCache.entries) {
						if (v.value?.id === body.id) {
							this.uriPersonCache.delete(k);
						}
					}
				} else {
					this.userByIdCache.set(user.id, user);
					for (const [k, v] of this.uriPersonCache.entries) {
						if (v.value?.id === user.id) {
							this.uriPersonCache.set(k, user);
						}
					}
					if (this.userEntityService.isLocalUser(user)) {
						this.localUserByNativeTokenCache.set(user.token!, user);
						this.localUserByIdCache.set(user.id, user);
					}
				}
				break;
			}
			case 'userTokenRegenerated': {
				const user = await this.usersRepository.findOneByOrFail({ id: body.id }) as MiLocalUser;
				this.localUserByNativeTokenCache.delete(body.oldToken);
				this.localUserByNativeTokenCache.set(body.newToken, user);
				break;
			}
			case 'follow': {
				this.invalidateNoteFollowers(body.followeeId);
				const follower = this.userByIdCache.get(body.followerId);
				if (follower) follower.followingCount++;
				const followee = this.userByIdCache.get(body.followeeId);
				if (followee) followee.followersCount++;
				await this.userFollowingsCache.delete(body.followerId);
				break;
			}
			case 'unfollow':
			case 'followingsUpdated':
				this.invalidateNoteFollowers(body.followeeId);
				break;
			case 'followerHibernationChanged':
				clearCache(this.noteTimelineFollowersCache);
				break;
			case 'userListMemberAdded':
			case 'userListMemberRemoved':
			case 'userListMemberUpdated':
				this.noteListMembershipsCache.delete(body.memberId);
				break;
			case 'userListDeleted':
				clearCache(this.noteListMembershipsCache);
				break;
			case 'userDeleted':
				this.invalidateNoteFollowers(null);
				clearCache(this.noteListMembershipsCache);
				break;
			default:
				break;
		}
	}

	@bindThis
	public findUserById(userId: MiUser['id']) {
		return this.userByIdCache.fetch(userId, () => this.usersRepository.findOneByOrFail({ id: userId }));
	}

	@bindThis
	public dispose(): void {
		this.unsubscribe();
		this.userByIdCache.dispose();
		this.localUserByNativeTokenCache.dispose();
		this.localUserByIdCache.dispose();
		this.uriPersonCache.dispose();
		this.userProfileCache.dispose();
		this.userMutingsCache.dispose();
		this.userBlockingCache.dispose();
		this.userBlockedCache.dispose();
		this.renoteMutingsCache.dispose();
		this.userFollowingsCache.dispose();
		this.noteNotificationFollowersCache.dispose();
		this.noteTimelineFollowersCache.dispose();
		this.noteListMembershipsCache.dispose();
	}

	@bindThis
	public onApplicationShutdown(signal?: string | undefined): void {
		this.dispose();
	}
}
