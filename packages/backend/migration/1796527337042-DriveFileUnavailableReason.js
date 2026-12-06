/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */

export class DriveFileUnavailableReason1796527337042 {
	name = 'DriveFileUnavailableReason1796527337042';

	async up(queryRunner) {
		await queryRunner.query('ALTER TABLE "drive_file" ADD COLUMN "unavailableReason" character varying(32)');
	}

	async down(queryRunner) {
		// Prevent new placeholders from being inserted during cleanup.
		await queryRunner.query('LOCK TABLE "drive_file" IN ACCESS EXCLUSIVE MODE');

		// Remove placeholders for files we never downloaded. A quote with no other content
		// can become a plain renote once its placeholder is removed.
		await queryRunner.query(`
			UPDATE "note" AS note
			SET ("fileIds", "attachedFileTypes") = (
				SELECT
					COALESCE(array_agg(attachment.id ORDER BY attachment.position), '{}'),
					COALESCE(array_agg(attachment.type ORDER BY attachment.position) FILTER (WHERE attachment.type IS NOT NULL), '{}')
				FROM unnest(note."fileIds", note."attachedFileTypes") WITH ORDINALITY AS attachment(id, type, position)
				LEFT JOIN "drive_file" AS file ON file."id" = attachment.id
				WHERE attachment.id IS NOT NULL AND file."unavailableReason" IS DISTINCT FROM 'tooLarge'
			)
			WHERE note."fileIds" && ARRAY(
				SELECT "id" FROM "drive_file" WHERE "unavailableReason" = 'tooLarge'
			)
		`);
		await queryRunner.query('DELETE FROM "drive_file" WHERE "unavailableReason" = \'tooLarge\'');
		await queryRunner.query('ALTER TABLE "drive_file" DROP COLUMN "unavailableReason"');
	}
}
