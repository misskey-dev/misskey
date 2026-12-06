/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */

export class NoteOversizedAttachments1796525261550 {
	name = 'NoteOversizedAttachments1796525261550';

	async up(queryRunner) {
		await queryRunner.query('ALTER TABLE "note" ADD COLUMN "hasOversizedAttachments" boolean NOT NULL DEFAULT false');
	}

	async down(queryRunner) {
		await queryRunner.query('ALTER TABLE "note" DROP COLUMN "hasOversizedAttachments"');
	}
}
