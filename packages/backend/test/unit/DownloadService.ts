/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import { createServer } from 'node:http';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { mock } from 'vitest-mock-extended';
import type { AddressInfo } from 'node:net';
import type { Config } from '@/config.js';
import type { HttpRequestService } from '@/core/HttpRequestService.js';
import { DownloadService } from '@/core/DownloadService.js';
import { LoggerService } from '@/core/LoggerService.js';

describe('DownloadService size limit', () => {
	const maxFileSize = 8;
	const downloader = new DownloadService(
		{ maxFileSize, userAgent: 'Misskey test' } as Config,
		mock<HttpRequestService>(),
		new LoggerService(),
	);

	const server = createServer((req, res) => {
		switch (req.url) {
			case '/declared':
				res.writeHead(200, { 'Content-Length': maxFileSize + 1, 'Content-Type': 'image/png', 'Content-Disposition': 'attachment; filename="file.png"' });
				res.end(Buffer.alloc(maxFileSize + 1));
				break;
			case '/chunked':
				res.setHeader('Content-Type', 'video/mp4');
				res.write(Buffer.alloc(maxFileSize));
				res.end(Buffer.alloc(1));
				break;
			case '/missing':
				res.writeHead(404, { 'Content-Length': maxFileSize + 1 });
				res.end(Buffer.alloc(maxFileSize + 1));
				break;
			case '/interrupted':
				res.writeHead(200, { 'Content-Length': maxFileSize });
				res.write(Buffer.alloc(1), () => res.destroy());
				break;
			default:
				res.end(Buffer.alloc(req.url === '/small' ? 1 : maxFileSize));
				break;
		}
	});

	let baseUrl: string;
	let directory: string;
	beforeAll(async () => {
		directory = await mkdtemp(join(tmpdir(), 'misskey-download-test-'));
		await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
		baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
	});

	afterAll(async () => {
		await new Promise<void>((resolve, reject) => server.close(err => err ? reject(err) : resolve()));
		await rm(directory, { recursive: true, force: true });
	});

	test.each([
		['declared', 'file.png', 'image/png'],
		['chunked', 'chunked', 'video/mp4'],
	])('reports size and metadata for %s', async (route, filename, contentType) => {
		await expect(downloader.downloadUrl(baseUrl + '/' + route, join(directory, route))).rejects.toMatchObject({ name: 'DownloadSizeExceededError', filename, contentType });
	});

	test.each([['small', 1], ['valid', maxFileSize]] as const)('accepts %s responses', async (route, size) => {
		const path = join(directory, route);
		await downloader.downloadUrl(baseUrl + '/' + route, path);
		expect(await readFile(path)).toHaveLength(size);
	});

	test('preserves HTTP errors', async () => {
		await expect(downloader.downloadUrl(baseUrl + '/missing', join(directory, 'missing'))).rejects.toMatchObject({ statusCode: 404 });
	});

	test('preserves unrelated connection failures', async () => {
		await expect(downloader.downloadUrl(baseUrl + '/interrupted', join(directory, 'interrupted'))).rejects.not.toMatchObject({ name: 'DownloadSizeExceededError' });
	});
});
