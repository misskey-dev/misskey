/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */

export class ClearPrivilegesOfConditionalRoles1797765830936 {
    name = 'ClearPrivilegesOfConditionalRoles1797765830936'

    async up(queryRunner) {
        // 管理者・モデレーター指定はマニュアルロールでのみ有効になったため、コンディショナルロールの指定を解除する
        await queryRunner.query(`UPDATE "role" SET "isAdministrator" = false, "isModerator" = false WHERE "target" = 'conditional' AND ("isAdministrator" = true OR "isModerator" = true)`);
    }

    async down(queryRunner) {
        // 復元不可
    }
}
