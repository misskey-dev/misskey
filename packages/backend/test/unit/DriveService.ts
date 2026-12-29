/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */

process.env.NODE_ENV = 'test';

import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, beforeEach, describe, test, expect, vi } from 'vitest';
import { Test } from '@nestjs/testing';
import {
	DeleteObjectCommand,
	DeleteObjectCommandOutput,
	InvalidObjectState,
	NoSuchKey,
	S3Client,
} from '@aws-sdk/client-s3';
import { mockClient } from 'aws-sdk-client-mock';
import { parse as parseContentDisposition } from 'content-disposition';
import { Options, RequestError } from 'got';
import type { AddressInfo } from 'node:net';
import type { TestingModule } from '@nestjs/testing';
import type { Config } from '@/config.js';
import { GlobalModule } from '@/GlobalModule.js';
import { DriveService } from '@/core/DriveService.js';
import { DownloadService } from '@/core/DownloadService.js';
import { HttpRequestService } from '@/core/HttpRequestService.js';
import { LoggerService } from '@/core/LoggerService.js';
import { MiDriveFile } from '@/models/DriveFile.js';
import { CoreModule } from '@/core/CoreModule.js';
import { JsonConsoleBackend } from '@/logging/JsonConsoleBackend.js';
import { LogManager } from '@/logging/LogManager.js';
import { logManager } from '@/logging/logging-runtime.js';
import Logger from '@/logger.js';

vi.mock('content-disposition', { spy: true });

describe('DriveService URL upload', () => {
	test('downloads with the URL filename when Content-Disposition cannot be parsed without logging the header', async () => {
		const config = { maxFileSize: 1024, userAgent: 'Misskey test' } as Config;
		const http = new HttpRequestService(config);
		const downloadService = new DownloadService(config, http, new LoggerService());
		const output = vi.fn<(line: string) => void>();
		const manager = new LogManager(new JsonConsoleBackend({ output }), { isQuiet: () => false });
		manager.configure({ level: 'warn' });
		const writeLog = vi.spyOn(logManager, 'write').mockImplementation(input => manager.write(input));
		// 現行のパーサーは不正な文字列にも寛容なので、例外時の処理を明示的に通す。
		const parse = vi.mocked(parseContentDisposition).mockImplementationOnce(() => {
			throw new TypeError('Invalid header: synthetic-parser-input', { cause: new Error('synthetic-cause') });
		});
		const server = createServer((_request, response) => {
			response.setHeader('Content-Disposition', 'attachment; filename="synthetic-secret.txt"');
			response.end('downloaded');
		});
		const directory = await mkdtemp(join(tmpdir(), 'misskey-download-test-'));
		server.listen(0, '127.0.0.1');
		await once(server, 'listening');
		const { port } = server.address() as AddressInfo;

		try {
			await expect(downloadService.downloadUrl(`http://127.0.0.1:${port}/fallback-name.txt`, join(directory, 'download'))).resolves.toStrictEqual({
				filename: 'fallback-name.txt',
			});
			expect(output).toHaveBeenCalledOnce();
			const [[line]] = output.mock.calls;
			expect(JSON.parse(line)).toMatchObject({
				level: 'warn',
				eventName: 'download.content_disposition.parse_failed',
				message: 'Failed to parse Content-Disposition',
				error: { message: 'Invalid Content-Disposition', cause: { type: 'Error', message: '' } },
			});
			expect(line).not.toMatch(/synthetic-(secret|parser-input|cause)/);
		} finally {
			parse.mockRestore();
			writeLog.mockRestore();
			http.httpAgent.destroy();
			const stopped = once(server, 'close');
			server.close();
			server.closeAllConnections();
			await stopped;
			await rm(directory, { recursive: true, force: true });
		}
	});

	test.each([
		['https://user:password@example.com/synthetic-path?signature=synthetic-signature#synthetic-fragment', { 'server.address': 'example.com' }],
		['synthetic-invalid-url', undefined],
		['mailto:synthetic-no-host@example.com', undefined],
		['fixture://synthetic-no-host%20text/path', undefined],
	])('logs an upload failure safely for %s', async (url, attributes) => {
		const cause = Object.assign(
			new Error('Invalid response for synthetic-raw-input\nhttps://user:password@example.com/synthetic-path?signature=synthetic-signature'),
			{ code: 'MISSKEY_BLOCKED_ADDRESS' },
		);
		const error = new RequestError(cause.message, cause, new Options());
		const output = vi.fn<(line: string) => void>();
		const manager = new LogManager(new JsonConsoleBackend({ output }), { isQuiet: () => false });
		const writeLog = vi.spyOn(logManager, 'write').mockImplementation(input => manager.write(input));
		const driveService: DriveService = Object.assign(Object.create(DriveService.prototype), {
			downloadService: { downloadUrl: vi.fn().mockRejectedValue(error) },
			downloaderLogger: new Logger('drive').createSubLogger('downloader'),
		});

		try {
			await expect(driveService.uploadFromUrl({ url, user: null })).rejects.toBe(error);

			expect(output).toHaveBeenCalledOnce();
			const [[line]] = output.mock.calls;
			const record = JSON.parse(line);
			expect(record).toMatchObject({
				eventName: 'drive.upload_from_url.failed',
				error: {
					type: 'RequestError',
					message: 'Download request failed (MISSKEY_BLOCKED_ADDRESS)',
					stack: expect.stringMatching(/^RequestError: Download request failed \(MISSKEY_BLOCKED_ADDRESS\)\n\s+at /),
					cause: { message: 'System error (MISSKEY_BLOCKED_ADDRESS)' },
				},
			});
			expect(record.attributes).toStrictEqual({ ...attributes, 'drive.upload.stage': 'download' });
			expect(line).not.toMatch(/synthetic-(?:path|signature|fragment|invalid-url|no-host|raw-input)|password/);
		} finally {
			writeLog.mockRestore();
		}
	});

	test.each([
		['content-length', 'Max file size exceeded'],
		['chunked', 'Max file size exceeded'],
		['blocked', 'Download request failed (MISSKEY_BLOCKED_ADDRESS)'],
	])('records the failure reason for a %s download', async (scenario, message) => {
		const config = { maxFileSize: 8, userAgent: 'Misskey test' } as Config;
		const http = new HttpRequestService(config);
		const downloadService = new DownloadService(config, http, new LoggerService());
		const driveService: DriveService = Object.assign(Object.create(DriveService.prototype), {
			downloadService,
			downloaderLogger: new Logger('drive').createSubLogger('downloader'),
		});
		const output = vi.fn<(line: string) => void>();
		const manager = new LogManager(new JsonConsoleBackend({ output }), { isQuiet: () => false });
		manager.configure({ level: 'error' });
		const writeLog = vi.spyOn(logManager, 'write').mockImplementation(input => manager.write(input));
		const server = createServer((_request, response) => {
			if (scenario === 'content-length') response.setHeader('Content-Length', '16');
			response.write(Buffer.alloc(16));
			response.end();
		});
		server.listen(0, '127.0.0.1');
		await once(server, 'listening');
		const { port } = server.address() as AddressInfo;
		try {
			if (scenario === 'blocked') vi.stubEnv('NODE_ENV', 'production');
			await expect(driveService.uploadFromUrl({ url: `http://127.0.0.1:${port}/private-file-path`, user: null })).rejects.toThrow();
			expect(output).toHaveBeenCalledOnce();
			const [[line]] = output.mock.calls;
			expect(JSON.parse(line)).toMatchObject({
				eventName: 'drive.upload_from_url.failed',
				error: { message },
				attributes: { 'drive.upload.stage': 'download', 'server.address': '127.0.0.1' },
			});
			expect(line).not.toContain('private-file-path');
		} finally {
			vi.unstubAllEnvs();
			writeLog.mockRestore();
			http.httpAgent.destroy();
			const stopped = once(server, 'close');
			server.close();
			server.closeAllConnections();
			await stopped;
		}
	});
});

describe('DriveService', () => {
	let app: TestingModule;
	let driveService: DriveService;
	const s3Mock = mockClient(S3Client);

	beforeAll(async () => {
		app = await Test.createTestingModule({
			imports: [GlobalModule, CoreModule],
			providers: [DriveService],
		}).compile();
		app.enableShutdownHooks();
		driveService = app.get<DriveService>(DriveService);
	});

	beforeEach(async () => {
		s3Mock.reset();
	});

	afterAll(async () => {
		await app.close();
	});

	describe('Object storage', () => {
		test('removes a successful upload and skips DB registration when a thumbnail fails', async () => {
			const meta = driveService['meta'];
			const previous = meta.useObjectStorage;
			meta.useObjectStorage = true;
			try {
				vi.spyOn(driveService, 'generateAlts').mockResolvedValue({
					webpublic: null,
					thumbnail: { data: Buffer.from('thumbnail'), ext: 'webp', type: 'image/webp' },
				});
				const upload = vi.spyOn(driveService['s3Service'], 'upload')
					.mockResolvedValueOnce(undefined)
					.mockRejectedValueOnce(new Error('thumbnail failed'));
				const remove = vi.spyOn(driveService, 'deleteObjectStorageFile').mockResolvedValue(undefined);
				const insert = vi.spyOn(driveService['driveFilesRepository'], 'insertOne');

				await expect(driveService['save'](new MiDriveFile(), 'path', 'test.png', 'image/png', 'hash', 42))
					.rejects.toThrow('thumbnail failed');
				expect(upload.mock.calls[0][2]).toEqual({ path: 'path', size: 42 });
				expect(remove).toHaveBeenCalledExactlyOnceWith(upload.mock.calls[0][1].Key);
				expect(insert).not.toHaveBeenCalled();
			} finally {
				meta.useObjectStorage = previous;
			}
		});

		test('delete a file', async () => {
			s3Mock.on(DeleteObjectCommand)
				.resolves({} as DeleteObjectCommandOutput);

			await driveService.deleteObjectStorageFile('peace of the world');
		});

		test('delete a file then unexpected error', async () => {
			s3Mock.on(DeleteObjectCommand)
				.rejects(new InvalidObjectState({ $metadata: {}, message: '' }));

			await expect(driveService.deleteObjectStorageFile('unexpected')).rejects.toThrow(Error);
		});

		test('delete a file with no valid key', async () => {
			// Some S3 implementations returns 404 Not Found on deleting with a non-existent key
			s3Mock.on(DeleteObjectCommand)
				.rejects(new NoSuchKey({ $metadata: {}, message: 'allowed error.' }));

			await driveService.deleteObjectStorageFile('lol no way');
		});
	});
});
