/*
 * SPDX-FileCopyrightText: Ebise Lutica and GitHub Contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import { Inject, Injectable } from '@nestjs/common';
import { ModuleRef } from '@nestjs/core';
import { createMcpHandler, McpServer } from '@modelcontextprotocol/server';
import type { CallToolResult } from '@modelcontextprotocol/server';
import type { Endpoints } from 'misskey-js';
import type { Config } from '@/config.js';
import { DI } from '@/di-symbols.js';
import type { MiMeta } from '@/models/_.js';
import type { MiAccessToken } from '@/models/AccessToken.js';
import type { MiLocalUser } from '@/models/User.js';
import type Logger from '@/logger.js';
import { LoggerService } from '@/core/LoggerService.js';
import { RoleService } from '@/core/RoleService.js';
import { bindThis } from '@/decorators.js';
import { ApiCallService } from '@/server/api/ApiCallService.js';
import { AuthenticateService, AuthenticationError } from '@/server/api/AuthenticateService.js';
import endpoints from '@/server/api/endpoints.js';
import { ApiError } from '@/server/api/error.js';
import { mcpTools } from './tools.js';
import type { McpTool, McpToolContext } from './define-tool.js';
import type { FastifyInstance, FastifyPluginOptions, FastifyReply, FastifyRequest } from 'fastify';

type McpCaller = {
	user: MiLocalUser;
	token: MiAccessToken;
};

type ApiCallRequest = Parameters<ApiCallService['call']>[5];

const JSON_RPC_PARSE_ERROR = -32700;
const JSON_RPC_INVALID_REQUEST = -32600;
const JSON_RPC_INTERNAL_ERROR = -32603;
/** JSON-RPCとして処理する前にHTTPの段階で拒否したことを表す、実装定義のエラーコード */
const JSON_RPC_REJECTED = -32000;

/** 読み取り系のツールしかなく、大きなリクエストは必要ないため、APIより小さくする */
const BODY_LIMIT = 64 * 1024;

/** ユーザーが自分のコンテンツをAIエージェントに渡すための、セッションを持たないMCPサーバー (Streamable HTTP) */
@Injectable()
export class McpServerService {
	private logger: Logger;
	private callers = new WeakMap<FastifyRequest, McpCaller>();

	constructor(
		@Inject(DI.config)
		private config: Config,

		@Inject(DI.meta)
		private meta: MiMeta,

		private moduleRef: ModuleRef,
		private authenticateService: AuthenticateService,
		private apiCallService: ApiCallService,
		private roleService: RoleService,
		private loggerService: LoggerService,
	) {
		this.logger = this.loggerService.getLogger('mcp');
	}

	@bindThis
	public createServer(fastify: FastifyInstance, options: FastifyPluginOptions, done: (err?: Error) => void) {
		fastify.addHook('onRequest', async (request, reply) => {
			reply.header('Cache-Control', 'no-store');

			// DNSリバインディング対策。ブラウザ以外のクライアントはOriginを送らない
			if (request.headers.origin != null && request.headers.origin !== this.config.url) {
				return this.sendError(reply, 403, JSON_RPC_REJECTED, 'Origin not allowed.');
			}

			// 未認証のリクエストボディを読み込まないよう、パースより前に認証する
			await this.authorize(request, reply);
			if (reply.sent) return reply;

			if (request.method !== 'POST') {
				reply.header('Allow', 'POST');
				return this.sendError(reply, 405, JSON_RPC_REJECTED, 'Method not allowed.');
			}
		});

		// ボディのパース失敗なども、JSON-RPCのエラーとして返す
		fastify.setErrorHandler<Error & { statusCode?: number }>((err, request, reply) => {
			const statusCode = err.statusCode ?? 500;
			if (statusCode >= 500) {
				// DBのエラーはトークンを含むクエリのパラメーターを持つため、必ず構造化ログで渡して除去する
				this.logger.error({ message: 'Failed to handle an MCP request', error: err });
				return this.sendError(reply, 500, JSON_RPC_INTERNAL_ERROR, 'Internal server error.');
			}
			return this.sendError(reply, statusCode, statusCode === 400 ? JSON_RPC_PARSE_ERROR : JSON_RPC_REJECTED, err.message);
		});

		fastify.post('/', { bodyLimit: BODY_LIMIT }, async (request, reply) => {
			// 1リクエストで大量のAPIを呼べてしまうため、仕様からも削除されたバッチは受け付けない
			if (Array.isArray(request.body)) {
				return this.sendError(reply, 400, JSON_RPC_INVALID_REQUEST, 'JSON-RPC batching is not supported.');
			}
			return await this.handle(request, reply);
		});

		// POST以外はonRequestで405を返すが、ルートを登録しないとonRequestが呼ばれず、GETではClientServerServiceがHTMLを返してしまう
		fastify.route({
			method: ['GET', 'DELETE', 'OPTIONS', 'PATCH', 'PUT'],
			url: '/',
			handler: () => {
				throw new Error('unreachable');
			},
		});

		done();
	}

	/** トークン・凍結状態・ポリシーを確認する。利用できない場合はエラーを応答する */
	@bindThis
	private async authorize(request: FastifyRequest, reply: FastifyReply): Promise<FastifyReply | undefined> {
		const token = request.headers.authorization?.startsWith('Bearer ')
			? request.headers.authorization.slice(7)
			: null;

		let caller: McpCaller;
		try {
			const [user, accessToken] = await this.authenticateService.authenticateMcp(token);
			caller = { user, token: accessToken };
		} catch (err) {
			if (!(err instanceof AuthenticationError)) throw err;
			return this.sendUnauthorized(reply, token != null);
		}

		if (caller.user.isSuspended) {
			return this.sendError(reply, 403, JSON_RPC_REJECTED, 'Your account has been suspended.');
		}

		// rootや管理者も例外にしない
		const policies = await this.roleService.getUserPolicies(caller.user.id);
		if (!policies.canUseMcp) {
			return this.sendError(reply, 403, JSON_RPC_REJECTED, 'You are not allowed to use MCP on this server.');
		}

		this.apiCallService.logIp(request, caller.user);
		this.callers.set(request, caller);
	}

	@bindThis
	private async handle(request: FastifyRequest, reply: FastifyReply): Promise<FastifyReply> {
		const caller = this.callers.get(request);
		if (caller == null) throw new Error('unauthorized request reached the MCP handler');

		const abortController = new AbortController();
		reply.raw.once('close', () => {
			if (!reply.raw.writableFinished) abortController.abort();
		});

		const headers = new Headers();
		for (const [name, value] of Object.entries(request.headers)) {
			// トークンはSDKに渡す必要がない
			if (value == null || name === 'authorization') continue;
			headers.set(name, Array.isArray(value) ? value.join(', ') : value);
		}

		const handler = createMcpHandler(() => this.createMcpServer(caller, request as ApiCallRequest), {
			// 通知を送らないので、接続を占有するだけの購読は受け付けない
			maxSubscriptions: 0,
			onerror: err => this.logger.debug(`MCP request error: ${err.message}`),
		});

		const response = await handler.fetch(new Request(new URL('/mcp', this.config.url), {
			method: 'POST',
			headers,
			signal: abortController.signal,
		}), { parsedBody: request.body });

		// Fastifyは応答のヘッダーを優先するため、onRequestで設定した値がSDKに上書きされないようにする
		response.headers.set('Cache-Control', 'no-store');
		return reply.send(response);
	}

	@bindThis
	private createMcpServer(caller: McpCaller, request: ApiCallRequest): McpServer {
		const server = new McpServer({
			name: 'misskey',
			title: this.meta.name ?? 'Misskey',
			version: this.config.version,
		}, {
			capabilities: { tools: { listChanged: false } },
		});

		for (const tool of mcpTools) {
			server.registerTool(tool.name, {
				title: tool.title,
				description: tool.description,
				inputSchema: tool.inputSchema,
				annotations: { readOnlyHint: true, openWorldHint: false },
				// 不足時は 403 insufficient_scope を返し、クライアントに追加の許可を促す
				scopeChallenge: () => caller.token.permission.includes(tool.scope)
					? undefined
					: { scopes: [tool.scope, ...caller.token.permission] },
			}, params => this.callTool(tool, params, caller, request));
		}

		return server;
	}

	@bindThis
	private async callTool(tool: McpTool, params: unknown, caller: McpCaller, request: ApiCallRequest): Promise<CallToolResult> {
		// 通常はscopeChallengeで拒否されるので、ここには到達しない
		if (!caller.token.permission.includes(tool.scope)) throw new Error(`missing scope: ${tool.scope}`);

		try {
			const result = await tool.handler(params, this.createToolContext(tool, caller, request));
			return { content: [{ type: 'text', text: JSON.stringify(result) }] };
		} catch (err) {
			// infoには内部エラーの詳細が含まれうるので返さない
			if (err instanceof ApiError) {
				return { content: [{ type: 'text', text: `${err.code}: ${err.message}` }], isError: true };
			}
			this.logger.error({ message: `Internal error occurred in MCP tool ${tool.name}`, error: err });
			return { content: [{ type: 'text', text: 'INTERNAL_ERROR: Internal error occurred.' }], isError: true };
		}
	}

	@bindThis
	private createToolContext(tool: McpTool, caller: McpCaller, request: ApiCallRequest): McpToolContext {
		// トークンなしで呼ぶと本人のログイン扱いになり秘密情報まで開くため、必要な権限だけを持つトークンを必ず渡す
		const apiToken = {
			id: caller.token.id,
			permission: [...tool.apiPermissions],
		} as MiAccessToken;

		return {
			callApi: async <E extends keyof Endpoints>(name: E, params: Endpoints[E]['req']) => {
				const endpoint = endpoints.find(ep => ep.name === name);
				if (endpoint == null) throw new Error(`unknown endpoint: ${name}`);

				return await this.apiCallService.call({
					name: endpoint.name,
					meta: endpoint.meta,
					params: endpoint.params,
					exec: this.moduleRef.get('ep:' + endpoint.name, { strict: false }).exec,
				}, caller.user, apiToken, { ...params }, null, request) as Endpoints[E]['res'];
			},
		};
	}

	/** @param invalidToken トークンが送られてきたが無効だった場合は `true` */
	@bindThis
	private sendUnauthorized(reply: FastifyReply, invalidToken: boolean): FastifyReply {
		reply.header('WWW-Authenticate', invalidToken
			? 'Bearer realm="Misskey", error="invalid_token", error_description="A valid MCP token is required."'
			: 'Bearer realm="Misskey"');
		return this.sendError(reply, 401, JSON_RPC_REJECTED, 'Authentication failed. A valid MCP token is required.');
	}

	@bindThis
	private sendError(reply: FastifyReply, statusCode: number, code: number, message: string): FastifyReply {
		return reply.code(statusCode).send({ jsonrpc: '2.0', error: { code, message }, id: null });
	}
}
