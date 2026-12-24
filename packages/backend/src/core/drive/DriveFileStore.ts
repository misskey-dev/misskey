/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import { Inject, Injectable } from '@nestjs/common';
import { In } from 'typeorm';
import { DI } from '@/di-symbols.js';
import type { DriveFilesRepository } from '@/models/_.js';
import type { MiDriveFile } from '@/models/DriveFile.js';
import type { MiUser } from '@/models/User.js';
import { bindThis } from '@/decorators.js';

/**
 * drive_file テーブルへのデータアクセス。
 * TypeORM のリポジトリを直接触るのはこのクラスの中だけにし、呼び出し側には用途を表すメソッドだけを見せる。
 */
@Injectable()
export class DriveFileStore {
	constructor(
		@Inject(DI.driveFilesRepository)
		private driveFilesRepository: DriveFilesRepository,
	) {
	}

	/**
	 * 指定ユーザーが所有するファイルを ids の並び順で返す。
	 * 存在しないファイルと他人のファイルは結果から除かれる。
	 */
	@bindThis
	public async findOwnedByIds(userId: MiUser['id'], ids: MiDriveFile['id'][]): Promise<MiDriveFile[]> {
		if (ids.length === 0) return [];

		const files = await this.driveFilesRepository.findBy({ id: In(ids), userId });
		const fileMap = new Map(files.map(file => [file.id, file]));

		return ids.map(id => fileMap.get(id)).filter(file => file != null);
	}
}
