/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import { Inject, Injectable } from '@nestjs/common';
import * as Redis from 'ioredis';
import { In, LessThan } from 'typeorm';
import type { Config } from '@/config.js';
import { FanoutTimelineService } from '@/core/FanoutTimelineService.js';
import { GlobalEventSubscribeService, type InternalEvent } from '@/core/GlobalEventSubscribeService.js';
import { GlobalEventPublishService } from '@/core/GlobalEventPublishService.js';
import { UtilityService } from '@/core/UtilityService.js';
import { DI } from '@/di-symbols.js';
import * as Acct from '@/misc/acct.js';
import { MemorySingleCache } from '@/misc/cache.js';
import type { Packed } from '@/misc/json-schema.js';
import type { AntennasRepository, UserListMembershipsRepository } from '@/models/_.js';
import { ANTENNA_KEYWORD_GROUPS_MAX, ANTENNA_KEYWORD_LENGTH_MAX, ANTENNA_KEYWORDS_PER_GROUP_MAX, ANTENNA_USERS_MAX } from '@/models/Antenna.js';
import type { MiAntenna } from '@/models/Antenna.js';
import type { MiNote } from '@/models/Note.js';
import type { MiUser } from '@/models/User.js';
import type { DeepReadonly } from '@/types.js';
import { CacheService } from './CacheService.js';
import type { OnApplicationShutdown } from '@nestjs/common';

type NoteUser = Pick<MiUser, 'id' | 'username' | 'host' | 'isBot'>;
type CachedAntenna = DeepReadonly<MiAntenna>;

type NoteMatchCache = {
	rawText?: string;
	lowerText?: string;
	userAcct?: string;
};

/**
 * 文字列を先頭から maxLength 文字 (コードポイント単位、API の maxLength と同じ数え方) までに切り詰める。
 * サロゲートペアの途中で切らないよう、コードユニット単位の slice は使わない
 */
function truncateByCodePoints(str: string, maxLength: number): string {
	// コードポイント数はコードユニット数以下なので、それで収まるなら切り詰める必要はない
	if (str.length <= maxLength) return str;

	let index = 0;
	for (let count = 0; count < maxLength && index < str.length; count++) {
		index += str.codePointAt(index)! > 0xffff ? 2 : 1;
	}
	return str.slice(0, index);
}

@Injectable()
export class AntennaService implements OnApplicationShutdown {
	private readonly unsubscribe: () => void;
	private readonly antennasCache = new MemorySingleCache<CachedAntenna[]>(1000 * 60 * 60); // 1h
	private loading: Promise<CachedAntenna[]> | null = null;
	// ノートごとに users をパースし直さないよう、アンテナ (のオブジェクト) ごとに正規化済みの acct を保持する
	// アンテナが更新されるとオブジェクトごと差し替えられるので、WeakMap で古いものは自然に破棄される
	private antennaUserAcctsCache = new WeakMap<CachedAntenna, Set<string>>();
	// 同様に、ノートごとにキーワードを正規化し直さないよう、アンテナごとに正規化済みのキーワードを保持する
	private antennaKeywordsCache = new WeakMap<CachedAntenna, { keywords: string[][]; excludeKeywords: string[][] }>();

	constructor(
		@Inject(DI.config)
		private config: Config,

		@Inject(DI.redisForTimelines)
		private redisForTimelines: Redis.Redis,

		@Inject(DI.antennasRepository)
		private antennasRepository: AntennasRepository,

		@Inject(DI.userListMembershipsRepository)
		private userListMembershipsRepository: UserListMembershipsRepository,

		private cacheService: CacheService,
		private utilityService: UtilityService,
		private globalEventPublishService: GlobalEventPublishService,
		private fanoutTimelineService: FanoutTimelineService,
		globalEventSubscribeService: GlobalEventSubscribeService,
	) {
		this.unsubscribe = globalEventSubscribeService.subscribeInternal(event => this.onInternalEvent(event));
	}

	private onInternalEvent({ type, body }: InternalEvent): void {
		switch (type) {
			case 'antennaCreated':
			case 'antennaDeleted':
			case 'antennaUpdated': {
				const antennas = this.antennasCache.get();
				if (antennas == null) break;

				const idx = antennas.findIndex(a => a.id === body.id);
				if (type === 'antennaDeleted' || !body.isActive) {
					if (idx >= 0) {
						// アンテナが削除された or 非アクティブになった場合にキャッシュから削除
						antennas.splice(idx, 1);
					}
					break;
				}

				const antenna = {
					...body,
					lastUsedAt: new Date(body.lastUsedAt),
					user: null, // joinなカラムは通常取ってこないので
					userList: null, // joinなカラムは通常取ってこないので
				};
				if (idx >= 0) {
					antennas[idx] = antenna;
				} else {
					antennas.push(antenna);
				}
				break;
			}
			default:
				break;
		}
	}

	public async addNoteToAntennas(note: MiNote, noteUser: NoteUser): Promise<CachedAntenna[]> {
		const antennas = await this.getAntennas();
		// 本文と投稿者の acct は必要になった時点で正規化し、このノートの判定中だけ共有する
		const noteCache: NoteMatchCache = {};
		const antennasWithMatchResult = await Promise.all(antennas.map(antenna => this.checkHitAntenna(antenna, note, noteUser, noteCache).then(hit => [antenna, hit] as const)));
		const matchedAntennas = antennasWithMatchResult.filter(([, hit]) => hit).map(([antenna]) => antenna);

		const redisPipeline = this.redisForTimelines.pipeline();

		for (const antenna of matchedAntennas) {
			this.fanoutTimelineService.push(`antennaTimeline:${antenna.id}`, note.id, 200, redisPipeline);
		}

		redisPipeline.exec();

		return matchedAntennas;
	}

	// NOTE: フォローしているユーザーのノート、リストのユーザーのノート、グループのユーザーのノート指定はパフォーマンス上の理由で無効になっている

	public async checkHitAntenna(antenna: CachedAntenna, note: MiNote | Packed<'Note'>, noteUser: NoteUser, noteCache: NoteMatchCache = {}): Promise<boolean> {
		if (antenna.excludeNotesInSensitiveChannel && note.channel?.isSensitive) return false;

		if (antenna.excludeBots && noteUser.isBot) return false;

		if (antenna.localOnly && noteUser.host != null) return false;

		if (!antenna.withReplies && note.replyId != null) return false;

		if (note.visibility === 'specified') {
			if (note.userId !== antenna.userId) {
				if (note.visibleUserIds == null) return false;
				if (!note.visibleUserIds.includes(antenna.userId)) return false;
			}
		}

		if (note.visibility === 'followers') {
			const isFollowing = Object.hasOwn(await this.cacheService.userFollowingsCache.fetch(antenna.userId), note.userId);
			if (!isFollowing && antenna.userId !== note.userId) return false;
		}

		if (antenna.src === 'home') {
			// TODO
		} else if (antenna.src === 'list') {
			if (antenna.userListId == null) return false;
			const exists = await this.userListMembershipsRepository.exists({
				where: {
					userListId: antenna.userListId,
					userId: note.userId,
				},
			});
			if (!exists) return false;
		} else if (antenna.src === 'users' || antenna.src === 'users_blacklist') {
			noteCache.userAcct ??= this.utilityService.getFullApAccount(noteUser.username, noteUser.host).toLowerCase();
			const isListed = this.getAntennaUserAccts(antenna).has(noteCache.userAcct);
			if (antenna.src === 'users' ? !isListed : isListed) return false;
		}

		const { keywords, excludeKeywords } = this.getAntennaKeywords(antenna);

		if (keywords.length > 0 || excludeKeywords.length > 0) {
			if (note.text == null && note.cw == null) return false;

			noteCache.rawText ??= (note.text ?? '') + '\n' + (note.cw ?? '');
			const text = antenna.caseSensitive ? noteCache.rawText : (noteCache.lowerText ??= noteCache.rawText.toLowerCase());

			if (keywords.length > 0) {
				const matched = keywords.some(and => and.every(keyword => text.includes(keyword)));
				if (!matched) return false;
			}

			if (excludeKeywords.length > 0) {
				const matched = excludeKeywords.some(and => and.every(keyword => text.includes(keyword)));
				if (matched) return false;
			}
		}

		if (antenna.withFile) {
			if (note.fileIds && note.fileIds.length === 0) return false;
		}

		// TODO: eval expression

		return true;
	}

	private getAntennaKeywords(antenna: CachedAntenna): { keywords: string[][]; excludeKeywords: string[][] } {
		let cached = this.antennaKeywordsCache.get(antenna);
		if (cached == null) {
			cached = {
				keywords: this.normalizeKeywords(antenna.keywords, antenna.caseSensitive),
				excludeKeywords: this.normalizeKeywords(antenna.excludeKeywords, antenna.caseSensitive),
			};
			this.antennaKeywordsCache.set(antenna, cached);
		}
		return cached;
	}

	// 上限の導入前に保存されたものなど、上限を超える指定があっても評価する数・長さは上限までに抑える
	private normalizeKeywords(keywords: CachedAntenna['keywords'], caseSensitive: boolean): string[][] {
		const result: string[][] = [];

		for (const group of keywords) {
			const normalized: string[] = [];

			for (const keyword of group) {
				// Clean up
				if (keyword === '') continue;

				const word = truncateByCodePoints(keyword, ANTENNA_KEYWORD_LENGTH_MAX);
				normalized.push(caseSensitive ? word : word.toLowerCase());

				if (normalized.length >= ANTENNA_KEYWORDS_PER_GROUP_MAX) break;
			}

			if (normalized.length > 0) result.push(normalized);

			if (result.length >= ANTENNA_KEYWORD_GROUPS_MAX) break;
		}

		return result;
	}

	private getAntennaUserAccts(antenna: CachedAntenna): Set<string> {
		let accts = this.antennaUserAcctsCache.get(antenna);
		if (accts == null) {
			accts = new Set(antenna.users.slice(0, ANTENNA_USERS_MAX).map(x => {
				const { username, host } = Acct.parse(x);
				return this.utilityService.getFullApAccount(username, host).toLowerCase();
			}));
			this.antennaUserAcctsCache.set(antenna, accts);
		}
		return accts;
	}

	public getAntennas() {
		return this.antennasCache.fetch(() => {
			this.loading ??= this.antennasRepository.findBy({ isActive: true }).finally(() => {
				this.loading = null;
			});
			return this.loading;
		});
	}

	public async markAntennaAsUsed(antennaId: MiAntenna['id'], userId: MiUser['id']): Promise<boolean> {
		const criteria = { id: antennaId, userId };
		const lastUsedAt = new Date();

		const result = await this.antennasRepository.update({ ...criteria, isActive: true }, { lastUsedAt });
		if (result.affected === 1) {
			// アクティブなアンテナは最終利用日時の更新だけでよい
			return true;
		}

		const restarted = await this.antennasRepository.update(criteria, { isActive: true, lastUsedAt }, { returning: '*' });
		if (restarted.affected === 1) {
			// 最終利用日時を更新し、再開時点の設定を各プロセスに通知する
			const antenna: MiAntenna = restarted.raw[0];
			this.globalEventPublishService.publishInternalEvent('antennaUpdated', antenna);
			return true;
		}

		// 指定したユーザーのアンテナが見つからなかった
		return false;
	}

	public async deactivateUnusedAntennas(): Promise<void> {
		const threshold = this.config.deactivateAntennaThreshold;
		if (threshold <= 0) return;

		const result = await this.antennasRepository.update({
			isActive: true,
			lastUsedAt: LessThan(new Date(Date.now() - threshold)),
		}, {
			isActive: false,
		}, {
			returning: '*',
		});

		for (const antenna of result.raw as MiAntenna[]) {
			this.globalEventPublishService.publishInternalEvent('antennaUpdated', antenna);
		}
	}

	public async onMoveAccount(src: MiUser, dst: MiUser): Promise<void> {
		// There is a possibility for users to add the srcUser to their antennas, but it's low, so we don't check it.

		// Get MiAntenna[] from cache and filter to select antennas with the src user is in the users list
		const srcUserAcct = this.utilityService.getFullApAccount(src.username, src.host).toLowerCase();
		const antennasToMigrate: { id: MiAntenna['id']; srcEntry: string }[] = [];
		for (const antenna of await this.getAntennas()) {
			const srcEntry = antenna.users.find(user => {
				const { username, host } = Acct.parse(user);
				return this.utilityService.getFullApAccount(username, host).toLowerCase() === srcUserAcct;
			});
			if (srcEntry != null) antennasToMigrate.push({ id: antenna.id, srcEntry });
		}

		if (antennasToMigrate.length === 0) return;

		const antennaIds = antennasToMigrate.map(x => x.id);

		const dstUserAcct = '@' + Acct.toString({ username: dst.username, host: dst.host });

		for (const { id, srcEntry } of antennasToMigrate) {
			// 移行先を users の末尾に追加する。
			// ただし既に上限に達している場合は、追加しても評価の対象外になる (編集時も上限超過で保存できなくなる) ため、
			// 移行元のエントリを移行先で置き換える
			await this.antennasRepository.createQueryBuilder('antenna')
				.update()
				.set({
					users: () => `CASE
						WHEN :dstUserAcct = ANY(antenna.users) THEN antenna.users
						WHEN cardinality(antenna.users) < :usersMax THEN array_append(antenna.users, :dstUserAcct)
						ELSE array_replace(antenna.users, :srcEntry, :dstUserAcct)
					END`,
				})
				.where('antenna.id = :id', { id })
				.setParameters({ dstUserAcct, srcEntry, usersMax: ANTENNA_USERS_MAX })
				.execute();
		}

		// announce update to event
		for (const newAntenna of await this.antennasRepository.findBy({ id: In(antennaIds) })) {
			this.globalEventPublishService.publishInternalEvent('antennaUpdated', newAntenna);
		}
	}

	public dispose(): void {
		this.unsubscribe();
	}

	public onApplicationShutdown(signal?: string | undefined): void {
		this.dispose();
	}
}
