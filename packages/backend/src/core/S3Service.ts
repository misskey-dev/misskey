/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import { readFile } from 'node:fs/promises';
import { isIP } from 'node:net';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { Injectable } from '@nestjs/common';
import type { MiMeta } from '@/models/Meta.js';
import { HttpRequestService } from '@/core/HttpRequestService.js';
import { bindThis } from '@/decorators.js';
import { escapeHtml } from '@/misc/escape-html.js';
import { sendS3Request } from '@/misc/s3-request.js';
import type { S3Target } from '@/misc/s3-request.js';

export type S3UploadSource = Buffer | { path: string; size: number };

type UploadTarget = S3Target & {
	partSize: number;
};

type UploadOptions = {
	key: string;
	source: S3UploadSource;
	contentType: string;
	cacheControl: string;
	contentDisposition?: string;
};

// リージョンやエンドポイントは空文字列も未設定として扱う
function emptyToNull(value: string | null | undefined) {
	return value === '' ? null : value;
}

async function readRegionFromConfig(): Promise<string> {
	const profile = emptyToNull(process.env.AWS_PROFILE) ?? 'default';
	const path = emptyToNull(process.env.AWS_CONFIG_FILE) ?? join(homedir(), '.aws', 'config');
	const config = await readFile(path, 'utf8').catch((err: NodeJS.ErrnoException) => {
		if (err.code === 'ENOENT') return '';
		throw err;
	});

	let active = false;
	for (const line of config.split(/\r?\n/)) {
		const value = line.replace(/\s+[;#].*$/, '').trim();
		if (value.startsWith('[')) {
			const section = /^\[profile\s+["']?([^"'\]]+)["']?\]$/.exec(value);
			active = (profile === 'default' && value === '[default]') || section?.[1] === profile;
		} else if (active) {
			const region = /^region\s*=\s*(\S+)$/.exec(value);
			if (region != null) return region[1];
		}
	}

	throw new Error('Missing object storage region. Set Region, AWS_REGION or region in the AWS config file.');
}

function getCredentials(meta: MiMeta) {
	const credentials = meta.objectStorageAccessKey !== null && meta.objectStorageSecretKey !== null ? {
		accessKeyId: meta.objectStorageAccessKey,
		secretAccessKey: meta.objectStorageSecretKey,
	} : {
		accessKeyId: process.env.AWS_ACCESS_KEY_ID,
		secretAccessKey: process.env.AWS_SECRET_ACCESS_KEY,
		sessionToken: process.env.AWS_SESSION_TOKEN,
	};

	if (!credentials.accessKeyId || !credentials.secretAccessKey) {
		throw new Error('Missing object storage credentials. Set the access and secret keys in the control panel or AWS_ACCESS_KEY_ID and AWS_SECRET_ACCESS_KEY.');
	}

	return credentials;
}

function getPart(source: S3UploadSource, offset: number, length: number) {
	if (length === 0) return Buffer.alloc(0);
	return Buffer.isBuffer(source) ? source.subarray(offset, offset + length) : { path: source.path, offset, length };
}

@Injectable()
export class S3Service {
	constructor(
		private httpRequestService: HttpRequestService,
	) {
	}

	@bindThis
	private async getTarget(meta: MiMeta, key: string): Promise<UploadTarget> {
		const bucket = meta.objectStorageBucket;
		if (!bucket) throw new Error('Missing object storage bucket');

		const credentials = getCredentials(meta);
		const region = emptyToNull(meta.objectStorageRegion)
			?? emptyToNull(process.env.AWS_REGION)
			?? await readRegionFromConfig();
		const customEndpoint = emptyToNull(meta.objectStorageEndpoint);
		if (customEndpoint == null && !/^[a-z0-9-]+$/.test(region)) throw new Error('Invalid AWS region');

		const domain = region.startsWith('cn-') ? 'amazonaws.com.cn' : 'amazonaws.com';
		const endpoint = customEndpoint ?? `s3.${region}.${domain}`;
		const url = new URL(`${meta.objectStorageUseSSL ? 'https' : 'http'}://${endpoint}`);
		const agent = this.httpRequestService.getAgentByUrl(url, !meta.objectStorageUseProxy, true);
		const partSize = (url.hostname === 'storage.googleapis.com' ? 500 : 8) * 1024 * 1024;

		// IP アドレスや TLS のワイルドカード証明書に合わないバケット名ではパス形式にする
		const usePathStyle = (customEndpoint != null && meta.objectStorageS3ForcePathStyle) ||
			isIP(url.hostname) !== 0 ||
			url.hostname.startsWith('[') ||
			!/^[a-z0-9][a-z0-9.-]{1,61}[a-z0-9]$/.test(bucket) ||
			bucket.includes('..') ||
			(meta.objectStorageUseSSL && bucket.includes('.'));

		const parts = key.split('/');
		if (usePathStyle) {
			parts.unshift(bucket);
		} else {
			url.hostname = `${bucket}.${url.hostname}`;
		}

		// URL によるドットセグメントの正規化で別のキーを操作しないようにする
		if (!key || parts.some(part => part === '.' || part === '..')) throw new Error('Invalid object storage key');
		url.pathname = url.pathname.replace(/\/$/, '') + '/' + parts.map(encodeURIComponent).join('/');

		return { url, region, credentials, agent, partSize };
	}

	@bindThis
	public async upload(meta: MiMeta, options: UploadOptions): Promise<void> {
		const { key, source, contentType, cacheControl, contentDisposition } = options;
		const target = await this.getTarget(meta, key);
		const headers: Record<string, string> = {
			'Content-Type': contentType,
			'Cache-Control': cacheControl,
		};
		if (contentDisposition) headers['Content-Disposition'] = contentDisposition;
		if (meta.objectStorageSetPublicRead) headers['x-amz-acl'] = 'public-read';

		const size = Buffer.isBuffer(source) ? source.length : source.size;
		if (size <= target.partSize) {
			await sendS3Request(target, 'PUT', { headers, body: getPart(source, 0, size) });
			return;
		}

		const { result } = await sendS3Request(target, 'POST', { headers, query: { uploads: '' } });
		if (!result?.uploadId || result.root !== 'InitiateMultipartUploadResult') throw new Error('Missing S3 upload ID');

		const uploadId = result.uploadId;
		try {
			const etags = await this.uploadParts(target, source, size, uploadId);
			const parts = etags.map((etag, i) =>
				`<Part><PartNumber>${i + 1}</PartNumber><ETag>${escapeHtml(etag)}</ETag></Part>`);
			const completed = await sendS3Request(target, 'POST', {
				query: { uploadId },
				headers: { 'Content-Type': 'application/xml' },
				body: Buffer.from(`<CompleteMultipartUpload>${parts.join('')}</CompleteMultipartUpload>`),
			});
			if (completed.result?.root !== 'CompleteMultipartUploadResult') throw new Error('Invalid S3 multipart upload result');
		} catch (err) {
			try {
				await sendS3Request(target, 'DELETE', { query: { uploadId } });
			} catch (abortError) {
				throw new AggregateError([err, abortError], 'Failed to upload and abort S3 multipart upload');
			}
			throw err;
		}
	}

	@bindThis
	private async uploadParts(target: UploadTarget, source: S3UploadSource, size: number, uploadId: string): Promise<string[]> {
		// S3 のパート数上限は 10,000。失敗時には送信中のパートが終わってから中断する
		const length = Math.max(target.partSize, Math.ceil(size / 10000));
		const etags: string[] = [];
		let offset = 0;
		let failed = false;

		const uploadNext = async () => {
			try {
				while (!failed && offset < size) {
					const index = offset / length;
					const body = getPart(source, offset, Math.min(length, size - offset));
					offset += length;
					const { etag } = await sendS3Request(target, 'PUT', {
						query: { partNumber: String(index + 1), uploadId },
						body,
					});
					if (!etag) throw new Error('Missing S3 part ETag');
					etags[index] = etag;
				}
			} catch (err) {
				failed = true;
				throw err;
			}
		};

		const results = await Promise.allSettled([uploadNext(), uploadNext()]);
		const failure = results.find(result => result.status === 'rejected');
		if (failure != null) throw failure.reason;

		return etags;
	}

	@bindThis
	public async delete(meta: MiMeta, key: string): Promise<void> {
		const target = await this.getTarget(meta, key);
		await sendS3Request(target, 'DELETE');
	}
}
