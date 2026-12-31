/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import { Inject, Injectable } from '@nestjs/common';
import { DI } from '@/di-symbols.js';
import type { DriveFilesRepository, MiMeta } from '@/models/_.js';
import type { MiRemoteUser } from '@/models/User.js';
import type { MiDriveFile } from '@/models/DriveFile.js';
import { truncate } from '@/misc/truncate.js';
import { DB_MAX_IMAGE_COMMENT_LENGTH, FILE_TYPE_BROWSERSAFE } from '@/const.js';
import { DownloadSizeExceededError } from '@/core/DownloadService.js';
import { DriveService } from '@/core/DriveService.js';
import type Logger from '@/logger.js';
import { bindThis } from '@/decorators.js';
import { checkHttps } from '@/misc/check-https.js';
import { ApResolverService } from '../ApResolverService.js';
import { ApLoggerService } from '../ApLoggerService.js';
import { isDocument, type IObject } from '../type.js';

type ResolveOptions = { allowOversizedLink?: boolean };

// 未検証の申告値は表示形式の選択にのみ使用する。
function getLinkType(contentType?: string, mediaType?: string): string {
	const unknown = 'application/octet-stream';
	const types = [contentType, mediaType]
		.map(type => typeof type === 'string' ? type.split(';')[0].trim().toLowerCase() : '')
		.filter(type => type && type !== unknown);
	const [mime, other] = types;
	if (!mime || (other && mime !== other)) return unknown;
	return FILE_TYPE_BROWSERSAFE.includes(mime) && /^(image|video|audio)\//.test(mime) ? mime : unknown;
}

@Injectable()
export class ApImageService {
	private logger: Logger;

	constructor(
		@Inject(DI.meta)
		private meta: MiMeta,

		@Inject(DI.driveFilesRepository)
		private driveFilesRepository: DriveFilesRepository,

		private apResolverService: ApResolverService,
		private driveService: DriveService,
		private apLoggerService: ApLoggerService,
	) {
		this.logger = this.apLoggerService.logger;
	}

	/**
	 * Imageを作成します。
	 */
	@bindThis
	public async createImage(actor: MiRemoteUser, value: string | IObject, options?: ResolveOptions): Promise<MiDriveFile | null> {
		// 投稿者が凍結されていたらスキップ
		if (actor.isSuspended) {
			throw new Error('actor has been suspended');
		}

		const image = await (await this.apResolverService.createResolver()).resolve(value);

		if (!isDocument(image)) return null;

		if (image.url == null) {
			return null;
		}

		if (typeof image.url !== 'string') {
			return null;
		}

		if (!checkHttps(image.url)) {
			return null;
		}

		this.logger.info(`Creating the Image: ${image.url}`);

		// Cache if remote file cache is on AND either
		// 1. remote sensitive file is also on
		// 2. or the image is not sensitive
		const shouldBeCached = this.meta.cacheRemoteFiles && (this.meta.cacheRemoteSensitiveFiles || !image.sensitive);

		const url = image.url;
		const comment = truncate(image.name ?? undefined, DB_MAX_IMAGE_COMMENT_LENGTH) ?? null;
		const file = await this.driveService.uploadFromUrl({
			url,
			user: actor,
			uri: url,
			sensitive: image.sensitive,
			isLink: !shouldBeCached,
			comment,
		}).catch(err => {
			if (!options?.allowOversizedLink || !(err instanceof DownloadSizeExceededError)) throw err;
			return this.driveService.addOversizedLink(actor, {
				url,
				name: err.filename,
				type: getLinkType(err.contentType, image.mediaType),
				isSensitive: image.sensitive === true,
				comment,
			});
		});
		if (!file.isLink || file.url === image.url) return file;

		// URLが異なっている場合、同じ画像が以前に異なるURLで登録されていたということなので、URLを更新する
		await this.driveFilesRepository.update({ id: file.id }, { url: image.url, uri: image.url });
		return await this.driveFilesRepository.findOneByOrFail({ id: file.id });
	}

	/**
	 * Imageを解決します。
	 *
	 * ImageをリモートサーバーからフェッチしてMisskeyに登録しそれを返します。
	 */
	@bindThis
	public async resolveImage(actor: MiRemoteUser, value: string | IObject, options?: ResolveOptions): Promise<MiDriveFile | null> {
		// TODO: Misskeyに対象のImageが登録されていればそれを返す

		// リモートサーバーからフェッチしてきて登録
		return await this.createImage(actor, value, options);
	}
}
