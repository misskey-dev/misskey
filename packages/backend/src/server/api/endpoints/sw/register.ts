/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import ms from 'ms';
import { Inject, Injectable } from '@nestjs/common';
import { IdService } from '@/core/IdService.js';
import type { MiMeta, SwSubscriptionsRepository } from '@/models/_.js';
import { Endpoint } from '@/server/api/endpoint-base.js';
import { DI } from '@/di-symbols.js';
import { MAX_SW_SUBSCRIPTIONS_PER_USER, PushNotificationService } from '@/core/PushNotificationService.js';
import { ApiError } from '../../error.js';

export const meta = {
	tags: ['account'],

	requireCredential: true,
	secure: true,

	limit: {
		duration: ms('1min'),
		max: 10,
	},

	description: 'Register to receive push notifications.',

	res: {
		type: 'object',
		optional: false, nullable: false,
		properties: {
			state: {
				type: 'string',
				optional: true, nullable: false,
				enum: ['already-subscribed', 'subscribed'],
			},
			key: {
				type: 'string',
				optional: false, nullable: true,
			},
			userId: {
				type: 'string',
				optional: false, nullable: false,
			},
			endpoint: {
				type: 'string',
				optional: false, nullable: false,
			},
			sendReadMessage: {
				type: 'boolean',
				optional: false, nullable: false,
			},
		},
	},

	errors: {
		invalidEndpoint: {
			message: 'Invalid push endpoint.',
			code: 'INVALID_ENDPOINT',
			id: '4432adbe-17c0-4f9f-b43c-9ceb2f8910fe',
		},
	},
} as const;

export const paramDef = {
	type: 'object',
	properties: {
		endpoint: { type: 'string' },
		auth: { type: 'string' },
		publickey: { type: 'string' },
		sendReadMessage: { type: 'boolean', default: false },
	},
	required: ['endpoint', 'auth', 'publickey'],
} as const;

@Injectable()
export default class extends Endpoint<typeof meta, typeof paramDef> { // eslint-disable-line import/no-default-export
	constructor(
		@Inject(DI.meta)
		private serverSettings: MiMeta,

		@Inject(DI.swSubscriptionsRepository)
		private swSubscriptionsRepository: SwSubscriptionsRepository,

		private idService: IdService,
		private pushNotificationService: PushNotificationService,
	) {
		super(meta, paramDef, async (ps, me) => {
			if (!this.pushNotificationService.isValidEndpoint(ps.endpoint)) {
				throw new ApiError(meta.errors.invalidEndpoint);
			}

			// if already subscribed
			const exist = await this.swSubscriptionsRepository.findOneBy({
				userId: me.id,
				endpoint: ps.endpoint,
				auth: ps.auth,
				publickey: ps.publickey,
			});

			if (exist != null) {
				return {
					state: 'already-subscribed' as const,
					key: this.serverSettings.swPublicKey,
					userId: me.id,
					endpoint: exist.endpoint,
					sendReadMessage: exist.sendReadMessage,
				};
			}

			await this.swSubscriptionsRepository.insert({
				id: this.idService.gen(),
				userId: me.id,
				endpoint: ps.endpoint,
				auth: ps.auth,
				publickey: ps.publickey,
				sendReadMessage: ps.sendReadMessage,
			});

			// 上限を超えた分は古いものから削除する。
			// 失効した購読は配信に失敗するまで削除されないため、新規登録を拒否するのではなく古いものを入れ替える
			const newest = this.swSubscriptionsRepository.createQueryBuilder('subscription')
				.select('subscription.id')
				.where('subscription.userId = :userId')
				.orderBy('subscription.id', 'DESC')
				.limit(MAX_SW_SUBSCRIPTIONS_PER_USER);

			await this.swSubscriptionsRepository.createQueryBuilder()
				.delete()
				.where('"userId" = :userId', { userId: me.id })
				.andWhere(`"id" NOT IN (${newest.getQuery()})`)
				.execute();

			this.pushNotificationService.refreshCache(me.id);

			return {
				state: 'subscribed' as const,
				key: this.serverSettings.swPublicKey,
				userId: me.id,
				endpoint: ps.endpoint,
				sendReadMessage: ps.sendReadMessage,
			};
		});
	}
}
