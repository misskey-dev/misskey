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
		await queryRunner.query('ALTER TABLE "drive_file" DROP COLUMN "unavailableReason"');
	}
}
