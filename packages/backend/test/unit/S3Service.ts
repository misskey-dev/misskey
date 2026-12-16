/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { mkdtempDisposableSync, writeFileSync } from 'node:fs';
import { Agent, createServer } from 'node:http';
import { createConnection } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { buffer } from 'node:stream/consumers';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test, vi } from 'vitest';
import { mock } from 'vitest-mock-extended';
import { S3Service } from '@/core/S3Service.js';
import type { HttpRequestService } from '@/core/HttpRequestService.js';
import type { MiMeta } from '@/models/Meta.js';
import type { IncomingHttpHeaders, ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';

type Request = {
	method: string;
	url: URL;
	headers: IncomingHttpHeaders;
	body: Buffer;
};

const partSize = 8 * 1024 * 1024;
const file = {
	key: 'media/test.png',
	source: Buffer.from('test'),
	contentType: 'image/png',
	contentDisposition: 'inline; filename="test.png"',
	cacheControl: 'max-age=31536000, immutable',
};

describe('S3Service', () => {
	const agent = new Agent();
	const http = mock<HttpRequestService>();
	const service = new S3Service(http);
	const requests: Request[] = [];
	let meta: MiMeta;
	let respond: (req: Request, res: ServerResponse) => void;

	const server = createServer(async (req, res) => {
		if (req.url == null || req.method == null || req.headers.host == null) {
			res.writeHead(400).end();
			return;
		}

		const request = {
			method: req.method,
			url: new URL(req.url, `http://${req.headers.host}`),
			headers: req.headers,
			body: await buffer(req),
		};
		requests.push(request);
		respond(request, res);
	});

	beforeAll(async () => {
		server.listen(0, '127.0.0.1');
		await once(server, 'listening');
		const { port } = server.address() as AddressInfo;
		// 署名に使うホスト名を維持したまま、通信先は必ずテストサーバーにする
		agent.createConnection = () => createConnection(port, '127.0.0.1');
		http.getAgentByUrl.mockReturnValue(agent);
	});

	afterAll(async () => {
		agent.destroy();
		const stopped = once(server, 'close');
		server.close();
		await stopped;
	});

	beforeEach(() => {
		requests.length = 0;
		respond = (_, res) => res.end();
		meta = {
			objectStorageEndpoint: 'storage.example:9000',
			objectStorageUseSSL: false,
			objectStorageUseProxy: false,
			objectStorageS3ForcePathStyle: true,
			objectStorageBucket: 'bucket',
			objectStorageRegion: 'auto',
			objectStorageAccessKey: 'explicit-key',
			objectStorageSecretKey: 'explicit-secret',
			objectStorageSetPublicRead: true,
		} as MiMeta;
	});

	afterEach(() => {
		vi.useRealTimers();
		vi.unstubAllEnvs();
	});

	test('signs the encoded path, payload and object metadata with explicit credentials', async () => {
		vi.setSystemTime(new Date('2026-01-01T00:00:00Z'));
		vi.stubEnv('AWS_SESSION_TOKEN', 'unused');
		vi.stubEnv('AWS_REGION', 'unused');
		await service.upload(meta, { ...file, key: 'prefix/日本語 +%?#.png' });
		expect(requests).toHaveLength(1);
		const { url, headers, body, method } = requests[0];
		expect(method).toBe('PUT');
		expect(url.pathname).toBe('/bucket/prefix/%E6%97%A5%E6%9C%AC%E8%AA%9E%20%2B%25%3F%23.png');
		expect(body).toEqual(file.source);
		expect(headers).toMatchObject({
			host: 'storage.example:9000',
			'content-length': '4',
			'content-type': file.contentType,
			'cache-control': file.cacheControl,
			'content-disposition': file.contentDisposition,
			'x-amz-acl': 'public-read',
			'x-amz-content-sha256': createHash('sha256').update(body).digest('hex'),
		});
		// 同じヘッダー（Cache-Control を含む）で旧 SDK の SigV4 署名器から得た値
		expect(headers.authorization).toBe(
			'AWS4-HMAC-SHA256 Credential=explicit-key/20260101/auto/s3/aws4_request, ' +
			'SignedHeaders=cache-control;content-disposition;content-length;content-type;host;x-amz-acl;x-amz-content-sha256;x-amz-date, ' +
			'Signature=d03955407a776c6aba0a2ed558b99fb76df3015f1c3ee2409d342e3ccac96a73',
		);
		expect(headers['x-amz-security-token']).toBeUndefined();
		expect(http.getAgentByUrl).toHaveBeenCalledWith(expect.any(URL), true, true);
	});

	test.each([null, ''])('uses a regional AWS endpoint and environment credentials when endpoint and region are %j', async value => {
		vi.stubEnv('AWS_ACCESS_KEY_ID', 'env-key');
		vi.stubEnv('AWS_SECRET_ACCESS_KEY', 'env-secret');
		vi.stubEnv('AWS_SESSION_TOKEN', 'env-token');
		vi.stubEnv('AWS_REGION', 'ap-northeast-1');
		meta.objectStorageEndpoint = value;
		meta.objectStorageRegion = value;
		meta.objectStorageAccessKey = null;
		meta.objectStorageSecretKey = null;
		meta.objectStorageUseProxy = true;

		await service.delete(meta, 'path/to/key');

		expect(requests[0].method).toBe('DELETE');
		expect(requests[0].url.href).toBe('http://bucket.s3.ap-northeast-1.amazonaws.com/path/to/key');
		expect(requests[0].headers.authorization).toMatch(/Credential=env-key\/\d+\/ap-northeast-1\/s3\//);
		expect(requests[0].headers['x-amz-security-token']).toBe('env-token');
		expect(http.getAgentByUrl).toHaveBeenCalledWith(expect.any(URL), false, true);
	});

	test.each([undefined, ''])('reads the profile region when AWS_REGION is %j', async value => {
		using dir = mkdtempDisposableSync(join(tmpdir(), 'misskey-s3-'));
		const config = join(dir.path, 'config');
		writeFileSync(config, '[default]\nregion = us-east-1\n[profile test]\nregion=eu-west-1 # test\n');
		vi.stubEnv('AWS_CONFIG_FILE', config);
		vi.stubEnv('AWS_REGION', value);
		vi.stubEnv('AWS_PROFILE', 'test');
		meta.objectStorageRegion = null;
		meta.objectStorageS3ForcePathStyle = false;

		await service.delete(meta, file.key);
		expect(requests[0].headers.host).toBe('bucket.storage.example:9000');
		expect(requests[0].headers.authorization).toContain('/eu-west-1/s3/');

		vi.stubEnv('AWS_PROFILE', value);
		await service.delete(meta, file.key);
		expect(requests[1].headers.authorization).toContain('/us-east-1/s3/');
	});

	test('rejects missing credentials before sending requests', async () => {
		vi.stubEnv('AWS_ACCESS_KEY_ID', undefined);
		vi.stubEnv('AWS_SECRET_ACCESS_KEY', undefined);
		meta.objectStorageAccessKey = null;
		meta.objectStorageSecretKey = null;
		await expect(service.upload(meta, file)).rejects.toThrow('Missing object storage credentials');
		expect(requests).toHaveLength(0);
	});

	test('does not silently select another profile or assume a default region', async () => {
		using dir = mkdtempDisposableSync(join(tmpdir(), 'misskey-s3-'));
		const config = join(dir.path, 'config');
		writeFileSync(config, '[default]\nregion=us-east-1\n');
		vi.stubEnv('AWS_CONFIG_FILE', config);
		vi.stubEnv('AWS_PROFILE', 'missing');
		vi.stubEnv('AWS_REGION', undefined);
		meta.objectStorageRegion = null;
		await expect(service.upload(meta, file)).rejects.toThrow('Missing object storage region');
		expect(requests).toHaveLength(0);
	});

	test('sends a file from disk using a single PUT and does not retry access errors', async () => {
		using dir = mkdtempDisposableSync(join(tmpdir(), 'misskey-s3-'));
		const path = join(dir.path, 'original');
		writeFileSync(path, file.source);
		respond = (_, res) => res.writeHead(403).end('<Error><Code>AccessDenied</Code></Error>');
		await expect(service.upload(meta, { ...file, source: { path, size: file.source.length } }))
			.rejects.toMatchObject({ name: 'AccessDenied', status: 403 });
		expect(requests).toHaveLength(1);
		expect(requests[0].method).toBe('PUT');
		expect(requests[0].body).toEqual(file.source);
	});

	test('stops retrying a temporary proxy error after three attempts', async () => {
		respond = (_, res) => res.writeHead(503).end('<html><body>Service unavailable<br></body></html>');
		await expect(service.upload(meta, file)).rejects.toMatchObject({ status: 503 });
		expect(requests).toHaveLength(3);
	});

	test('uses one PUT for an empty file and for files below the GCS multipart threshold', async () => {
		meta.objectStorageEndpoint = 'storage.googleapis.com';
		meta.objectStorageSetPublicRead = false;
		for (const size of [0, partSize + 1]) {
			await service.upload(meta, { ...file, source: Buffer.alloc(size) });
		}
		expect(requests.map(r => [r.method, r.body.length])).toEqual([['PUT', 0], ['PUT', partSize + 1]]);
		expect(requests[0].headers['x-amz-acl']).toBeUndefined();
	});

	test.each(['NoSuchKey', 'NoSuchBucket'])('propagates the exact error on DELETE (%s)', async code => {
		respond = (_, res) => res.writeHead(404).end(`<Error><Code>${code}</Code></Error>`);
		await expect(service.delete(meta, file.key)).rejects.toMatchObject({ name: code });
		expect(requests).toHaveLength(1);
	});

	test.each([
		['Forbidden', 'Forbidden'],
		['', 'UnknownError'],
	])('falls back to HTTP status text %j when the S3 error code is empty', async (statusText, name) => {
		respond = (_, res) => res.writeHead(403, statusText).end('<Error><Code> </Code></Error>');
		await expect(service.delete(meta, file.key)).rejects.toMatchObject({ name, status: 403 });
	});

	describe('multipart uploads', () => {
		const uploadId = 'upload+/=&';
		const source = Buffer.alloc(partSize + 3, 1);
		source.write('end', partSize);
		let onPart: typeof respond;
		let onComplete: typeof respond;

		beforeEach(() => {
			onPart = (req, res) => res.setHeader('ETag', `"etag-${req.url.searchParams.get('partNumber')}"`).end();
			onComplete = (_, res) => res.end('<CompleteMultipartUploadResult><ETag>"final"</ETag></CompleteMultipartUploadResult>');
			respond = (req, res) => {
				if (req.url.searchParams.has('uploads')) {
					res.end('<InitiateMultipartUploadResult xmlns="http://s3.amazonaws.com/doc/2006-03-01/"><UploadId>upload+/=&amp;</UploadId></InitiateMultipartUploadResult>');
				} else if (req.method === 'PUT') {
					onPart(req, res);
				} else if (req.method === 'POST') {
					onComplete(req, res);
				} else {
					res.writeHead(204).end();
				}
			};
		});

		test('reopens only the failed file range and completes with ordered ETags', async () => {
			using dir = mkdtempDisposableSync(join(tmpdir(), 'misskey-s3-'));
			const path = join(dir.path, 'upload');
			writeFileSync(path, source);
			const succeed = onPart;
			let attempts = 0;
			onPart = (req, res) => {
				if (req.url.searchParams.get('partNumber') === '1' && ++attempts === 1) {
					res.writeHead(503).end('<Error><Code>SlowDown</Code></Error>');
				} else {
					succeed(req, res);
				}
			};
			await service.upload(meta, { ...file, source: { path, size: source.length } });
			expect(requests[0].headers['x-amz-acl']).toBe('public-read');
			expect(requests.slice(1).every(r => r.url.searchParams.get('uploadId') === uploadId)).toBe(true);
			const parts = requests.filter(r => r.method === 'PUT');
			expect(parts.map(r => r.body.length).sort((a, b) => a - b)).toEqual([3, partSize, partSize]);
			for (const { body, url, headers } of parts) {
				const first = url.searchParams.get('partNumber') === '1';
				expect(body.equals(first ? source.subarray(0, partSize) : source.subarray(partSize))).toBe(true);
				expect(headers['content-length']).toBe(String(body.length));
				expect(headers['x-amz-content-sha256']).toBe(createHash('sha256').update(body).digest('hex'));
				expect(headers['x-amz-acl']).toBeUndefined();
			}
			expect(requests.at(-1)?.body.toString()).toMatch(/<PartNumber>1<\/PartNumber>.*etag-1.*<PartNumber>2<\/PartNumber>.*etag-2/);
		});

		test('aborts on a missing part ETag without completing', async () => {
			onPart = (_, res) => res.end();
			await expect(service.upload(meta, { ...file, source })).rejects.toThrow('Missing S3 part ETag');
			expect(requests.at(-1)?.method).toBe('DELETE');
			expect(requests.at(-1)?.url.searchParams.get('uploadId')).toBe(uploadId);
			expect(requests.filter(r => r.method === 'POST')).toHaveLength(1);
		});

		test('aborts on an embedded error even if CompleteMultipartUpload returns HTTP 200', async () => {
			onComplete = (_, res) => res.end('  \n<Error><Code>InternalError</Code></Error>');
			await expect(service.upload(meta, { ...file, source })).rejects.toMatchObject({ name: 'InternalError' });
			expect(requests.at(-1)?.method).toBe('DELETE');
			expect(requests.at(-1)?.url.searchParams.get('uploadId')).toBe(uploadId);
		});

		test('does not accept a truncated CompleteMultipartUpload response', async () => {
			onComplete = (_, res) => res.end('<CompleteMultipartUploadResult>');
			await expect(service.upload(meta, { ...file, source })).rejects.toThrow('Invalid S3 multipart upload result');
			expect(requests.at(-1)?.method).toBe('DELETE');
		});
	});
});
