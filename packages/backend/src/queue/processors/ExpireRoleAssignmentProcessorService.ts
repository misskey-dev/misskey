/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import { Injectable } from '@nestjs/common';
import * as Bull from 'bullmq';
import type Logger from '@/logger.js';
import { bindThis } from '@/decorators.js';
import { RoleService } from '@/core/RoleService.js';
import type { ExpireRoleAssignmentJobData } from '../types.js';
import { QueueLoggerService } from '../QueueLoggerService.js';

@Injectable()
export class ExpireRoleAssignmentProcessorService {
	private logger: Logger;

	constructor(
		private roleService: RoleService,
		private queueLoggerService: QueueLoggerService,
	) {
		this.logger = this.queueLoggerService.logger.createSubLogger('expire-role-assignment');
	}

	@bindThis
	public async process(job: Bull.Job<ExpireRoleAssignmentJobData>, token?: string): Promise<void> {
		const result = await this.roleService.expireAssignment(
			job.data.assignmentId,
			new Date(job.data.expiresAt),
		);

		switch (result) {
			case 'expired': {
				this.logger.succ(`Expired role assignment ${job.data.assignmentId}.`);
				return;
			}
			case 'notYet': {
				// 管理画面からの promote などで期限前に実行された場合は、期限が来るまで遅延状態へ戻す
				if (token == null) throw new Error('cannot delay the job without a token');
				await job.moveToDelayed(job.data.expiresAt + 1000, token);
				throw new Bull.DelayedError();
			}
			case 'mismatch': {
				this.logger.debug(`Role assignment ${job.data.assignmentId} no longer matches the scheduled expiration job.`);
				return;
			}
		}
	}
}
