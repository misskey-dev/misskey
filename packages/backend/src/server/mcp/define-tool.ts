/*
 * SPDX-FileCopyrightText: Ebise Lutica and GitHub Contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import _Ajv from 'ajv';
import { fromJsonSchema } from '@modelcontextprotocol/server';
import { AjvJsonSchemaValidator } from '@modelcontextprotocol/server/validators/ajv';
import type { StandardSchemaWithJSON } from '@modelcontextprotocol/server';
import type { Endpoints, permissions } from 'misskey-js';
import type { McpScope } from '@/misc/mcp-scopes.js';
import type { Schema, SchemaType } from '@/misc/json-schema.js';

const Ajv = _Ajv.default;

// SDK既定のバリデーターは、defaultを補完せず、違反をすべて列挙するため大量の引数で応答が膨れ上がる。APIと同じ設定にする
const ajv = new Ajv({
	useDefaults: true,
});

ajv.addFormat('misskey:id', /^[a-zA-Z0-9]+$/);

const validator = new AjvJsonSchemaValidator(ajv);

/** ツールの処理に渡す、Misskey APIの呼び出し口 */
export type McpToolContext = {
	/**
	 * 認証済みユーザーとしてMisskey APIを呼ぶ。`apiPermissions` にない権限が必要なAPIは拒否される。
	 * `notes/show` のように権限の要らないAPIは制限されず、他人のコンテンツも取得できてしまうことに注意。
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
	apiPermissions: readonly Extract<(typeof permissions)[number], `read:${string}`>[];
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
		inputSchema: fromJsonSchema(paramDef as Parameters<typeof fromJsonSchema>[0], validator),
	};
}
