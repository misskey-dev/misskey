/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import { STATUS_CODES } from 'node:http';
import { Inject, Injectable } from '@nestjs/common';
import { ModuleRef } from '@nestjs/core';
import { Hono } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import { cors } from 'hono/cors';
import { basePath, baseRoutePath } from 'hono/route';
import { HttpStatusError } from '@/misc/http-status-error.js';
import type { Config } from '@/config.js';
import type { InstancesRepository, AccessTokensRepository } from '@/models/_.js';
import { DI } from '@/di-symbols.js';
import { UserEntityService } from '@/core/entities/UserEntityService.js';
import { bindThis } from '@/decorators.js';
import { endpointRegistry, type EndpointHandler, type RegisteredEndpoint } from './endpoint-registry.js';
import { ApiCallService } from './ApiCallService.js';
import { SignupApiService } from './SignupApiService.js';
import { SigninApiService } from './SigninApiService.js';
import { SigninWithPasskeyApiService } from './SigninWithPasskeyApiService.js';
import { parseMultipartBody } from './parse-multipart-body.js';
import type { ContentfulStatusCode } from 'hono/utils/http-status';
import type { ApiContext, ApiEnv } from './ApiServerTypes.js';
import type { IEndpoint } from './endpoints.js';

const MULTIPART_MAX_FIELDS = 16;
const MULTIPART_MAX_FIELD_SIZE = 16 * 1024;
/** multipartの境界やヘッダーなど、ファイル本体とフィールド以外に許容するサイズ */
const MULTIPART_OVERHEAD_SIZE = 64 * 1024;

function createLazyEndpoint(moduleRef: ModuleRef, { name, meta, params, handler }: RegisteredEndpoint) {
	let initializing: Promise<EndpointHandler> | undefined;
	const endpoint: IEndpoint & EndpointHandler = {
		name,
		meta,
		params,
		async exec(...args) {
			// 認証・権限チェック後の初回実行でのみ生成し、同時リクエストでは初期化を共有する
			initializing ??= moduleRef.create(handler).catch(err => {
				initializing = undefined;
				throw err;
			});
			const instance = await initializing;
			// 以降は初期化用の Promise を保持せず、直接実行する
			endpoint.exec = instance.exec;
			return instance.exec(...args);
		},
	};
	return endpoint;
}

@Injectable()
export class ApiServerService {
	constructor(
		private moduleRef: ModuleRef,

		@Inject(DI.config)
		private config: Config,

		@Inject(DI.instancesRepository)
		private instancesRepository: InstancesRepository,

		@Inject(DI.accessTokensRepository)
		private accessTokensRepository: AccessTokensRepository,

		private userEntityService: UserEntityService,
		private apiCallService: ApiCallService,
		private signupApiService: SignupApiService,
		private signinApiService: SigninApiService,
		private signinWithPasskeyApiService: SigninWithPasskeyApiService,
	) {
		//this.createServer = this.createServer.bind(this);
	}

	@bindThis
	private async parseJsonBody(ctx: ApiContext): Promise<Record<string, unknown> | Response> {
		try {
			const parsed = await ctx.req.json();
			if (parsed == null || Array.isArray(parsed) || typeof parsed !== 'object') {
				return ctx.body(null, 400);
			}

			return parsed as Record<string, unknown>;
		} catch {
			return ctx.body(null, 400);
		}
	}

	@bindThis
	private finalize(ctx: ApiContext, result: unknown): Response {
		if (result instanceof Response) {
			return result;
		}

		// statusを明示すると、handlerがctx.status()で設定した値を上書きしてしまうため渡さない。
		// (Honoは引数が無い場合にctx.status()の値を使う)
		if (result == null) {
			return ctx.body(null);
		}

		if (typeof result === 'string') {
			if (ctx.res.headers.get('Content-Type') == null) {
				ctx.header('Content-Type', 'application/json');
			}
			return ctx.body(result);
		}

		return ctx.json(result);
	}

	@bindThis
	private async invoke(ctx: ApiContext, handler: () => Promise<unknown>): Promise<Response> {
		try {
			return this.finalize(ctx, await handler());
		} catch (err) {
			if (err instanceof HttpStatusError) {
				return ctx.json({
					statusCode: err.statusCode,
					error: STATUS_CODES[err.statusCode] ?? 'Error',
					message: err.message,
				}, err.statusCode as ContentfulStatusCode);
			}

			throw err;
		}
	}

	@bindThis
	public createServer(): Hono<ApiEnv> {
		const hono = new Hono<ApiEnv>();

		const jsonBodyLimit = bodyLimit({
			maxSize: 1024 * 1024,
			onError: (ctx) => ctx.body(null, 413),
		});

		// 本文全体の上限。ファイル単体の上限はparseMultipartBodyで判定する
		const multipartBodyLimit = bodyLimit({
			maxSize: this.config.maxFileSize + MULTIPART_MAX_FIELDS * MULTIPART_MAX_FIELD_SIZE * 2 + MULTIPART_OVERHEAD_SIZE,
			onError: (ctx) => ctx.body(null, 413),
		});

		hono.use('*', cors({
			origin: '*',
		}));

		hono.use('*', async (ctx, next) => {
			ctx.header('Cache-Control', 'private, max-age=0, must-revalidate');
			await next();
		});

		hono.use('*', async (ctx, next) => {
			if (ctx.req.method === 'GET' || ctx.req.method === 'HEAD') {
				return await next();
			}

			const contentType = ctx.req.header('Content-Type') || '';

			if (contentType.includes('multipart/form-data')) {
				return await multipartBodyLimit(ctx, next);
			} else {
				return await jsonBodyLimit(ctx, next);
			}
		});

		hono.post('/signup', jsonBodyLimit, async (ctx) => {
			const body = await this.parseJsonBody(ctx);
			if (body instanceof Response) return body;
			return await this.invoke(ctx, async () => await this.signupApiService.signup(ctx, body));
		});

		hono.post('/signin-flow', jsonBodyLimit, async (ctx) => {
			const body = await this.parseJsonBody(ctx);
			if (body instanceof Response) return body;
			return await this.invoke(ctx, async () => await this.signinApiService.signin(ctx, body));
		});

		hono.post('/signin-with-passkey', jsonBodyLimit, async (ctx) => {
			const body = await this.parseJsonBody(ctx);
			if (body instanceof Response) return body;
			return await this.invoke(ctx, async () => await this.signinWithPasskeyApiService.signin(ctx, body));
		});

		hono.post('/signup-pending', jsonBodyLimit, async (ctx) => {
			const body = await this.parseJsonBody(ctx);
			if (body instanceof Response) return body;
			return await this.invoke(ctx, async () => await this.signupApiService.signupPending(ctx, body));
		});

		hono.get('/v1/instance/peers', async (ctx) => {
			const instances = await this.instancesRepository.find({
				select: { host: true },
				where: {
					suspensionState: 'none',
				},
			});

			return ctx.json(instances.map(instance => instance.host));
		});

		hono.post('/miauth/:session/check', async (ctx) => {
			const token = await this.accessTokensRepository.findOneBy({
				session: ctx.req.param('session'),
			});

			if (token && token.session != null && !token.fetched) {
				this.accessTokensRepository.update(token.id, {
					fetched: true,
				});

				return ctx.json({
					ok: true,
					token: token.token,
					user: await this.userEntityService.pack(token.userId, null, { schema: 'UserDetailedNotMe' }),
				});
			} else {
				return ctx.json({
					ok: false,
				});
			}
		});

		hono.on(['GET', 'POST'], '/clear-browser-cache', (ctx) => {
			ctx.header('Clear-Site-Data', '"cache", "prefetchCache", "prerenderCache", "executionContexts"');
			return ctx.body(null, 204);
		});

		// エンドポイントごとにGET・POSTのルートを保持しないよう、名前で振り分ける。
		// 固定のルートより先に登録すると横取りしてしまうため、404の直前に置く。
		const endpointsByName = new Map(endpointRegistry.map(endpoint => [
			endpoint.name, createLazyEndpoint(this.moduleRef, endpoint),
		]));

		hono.on(['GET', 'POST'], '/*', async (ctx, next) => {
			// ctx.req.pathは%2Fをデコードしないため、従来の固定ルートと同じくパス区切りとして扱われない
			const prefix = basePath(ctx).replace(/\/$/, '');
			const ep = endpointsByName.get(ctx.req.path.slice(prefix.length + 1));
			if (ep == null) return await next();

			ctx.set('accessLogRoute', `${baseRoutePath(ctx).replace(/\/$/, '')}/${ep.name}`);

			// HonoはHEADをGETのルートで処理するが、ctx.req.methodはHEADのままなのでGETと同じに扱う
			const isGet = ctx.req.method === 'GET' || ctx.req.method === 'HEAD';

			// GETが許可されていないエンドポイントへのGETは405を返す
			if (isGet && !ep.meta.allowGet) {
				return ctx.body(null, 405);
			}

			if (ep.meta.requireFile) {
				const multipartData = await parseMultipartBody(ctx, {
					fileSize: this.config.maxFileSize,
					fields: MULTIPART_MAX_FIELDS,
					fieldSize: MULTIPART_MAX_FIELD_SIZE,
				});
				if (multipartData instanceof Response) return multipartData;
				if (multipartData == null) return ctx.body(null, 400);

				return await this.apiCallService.handleMultipartRequest(ep, ctx, multipartData);
			} else {
				const parsedBody = isGet ? undefined : await this.parseJsonBody(ctx);
				if (parsedBody instanceof Response) return parsedBody;

				return await this.apiCallService.handleRequest(ep, ctx, parsedBody);
			}
		});

		// Make sure any unknown path under /api returns HTTP 404 Not Found,
		// because otherwise ClientServerService will return the base client HTML
		// page with HTTP 200.
		hono.all('/*', (ctx) => {
			return ctx.json({
				error: {
					message: 'Unknown API endpoint.',
					code: 'UNKNOWN_API_ENDPOINT',
					id: '2ca3b769-540a-4f08-9dd5-b5a825b6d0f1',
					kind: 'client',
				},
			}, 404);
		});

		return hono;
	}
}
