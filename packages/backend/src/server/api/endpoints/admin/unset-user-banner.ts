/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import { Inject, Injectable } from '@nestjs/common';
import type { UsersRepository } from '@/models/_.js';
import { Endpoint } from '@/server/api/endpoint-base.js';
import { DI } from '@/di-symbols.js';
import { ModerationLogService } from '@/core/ModerationLogService.js';
import { GlobalEventPublishService } from '@/core/GlobalEventPublishService.js';
import { UserEntityService } from '@/core/entities/UserEntityService.js';
import { AccountUpdateService } from '@/core/AccountUpdateService.js';

export const meta = {
	tags: ['admin'],

	requireCredential: true,
	requireModerator: true,
	kind: 'write:admin:unset-user-banner',
} as const;

export const paramDef = {
	type: 'object',
	properties: {
		userId: { type: 'string', format: 'misskey:id' },
	},
	required: ['userId'],
} as const;

// eslint-disable-next-line import/no-default-export
@Injectable()
export default class extends Endpoint<typeof meta, typeof paramDef> {
	constructor(
		@Inject(DI.usersRepository)
		private usersRepository: UsersRepository,

		private moderationLogService: ModerationLogService,
		private globalEventPublishService: GlobalEventPublishService,
		private userEntityService: UserEntityService,
		private accountUpdateService: AccountUpdateService,
	) {
		super(meta, paramDef, async (ps, me) => {
			const user = await this.usersRepository.findOneBy({ id: ps.userId });

			if (user == null) {
				throw new Error('user not found');
			}

			if (user.bannerId == null) return;

			await this.usersRepository.update(user.id, {
				banner: null,
				bannerId: null,
				bannerUrl: null,
				bannerBlurhash: null,
			});

			this.moderationLogService.log(me, 'unsetUserBanner', {
				userId: user.id,
				userUsername: user.username,
				userHost: user.host,
				fileId: user.bannerId,
			});

			if (this.userEntityService.isLocalUser(user)) {
				this.globalEventPublishService.publishInternalEvent('localUserUpdated', { id: user.id });

				this.globalEventPublishService.publishMainStream(user.id, 'meUpdated', await this.userEntityService.pack(user.id, user, {
					schema: 'MeDetailed',
				}));

				// フォロワーにUpdateを配信
				this.accountUpdateService.publishToFollowers(user.id);
			} else {
				this.globalEventPublishService.publishInternalEvent('remoteUserUpdated', { id: user.id });
			}
		});
	}
}
