/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */

export class TruncateUserEmojis1796020350111 {
    name = 'TruncateUserEmojis1796020350111'

    async up(queryRunner) {
        // i/update と同じく初出順に重複を除いてから MAX_USER_EMOJIS 件に絞る
        await queryRunner.query(`
            UPDATE "user" SET "emojis" = ARRAY(
                SELECT "e" FROM (
                    SELECT "e", min("i") AS "i" FROM unnest("user"."emojis") WITH ORDINALITY AS "t"("e", "i") GROUP BY "e"
                ) AS "s" ORDER BY "i" LIMIT 128
            ) WHERE cardinality("emojis") > 128
        `);
    }

    async down(queryRunner) {
        // 復元不可
    }
}
