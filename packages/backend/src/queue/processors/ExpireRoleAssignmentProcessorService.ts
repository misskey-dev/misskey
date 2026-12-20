/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import { Injectable } from '@nestjs/common';
import type * as Bull from 'bullmq';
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
	public async process(job: Bull.Job<ExpireRoleAssignmentJobData>): Promise<void> {
		const expired = await this.roleService.expireAssignment(
			job.data.assignmentId,
			new Date(job.data.expiresAt),
		);

		if (expired) {
			this.logger.succ(`Expired role assignment ${job.data.assignmentId}.`);
		} else {
			this.logger.debug(`Role assignment ${job.data.assignmentId} no longer matches the scheduled expiration job.`);
		}
	}
}
