/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */

export class ClearUsedTwoFactorTempSecret1798002906405 {
    name = 'ClearUsedTwoFactorTempSecret1798002906405'

    async up(queryRunner) {
        // 設定が完了した、または無効化された二段階認証の一時シークレットを消す
        // (二段階認証が無効のまま設定途中だったユーザーは、設定をやり直すことになる)
        await queryRunner.query(`UPDATE "user_profile" SET "twoFactorTempSecret" = NULL WHERE "twoFactorTempSecret" IS NOT NULL AND ("twoFactorEnabled" = false OR "twoFactorTempSecret" = "twoFactorSecret")`);
    }

    async down(queryRunner) {
        // 復元不可
    }
}
