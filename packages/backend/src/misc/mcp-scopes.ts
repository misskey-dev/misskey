/*
 * SPDX-FileCopyrightText: Ebise Lutica and GitHub Contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 */

/**
 * MCP用アクセストークンの専用スコープ。
 * misskey-js の `permissions` に加えると、通常のトークン発行画面やOAuthのメタデータにも現れるため、分けて定義する。
 */
export const mcpScopes = [
	'mcp:profile:read',
	'mcp:notes:read',
	'mcp:flash:read',
	'mcp:pages:read',
] as const;

export type McpScope = typeof mcpScopes[number];

/**
 * MCPスコープが1つでも含まれるかどうか。
 * 未知の `mcp:` スコープを持つトークンも通常のAPIで使わせないよう、接頭辞で判定する。
 */
export function includesMcpScope(permissions: readonly string[]): boolean {
	return permissions.some(p => p.startsWith('mcp:'));
}

/** 定義済みのMCPスコープだけで構成されているかどうか。空の場合は `false` */
export function isMcpScopesOnly(permissions: readonly string[]): boolean {
	return permissions.length > 0 && permissions.every(p => (mcpScopes as readonly string[]).includes(p));
}
