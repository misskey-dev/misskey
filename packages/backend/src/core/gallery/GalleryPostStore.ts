/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import { Inject, Injectable } from '@nestjs/common';
import { In } from 'typeorm';
import { DI } from '@/di-symbols.js';
import type { GalleryPostsRepository } from '@/models/_.js';
import { MiGalleryPost } from '@/models/GalleryPost.js';
import type { MiUser } from '@/models/User.js';
import { QueryService } from '@/core/QueryService.js';
import type { PaginationParams } from '@/core/QueryService.js';
import { bindThis } from '@/decorators.js';

export type NewGalleryPost = Pick<MiGalleryPost, 'id' | 'updatedAt' | 'title' | 'userId' | 'fileIds'> & {
	description?: MiGalleryPost['description'];
	isSensitive?: MiGalleryPost['isSensitive'];
};

export type GalleryPostChanges = Pick<MiGalleryPost, 'updatedAt'> & Partial<Pick<MiGalleryPost, 'title' | 'description' | 'isSensitive' | 'fileIds'>>;

/**
 * gallery_post テーブルへのデータアクセス。
 * TypeORM のリポジトリを直接触るのはこのクラスの中だけにし、呼び出し側には用途を表すメソッドだけを見せる。
 */
@Injectable()
export class GalleryPostStore {
	constructor(
		@Inject(DI.galleryPostsRepository)
		private galleryPostsRepository: GalleryPostsRepository,

		private queryService: QueryService,
	) {
	}

	@bindThis
	public findById(id: MiGalleryPost['id']): Promise<MiGalleryPost | null> {
		return this.galleryPostsRepository.findOneBy({ id });
	}

	/** 返却順は保証しない */
	@bindThis
	public async findByIds(ids: MiGalleryPost['id'][]): Promise<MiGalleryPost[]> {
		if (ids.length === 0) return [];
		return await this.galleryPostsRepository.findBy({ id: In(ids) });
	}

	/** 投稿者 (user) を join して返す */
	@bindThis
	public list(pagination: PaginationParams): Promise<MiGalleryPost[]> {
		return this.queryService.makePaginationQuery(this.galleryPostsRepository.createQueryBuilder('post'), pagination)
			.innerJoinAndSelect('post.user', 'user')
			.limit(pagination.limit)
			.getMany();
	}

	@bindThis
	public listByUser(userId: MiUser['id'], pagination: PaginationParams): Promise<MiGalleryPost[]> {
		return this.queryService.makePaginationQuery(this.galleryPostsRepository.createQueryBuilder('post'), pagination)
			.andWhere('post.userId = :userId', { userId })
			.limit(pagination.limit)
			.getMany();
	}

	/** いいねが 1 件以上ある投稿を、いいね数の多い順に返す */
	@bindThis
	public listPopular(limit: number): Promise<MiGalleryPost[]> {
		return this.galleryPostsRepository.createQueryBuilder('post')
			.andWhere('post.likedCount > 0')
			.orderBy('post.likedCount', 'DESC')
			.limit(limit)
			.getMany();
	}

	@bindThis
	public insert(post: NewGalleryPost): Promise<MiGalleryPost> {
		return this.galleryPostsRepository.insertOne(new MiGalleryPost(post));
	}

	/** userId が投稿者である場合のみ更新する。該当行が無くてもエラーにはならない */
	@bindThis
	public async updateOwned(id: MiGalleryPost['id'], userId: MiUser['id'], changes: GalleryPostChanges): Promise<void> {
		await this.galleryPostsRepository.update({ id, userId }, changes);
	}

	@bindThis
	public async delete(id: MiGalleryPost['id']): Promise<void> {
		await this.galleryPostsRepository.delete(id);
	}

	@bindThis
	public async incrementLikedCount(id: MiGalleryPost['id']): Promise<void> {
		await this.galleryPostsRepository.increment({ id }, 'likedCount', 1);
	}

	@bindThis
	public async decrementLikedCount(id: MiGalleryPost['id']): Promise<void> {
		await this.galleryPostsRepository.decrement({ id }, 'likedCount', 1);
	}
}
