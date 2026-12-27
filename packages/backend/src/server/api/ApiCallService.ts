/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import { randomUUID } from 'node:crypto';
import * as fs from 'node:fs';
import * as stream from 'node:stream/promises';
import { Inject, Injectable } from '@nestjs/common';
import { DI } from '@/di-symbols.js';
import { getIpHash } from '@/misc/get-ip-hash.js';
import type { MiLocalUser, MiUser } from '@/models/User.js';
import type { MiAccessToken } from '@/models/AccessToken.js';
import type Logger from '@/logger.js';
import type { MiMeta, UserIpsRepository } from '@/models/_.js';
import { createTemp } from '@/misc/create-temp.js';
import { bindThis } from '@/decorators.js';
import { RoleService } from '@/core/RoleService.js';
import { TelemetryService } from '@/core/telemetry/TelemetryService.js';
import type { Config } from '@/config.js';
import { ApiError } from './error.js';
import { RateLimiterService } from './RateLimiterService.js';
import { ApiLoggerService } from './ApiLoggerService.js';
import { AuthenticateService, AuthenticationError } from './AuthenticateService.js';
import type { Readable } from 'node:stream';
import type { FastifyRequest, FastifyReply } from 'fastify';
import type { MultipartFile } from '@fastify/multipart';
import type { OnApplicationShutdown } from '@nestjs/common';
import type { IEndpointMeta, IEndpoint } from './endpoints.js';

/** IPの記録済みかどうかを覚えておくユーザー数の上限 */
const MAX_USER_IP_HISTORIES = 20_000;
/** 1ユーザーあたりに覚えておくIP数の上限 */
const MAX_IPS_PER_USER = 32;

const accessDenied = {
	message: 'Access denied.',
	code: 'ACCESS_DENIED',
	id: '56f35758-7dd5-468b-8439-5d6fb8ec9b8e',
};

// i エンドポイントの userIsDeleted と同じ id (フロントエンドがアカウント削除済みとして識別する)
const userIsDeleted = {
	message: 'User is deleted.',
	code: 'USER_IS_DELETED',
	id: 'e5b3b9f0-2b8f-4b9f-9c1f-8c5c1b2e1b1a',
	kind: 'permission',
} as const;

const MULTIPART_LIMIT_ERROR_CODES = new Set(['FST_PARTS_LIMIT', 'FST_FIELDS_LIMIT', 'FST_FILES_LIMIT']);

function getMultipartErrorStatusCode(err: unknown): 400 | 413 {
	const code = typeof err === 'object' && err != null && 'code' in err ? err.code : null;
	return typeof code === 'string' && MULTIPART_LIMIT_ERROR_CODES.has(code) ? 413 : 400;
}

/**
 * multipartのpartを一時ファイルへ書き出す。
 * クライアントの問題により書き出しできなかった場合はエラーを返し、サーバーの問題により書き出しできなかった場合は例外を投げる。
 *
 * ここで `stream.pipeline()` を使ってはいけない。EOFをpush済みだが 'end' はまだ発火していない状態のままdestroyされた
 * readableに対し、`stream.pipeline()` は発火しない 'end' を待ち続けるため
 */
async function writeMultipartFileToTemp(file: Readable, path: string): Promise<Error | null> {
	const dest = fs.createWriteStream(path);

	// 片方が失敗するともう片方は完了しなくなるため、先に失敗した側だけを原因として記録する
	let failed = false;
	const reading = stream.finished(file, { writable: false }).then(() => null, (err: Error) => {
		if (failed) return null; // 書き込み側の失敗に巻き込まれた
		failed = true;
		return err;
	});
	const writing = stream.finished(dest, { readable: false }).then(() => null, (err: Error) => {
		if (failed) return null; // 読み込み側の失敗に巻き込まれた
		failed = true;
		file.destroy(); // partを待ち続けても意味がないので破棄
		return err;
	});

	// end: falseにして、書き込み側を終わらせるのはpartの決着を見届けてから自分で行う。
	// pipe()任せの自動end()はpartが 'end' を発火しないままdestroyされると呼ばれず、
	// 書き込み側が永久に完了しない (空のpartの直後にlimitへ達した場合など)
	file.pipe(dest, { end: false });

	const readError = await reading;
	if (failed) {
		file.destroy();
		dest.destroy();
	} else {
		dest.end();
	}
	const writeError = await writing;

	if (readError != null) return readError;
	if (writeError != null) throw writeError;
	return null;
}

@Injectable()
export class ApiCallService implements OnApplicationShutdown {
	private logger: Logger;
	private userIpHistories: Map<MiUser['id'], Set<string>>;
	private userIpHistoriesClearIntervalId: NodeJS.Timeout;

	constructor(
		@Inject(DI.meta)
		private meta: MiMeta,

		@Inject(DI.config)
		private config: Config,

		@Inject(DI.userIpsRepository)
		private userIpsRepository: UserIpsRepository,

		private authenticateService: AuthenticateService,
		private rateLimiterService: RateLimiterService,
		private roleService: RoleService,
		private apiLoggerService: ApiLoggerService,
		private telemetryService: TelemetryService,
	) {
		this.logger = this.apiLoggerService.logger;
		this.userIpHistories = new Map<MiUser['id'], Set<string>>();

		this.userIpHistoriesClearIntervalId = setInterval(() => {
			this.userIpHistories.clear();
		}, 1000 * 60 * 60).unref();
	}

	#sendApiError(reply: FastifyReply, err: ApiError): void {
		let statusCode = err.httpStatusCode;
		if (err.httpStatusCode === 401) {
			reply.header('WWW-Authenticate', 'Bearer realm="Misskey"');
		} else if (err.code === 'RATE_LIMIT_EXCEEDED') {
			const info: unknown = err.info;
			const unixEpochInSeconds = Date.now();
			if (typeof(info) === 'object' && info && 'resetMs' in info && typeof(info.resetMs) === 'number') {
				const cooldownInSeconds = Math.ceil((info.resetMs - unixEpochInSeconds) / 1000);
				// もしかするとマイナスになる可能性がなくはないのでマイナスだったら0にしておく
				reply.header('Retry-After', Math.max(cooldownInSeconds, 0).toString(10));
			} else {
				this.logger.warn(`rate limit information has unexpected type ${typeof(err.info?.reset)}`);
			}
		} else if (err.kind === 'client') {
			reply.header('WWW-Authenticate', `Bearer realm="Misskey", error="invalid_request", error_description="${err.message}"`);
			statusCode = statusCode ?? 400;
		} else if (err.kind === 'permission') {
			// (ROLE_PERMISSION_DENIEDは関係ない)
			if (err.code === 'PERMISSION_DENIED') {
				reply.header('WWW-Authenticate', `Bearer realm="Misskey", error="insufficient_scope", error_description="${err.message}"`);
			}
			statusCode = statusCode ?? 403;
		} else if (!statusCode) {
			statusCode = 500;
		}
		this.send(reply, statusCode, err);
	}

	#sendAuthenticationError(reply: FastifyReply, err: unknown): void {
		if (err instanceof AuthenticationError) {
			const message = 'Authentication failed. Please ensure your token is correct.';
			reply.header('WWW-Authenticate', `Bearer realm="Misskey", error="invalid_token", error_description="${message}"`);
			this.send(reply, 401, new ApiError({
				message: 'Authentication failed. Please ensure your token is correct.',
				code: 'AUTHENTICATION_FAILED',
				id: 'b0a7f5f8-dc2f-4171-b91f-de88ad238e14',
			}));
		} else {
			this.send(reply, 500, new ApiError());
		}
	}

	#onExecError(ep: IEndpoint, data: any, err: Error, userId?: MiUser['id']): void {
		if (err instanceof ApiError || err instanceof AuthenticationError) {
			throw err;
		} else {
			const errId = randomUUID();
			this.logger.write({
				level: 'error',
				eventName: 'api.endpoint.failed',
				message: `Internal error occurred in ${ep.name}: ${err.message}`,
				attributes: {
					'api.endpoint': ep.name,
					'error.id': errId,
					'api.params': data,
				},
				error: err,
			});

			this.telemetryService.captureMessage(`Internal error occurred in ${ep.name}: ${err.message}`, {
				level: 'error',
				userId,
				extra: {
					ep: ep.name,
					e: {
						message: err.message,
						code: err.name,
						stack: err.stack,
						id: errId,
					},
				},
			});

			throw new ApiError(null, {
				e: {
					message: err.message,
					code: err.name,
					id: errId,
				},
			});
		}
	}

	@bindThis
	public handleRequest(
		endpoint: IEndpoint & { exec: any },
		request: FastifyRequest<{ Body: Record<string, unknown> | undefined, Querystring: Record<string, unknown> }>,
		reply: FastifyReply,
	): Promise<void> {
		const body = request.method === 'GET'
			? request.query
			: request.body;

		// https://datatracker.ietf.org/doc/html/rfc6750.html#section-2.1 (case sensitive)
		const token = request.headers.authorization?.startsWith('Bearer ')
			? request.headers.authorization.slice(7)
			: body?.['i'];
		if (token != null && typeof token !== 'string') {
			reply.code(400);
			return Promise.resolve();
		}

		return this.telemetryService.startSpan('API: ' + endpoint.name, () => this.authenticateService.authenticate(token).then(([user, app]) => {
			const call = this.checkAccess(endpoint, user, app, request).then(() => {
				return this.call(endpoint, user, app, body, null, request);
			}).then((res) => {
				if (request.method === 'GET' && endpoint.meta.cacheSec && !token && !user) {
					reply.header('Cache-Control', `public, max-age=${endpoint.meta.cacheSec}`);
				}
				this.send(reply, res);
			}).catch((err: ApiError) => {
				this.#sendApiError(reply, err);
			});

			if (user) {
				this.logIp(request, user);
			}

			return call;
		}).catch(err => {
			this.#sendAuthenticationError(reply, err);
		}));
	}

	@bindThis
	public async handleMultipartRequest(
		endpoint: IEndpoint & { exec: any },
		request: FastifyRequest<{ Body: Record<string, unknown>, Querystring: Record<string, unknown> }>,
		reply: FastifyReply,
	): Promise<void> {
		// fields はパーサーの先読みでファイルより後の値も含み得るため、受信順で認証情報を確定する。
		const parts = request.parts();
		let multipartData: MultipartFile;
		let formToken: unknown;
		try {
			while (true) {
				const part = await parts.next();
				if (part.done) {
					reply.code(400).send();
					return;
				}
				if (part.value.type === 'file') {
					multipartData = part.value;
					break;
				}
				if (part.value.fieldname === 'i') {
					if (part.value.fieldnameTruncated || part.value.valueTruncated) {
						reply.code(413).send();
						return;
					}
					formToken = part.value.value;
				}
			}
		} catch (err) {
			reply.code(getMultipartErrorStatusCode(err)).send();
			return;
		}

		const bearerToken = request.headers.authorization?.startsWith('Bearer ')
			? request.headers.authorization.slice(7)
			: undefined;
		const token = bearerToken ?? formToken;
		if (token != null && typeof token !== 'string') {
			multipartData.file.resume();
			reply.code(400).send();
			return;
		}

		const handleFile = async (user: MiLocalUser | null, app: MiAccessToken | null) => {
			const [path, cleanup] = await createTemp();

			try {
				const multipartError = await writeMultipartFileToTemp(multipartData.file, path);

				// multipartを読み切れなかった場合
				// クライアント起因なので400
				if (multipartError != null) {
					this.logger.debug(`Failed to read the multipart request body: ${multipartError.message}`);
					reply.code(400);
					reply.send();
					return;
				}

				// ファイルサイズが制限を超えていた場合
				// truncated はストリームを読み切ってからでないと機能しないため、書き出しより後にある必要がある
				if (multipartData.file.truncated) {
					reply.code(413);
					reply.send();
					return;
				}

				// ファイルの後に送られたフィールドも受信してから検査する
				try {
					for await (const part of parts) {
						if (part.type === 'file') {
							part.file.resume();
							reply.code(413).send();
							return;
						}
					}
				} catch (err) {
					reply.code(getMultipartErrorStatusCode(err)).send();
					return;
				}

				if (bearerToken == null && Array.isArray(multipartData.fields.i)) {
					reply.code(400).send();
					return;
				}

				// フィールド名・値がサイズ制限を超えて切り詰められていた場合
				const truncatedField = Object.values(multipartData.fields)
					.flatMap(v => v == null ? [] : Array.isArray(v) ? v : [v])
					.some(v => v.type === 'field' && (v.fieldnameTruncated || v.valueTruncated));
				if (truncatedField) {
					reply.code(413);
					reply.send();
					return;
				}

				const fields = {} as Record<string, unknown>;
				for (const [k, v] of Object.entries(multipartData.fields)) {
					fields[k] = typeof v === 'object' && 'value' in v ? v.value : undefined;
				}

				return await this.call(endpoint, user, app, fields, {
					name: multipartData.filename,
					path,
				}, request).then((res) => {
					this.send(reply, res);
				}).catch((err: ApiError) => {
					this.#sendApiError(reply, err);
				});
			} finally {
				cleanup();
			}
		};

		const onAccessError = (err: unknown) => {
			multipartData.file.resume();
			if (err instanceof ApiError) {
				this.#sendApiError(reply, err);
			} else {
				this.#sendAuthenticationError(reply, err);
			}
		};

		return await this.telemetryService.startSpan('API: ' + endpoint.name, () => this.authenticateService.authenticate(token).then(([user, app]) => {
			const call = this.checkAccess(endpoint, user, app, request).then(() => handleFile(user, app), onAccessError);

			if (user) {
				this.logIp(request, user);
			}

			return call;
		}, onAccessError));
	}

	@bindThis
	private send(reply: FastifyReply, x?: any, y?: ApiError) {
		if (x == null) {
			reply.code(204);
			reply.send();
		} else if (typeof x === 'number' && y) {
			reply.code(x);
			reply.send({
				error: {
					message: y!.message,
					code: y!.code,
					id: y!.id,
					kind: y!.kind,
					...(y!.info ? { info: y!.info } : {}),
				},
			});
		} else {
			// 文字列を返す場合は、JSON.stringify通さないとJSONと認識されない
			reply.send(typeof x === 'string' ? JSON.stringify(x) : x);
		}
	}

	@bindThis
	private logIp(request: FastifyRequest, user: MiLocalUser) {
		if (!this.meta.enableIpLogging) return;
		const ip = request.ip;
		let ips = this.userIpHistories.get(user.id);
		if (ips?.has(ip)) return;

		// 1時間ごとに全てクリアするが、その間もアクティブなユーザー数やIP数に比例して増え続けないよう上限を設ける。
		// (userId, ip) のユニーク制約とorIgnoreにより記録内容は重複しない
		if (ips == null) {
			if (this.userIpHistories.size >= MAX_USER_IP_HISTORIES) {
				const oldest = this.userIpHistories.keys().next();
				if (!oldest.done) this.userIpHistories.delete(oldest.value);
			}
			ips = new Set();
			this.userIpHistories.set(user.id, ips);
		} else if (ips.size >= MAX_IPS_PER_USER) {
			const oldest = ips.values().next();
			if (!oldest.done) ips.delete(oldest.value);
		}
		ips.add(ip);

		try {
			this.userIpsRepository.createQueryBuilder().insert().values({
				createdAt: new Date(),
				userId: user.id,
				ip: ip,
			}).orIgnore(true).execute();
		} catch {
		}
	}

	@bindThis
	private async checkAccess(
		ep: IEndpoint,
		user: MiLocalUser | null | undefined,
		token: MiAccessToken | null | undefined,
		request: FastifyRequest,
	): Promise<void> {
		const isSecure = user != null && token == null;

		if (user?.isDeleted) {
			throw new ApiError(userIsDeleted);
		}

		if (ep.meta.secure && !isSecure) {
			throw new ApiError(accessDenied);
		}

		if (ep.meta.limit) {
			let limitActor: string | null = null;
			if (user) {
				limitActor = user.id;
			} else if (this.config.enableIpRateLimit) {
				if (process.env.NODE_ENV === 'production' && (request.ip === '::1' || request.ip === '127.0.0.1')) {
					this.logger.warn('Recieved API request from localhost IP address for rate limiting in production environment. This is likely due to an improper trustProxy setting in the config file.');
				}

				limitActor = getIpHash(request.ip);
			}

			const limit = Object.assign({}, ep.meta.limit);

			if (limit.key == null) {
				(limit as any).key = ep.name;
			}

			// TODO: 毎リクエスト計算するのもあれだしキャッシュしたい
			const factor = user ? (await this.roleService.getUserPolicies(user.id)).rateLimitFactor : 1;

			if (limitActor != null && factor > 0) {
				// Rate limit
				const rateLimit = await this.rateLimiterService.limit(limit as IEndpointMeta['limit'] & { key: NonNullable<string> }, limitActor, factor);
				if (rateLimit != null) {
					throw new ApiError({
						message: 'Rate limit exceeded. Please try again later.',
						code: 'RATE_LIMIT_EXCEEDED',
						id: 'd5826d14-3982-4d2e-8011-b9e9f02499ef',
						httpStatusCode: 429,
					}, rateLimit.info);
				}
			}
		}

		if (ep.meta.requireCredential || ep.meta.requireModerator || ep.meta.requireAdmin) {
			if (user == null) {
				throw new ApiError({
					message: 'Credential required.',
					code: 'CREDENTIAL_REQUIRED',
					id: '1384574d-a912-4b81-8601-c7b1c4085df1',
					httpStatusCode: 401,
				});
			} else if (user!.isSuspended) {
				throw new ApiError({
					message: 'Your account has been suspended.',
					code: 'YOUR_ACCOUNT_SUSPENDED',
					kind: 'permission',
					id: 'a8c724b3-6e9c-4b46-b1a8-bc3ed6258370',
				});
			}
		}

		if (ep.meta.prohibitMoved) {
			if (user?.movedToUri) {
				throw new ApiError({
					message: 'You have moved your account.',
					code: 'YOUR_ACCOUNT_MOVED',
					kind: 'permission',
					id: '56f20ec9-fd06-4fa5-841b-edd6d7d4fa31',
				});
			}
		}

		if ((ep.meta.requireModerator || ep.meta.requireAdmin) && (this.meta.rootUserId !== user!.id)) {
			const myRoles = await this.roleService.getUserRoles(user!.id);
			if (ep.meta.requireModerator && !myRoles.some(r => r.isModerator || r.isAdministrator)) {
				throw new ApiError({
					message: 'You are not assigned to a moderator role.',
					code: 'ROLE_PERMISSION_DENIED',
					kind: 'permission',
					id: 'd33d5333-db36-423d-a8f9-1a2b9549da41',
				});
			}
			if (ep.meta.requireAdmin && !myRoles.some(r => r.isAdministrator)) {
				throw new ApiError({
					message: 'You are not assigned to an administrator role.',
					code: 'ROLE_PERMISSION_DENIED',
					kind: 'permission',
					id: 'c3d38592-54c0-429d-be96-5636b0431a61',
				});
			}
		}

		// 未ログイン時は既定ポリシーで判定
		if (ep.meta.requiredRolePolicy != null && (user == null || this.meta.rootUserId !== user.id)) {
			const myRoles = user != null ? await this.roleService.getUserRoles(user.id) : [];
			const policies = await this.roleService.getUserPolicies(user?.id ?? null);
			if (!policies[ep.meta.requiredRolePolicy] && !myRoles.some(r => r.isAdministrator)) {
				throw new ApiError({
					message: 'You are not assigned to a required role.',
					code: 'ROLE_PERMISSION_DENIED',
					kind: 'permission',
					id: '7f86f06f-7e15-4057-8561-f4b6d4ac755a',
				});
			}
		}

		if (token && ((ep.meta.kind && !token.permission.some(p => p === ep.meta.kind))
			|| (!ep.meta.kind && (ep.meta.requireCredential || ep.meta.requireModerator || ep.meta.requireAdmin)))) {
			throw new ApiError({
				message: 'Your app does not have the necessary permissions to use this endpoint.',
				code: 'PERMISSION_DENIED',
				kind: 'permission',
				id: '1370e5b7-d4eb-4566-bb1d-7748ee6a1838',
			});
		}
	}

	@bindThis
	private async call(
		ep: IEndpoint & { exec: any },
		user: MiLocalUser | null | undefined,
		token: MiAccessToken | null | undefined,
		data: any,
		file: {
			name: string;
			path: string;
		} | null,
		request: FastifyRequest<{ Body: Record<string, unknown> | undefined, Querystring: Record<string, unknown> }>,
	) {
		// Cast non JSON input
		if ((ep.meta.requireFile || request.method === 'GET') && ep.params.properties) {
			for (const k of Object.keys(ep.params.properties)) {
				const param = ep.params.properties![k];
				if (['boolean', 'number', 'integer'].includes(param.type ?? '') && typeof data[k] === 'string') {
					try {
						data[k] = JSON.parse(data[k]);
					} catch (_) {
						throw new ApiError({
							message: 'Invalid param.',
							code: 'INVALID_PARAM',
							id: '0b5f1631-7c1a-41a6-b399-cce335f34d85',
						}, {
							param: k,
							reason: `cannot cast to ${param.type}`,
						});
					}
				}
			}
		}

		// The API span starts in handleRequest/handleMultipartRequest so it also covers
		// authentication, rate limiting, and parameter validation.
		return await ep.exec(data, user, token, file, request.ip, request.headers)
			.catch((err: Error) => this.#onExecError(ep, data, err, user?.id));
	}

	@bindThis
	public dispose(): void {
		clearInterval(this.userIpHistoriesClearIntervalId);
	}

	@bindThis
	public onApplicationShutdown(signal?: string | undefined): void {
		this.dispose();
	}
}
