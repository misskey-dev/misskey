/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import type { MiRole } from '@/models/Role.js';

// 管理者・モデレーター権限はマニュアルロールでのみ有効とする。
// コンディショナルロールで有効にすると誰が権限を持つかを静的に確定できず、権限の変化をイベントで追えなくなるため。
// (コンディショナルロールの指定は API で拒否し、既存の値はマイグレーションで解除しているが、念のため判定でも無視する)

export function isAdministratorRole(role: Pick<MiRole, 'target' | 'isAdministrator'>): boolean {
	return role.target === 'manual' && role.isAdministrator;
}

export function isModeratorRole(role: Pick<MiRole, 'target' | 'isModerator' | 'isAdministrator'>, includeAdmins = true): boolean {
	return role.target === 'manual' && (role.isModerator || (includeAdmins && role.isAdministrator));
}
