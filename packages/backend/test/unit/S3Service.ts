/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { mkdtempDisposableSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { buffer } from 'node:stream/consumers';
import { afterAll, beforeAll, beforeEach, describe, test, expect } from 'vitest';
import { Test } from '@nestjs/testing';
import { HttpRequestService } from '@/core/HttpRequestService.js';
import { S3Service } from '@/core/S3Service.js';
import type { MiMeta } from '@/models/Meta.js';
import type { IncomingMessage, ServerResponse } from 'node:http';

const partSize = 8 * 1024 * 1024;
const params = { Bucket: 'test', Key: 'image', ContentType: 'image/png', ACL: 'public-read' } as const;

describe('S3Service', () => {
	let service: S3Service;
	let meta: MiMeta;
	let onPart: (part: number, body: Buffer, res: ServerResponse) => void;
	let requests: string[];
	let signed: boolean[];
	let complete: string;

	async function handle(req: IncomingMessage, res: ServerResponse) {
		const query = new URL(req.url!, 'http://localhost').searchParams;
		const body = await buffer(req);
		if (req.method === 'POST' && query.has('uploads')) {
			requests.push('create');
			res.end('<InitiateMultipartUploadResult><UploadId>abc</UploadId></InitiateMultipartUploadResult>');
		} else if (req.method === 'POST') {
			requests.push('complete');
			complete = body.toString();
			res.end('<CompleteMultipartUploadResult><ETag>done</ETag></CompleteMultipartUploadResult>');
		} else if (req.method === 'DELETE') {
			requests.push('abort');
			res.writeHead(204).end();
		} else {
			const part = Number(query.get('partNumber'));
			requests.push(part ? `part ${part}` : 'put');
			signed.push(req.headers['x-amz-content-sha256'] === createHash('sha256').update(body).digest('hex'));
			onPart(part, body, res);
		}
	}

	const server = createServer((req, res) => {
		// ファイルが短い場合はクライアントが送信途中で接続を閉じる。
		void handle(req, res).catch(err => res.destroy(err));
	});

	beforeAll(async () => {
		const module = await Test.createTestingModule({
			providers: [S3Service, { provide: HttpRequestService, useValue: { getAgentByUrl: () => undefined } }],
		}).compile();
		service = module.get(S3Service);
		server.listen(0, '127.0.0.1');
		await once(server, 'listening');
		const address = server.address();
		if (!address || typeof address === 'string') throw new Error('Expected TCP address');
		meta = {
			objectStorageEndpoint: `127.0.0.1:${address.port}`,
			objectStorageRegion: 'us-east-1',
			objectStorageAccessKey: 'test',
			objectStorageSecretKey: 'test',
			objectStorageS3ForcePathStyle: true,
			objectStorageUseSSL: false,
		} as MiMeta;
		return () => module.close();
	});

	beforeEach(() => {
		requests = [];
		signed = [];
		complete = '';
		onPart = (part, body, res) => res.setHeader('ETag', `etag-${part}`).end();
	});

	afterAll(() => {
		server.close();
	});

	test.each([0, 1, partSize])('uses one PUT for a %i byte buffer', async size => {
		await service.upload(meta, params, Buffer.alloc(size));
		expect(requests).toEqual(['put']);
	});

	test('signs a file sent by a single PUT', async () => {
		using dir = mkdtempDisposableSync(join(tmpdir(), 'misskey-s3-'));
		const path = join(dir.path, 'image');
		writeFileSync(path, 'test');
		await service.upload(meta, params, { path, size: 4 });
		expect(requests).toEqual(['put']);
		expect(signed).toEqual([true]);
	});

	test('reopens only the failed range and completes with ordered ETags', async () => {
		using dir = mkdtempDisposableSync(join(tmpdir(), 'misskey-s3-'));
		const path = join(dir.path, 'image');
		const source = Buffer.alloc(partSize + 2, 1);
		source.write('ab', partSize);
		writeFileSync(path, source);
		const parts: Buffer[][] = [[], [], []];
		onPart = (part, body, res) => {
			parts[part].push(body);
			if (part === 1 && parts[part].length === 1) {
				res.writeHead(503).end('<Error><Code>SlowDown</Code></Error>');
			} else {
				res.setHeader('ETag', `etag-${part}`).end();
			}
		};

		await service.upload(meta, params, { path, size: source.length });
		expect(signed).toEqual([true, true, true]);
		expect(parts[1]).toHaveLength(2);
		for (const body of parts[1]) expect(body.equals(source.subarray(0, partSize))).toBe(true);
		expect(parts[2]).toEqual([Buffer.from('ab')]);
		expect(complete).toMatch(/etag-1.*etag-2/s);
		expect(requests.at(-1)).toBe('complete');
	});

	test('does not retry access errors and aborts an incomplete upload', async () => {
		using dir = mkdtempDisposableSync(join(tmpdir(), 'misskey-s3-'));
		const path = join(dir.path, 'image');
		writeFileSync(path, Buffer.alloc(partSize + 1));
		onPart = (part, body, res) => res.writeHead(403).end('<Error><Code>AccessDenied</Code></Error>');
		await expect(service.upload(meta, params, { path, size: partSize + 1 })).rejects.toMatchObject({ name: 'AccessDenied' });
		expect(requests.filter(r => r === 'part 1')).toHaveLength(1);
		expect(requests.filter(r => r === 'part 2')).toHaveLength(1);
		expect(requests.at(-1)).toBe('abort');
		expect(requests).not.toContain('complete');
	});

	test('aborts the request if the file is truncated before retrying', async () => {
		using dir = mkdtempDisposableSync(join(tmpdir(), 'misskey-s3-'));
		const path = join(dir.path, 'image');
		writeFileSync(path, 'xy');
		onPart = (part, body, res) => {
			writeFileSync(path, 'x');
			res.writeHead(503).end('<Error><Code>SlowDown</Code></Error>');
		};
		await expect(service.upload(meta, params, { path, size: 2 })).rejects.toThrow('Unexpected end of file');
	}, 5000);

	test('rejects a truncated file instead of waiting for the missing bytes', async () => {
		using dir = mkdtempDisposableSync(join(tmpdir(), 'misskey-s3-'));
		const path = join(dir.path, 'image');
		writeFileSync(path, 'x');
		await expect(service.upload(meta, params, { path, size: 2 })).rejects.toThrow('Unexpected end of file');
	}, 5000);
});
