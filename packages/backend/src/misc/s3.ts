/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { Readable } from 'node:stream';
import { setTimeout as delay } from 'node:timers/promises';
import {
	AbortMultipartUploadCommand,
	CompleteMultipartUploadCommand,
	CreateMultipartUploadCommand,
	PutObjectCommand,
	S3Client,
	UploadPartCommand,
} from '@aws-sdk/client-s3';
import { HttpRequest } from '@smithy/core/protocols';
import { isThrottlingError, isTransientError } from '@smithy/core/retry';
import { NodeHttpHandler } from '@smithy/node-http-handler';
import type { S3UploadSource } from '@/core/S3Service.js';
import type { HttpRequestService } from '@/core/HttpRequestService.js';
import type { MiMeta } from '@/models/Meta.js';
import type { CompletedPart, PutObjectCommandInput, S3ClientResolvedConfig, ServiceInputTypes, ServiceOutputTypes } from '@aws-sdk/client-s3';
import type { Command } from '@smithy/core/client';
import type { NodeHttpHandlerOptions } from '@smithy/node-http-handler';
import type * as http from 'node:http';
import type * as https from 'node:https';

export { DeleteObjectCommand } from '@aws-sdk/client-s3';

export function createClient(meta: MiMeta, httpRequestService: HttpRequestService): S3Client {
	const u = meta.objectStorageEndpoint
		? `${meta.objectStorageUseSSL ? 'https' : 'http'}://${meta.objectStorageEndpoint}`
		: `${meta.objectStorageUseSSL ? 'https' : 'http'}://example.net`; // dummy url to select http(s) agent

	const agent = httpRequestService.getAgentByUrl(new URL(u), !meta.objectStorageUseProxy, true);
	const handlerOption: NodeHttpHandlerOptions = {};
	if (meta.objectStorageUseSSL) {
		handlerOption.httpsAgent = agent as https.Agent;
	} else {
		handlerOption.httpAgent = agent as http.Agent;
	}

	return new S3Client({
		endpoint: meta.objectStorageEndpoint ? u : undefined,
		credentials: (meta.objectStorageAccessKey !== null && meta.objectStorageSecretKey !== null) ? {
			accessKeyId: meta.objectStorageAccessKey,
			secretAccessKey: meta.objectStorageSecretKey,
		} : undefined,
		region: meta.objectStorageRegion ? meta.objectStorageRegion : undefined, // 空文字列もundefinedにするため ?? は使わない
		tls: meta.objectStorageUseSSL,
		forcePathStyle: meta.objectStorageEndpoint ? meta.objectStorageS3ForcePathStyle : false, // AWS with endPoint omitted
		requestHandler: new NodeHttpHandler(handlerOption),
		requestChecksumCalculation: 'WHEN_REQUIRED',
		responseChecksumValidation: 'WHEN_REQUIRED',
	});
}

// ハッシュ計算時・送信時ともに範囲を限定し、途中で EOF になった場合は失敗させる。
async function* readRange(path: string, start: number, length: number) {
	const stream = createReadStream(path, { start, end: start + length - 1 });
	yield* stream;
	if (stream.bytesRead !== length) throw new Error('Unexpected end of file during S3 upload');
}

async function sendRange<Input extends ServiceInputTypes, Output extends ServiceOutputTypes>(
	client: S3Client, source: S3UploadSource, start: number, length: number,
	createCommand: (body: Buffer | Readable) => Command<Input, Output, S3ClientResolvedConfig, ServiceInputTypes, ServiceOutputTypes>,
) {
	const send = (body: Buffer | Readable, digest?: string, abortSignal?: AbortSignal) => {
		const command = createCommand(body);
		// ストリームでも従来の Buffer と同じく、本文の SHA-256 を署名対象にする。
		if (digest) {
			command.middlewareStack.add(next => async args => {
				if (HttpRequest.isInstance(args.request)) args.request.headers['x-amz-content-sha256'] = digest;
				return next(args);
			}, { step: 'build' });
		}
		return client.send(command, { abortSignal });
	};
	if (Buffer.isBuffer(source)) return send(source.subarray(start, start + length));
	if (length === 0) return send(Buffer.alloc(0));

	const hash = createHash('sha256');
	for await (const chunk of readRange(source.path, start, length)) hash.update(chunk);
	const digest = hash.digest('hex');

	// SDK は消費済みの Readable を再送できない。ファイルの場合だけ同じ範囲を開き直す。
	const maxAttempts = await client.config.maxAttempts();
	for (let attempt = 1; ; attempt++) {
		const controller = new AbortController();
		const body = Readable.from(readRange(source.path, start, length), { objectMode: false });
		// NodeHttpHandler の pipe は読み取りエラーを HTTP リクエストに転送しない。
		body.once('error', err => controller.abort(err));
		try {
			return await send(body, digest, controller.signal);
		} catch (err) {
			if (controller.signal.aborted) throw controller.signal.reason;
			if (attempt >= maxAttempts || !(err instanceof Error)) throw err;
			const sdkError = err as Parameters<typeof isTransientError>[0];
			if (!isTransientError(sdkError) && !isThrottlingError(sdkError)) throw err;
		} finally {
			body.destroy();
		}
		await delay(Math.random() * Math.min(20000, 200 * 2 ** (attempt - 1)));
	}
}

export async function upload(client: S3Client, params: Omit<PutObjectCommandInput, 'Body'>, source: S3UploadSource) {
	const size = Buffer.isBuffer(source) ? source.length : source.size;
	const endpoint = await client.config.endpoint?.();
	// GCS の既存のパートサイズを維持し、S3 のパート数上限（10,000）を超えないようにする。
	const partSize = Math.max((endpoint?.hostname === 'storage.googleapis.com' ? 500 : 8) * 1024 * 1024, Math.ceil(size / 10000));
	if (size <= partSize) {
		await sendRange(client, source, 0, size, body => new PutObjectCommand({
			...params, Body: body, ContentLength: size,
		}));
		return;
	}

	const { UploadId } = await client.send(new CreateMultipartUploadCommand(params));
	if (!UploadId) throw new Error('Missing S3 multipart upload ID');
	const target = { Bucket: params.Bucket, Key: params.Key, UploadId };
	const parts: CompletedPart[] = [];
	let nextIndex = 0;
	let failed = false;

	// 2 パートずつ並列に送り、完了順にかかわらずパート番号順に ETag を並べる。
	const uploadNext = async () => {
		try {
			while (!failed && nextIndex * partSize < size) {
				const index = nextIndex++;
				const start = index * partSize;
				const length = Math.min(size - start, partSize);
				const { ETag } = await sendRange(client, source, start, length, body => new UploadPartCommand({
					...target, PartNumber: index + 1, ContentLength: length, Body: body,
				}));
				if (!ETag) throw new Error('Missing ETag for S3 upload part');
				parts[index] = { PartNumber: index + 1, ETag };
			}
		} catch (err) {
			failed = true;
			throw err;
		}
	};

	try {
		// 送信中のパートが残っているうちに中断すると、後から完了したパートが残り得る。
		const results = await Promise.allSettled([uploadNext(), uploadNext()]);
		const failure = results.find(result => result.status === 'rejected');
		if (failure) throw failure.reason;

		await client.send(new CompleteMultipartUploadCommand({
			...target, MultipartUpload: { Parts: parts },
		}));
	} catch (err) {
		try {
			await client.send(new AbortMultipartUploadCommand(target));
		} catch (abortError) {
			throw new AggregateError([err, abortError], 'Failed to upload and abort S3 multipart upload');
		}
		throw err;
	}
}
