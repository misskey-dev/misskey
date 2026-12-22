/*
 * SPDX-FileCopyrightText: Ebise Lutica and GitHub Contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import { fromJsonSchema } from '@modelcontextprotocol/server';
import type { StandardSchemaWithJSON } from '@modelcontextprotocol/server';
import type { Endpoints, permissions } from 'misskey-js';
import type { McpScope } from '@/misc/mcp-scopes.js';
import type { Schema, SchemaType } from '@/misc/json-schema.js';

/** ツールの処理に渡す、Misskey APIの呼び出し口 */
export type McpToolContext = {
	/**
	 * 認証済みユーザーとしてMisskey APIを呼ぶ。使える権限はツールの `apiPermissions` に限られる。
	 * 応答には他人のコンテンツや秘密情報が含まれうるので、そのままツールの結果として返さないこと。
	 */
	callApi: <E extends keyof Endpoints>(endpoint: E, params: Endpoints[E]['req']) => Promise<Endpoints[E]['res']>;
};

type McpToolDefinition<Ps extends Schema> = {
	name: string;
	title: string;
	/** AIエージェントがツールを選ぶ際の手がかりになる説明 */
	description: string;
	/** 呼び出しに必要なMCPスコープ */
	scope: McpScope;
	/** 内部で呼ぶMisskey APIに必要な権限 */
	apiPermissions: readonly (typeof permissions)[number][];
	/** 引数のJSON Schema */
	paramDef: Ps;
	/** 戻り値はJSONにしてクライアントへ返す。返してよいフィールドだけを列挙して組み立てること */
	handler: (params: SchemaType<Ps>, ctx: McpToolContext) => Promise<Record<string, unknown>>;
};

export type McpTool = Omit<McpToolDefinition<Schema>, 'paramDef' | 'handler'> & {
	inputSchema: StandardSchemaWithJSON;
	handler: (params: any, ctx: McpToolContext) => Promise<Record<string, unknown>>;
};

/** 読み取り専用のMCPツールを定義する。定義したツールは `tools.ts` に追加すること */
export function defineMcpTool<const Ps extends Schema>({ paramDef, ...tool }: McpToolDefinition<Ps>): McpTool {
	return {
		...tool,
		inputSchema: fromJsonSchema(paramDef as Parameters<typeof fromJsonSchema>[0]),
	};
}
