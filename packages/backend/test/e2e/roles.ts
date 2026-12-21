/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */

process.env.NODE_ENV = 'test';

import * as assert from 'node:assert';
import { beforeAll, describe, test } from 'vitest';
import { api, failedApiCall, role, signup } from '../utils.js';
import type * as misskey from 'misskey-js';

describe('ロール', () => {
	let root: misskey.entities.SignupResponse;

	const createParams = (params: Partial<misskey.Endpoints['admin/roles/create']['req']> = {}): misskey.Endpoints['admin/roles/create']['req'] => ({
		name: 'New Role',
		description: '',
		color: null,
		iconUrl: null,
		target: 'manual',
		condFormula: {
			id: 'e5a4e6b4-6e1c-4b2a-9f3d-2b6f7c1d8a90',
			type: 'isBot',
		} as any,
		isPublic: false,
		isModerator: false,
		isAdministrator: false,
		asBadge: false,
		canEditMembersByModerator: false,
		displayOrder: 0,
		policies: {},
		...params,
	});

	const show = async (roleId: string): Promise<misskey.entities.Role> => {
		const res = await api('admin/roles/show', { roleId }, root);
		assert.strictEqual(res.status, 200);
		return res.body;
	};

	beforeAll(async () => {
		root = await signup({ username: 'root' });
	});

	describe('管理者・モデレーター指定はマニュアルロールでのみ行える', () => {
		test('コンディショナルロールを管理者指定で作成できない', async () => {
			await failedApiCall({
				endpoint: 'admin/roles/create',
				parameters: createParams({ target: 'conditional', isAdministrator: true }),
				user: root,
			}, {
				status: 400,
				code: 'PRIVILEGED_ROLE_MUST_BE_MANUAL',
				id: '123a11ee-0695-4891-b8c5-d39f67872581',
			});
		});

		test('コンディショナルロールをモデレーター指定で作成できない', async () => {
			await failedApiCall({
				endpoint: 'admin/roles/create',
				parameters: createParams({ target: 'conditional', isModerator: true }),
				user: root,
			}, {
				status: 400,
				code: 'PRIVILEGED_ROLE_MUST_BE_MANUAL',
				id: '123a11ee-0695-4891-b8c5-d39f67872581',
			});
		});

		test('マニュアルロールは管理者指定で作成できる', async () => {
			const res = await api('admin/roles/create', createParams({ isAdministrator: true }), root);
			assert.strictEqual(res.status, 200);
			assert.strictEqual(res.body.isAdministrator, true);
		});

		test('モデレーター指定のままコンディショナルロールに変更できない', async () => {
			const moderatorRole = await role(root, { isModerator: true });

			await failedApiCall({
				endpoint: 'admin/roles/update',
				parameters: { roleId: moderatorRole.id, target: 'conditional', isModerator: true },
				user: root,
			}, {
				status: 400,
				code: 'PRIVILEGED_ROLE_MUST_BE_MANUAL',
				id: '10e5e267-c86d-4441-aa46-2c5105d740e1',
			});

			const after = await show(moderatorRole.id);
			assert.strictEqual(after.target, 'manual');
			assert.strictEqual(after.isModerator, true);
		});

		test('指定を省略してコンディショナルロールに変更すると指定が解除される', async () => {
			const adminRole = await role(root, { isAdministrator: true });

			const res = await api('admin/roles/update', { roleId: adminRole.id, target: 'conditional' }, root);
			assert.strictEqual(res.status, 204);

			const after = await show(adminRole.id);
			assert.strictEqual(after.target, 'conditional');
			assert.strictEqual(after.isAdministrator, false);

			// マニュアルロールに戻しても、解除された指定は復活しない
			const res2 = await api('admin/roles/update', { roleId: adminRole.id, target: 'manual' }, root);
			assert.strictEqual(res2.status, 204);

			const after2 = await show(adminRole.id);
			assert.strictEqual(after2.target, 'manual');
			assert.strictEqual(after2.isAdministrator, false);
		});
	});
});
