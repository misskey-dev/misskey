/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import { open } from 'node:fs/promises';
import { Readable } from 'node:stream';
import { Inject, Injectable } from '@nestjs/common';
import type { Config } from '@/config.js';
import { DI } from '@/di-symbols.js';
import { bindThis } from '@/decorators.js';
import { ApiDocPage } from './api-doc.js';
import { getOpenApiMetadata } from './metadata.js';
import type { FastifyInstance, FastifyPluginOptions } from 'fastify';

declare const _PREBUILT_OPENAPI_: boolean;

async function* streamOpenApi(config: Config) {
	// ファイルが開けない場合は、レスポンスを書き始める前に失敗させる
	await using definitions = await open(new URL('./openapi-definitions.json', import.meta.url));
	// 2つのJSONオブジェクトの境界の } と { をカンマに置き換え、定義全体をメモリに展開せずに送る
	yield JSON.stringify(getOpenApiMetadata(config)).slice(0, -1) + ',';
	yield* definitions.createReadStream({ start: 1, autoClose: false });
}

@Injectable()
export class OpenApiServerService {
	constructor(
		@Inject(DI.config)
		private config: Config,
	) {
	}

	@bindThis
	public createServer(fastify: FastifyInstance, _options: FastifyPluginOptions, done: (err?: Error) => void) {
		fastify.get('/api-doc', async (_request, reply) => {
			reply.header('Cache-Control', 'public, max-age=86400');
			reply.type('text/html; charset=utf-8');
			reply.send(await ApiDocPage());
		});
		fastify.get('/api.json', async (_request, reply) => {
			reply.header('Cache-Control', 'public, max-age=600');
			if (typeof _PREBUILT_OPENAPI_ !== 'undefined' && _PREBUILT_OPENAPI_) {
				reply.type('application/json; charset=utf-8');
				return Readable.from(streamOpenApi(this.config), { objectMode: false });
			}

			// watch や tsc での実行時は最新の定義から生成する
			const { genOpenapiSpec } = await import('./gen-spec.js');
			return genOpenapiSpec(this.config);
		});
		done();
	}
}
