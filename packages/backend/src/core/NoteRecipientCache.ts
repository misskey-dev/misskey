/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import { MemoryKVCache } from '@/misc/cache.js';
import type { MiFollowing, MiNote, MiUserListMembership } from '@/models/_.js';

const TTL_MS = 30_000;
const MAX_AUTHORS_PER_CACHE = 256;
const MAX_ROWS_PER_QUERY = 1_500;

type Recipients = {
	notifications: Pick<MiFollowing, 'followerId'>;
	home: Pick<MiFollowing, 'followerId' | 'withReplies'>;
	lists: Pick<MiUserListMembership, 'userListId' | 'userListUserId' | 'withReplies'>;
};

type Kind = keyof Recipients;

export class NoteRecipientCache {
	private readonly caches: { [K in Kind]: MemoryKVCache<Promise<Recipients[K][]>> } = {
		notifications: new MemoryKVCache(TTL_MS, MAX_AUTHORS_PER_CACHE),
		home: new MemoryKVCache(TTL_MS, MAX_AUTHORS_PER_CACHE),
		lists: new MemoryKVCache(TTL_MS, MAX_AUTHORS_PER_CACHE),
	};

	public async fetch<K extends Kind>(
		kind: K,
		note: Pick<MiNote, 'userId' | 'visibility'>,
		fetcher: () => Promise<Recipients[K][]>,
	): Promise<Recipients[K][]> {
		// 限定公開では投稿ごとに最新の関係を確認する。
		if (note.visibility !== 'public' && note.visibility !== 'home') return fetcher();

		const cache = this.caches[kind];
		const authorId = note.userId;
		const cached = cache.get(authorId);
		if (cached) return cached;

		// 取得中は同じ投稿者の検索を共有する。
		const pending = fetcher();
		cache.set(authorId, pending);

		let keep = false;
		try {
			const recipients = await pending;
			keep = recipients.length <= MAX_ROWS_PER_QUERY;
			return recipients;
		} finally {
			if (!keep) {
				// 失敗・上限超過時だけ、同じ検索が残っていれば削除する。
				// get() を使うと、無効化後に入った別の結果の参照順まで変わってしまう。
				for (const [key, { value }] of cache.entries) {
					if (key !== authorId) continue;
					if (value === pending) cache.delete(key);
					break;
				}
			}
		}
	}

	public invalidate(kind: Kind, authorId: string | null): void {
		const cache = this.caches[kind];
		if (authorId == null) {
			for (const [key] of cache.entries) cache.delete(key);
		} else {
			cache.delete(authorId);
		}
	}

	public dispose(): void {
		for (const cache of Object.values(this.caches)) {
			for (const [key] of cache.entries) cache.delete(key);
			cache.dispose();
		}
	}
}
