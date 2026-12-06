/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import { Any } from 'typeorm';
import type { FindOptionsWhere } from 'typeorm';
import type { NotesRepository } from '@/models/_.js';
import { MiNote } from '@/models/Note.js';
import { MiDriveFile } from '@/models/DriveFile.js';

/** Delete the placeholder rows owned by the deleted notes along with the notes. */
export async function deleteNotesWithAttachmentPlaceholders(notesRepository: NotesRepository, where: FindOptionsWhere<MiNote>): Promise<void> {
	await notesRepository.manager.transaction(async manager => {
		const deleted = await manager.createQueryBuilder()
			.delete()
			.from(MiNote)
			.where(where)
			.returning(['fileIds'])
			.execute();
		const notes = deleted.raw as Pick<MiNote, 'fileIds'>[];
		const fileIds = notes.flatMap(note => note.fileIds);
		if (fileIds.length > 0) {
			await manager.delete(MiDriveFile, { id: Any(fileIds), unavailableReason: 'tooLarge' });
		}
	});
}
