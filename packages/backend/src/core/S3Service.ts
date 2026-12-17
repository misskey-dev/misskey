/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import { Injectable } from '@nestjs/common';
import type { MiMeta } from '@/models/Meta.js';
import { HttpRequestService } from '@/core/HttpRequestService.js';
import { bindThis } from '@/decorators.js';
import { createClient, DeleteObjectCommand, upload } from '@/misc/s3.js';
import type { PutObjectCommandInput } from '@aws-sdk/client-s3';

export type S3UploadSource = Buffer | { path: string; size: number };

@Injectable()
export class S3Service {
	constructor(
		private httpRequestService: HttpRequestService,
	) {
	}

	@bindThis
	public async upload(meta: MiMeta, params: Omit<PutObjectCommandInput, 'Body'>, source: S3UploadSource) {
		await upload(createClient(meta, this.httpRequestService), params, source);
	}

	@bindThis
	public async delete(meta: MiMeta, key: string) {
		return createClient(meta, this.httpRequestService).send(new DeleteObjectCommand({
			Bucket: meta.objectStorageBucket ?? undefined,
			Key: key,
		}));
	}
}
