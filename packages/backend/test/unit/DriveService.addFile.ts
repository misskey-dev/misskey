/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import { fileURLToPath } from 'node:url';
import { beforeEach, describe, expect, test, vi } from 'vitest';
import { DriveService } from '@/core/DriveService.js';
import { FileInfoService } from '@/core/FileInfoService.js';
import type { MiRemoteUser } from '@/models/User.js';

describe('DriveService.addFile MD5 deduplication', () => {
	const path = fileURLToPath(new URL('../resources/emptyfile', import.meta.url));
	const md5 = 'd41d8cd98f00b204e9800998ecf8427e';
	const user = { id: 'user', host: 'remote.example' } as MiRemoteUser;
	const findFile = vi.fn();
	const findFolder = vi.fn();
	const update = vi.fn();
	const getUserPolicies = vi.fn();
	let driveService: DriveService;
	let fileInfoService: FileInfoService;

	beforeEach(() => {
		findFile.mockReset().mockResolvedValue(null);
		findFolder.mockReset().mockResolvedValue(null);
		update.mockReset().mockResolvedValue(undefined);
		getUserPolicies.mockReset().mockResolvedValue({});
		fileInfoService = Object.create(FileInfoService.prototype) as FileInfoService;
		driveService = Object.assign(Object.create(DriveService.prototype) as DriveService, {
			fileInfoService,
			driveFilesRepository: { findOneBy: findFile, update },
			driveFoldersRepository: { findOneBy: findFolder },
			roleService: { getUserPolicies },
			registerLogger: { info: vi.fn(), debug: vi.fn() },
		});
	});

	test.each([
		{ sensitive: false, alreadySensitive: false, promote: false },
		{ sensitive: true, alreadySensitive: false, promote: true },
		{ sensitive: true, alreadySensitive: true, promote: false },
	])('returns a hash match without inspecting the file (sensitive: $sensitive, already sensitive: $alreadySensitive)', async ({ sensitive, alreadySensitive, promote }) => {
		const matched = { id: 'matched', isSensitive: alreadySensitive };
		findFile.mockResolvedValue(matched);
		const getFileInfo = vi.spyOn(fileInfoService, 'getFileInfo');

		await expect(driveService.addFile({ user, path, sensitive })).resolves.toBe(matched);

		expect(findFile).toHaveBeenCalledExactlyOnceWith({ md5, userId: user.id });
		expect(getFileInfo).not.toHaveBeenCalled();
		expect(getUserPolicies).not.toHaveBeenCalled();
		expect(matched.isSensitive).toBe(alreadySensitive || promote);
		if (promote) {
			expect(update).toHaveBeenCalledExactlyOnceWith({ id: matched.id }, { isSensitive: true });
		} else {
			expect(update).not.toHaveBeenCalled();
		}
	});

	test('rejects a missing folder even if the same file exists', async () => {
		findFile.mockResolvedValue({ id: 'matched', isSensitive: false });

		await expect(driveService.addFile({ user, path, folderId: 'missing' })).rejects.toMatchObject({ id: 'b9adda75-abe9-4c6d-bf12-b5575833960d' });

		expect(findFile).not.toHaveBeenCalled();
	});

	test('propagates missing file errors before checking for a match', async () => {
		const getFileInfo = vi.spyOn(fileInfoService, 'getFileInfo');

		await expect(driveService.addFile({ user, path: path + '.missing' })).rejects.toMatchObject({ code: 'ENOENT' });

		expect(findFile).not.toHaveBeenCalled();
		expect(getFileInfo).not.toHaveBeenCalled();
	});
});
