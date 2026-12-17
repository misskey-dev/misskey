/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import { serveStatic as serveStaticBase } from '@hono/node-server/serve-static';
import { defineMiddleware } from 'hono/handler';

/** 304では表現(本文)に関するヘッダーを送らない */
const HEADERS_OMITTED_FROM_304 = ['content-length', 'content-type', 'content-encoding', 'content-range', 'accept-ranges'];

/**
 * 条件付きリクエストに対応した@hono/node-serverのserveStatic
 *
 * @hono/node-serverのserveStaticはLast-Modifiedを付けるが`If-Modified-Since`を解釈しないため、
 * 変更されていなければ本文を送らずに304を返す。
 * ETagは付けないため、`If-None-Match`がある場合は常に本文を返す (RFC 9110 13.1.3)。
 */
export function serveStatic(options: Parameters<typeof serveStaticBase>[0]) {
	const serve = serveStaticBase(options);

	return defineMiddleware(async (ctx, next) => {
		const res = await serve(ctx, next);
		// ファイルが無く後続へ渡した場合など
		if (!(res instanceof Response) || res.status !== 200) return res;

		const ifModifiedSince = ctx.req.header('If-Modified-Since');
		const lastModified = res.headers.get('Last-Modified');
		if (ifModifiedSince == null || lastModified == null || ctx.req.header('If-None-Match') != null) return res;

		// どちらも秒単位のHTTP-dateなので、そのまま比較できる。解釈できない値はNaNになり比較はfalseになる
		if (!(Date.parse(lastModified) <= Date.parse(ifModifiedSince))) return res;

		// 開かれたファイルのstreamを閉じる
		await res.body?.cancel().catch(() => {});

		const headers = new Headers(res.headers);
		for (const name of HEADERS_OMITTED_FROM_304) headers.delete(name);
		return new Response(null, { status: 304, headers });
	});
}
