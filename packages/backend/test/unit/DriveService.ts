/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import { Test } from '@nestjs/testing';
import { afterAll, beforeAll, beforeEach, describe, expect, test, vi } from 'vitest';
import { mock, mockReset } from 'vitest-mock-extended';
import { DI } from '@/di-symbols.js';
import { DriveService } from '@/core/DriveService.js';
import { FileInfoService } from '@/core/FileInfoService.js';
import { S3Service } from '@/core/S3Service.js';
import type { TestingModule } from '@nestjs/testing';

describe('DriveService', () => {
	let app: TestingModule;
	let driveService: DriveService;
	const s3 = mock<S3Service>();
	const fileInfo = mock<FileInfoService>();
	const insertOne = vi.fn();
	const meta = {
		useObjectStorage: true,
		objectStoragePrefix: 'media',
		objectStorageBaseUrl: 'https://cdn.example',
	};

	beforeAll(async () => {
		app = await Test.createTestingModule({
			providers: [
				DriveService,
				{ provide: S3Service, useValue: s3 },
				{ provide: FileInfoService, useValue: fileInfo },
				{ provide: DI.meta, useValue: meta },
				{ provide: DI.driveFilesRepository, useValue: { insertOne } },
			],
		}).useMocker(() => mock()).compile();
		driveService = app.get(DriveService);
	});

	beforeEach(() => {
		mockReset(s3);
		s3.delete.mockResolvedValue(undefined);
		s3.upload.mockResolvedValue(undefined);
		insertOne.mockReset().mockImplementation(async file => file);
		fileInfo.getFileInfo.mockResolvedValue({
			size: 100,
			md5: 'hash',
			type: { mime: 'image/png', ext: 'png' },
			sensitive: false,
			porn: false,
			warnings: [],
		});
	});

	afterAll(async () => {
		await app.close();
	});

	describe('Object storage', () => {
		test('delete a file', async () => {
			await driveService.deleteObjectStorageFile('peace of the world');
			expect(s3.delete).toHaveBeenCalledWith(meta, 'peace of the world');
		});

		test('delete a file then unexpected error', async () => {
			const cause = new Error('InvalidObjectState');
			s3.delete.mockRejectedValue(cause);
			await expect(driveService.deleteObjectStorageFile('unexpected')).rejects.toMatchObject({ cause });
		});

		test('delete a file with no valid key', async () => {
			// Some S3 implementations return NoSuchKey on deleting a non-existent key.
			s3.delete.mockRejectedValue(Object.assign(new Error(), { name: 'NoSuchKey' }));
			await driveService.deleteObjectStorageFile('lol no way');
		});

		test('registers the original object with its public URL and metadata', async () => {
			vi.spyOn(driveService, 'generateAlts').mockResolvedValue({ thumbnail: null, webpublic: null });
			const file = await driveService.addFile({ user: null, path: 'original' });
			expect(s3.upload).toHaveBeenCalledExactlyOnceWith(meta, {
				key: file.accessKey,
				source: { path: 'original', size: 100 },
				contentType: 'image/png',
				contentDisposition: 'inline; filename=untitled.png',
				cacheControl: 'max-age=31536000, immutable',
			});
			expect(file.accessKey).toMatch(/^media\/[^/]+\.png$/);
			expect(file.url).toBe(`${meta.objectStorageBaseUrl}/${file.accessKey}`);
			expect(file.storedInternal).toBe(false);
			expect(s3.delete).not.toHaveBeenCalled();
		});

		test('does not register a failed upload and cleans up the other objects', async () => {
			const thumbnail = { data: Buffer.from('thumbnail'), type: 'image/webp', ext: 'webp' };
			vi.spyOn(driveService, 'generateAlts').mockResolvedValue({ thumbnail, webpublic: null });
			const failure = new Error('AccessDenied');
			s3.upload.mockRejectedValueOnce(failure);
			await expect(driveService.addFile({ user: null, path: 'original' })).rejects.toBe(failure);

			expect(s3.upload).toHaveBeenCalledTimes(2);
			const uploaded = s3.upload.mock.calls[1][1];
			expect(uploaded.source).toBe(thumbnail.data);
			expect(uploaded.key).toMatch(/^media\/thumbnail-/);
			expect(s3.delete).toHaveBeenCalledExactlyOnceWith(meta, uploaded.key);
			expect(insertOne).not.toHaveBeenCalled();
		});
	});
});
