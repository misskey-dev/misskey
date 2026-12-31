/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import * as https from 'node:https';
import { Inject, Injectable, OnApplicationShutdown } from '@nestjs/common';
import push from 'web-push';
import * as Redis from 'ioredis';
import { In } from 'typeorm';
import type { permissions } from 'misskey-js';
import { DI } from '@/di-symbols.js';
import type { Config } from '@/config.js';
import type { Packed } from '@/misc/json-schema.js';
import { getNoteSummary } from '@/misc/get-note-summary.js';
import type { AccessTokensRepository, MiMeta, MiSwSubscription, SwSubscriptionsRepository } from '@/models/_.js';
import { bindThis } from '@/decorators.js';
import { RedisKVCache } from '@/misc/cache.js';
import { HttpRequestService } from '@/core/HttpRequestService.js';

/**
 * 1ユーザーあたりに保持・配信するプッシュ通知の購読数の上限。
 * 端末やブラウザごとに1件ずつ登録されるので、通常の利用ではこれに達することはない。
 * これを超えて登録された場合は古いものから削除される。
 */
export const MAX_SW_SUBSCRIPTIONS_PER_USER = 32;

/**
 * プッシュ通知の配信リクエスト 1 件にかける時間の上限 (接続から応答の受信まで)
 */
const PUSH_NOTIFICATION_TIMEOUT_MS = 10 * 1000;

// Defined also packages/sw/types.ts#L13
type PushNotificationsTypes = {
	'notification': Packed<'Notification'>;
	'unreadAntennaNote': {
		antenna: { id: string, name: string };
		note: Packed<'Note'>;
	};
	'readAllNotifications': undefined;
	newChatMessage: Packed<'ChatMessage'>;
};

// アクセストークン経由で登録された購読に対して、各種別のプッシュ通知を送るために必要な権限
const requiredPermissions = {
	'notification': 'read:notifications',
	'unreadAntennaNote': 'read:account',
	'readAllNotifications': 'read:notifications',
	newChatMessage: 'read:chat',
} as const satisfies Record<keyof PushNotificationsTypes, typeof permissions[number]>;

type SwSubscriptionWithPermission = MiSwSubscription & {
	/**
	 * 購読を登録したアクセストークンが持つ権限
	 * ネイティブトークン (ログイントークン) で登録された購読の場合は null
	 */
	accessTokenPermission: string[] | null;
};

// Reduce length because push message servers have character limits
function truncateBody<T extends keyof PushNotificationsTypes>(type: T, body: PushNotificationsTypes[T]): PushNotificationsTypes[T] {
	if (typeof body !== 'object') return body;

	return {
		...body,
		...(('note' in body && body.note) ? {
			note: {
				...body.note,
				// textをgetNoteSummaryしたものに置き換える
				text: getNoteSummary(('type' in body && body.type === 'renote') ? body.note.renote as Packed<'Note'> : body.note),

				cw: undefined,
				reply: undefined,
				renote: undefined,
				user: type === 'notification' ? undefined as any : body.note.user,
			},
		} : {}),
	};
}

@Injectable()
export class PushNotificationService implements OnApplicationShutdown {
	private subscriptionsCache: RedisKVCache<SwSubscriptionWithPermission[]>;

	constructor(
		@Inject(DI.config)
		private config: Config,

		@Inject(DI.meta)
		private meta: MiMeta,

		@Inject(DI.redis)
		private redisClient: Redis.Redis,

		@Inject(DI.swSubscriptionsRepository)
		private swSubscriptionsRepository: SwSubscriptionsRepository,

		@Inject(DI.accessTokensRepository)
		private accessTokensRepository: AccessTokensRepository,

		private httpRequestService: HttpRequestService,
	) {
		// 新しいものから上限件数までを保持するように変えたため、以前の形式のキャッシュを使わないようキーを変えている
		this.subscriptionsCache = new RedisKVCache<SwSubscriptionWithPermission[]>(this.redisClient, 'userSwSubscriptions:v2', {
			lifetime: 1000 * 60 * 60 * 1, // 1h
			memoryCacheLifetime: 1000 * 60 * 3, // 3m
			fetcher: (key) => this.fetchSubscriptions(key),
			toRedisConverter: (value) => JSON.stringify(value),
			fromRedisConverter: (value) => JSON.parse(value),
		});
	}

	@bindThis
	private async fetchSubscriptions(userId: string): Promise<SwSubscriptionWithPermission[]> {
		const subscriptions = await this.swSubscriptionsRepository.find({
			where: { userId },
			order: { id: 'DESC' },
			take: MAX_SW_SUBSCRIPTIONS_PER_USER,
		});

		const accessTokenIds = subscriptions.map(s => s.accessTokenId).filter(id => id != null);
		const accessTokens = accessTokenIds.length > 0 ? await this.accessTokensRepository.find({
			where: { id: In(accessTokenIds) },
			relations: { app: true },
			select: { id: true, permission: true, app: { id: true, permission: true } },
		}) : [];
		// アプリ経由で発行されたトークンはアプリの権限が適用される
		const permissionMap = new Map(accessTokens.map(t => [t.id, t.app != null ? t.app.permission : t.permission]));

		return subscriptions.map(s => ({
			...s,
			accessTokenPermission: s.accessTokenId != null ? (permissionMap.get(s.accessTokenId) ?? []) : null,
		}));
	}

	@bindThis
	public isValidEndpoint(endpoint: string): boolean {
		let url: URL;
		try {
			url = new URL(endpoint);
		} catch {
			return false;
		}

		if (url.protocol !== 'https:') return false;
		if (url.username !== '' || url.password !== '') return false;

		return true;
	}

	@bindThis
	public async pushNotification<T extends keyof PushNotificationsTypes>(userId: string, type: T, body: PushNotificationsTypes[T]) {
		if (!this.meta.enableServiceWorker || this.meta.swPublicKey == null || this.meta.swPrivateKey == null) return;

		// アプリケーションの連絡先と、サーバーサイドの鍵ペアの情報を登録
		push.setVapidDetails(this.config.url,
			this.meta.swPublicKey,
			this.meta.swPrivateKey);

		// 上限を超えて保存されている購読があっても、配信先は新しいものから上限件数までに抑えられている (fetchSubscriptions を参照)
		const subscriptions = await this.subscriptionsCache.fetch(userId);

		for (const subscription of subscriptions) {
			if ([
				'readAllNotifications',
			].includes(type) && !subscription.sendReadMessage) continue;

			if (!this.isValidEndpoint(subscription.endpoint)) continue;

			// アクセストークン経由で登録された購読には、そのトークンで閲覧できる内容のみを送る
			if (subscription.accessTokenId != null && !(subscription.accessTokenPermission ?? []).includes(requiredPermissions[type])) continue;

			const pushSubscription = {
				endpoint: subscription.endpoint,
				keys: {
					auth: subscription.auth,
					p256dh: subscription.publickey,
				},
			};

			this.sendPushNotification(pushSubscription, JSON.stringify({
				type,
				body: (type === 'notification' || type === 'unreadAntennaNote') ? truncateBody(type, body) : body,
				userId,
				dateTime: Date.now(),
			})).then(statusCode => {
				if (statusCode === 410 || statusCode === 404) {
					this.swSubscriptionsRepository.delete({
						userId: userId,
						endpoint: subscription.endpoint,
						auth: subscription.auth,
						publickey: subscription.publickey,
					}).then(() => {
						this.refreshCache(userId);
					});
				}
			}).catch(() => {
				// 配信先の不調やタイムアウトは無視する
			});
		}
	}

	/**
	 * プッシュ通知を 1 件配信し、配信先の応答のステータスコードを返す。
	 *
	 * 暗号化やヘッダーの生成は web-push に任せ、リクエストは自前で送り、開始から一定時間で打ち切る。
	 */
	@bindThis
	private async sendPushNotification(subscription: push.PushSubscription, payload: string): Promise<number | undefined> {
		const { endpoint, method, headers, body } = push.generateRequestDetails(subscription, payload);
		const url = new URL(endpoint);

		return await new Promise((resolve, reject) => {
			const req = https.request(url, {
				method,
				headers,
				agent: this.httpRequestService.getAgentForHttps(url),
				timeout: PUSH_NOTIFICATION_TIMEOUT_MS,
				signal: AbortSignal.timeout(PUSH_NOTIFICATION_TIMEOUT_MS),
			}, res => {
				// 必要なのはステータスコードだけなので、本文は読まずに接続を閉じる
				res.destroy();
				resolve(res.statusCode);
			});

			req.once('timeout', () => req.destroy(new Error('Push notification request timed out')));
			req.once('error', reject);
			req.end(body ?? undefined);
		});
	}

	@bindThis
	public refreshCache(userId: string): void {
		this.subscriptionsCache.refresh(userId);
	}

	@bindThis
	public dispose(): void {
		this.subscriptionsCache.dispose();
	}

	@bindThis
	public onApplicationShutdown(signal?: string | undefined): void {
		this.dispose();
	}
}
