/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import { MemoryKVCache } from '@/misc/cache.js';
import type { MiFollowing, MiNote, MiUserListMembership } from '@/models/_.js';

const TTL_MS = 30_000;
const MAX_AUTHORS_PER_CACHE = 256;
const MAX_ROWS_PER_QUERY = 1_500;
const MAX_TOTAL_ROWS = 131_072;

type Recipients = {
	notifications: Pick<MiFollowing, 'followerId'>;
	home: Pick<MiFollowing, 'followerId' | 'withReplies'>;
	lists: Pick<MiUserListMembership, 'userListId' | 'userListUserId' | 'withReplies'>;
};

type Kind = keyof Recipients;
type Entry<T = unknown> = {
	kind: Kind;
	authorId: string;
	result: Promise<T[]>;
	rows: number;
	removed: boolean;
};

export class NoteRecipientCache {
	// 投稿者数はキャッシュごとに制限し、取得済みの行数と参照順は3種類を通算する。
	private readonly byAccess = new Set<Entry>();
	private totalRows = 0;
	private readonly caches: { [K in Kind]: MemoryKVCache<Entry<Recipients[K]>> } = {
		notifications: this.createCache(),
		home: this.createCache(),
		lists: this.createCache(),
	};

	private createCache<T>(): MemoryKVCache<Entry<T>> {
		return new MemoryKVCache<Entry<T>>(TTL_MS, MAX_AUTHORS_PER_CACHE, (_, entry) => {
			entry.removed = true;
			this.byAccess.delete(entry);
			this.totalRows -= entry.rows;
		});
	}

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
		if (cached) {
			if (this.byAccess.delete(cached)) this.byAccess.add(cached);
			return cached.result;
		}

		const entry = { kind, authorId, result: fetcher(), rows: 0, removed: false };
		cache.set(authorId, entry);

		try {
			const recipients = await entry.result;
			// get() で確認すると、取得中に入れ替わった新しい結果の参照順まで変わってしまう。
			if (entry.removed) return recipients;
			if (recipients.length > MAX_ROWS_PER_QUERY) {
				cache.delete(authorId);
				return recipients;
			}

			// 取得中は同じ Promise を共有し、行数が確定してから3種類共通の上限を適用する。
			entry.rows = recipients.length;
			this.totalRows += entry.rows;
			this.byAccess.add(entry);
			if (this.totalRows > MAX_TOTAL_ROWS) {
				// 他の種類に期限切れの結果があれば、まだ有効な結果より先に回収する。
				for (const other of Object.values(this.caches)) other.gc();
				for (const oldest of this.byAccess) {
					if (this.totalRows <= MAX_TOTAL_ROWS) break;
					this.caches[oldest.kind].delete(oldest.authorId);
				}
			}
			return recipients;
		} catch (err) {
			if (!entry.removed) cache.delete(authorId);
			throw err;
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
