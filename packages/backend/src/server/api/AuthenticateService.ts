/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import { Inject, Injectable, OnApplicationShutdown } from '@nestjs/common';
import { DI } from '@/di-symbols.js';
import type { AccessTokensRepository, AppsRepository, UsersRepository } from '@/models/_.js';
import type { MiLocalUser } from '@/models/User.js';
import type { MiAccessToken } from '@/models/AccessToken.js';
import { MemoryKVCache } from '@/misc/cache.js';
import type { MiApp } from '@/models/App.js';
import { CacheService } from '@/core/CacheService.js';
import { isNativeUserToken } from '@/misc/token.js';
import { bindThis } from '@/decorators.js';
// #region shrimpia
import { includesMcpScope, isMcpScopesOnly } from '@/misc/mcp-scopes.js';
// #endregion

export class AuthenticationError extends Error {
	constructor(message: string) {
		super(message);
		this.name = 'AuthenticationError';
	}
}

@Injectable()
export class AuthenticateService implements OnApplicationShutdown {
	private appCache: MemoryKVCache<MiApp>;

	constructor(
		@Inject(DI.usersRepository)
		private usersRepository: UsersRepository,

		@Inject(DI.accessTokensRepository)
		private accessTokensRepository: AccessTokensRepository,

		@Inject(DI.appsRepository)
		private appsRepository: AppsRepository,

		private cacheService: CacheService,
	) {
		this.appCache = new MemoryKVCache<MiApp>(1000 * 60 * 60 * 24 * 7); // 1w
	}

	@bindThis
	public async authenticate(token: string | null | undefined): Promise<[MiLocalUser | null, MiAccessToken | null]> {
		if (token == null) {
			return [null, null];
		}

		if (isNativeUserToken(token)) {
			const user = await this.cacheService.localUserByNativeTokenCache.fetch(token,
				() => this.usersRepository.findOneBy({ token }) as Promise<MiLocalUser | null>);

			if (user == null) {
				throw new AuthenticationError('user not found');
			}

			return [user, null];
		} else {
			const accessToken = await this.accessTokensRepository.findOne({
				where: [{
					hash: token.toLowerCase(), // app
				}, {
					token: token, // miauth
				}],
			});

			if (accessToken == null) {
				throw new AuthenticationError('invalid signature');
			}

			// #region shrimpia MCP用トークンは /mcp 専用。認証任意のAPIも通さないよう、権限チェックではなく認証の段階で拒否する
			if (await this.isMcpRelatedToken(accessToken)) {
				throw new AuthenticationError('MCP tokens can only be used for the MCP endpoint');
			}
			// #endregion

			this.accessTokensRepository.update(accessToken.id, {
				lastUsedAt: new Date(),
			});

			const user = await this.cacheService.localUserByIdCache.fetch(accessToken.userId,
				() => this.usersRepository.findOneBy({
					id: accessToken.userId,
				}) as Promise<MiLocalUser>);

			if (accessToken.appId) {
				const app = await this.appCache.fetch(accessToken.appId,
					() => this.appsRepository.findOneByOrFail({ id: accessToken.appId! }));

				return [user, {
					id: accessToken.id,
					permission: app.permission,
				} as MiAccessToken];
			} else {
				return [user, accessToken];
			}
		}
	}

	// #region shrimpia
	/**
	 * `/mcp` 用の認証。MCPスコープだけを持つアクセストークンのみ受け付け、それ以外は {@link AuthenticationError} を投げる。
	 * 凍結状態や `canUseMcp` ポリシーは確認しないので、呼び出し側で確認すること。
	 */
	@bindThis
	public async authenticateMcp(token: string | null | undefined): Promise<[MiLocalUser, MiAccessToken]> {
		if (token == null || isNativeUserToken(token)) {
			throw new AuthenticationError('MCP token required');
		}

		const accessToken = await this.accessTokensRepository.findOneBy({ token });

		// MCP用トークンはappに紐づけて発行しないため、appに紐づくトークンは受け付けない
		if (accessToken == null || accessToken.appId != null || !isMcpScopesOnly(accessToken.permission)) {
			throw new AuthenticationError('invalid MCP token');
		}

		const user = await this.cacheService.localUserByIdCache.fetch(accessToken.userId,
			() => this.usersRepository.findOneBy({
				id: accessToken.userId,
			}) as Promise<MiLocalUser>);

		this.accessTokensRepository.update(accessToken.id, {
			lastUsedAt: new Date(),
		});

		return [user, accessToken];
	}

	/** トークン自身か、紐づくappの権限にMCPスコープが含まれるかどうか */
	@bindThis
	private async isMcpRelatedToken(accessToken: MiAccessToken): Promise<boolean> {
		if (includesMcpScope(accessToken.permission)) return true;
		if (accessToken.appId == null) return false;

		const app = await this.appCache.fetch(accessToken.appId,
			() => this.appsRepository.findOneByOrFail({ id: accessToken.appId! }));
		return includesMcpScope(app.permission);
	}
	// #endregion

	@bindThis
	public dispose(): void {
		this.appCache.dispose();
	}

	@bindThis
	public onApplicationShutdown(signal?: string | undefined): void {
		this.dispose();
	}
}
