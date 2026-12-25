/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */

process.env.NODE_ENV = 'test';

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
import { GlobalModule } from '@/GlobalModule.js';
import { DriveService } from '@/core/DriveService.js';
import { MiDriveFile } from '@/models/DriveFile.js';
import { CoreModule } from '@/core/CoreModule.js';
import type { TestingModule } from '@nestjs/testing';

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
