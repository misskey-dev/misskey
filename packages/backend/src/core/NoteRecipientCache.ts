/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */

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
	expiresAt: number;
	result: Promise<T[]>;
	rows: number;
};

export class NoteRecipientCache {
	private readonly caches: { [K in Kind]: Map<string, Entry<Recipients[K]>> } = {
		notifications: new Map(),
		home: new Map(),
		lists: new Map(),
	};

	// 参照しても有効期限は延ばさないため、期限順と最終アクセス順は別々に管理する。
	private readonly byExpiry = new Set<Entry>();
	private readonly byAccess = new Set<Entry>();
	private totalRows = 0;
	private readonly timer = setInterval(() => this.expire(), TTL_MS);

	public async fetch<K extends Kind>(
		kind: K,
		note: Pick<MiNote, 'userId' | 'visibility'>,
		fetcher: () => Promise<Recipients[K][]>,
	): Promise<Recipients[K][]> {
		// 限定公開では投稿ごとに最新の関係を確認する。
		if (note.visibility !== 'public' && note.visibility !== 'home') return fetcher();

		this.expire();
		const cache = this.caches[kind];
		const authorId = note.userId;
		const cached = cache.get(authorId);
		if (cached) {
			cache.delete(authorId);
			cache.set(authorId, cached);
			if (this.byAccess.delete(cached)) this.byAccess.add(cached);
			return cached.result;
		}

		const entry: Entry<Recipients[K]> = {
			kind, authorId, expiresAt: Date.now() + TTL_MS, result: fetcher(), rows: 0,
		};
		cache.set(authorId, entry);
		this.byExpiry.add(entry);
		if (cache.size > MAX_AUTHORS_PER_CACHE) this.remove(cache.values().next().value!);

		try {
			const recipients = await entry.result;
			// 取得中に無効化・追い出しがあれば、新しい検索結果や行数には触れない。
			if (cache.get(authorId) !== entry) return recipients;
			if (recipients.length > MAX_ROWS_PER_QUERY || Date.now() >= entry.expiresAt) {
				this.remove(entry);
				return recipients;
			}

			// 取得中は同じ Promise を共有し、行数が確定してから3種類共通の上限を適用する。
			entry.rows = recipients.length;
			this.totalRows += entry.rows;
			this.byAccess.add(entry);
			if (this.totalRows > MAX_TOTAL_ROWS) {
				this.expire();
				while (this.totalRows > MAX_TOTAL_ROWS) this.remove(this.byAccess.values().next().value!);
			}
			return recipients;
		} catch (err) {
			if (cache.get(authorId) === entry) this.remove(entry);
			throw err;
		}
	}

	public invalidate(kind: Kind, authorId: string | null): void {
		const cache = this.caches[kind];
		if (authorId == null) {
			for (const entry of cache.values()) this.remove(entry);
		} else {
			const entry = cache.get(authorId);
			if (entry) this.remove(entry);
		}
	}

	private remove(entry: Entry): void {
		this.caches[entry.kind].delete(entry.authorId);
		this.byExpiry.delete(entry);
		this.byAccess.delete(entry);
		this.totalRows -= entry.rows;
	}

	private expire(): void {
		const now = Date.now();
		for (const entry of this.byExpiry) {
			if (entry.expiresAt > now) break;
			this.remove(entry);
		}
	}

	public dispose(): void {
		clearInterval(this.timer);
		for (const entry of this.byExpiry) this.remove(entry);
	}
}
