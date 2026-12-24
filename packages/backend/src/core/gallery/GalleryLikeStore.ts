/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import { Inject, Injectable } from '@nestjs/common';
import { DI } from '@/di-symbols.js';
import type { GalleryLikesRepository } from '@/models/_.js';
import type { MiGalleryLike } from '@/models/GalleryLike.js';
import type { MiGalleryPost } from '@/models/GalleryPost.js';
import type { MiUser } from '@/models/User.js';
import { QueryService } from '@/core/QueryService.js';
import type { PaginationParams } from '@/core/QueryService.js';
import { bindThis } from '@/decorators.js';

/**
 * gallery_like テーブルへのデータアクセス。
 * TypeORM のリポジトリを直接触るのはこのクラスの中だけにし、呼び出し側には用途を表すメソッドだけを見せる。
 */
@Injectable()
export class GalleryLikeStore {
	constructor(
		@Inject(DI.galleryLikesRepository)
		private galleryLikesRepository: GalleryLikesRepository,

		private queryService: QueryService,
	) {
	}

	@bindThis
	public exists(postId: MiGalleryPost['id'], userId: MiUser['id']): Promise<boolean> {
		return this.galleryLikesRepository.exists({ where: { postId, userId } });
	}

	@bindThis
	public find(postId: MiGalleryPost['id'], userId: MiUser['id']): Promise<MiGalleryLike | null> {
		return this.galleryLikesRepository.findOneBy({ postId, userId });
	}

	/** いいね対象の投稿 (post) を join して返す */
	@bindThis
	public listByUser(userId: MiUser['id'], pagination: PaginationParams): Promise<MiGalleryLike[]> {
		return this.queryService.makePaginationQuery(this.galleryLikesRepository.createQueryBuilder('like'), pagination)
			.andWhere('like.userId = :userId', { userId })
			.leftJoinAndSelect('like.post', 'post')
			.limit(pagination.limit)
			.getMany();
	}

	@bindThis
	public async insert(like: Pick<MiGalleryLike, 'id' | 'postId' | 'userId'>): Promise<void> {
		await this.galleryLikesRepository.insert(like);
	}

	@bindThis
	public async delete(id: MiGalleryLike['id']): Promise<void> {
		await this.galleryLikesRepository.delete(id);
	}
}
