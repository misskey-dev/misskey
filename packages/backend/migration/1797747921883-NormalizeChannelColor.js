/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */

export class NormalizeChannelColor1797747921883 {
    name = 'NormalizeChannelColor1797747921883'

    async up(queryRunner) {
        // #rgb は #rrggbb に展開する
        await queryRunner.query(`UPDATE "channel" SET "color" = '#' || repeat(substr("color", 2, 1), 2) || repeat(substr("color", 3, 1), 2) || repeat(substr("color", 4, 1), 2) WHERE "color" ~ '^#[0-9a-fA-F]{3}$'`);
        // それ以外のカラーコードでない値は #000000 にする
        await queryRunner.query(`UPDATE "channel" SET "color" = '#000000' WHERE "color" !~ '^#[0-9a-fA-F]{6}$'`);
    }

    async down(queryRunner) {
        // 復元不可
    }
}
