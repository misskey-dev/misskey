/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import { open } from 'node:fs/promises';
import { Inject, Injectable } from '@nestjs/common';
import { Hono } from 'hono';
import type { Config } from '@/config.js';
import { DI } from '@/di-symbols.js';
import { bindThis } from '@/decorators.js';
import { ApiDocPage } from './api-doc.js';
import { getOpenApiMetadata } from './metadata.js';

declare const _PREBUILT_OPENAPI_: boolean;

async function streamOpenApi(config: Config): Promise<ReadableStream<Uint8Array>> {
	// ファイルが開けない場合は、レスポンスを書き始める前に失敗させる
	// (@hono/node-serverは本文の最初のchunkを待たずにheaderを書き出すため、ストリームの外で開く)
	const definitions = await open(new URL('./openapi-definitions.json', import.meta.url));
	// 2つのJSONオブジェクトの境界の } と { をカンマに置き換え、定義全体をメモリに展開せずに送る
	const metadata = Buffer.from(JSON.stringify(getOpenApiMetadata(config)).slice(0, -1) + ',');
	// autoCloseにより、読み終えた時やdestroyした時にFileHandleも閉じられる
	const fileStream = definitions.createReadStream({ start: 1 });
	const chunks = fileStream[Symbol.asyncIterator]();
	let metadataSent = false;

	return new ReadableStream<Uint8Array>({
		async pull(controller) {
			if (!metadataSent) {
				metadataSent = true;
				controller.enqueue(metadata);
				return;
			}
			const { done, value } = await chunks.next();
			if (done) {
				controller.close();
			} else {
				controller.enqueue(value);
			}
		},
		// HEADや切断で読まれなかった場合も、FileHandleを閉じる
		cancel() {
			fileStream.destroy();
		},
	});
}

@Injectable()
export class OpenApiServerService {
	constructor(
		@Inject(DI.config)
		private config: Config,
	) {
	}

	@bindThis
	public createServer(): Hono {
		const hono = new Hono();

		hono.get('/api-doc', (ctx) => {
			ctx.header('Cache-Control', 'public, max-age=86400');
			return ctx.html(ApiDocPage());
		});

		hono.get('/api.json', async (ctx) => {
			ctx.header('Cache-Control', 'public, max-age=600');
			if (typeof _PREBUILT_OPENAPI_ !== 'undefined' && _PREBUILT_OPENAPI_) {
				return ctx.body(await streamOpenApi(this.config), 200, { 'Content-Type': 'application/json' });
			}

			// watch や tsc での実行時は最新の定義から生成する
			const { genOpenapiSpec } = await import('./gen-spec.js');
			return ctx.json(genOpenapiSpec(this.config));
		});

		return hono;
	}
}
