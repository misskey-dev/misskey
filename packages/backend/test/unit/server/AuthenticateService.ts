/*
 * SPDX-FileCopyrightText: Ebise Lutica and GitHub Contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import { afterEach, describe, expect, test, vi } from 'vitest';
import { permissions } from 'misskey-js';
import { mcpScopes } from '@/misc/mcp-scopes.js';
import { AuthenticateService, AuthenticationError } from '@/server/api/AuthenticateService.js';

const user = { id: 'user1' };
// 実装側の定義漏れを検出できるよう、独立して列挙する
const expectedMcpScopes = ['mcp:profile:read', 'mcp:notes:read', 'mcp:flash:read', 'mcp:pages:read'];
const nativeToken = 'a'.repeat(16);
const accessTokenValue = 'b'.repeat(32);

describe('AuthenticateService', () => {
	let service: AuthenticateService;
	let updateToken: ReturnType<typeof vi.fn>;
	let findOneBy: ReturnType<typeof vi.fn>;

	/** 指定した権限のアクセストークンが1つだけ存在する状態のサービスを作成します。appPermission を渡すとappに紐づくトークンになります。 */
	function setup(permission: string[], appPermission?: string[]) {
		const accessToken = {
			id: 'token1',
			token: accessTokenValue,
			userId: user.id,
			appId: appPermission ? 'app1' : null,
			permission,
		};
		updateToken = vi.fn();
		findOneBy = vi.fn(async ({ token }: { token: string }) => token === accessTokenValue ? accessToken : null);
		const fetchUser = { fetch: vi.fn().mockResolvedValue(user) };
		service = new AuthenticateService(
			{} as never,
			{
				findOne: vi.fn().mockResolvedValue(accessToken),
				findOneBy,
				update: updateToken,
			} as never,
			{ findOneByOrFail: vi.fn().mockResolvedValue({ id: 'app1', permission: appPermission }) } as never,
			{ localUserByNativeTokenCache: fetchUser, localUserByIdCache: fetchUser } as never,
		);
	}

	afterEach(() => {
		service.dispose();
	});

	test('MCPスコープは通常のpermissionsに含まれない', () => {
		setup([]);
		expect(permissions.filter(p => p.startsWith('mcp:'))).toEqual([]);
	});

	test('MCPスコープの定義', () => {
		setup([]);
		expect([...mcpScopes].sort()).toEqual([...expectedMcpScopes].sort());
	});

	describe('authenticate', () => {
		test.each([
			['MCPスコープのみ', ['mcp:notes:read'], undefined],
			['通常スコープとの混在', ['read:account', 'mcp:notes:read'], undefined],
			['未知のMCPスコープ', ['mcp:unknown'], undefined],
			['appの権限にMCPスコープ', [], ['read:account', 'mcp:notes:read']],
			['app紐づきトークン自身の権限にMCPスコープ', ['mcp:notes:read'], ['read:account']],
		])('拒否する: %s', async (_, permission, appPermission) => {
			setup(permission, appPermission);
			await expect(service.authenticate(accessTokenValue)).rejects.toThrow(AuthenticationError);
			expect(updateToken).not.toHaveBeenCalled();
		});

		test.each([
			['通常スコープ', ['read:account'], undefined, ['read:account']],
			['スコープなし', [], undefined, []],
			['app紐づきトークン', [], ['read:account'], ['read:account']],
		])('従来どおり認証する: %s', async (_, permission, appPermission, expected) => {
			setup(permission, appPermission);
			const [resUser, resToken] = await service.authenticate(accessTokenValue);
			expect(resUser).toBe(user);
			expect(resToken).toMatchObject({ id: 'token1', permission: expected });
			expect(updateToken).toHaveBeenCalledOnce();
		});

		test('ログイン用トークンとトークンなしは従来どおり', async () => {
			setup([]);
			expect(await service.authenticate(nativeToken)).toEqual([user, null]);
			expect(await service.authenticate(null)).toEqual([null, null]);
		});
	});

	describe('authenticateMcp', () => {
		test.each([
			...expectedMcpScopes.map((scope): [string, string[]] => [scope, [scope]]),
			['全部', expectedMcpScopes],
		])('MCPスコープだけのトークンを認証する: %s', async (_, permission) => {
			setup(permission);
			const [resUser, resToken] = await service.authenticateMcp(accessTokenValue);
			expect(resUser).toBe(user);
			expect(resToken.permission).toEqual(permission);
			expect(updateToken).toHaveBeenCalledOnce();
		});

		test.each([
			['通常スコープ', ['read:account'], undefined],
			['スコープなし', [], undefined],
			['通常スコープとの混在', ['mcp:notes:read', 'read:account'], undefined],
			['未知のMCPスコープ', ['mcp:notes:read', 'mcp:unknown'], undefined],
			['app紐づきトークン', [], ['mcp:notes:read']],
			['app紐づきトークン自身の権限にMCPスコープ', ['mcp:notes:read'], ['mcp:notes:read']],
		])('拒否する: %s', async (_, permission, appPermission) => {
			setup(permission, appPermission);
			await expect(service.authenticateMcp(accessTokenValue)).rejects.toThrow(AuthenticationError);
			expect(updateToken).not.toHaveBeenCalled();
		});

		test.each([
			['存在しないトークン', 'c'.repeat(32)],
			['空文字列', ''],
		])('拒否する: %s', async (_, token) => {
			setup(['mcp:notes:read']);
			await expect(service.authenticateMcp(token)).rejects.toThrow(AuthenticationError);
		});

		// undefined をそのまま条件に渡すとTypeORMが条件なしとして扱うため、検索自体を行わないことを確認する
		test.each([
			['ログイン用トークン', nativeToken],
			['null', null],
			['undefined', undefined],
		])('検索せずに拒否する: %s', async (_, token) => {
			setup(['mcp:notes:read']);
			await expect(service.authenticateMcp(token)).rejects.toThrow(AuthenticationError);
			expect(findOneBy).not.toHaveBeenCalled();
		});
	});
});
