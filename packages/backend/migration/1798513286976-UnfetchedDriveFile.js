/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */

export class UnfetchedDriveFile1798513286976 {
    name = 'UnfetchedDriveFile1798513286976'

    async up(queryRunner) {
        await queryRunner.query(`ALTER TABLE "drive_file" ALTER COLUMN "md5" DROP NOT NULL`);
        await queryRunner.query(`UPDATE "drive_file" SET "md5" = NULL WHERE "isLink" AND "md5" = ''`);
    }

    async down(queryRunner) {
        await queryRunner.query(`UPDATE "drive_file" SET "md5" = '' WHERE "md5" IS NULL`);
        await queryRunner.query(`ALTER TABLE "drive_file" ALTER COLUMN "md5" SET NOT NULL`);
    }
}
