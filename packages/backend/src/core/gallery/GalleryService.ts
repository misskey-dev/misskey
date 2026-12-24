/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import { Injectable } from '@nestjs/common';
import type { MiGalleryLike } from '@/models/GalleryLike.js';
import type { MiGalleryPost } from '@/models/GalleryPost.js';
import type { MiDriveFile } from '@/models/DriveFile.js';
import type { MiUser } from '@/models/User.js';
import { CacheService } from '@/core/CacheService.js';
import { FeaturedService, GALLERY_POSTS_RANKING_WINDOW } from '@/core/FeaturedService.js';
import { IdService } from '@/core/IdService.js';
import { ModerationLogService } from '@/core/ModerationLogService.js';
import type { PaginationParams } from '@/core/QueryService.js';
import { RoleService } from '@/core/RoleService.js';
import { DriveFileStore } from '@/core/drive/DriveFileStore.js';
import { bindThis } from '@/decorators.js';
import { GalleryLikeStore } from './GalleryLikeStore.js';
import { GalleryPostStore } from './GalleryPostStore.js';

const POPULAR_POSTS_LIMIT = 10;
const FEATURED_RANKING_THRESHOLD = 100;
const FEATURED_RANKING_CACHE_TTL = 1000 * 60 * 30;

type Actor = { id: MiUser['id'] };

/**
 * ギャラリーのユースケース。
 * API 層に依存しないよう、失敗は ApiError ではなくこのクラスの static なエラーで表す。
 */
@Injectable()
export class GalleryService {
	public static NoSuchPostError = class extends Error {};
	public static NoValidFilesError = class extends Error {};
	public static AccessDeniedError = class extends Error {};
	public static OwnPostError = class extends Error {};
	public static AlreadyLikedError = class extends Error {};
	public static NotLikedError = class extends Error {};

	private featuredRankingCache: MiGalleryPost['id'][] = [];
	private featuredRankingCacheFetchedAt = 0;

	constructor(
		private galleryPostStore: GalleryPostStore,
		private galleryLikeStore: GalleryLikeStore,
		private driveFileStore: DriveFileStore,
		private featuredService: FeaturedService,
		private idService: IdService,
		private roleService: RoleService,
		private cacheService: CacheService,
		private moderationLogService: ModerationLogService,
	) {
	}

	@bindThis
	public async getPost(postId: MiGalleryPost['id']): Promise<MiGalleryPost> {
		const post = await this.galleryPostStore.findById(postId);
		if (post == null) throw new GalleryService.NoSuchPostError('No such gallery post.');
		return post;
	}

	@bindThis
	public listPosts(pagination: PaginationParams): Promise<MiGalleryPost[]> {
		return this.galleryPostStore.list(pagination);
	}

	@bindThis
	public listPostsByUser(userId: MiUser['id'], pagination: PaginationParams): Promise<MiGalleryPost[]> {
		return this.galleryPostStore.listByUser(userId, pagination);
	}

	@bindThis
	public listPopularPosts(): Promise<MiGalleryPost[]> {
		return this.galleryPostStore.listPopular(POPULAR_POSTS_LIMIT);
	}

	/**
	 * ランキング上位の投稿を ID 降順で untilId より前から limit 件選んで返す。
	 * ランキングはプロセス内に一定時間キャッシュする。
	 */
	@bindThis
	public async listFeaturedPosts(params: { limit: number; untilId?: MiGalleryPost['id'] | null }): Promise<MiGalleryPost[]> {
		if (this.featuredRankingCacheFetchedAt === 0 || Date.now() - this.featuredRankingCacheFetchedAt >= FEATURED_RANKING_CACHE_TTL) {
			this.featuredRankingCache = await this.featuredService.getGalleryPostsRanking(FEATURED_RANKING_THRESHOLD);
			this.featuredRankingCacheFetchedAt = Date.now();
		}

		const untilId = params.untilId;
		const postIds = [...this.featuredRankingCache]
			.sort((a, b) => a > b ? -1 : 1)
			.filter(id => !untilId || id < untilId)
			.slice(0, params.limit);

		return await this.galleryPostStore.findByIds(postIds);
	}

	@bindThis
	public listLikesByUser(userId: MiUser['id'], pagination: PaginationParams): Promise<MiGalleryLike[]> {
		return this.galleryLikeStore.listByUser(userId, pagination);
	}

	/**
	 * fileIds のうち me が所有していないものは無視する。
	 * @throws {GalleryService.NoValidFilesError} 有効なファイルが 1 つも無い
	 */
	@bindThis
	public async create(me: Actor, params: {
		title: string;
		description?: string | null;
		fileIds: MiDriveFile['id'][];
		isSensitive?: boolean;
	}): Promise<MiGalleryPost> {
		const fileIds = await this.resolveOwnedFileIds(me, params.fileIds);

		return await this.galleryPostStore.insert({
			id: this.idService.gen(),
			updatedAt: new Date(),
			title: params.title,
			description: params.description,
			userId: me.id,
			isSensitive: params.isSensitive,
			fileIds,
		});
	}

	/**
	 * me が投稿者でない場合は何も更新せず、現在の投稿をそのまま返す。
	 * @throws {GalleryService.NoValidFilesError} fileIds を指定したが有効なファイルが 1 つも無い
	 * @throws {GalleryService.NoSuchPostError} 投稿が存在しない
	 */
	@bindThis
	public async update(me: Actor, postId: MiGalleryPost['id'], params: {
		title?: string;
		description?: string | null;
		fileIds?: MiDriveFile['id'][];
		isSensitive?: boolean;
	}): Promise<MiGalleryPost> {
		const fileIds = params.fileIds ? await this.resolveOwnedFileIds(me, params.fileIds) : undefined;

		await this.galleryPostStore.updateOwned(postId, me.id, {
			updatedAt: new Date(),
			title: params.title,
			description: params.description,
			isSensitive: params.isSensitive,
			fileIds,
		});

		return await this.getPost(postId);
	}

	/**
	 * 投稿者本人かモデレーターだけが削除できる。モデレーターが他人の投稿を削除した場合はモデレーションログに残す。
	 * @throws {GalleryService.NoSuchPostError}
	 * @throws {GalleryService.AccessDeniedError}
	 */
	@bindThis
	public async delete(me: Actor, postId: MiGalleryPost['id']): Promise<void> {
		const post = await this.getPost(postId);

		if (!await this.roleService.isModerator(me) && post.userId !== me.id) {
			throw new GalleryService.AccessDeniedError();
		}

		await this.galleryPostStore.delete(post.id);

		if (post.userId !== me.id) {
			const user = await this.cacheService.findUserById(post.userId);
			this.moderationLogService.log(me, 'deleteGalleryPost', {
				postId: post.id,
				postUserId: post.userId,
				postUserUsername: user.username,
				post,
			});
		}
	}

	/**
	 * @throws {GalleryService.NoSuchPostError}
	 * @throws {GalleryService.OwnPostError} 自分の投稿にはいいねできない
	 * @throws {GalleryService.AlreadyLikedError}
	 */
	@bindThis
	public async like(me: Actor, postId: MiGalleryPost['id']): Promise<void> {
		const post = await this.getPost(postId);

		if (post.userId === me.id) {
			throw new GalleryService.OwnPostError();
		}

		if (await this.galleryLikeStore.exists(post.id, me.id)) {
			throw new GalleryService.AlreadyLikedError();
		}

		await this.galleryLikeStore.insert({
			id: this.idService.gen(),
			postId: post.id,
			userId: me.id,
		});

		await this.updateRanking(post, 1);

		this.galleryPostStore.incrementLikedCount(post.id);
	}

	/**
	 * @throws {GalleryService.NoSuchPostError}
	 * @throws {GalleryService.NotLikedError}
	 */
	@bindThis
	public async unlike(me: Actor, postId: MiGalleryPost['id']): Promise<void> {
		const post = await this.getPost(postId);

		const like = await this.galleryLikeStore.find(post.id, me.id);
		if (like == null) {
			throw new GalleryService.NotLikedError();
		}

		await this.galleryLikeStore.delete(like.id);

		await this.updateRanking(post, -1);

		this.galleryPostStore.decrementLikedCount(post.id);
	}

	private async resolveOwnedFileIds(me: Actor, fileIds: MiDriveFile['id'][]): Promise<MiDriveFile['id'][]> {
		const files = await this.driveFileStore.findOwnedByIds(me.id, fileIds);
		if (files.length === 0) throw new GalleryService.NoValidFilesError('None of the specified files are available.');
		return files.map(file => file.id);
	}

	/** 投稿から一定期間内のいいねだけをランキングに反映する */
	private async updateRanking(post: MiGalleryPost, score: number): Promise<void> {
		if (Date.now() - this.idService.parse(post.id).date.getTime() < GALLERY_POSTS_RANKING_WINDOW) {
			await this.featuredService.updateGalleryPostsRanking(post.id, score);
		}
	}
}
