/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */

process.env.NODE_ENV = 'test';

import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { mock } from 'vitest-mock-extended';
import type { MockProxy } from 'vitest-mock-extended';
import { GalleryService } from '@/core/gallery/GalleryService.js';
import { GALLERY_POSTS_RANKING_WINDOW } from '@/core/FeaturedService.js';
import { MiGalleryPost } from '@/models/GalleryPost.js';
import type { GalleryPostStore } from '@/core/gallery/GalleryPostStore.js';
import type { GalleryLikeStore } from '@/core/gallery/GalleryLikeStore.js';
import type { DriveFileStore } from '@/core/drive/DriveFileStore.js';
import type { FeaturedService } from '@/core/FeaturedService.js';
import type { IdService } from '@/core/IdService.js';
import type { RoleService } from '@/core/RoleService.js';
import type { CacheService } from '@/core/CacheService.js';
import type { ModerationLogService } from '@/core/ModerationLogService.js';
import type { MiDriveFile } from '@/models/DriveFile.js';
import type { MiGalleryLike } from '@/models/GalleryLike.js';
import type { MiUser } from '@/models/User.js';

// DB にも Redis にも接続しない。依存はすべてモックに差し替える。
describe('GalleryService', () => {
	const NOW = new Date('2026-01-10T00:00:00.000Z');
	const alice = { id: 'alice-id' };
	const bob = { id: 'bob-id' };

	let galleryPostStore: MockProxy<GalleryPostStore>;
	let galleryLikeStore: MockProxy<GalleryLikeStore>;
	let driveFileStore: MockProxy<DriveFileStore>;
	let featuredService: MockProxy<FeaturedService>;
	let idService: MockProxy<IdService>;
	let roleService: MockProxy<RoleService>;
	let cacheService: MockProxy<CacheService>;
	let moderationLogService: MockProxy<ModerationLogService>;
	let service: GalleryService;

	function makePost(data: Partial<MiGalleryPost> = {}): MiGalleryPost {
		return new MiGalleryPost({
			id: 'post-id',
			updatedAt: NOW,
			title: 'title',
			description: null,
			userId: alice.id,
			fileIds: ['file-1'],
			isSensitive: false,
			likedCount: 0,
			tags: [],
			...data,
		});
	}

	function files(...ids: string[]): MiDriveFile[] {
		return ids.map(id => ({ id }) as MiDriveFile);
	}

	beforeEach(() => {
		vi.useFakeTimers({ now: NOW });

		galleryPostStore = mock<GalleryPostStore>();
		galleryLikeStore = mock<GalleryLikeStore>();
		driveFileStore = mock<DriveFileStore>();
		featuredService = mock<FeaturedService>();
		idService = mock<IdService>();
		roleService = mock<RoleService>();
		cacheService = mock<CacheService>();
		moderationLogService = mock<ModerationLogService>();

		idService.gen.mockReturnValue('generated-id');
		// 既定では「たった今作られた投稿」として扱う
		idService.parse.mockReturnValue({ date: NOW });
		roleService.isModerator.mockResolvedValue(false);

		service = new GalleryService(
			galleryPostStore,
			galleryLikeStore,
			driveFileStore,
			featuredService,
			idService,
			roleService,
			cacheService,
			moderationLogService,
		);
	});

	afterEach(() => {
		vi.useRealTimers();
	});

	describe('getPost', () => {
		test('投稿を返す', async () => {
			const post = makePost();
			galleryPostStore.findById.mockResolvedValue(post);

			await expect(service.getPost(post.id)).resolves.toBe(post);
		});

		test('存在しなければ NoSuchPostError', async () => {
			galleryPostStore.findById.mockResolvedValue(null);

			await expect(service.getPost('missing')).rejects.toBeInstanceOf(GalleryService.NoSuchPostError);
		});
	});

	describe('listFeaturedPosts', () => {
		test('ランキングを ID 降順に並べ、untilId より前から limit 件だけ取得する', async () => {
			featuredService.getGalleryPostsRanking.mockResolvedValue(['b', 'd', 'a', 'c']);
			galleryPostStore.findByIds.mockResolvedValue([]);

			await service.listFeaturedPosts({ limit: 2, untilId: 'd' });

			expect(galleryPostStore.findByIds).toHaveBeenCalledWith(['c', 'b']);
		});

		test('ランキングは 30 分間キャッシュする', async () => {
			featuredService.getGalleryPostsRanking.mockResolvedValue(['a']);
			galleryPostStore.findByIds.mockResolvedValue([]);

			await service.listFeaturedPosts({ limit: 10 });
			vi.advanceTimersByTime(1000 * 60 * 30 - 1);
			await service.listFeaturedPosts({ limit: 10 });
			expect(featuredService.getGalleryPostsRanking).toHaveBeenCalledTimes(1);

			vi.advanceTimersByTime(1);
			await service.listFeaturedPosts({ limit: 10 });
			expect(featuredService.getGalleryPostsRanking).toHaveBeenCalledTimes(2);
		});
	});

	describe('create', () => {
		test('自分が所有するファイルだけを添付して投稿する', async () => {
			driveFileStore.findOwnedByIds.mockResolvedValue(files('file-2', 'file-1'));
			galleryPostStore.insert.mockImplementation(async post => new MiGalleryPost(post));

			const post = await service.create(alice, {
				title: 'title',
				description: 'description',
				fileIds: ['file-2', 'not-mine', 'file-1'],
				isSensitive: true,
			});

			expect(driveFileStore.findOwnedByIds).toHaveBeenCalledWith(alice.id, ['file-2', 'not-mine', 'file-1']);
			expect(galleryPostStore.insert).toHaveBeenCalledWith({
				id: 'generated-id',
				updatedAt: NOW,
				title: 'title',
				description: 'description',
				userId: alice.id,
				isSensitive: true,
				fileIds: ['file-2', 'file-1'],
			});
			expect(post.id).toBe('generated-id');
		});

		test('有効なファイルが 1 つも無ければ NoValidFilesError で、投稿は作らない', async () => {
			driveFileStore.findOwnedByIds.mockResolvedValue([]);

			await expect(service.create(alice, { title: 'title', fileIds: ['not-mine'] }))
				.rejects.toBeInstanceOf(GalleryService.NoValidFilesError);
			expect(galleryPostStore.insert).not.toHaveBeenCalled();
		});
	});

	describe('update', () => {
		test('自分の投稿として更新し、更新後の投稿を返す', async () => {
			const updated = makePost({ title: 'new title' });
			galleryPostStore.findById.mockResolvedValue(updated);

			const post = await service.update(alice, updated.id, { title: 'new title', isSensitive: false });

			expect(galleryPostStore.updateOwned).toHaveBeenCalledWith(updated.id, alice.id, {
				updatedAt: NOW,
				title: 'new title',
				description: undefined,
				isSensitive: false,
				fileIds: undefined,
			});
			expect(driveFileStore.findOwnedByIds).not.toHaveBeenCalled();
			expect(post).toBe(updated);
		});

		test('fileIds を指定した場合は自分が所有するファイルだけに絞る', async () => {
			driveFileStore.findOwnedByIds.mockResolvedValue(files('file-2'));
			galleryPostStore.findById.mockResolvedValue(makePost());

			await service.update(alice, 'post-id', { fileIds: ['file-2', 'not-mine'] });

			expect(galleryPostStore.updateOwned).toHaveBeenCalledWith('post-id', alice.id, expect.objectContaining({
				fileIds: ['file-2'],
			}));
		});

		test('fileIds を指定したが有効なファイルが無ければ NoValidFilesError で、更新しない', async () => {
			driveFileStore.findOwnedByIds.mockResolvedValue([]);

			await expect(service.update(alice, 'post-id', { fileIds: ['not-mine'] }))
				.rejects.toBeInstanceOf(GalleryService.NoValidFilesError);
			expect(galleryPostStore.updateOwned).not.toHaveBeenCalled();
		});

		test('投稿が存在しなければ NoSuchPostError', async () => {
			galleryPostStore.findById.mockResolvedValue(null);

			await expect(service.update(alice, 'missing', { title: 'new title' }))
				.rejects.toBeInstanceOf(GalleryService.NoSuchPostError);
		});
	});

	describe('delete', () => {
		test('本人は削除でき、モデレーションログは残さない', async () => {
			const post = makePost({ userId: alice.id });
			galleryPostStore.findById.mockResolvedValue(post);

			await service.delete(alice, post.id);

			expect(galleryPostStore.delete).toHaveBeenCalledWith(post.id);
			expect(moderationLogService.log).not.toHaveBeenCalled();
		});

		test('モデレーターでない他人は AccessDeniedError で、削除しない', async () => {
			const post = makePost({ userId: alice.id });
			galleryPostStore.findById.mockResolvedValue(post);

			await expect(service.delete(bob, post.id)).rejects.toBeInstanceOf(GalleryService.AccessDeniedError);
			expect(galleryPostStore.delete).not.toHaveBeenCalled();
		});

		test('モデレーターは他人の投稿を削除でき、モデレーションログを残す', async () => {
			const post = makePost({ userId: alice.id });
			galleryPostStore.findById.mockResolvedValue(post);
			roleService.isModerator.mockResolvedValue(true);
			cacheService.findUserById.mockResolvedValue({ id: alice.id, username: 'alice' } as MiUser);

			await service.delete(bob, post.id);

			expect(galleryPostStore.delete).toHaveBeenCalledWith(post.id);
			expect(moderationLogService.log).toHaveBeenCalledWith(bob, 'deleteGalleryPost', {
				postId: post.id,
				postUserId: alice.id,
				postUserUsername: 'alice',
				post,
			});
		});

		test('投稿が存在しなければ NoSuchPostError', async () => {
			galleryPostStore.findById.mockResolvedValue(null);

			await expect(service.delete(alice, 'missing')).rejects.toBeInstanceOf(GalleryService.NoSuchPostError);
		});
	});

	describe('like', () => {
		test('いいねを記録し、ランキングといいね数を加算する', async () => {
			const post = makePost({ userId: alice.id });
			galleryPostStore.findById.mockResolvedValue(post);
			galleryLikeStore.exists.mockResolvedValue(false);

			await service.like(bob, post.id);

			expect(galleryLikeStore.insert).toHaveBeenCalledWith({ id: 'generated-id', postId: post.id, userId: bob.id });
			expect(featuredService.updateGalleryPostsRanking).toHaveBeenCalledWith(post.id, 1);
			expect(galleryPostStore.incrementLikedCount).toHaveBeenCalledWith(post.id);
		});

		test('ランキング集計期間を過ぎた投稿では、いいね数だけ加算する', async () => {
			const post = makePost({ userId: alice.id });
			galleryPostStore.findById.mockResolvedValue(post);
			galleryLikeStore.exists.mockResolvedValue(false);
			idService.parse.mockReturnValue({ date: new Date(NOW.getTime() - GALLERY_POSTS_RANKING_WINDOW) });

			await service.like(bob, post.id);

			expect(featuredService.updateGalleryPostsRanking).not.toHaveBeenCalled();
			expect(galleryPostStore.incrementLikedCount).toHaveBeenCalledWith(post.id);
		});

		test('自分の投稿には OwnPostError', async () => {
			const post = makePost({ userId: alice.id });
			galleryPostStore.findById.mockResolvedValue(post);

			await expect(service.like(alice, post.id)).rejects.toBeInstanceOf(GalleryService.OwnPostError);
			expect(galleryLikeStore.insert).not.toHaveBeenCalled();
		});

		test('いいね済みなら AlreadyLikedError で、二重に記録しない', async () => {
			const post = makePost({ userId: alice.id });
			galleryPostStore.findById.mockResolvedValue(post);
			galleryLikeStore.exists.mockResolvedValue(true);

			await expect(service.like(bob, post.id)).rejects.toBeInstanceOf(GalleryService.AlreadyLikedError);
			expect(galleryLikeStore.insert).not.toHaveBeenCalled();
			expect(galleryPostStore.incrementLikedCount).not.toHaveBeenCalled();
		});

		test('投稿が存在しなければ NoSuchPostError', async () => {
			galleryPostStore.findById.mockResolvedValue(null);

			await expect(service.like(bob, 'missing')).rejects.toBeInstanceOf(GalleryService.NoSuchPostError);
		});
	});

	describe('unlike', () => {
		test('いいねを取り消し、ランキングといいね数を減算する', async () => {
			const post = makePost({ userId: alice.id });
			galleryPostStore.findById.mockResolvedValue(post);
			galleryLikeStore.find.mockResolvedValue({ id: 'like-id', postId: post.id, userId: bob.id } as MiGalleryLike);

			await service.unlike(bob, post.id);

			expect(galleryLikeStore.find).toHaveBeenCalledWith(post.id, bob.id);
			expect(galleryLikeStore.delete).toHaveBeenCalledWith('like-id');
			expect(featuredService.updateGalleryPostsRanking).toHaveBeenCalledWith(post.id, -1);
			expect(galleryPostStore.decrementLikedCount).toHaveBeenCalledWith(post.id);
		});

		test('いいねしていなければ NotLikedError', async () => {
			const post = makePost({ userId: alice.id });
			galleryPostStore.findById.mockResolvedValue(post);
			galleryLikeStore.find.mockResolvedValue(null);

			await expect(service.unlike(bob, post.id)).rejects.toBeInstanceOf(GalleryService.NotLikedError);
			expect(galleryLikeStore.delete).not.toHaveBeenCalled();
			expect(galleryPostStore.decrementLikedCount).not.toHaveBeenCalled();
		});

		test('投稿が存在しなければ NoSuchPostError', async () => {
			galleryPostStore.findById.mockResolvedValue(null);

			await expect(service.unlike(bob, 'missing')).rejects.toBeInstanceOf(GalleryService.NoSuchPostError);
		});
	});
});
