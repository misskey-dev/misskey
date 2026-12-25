/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */

export class AdImageSize1798174564303 {
    name = 'AdImageSize1798174564303';

    async up(queryRunner) {
        await queryRunner.query(`ALTER TABLE "ad" ADD "imageWidth" integer, ADD "imageHeight" integer`);
    }

    async down(queryRunner) {
        await queryRunner.query(`ALTER TABLE "ad" DROP COLUMN "imageHeight", DROP COLUMN "imageWidth"`);
    }
}
