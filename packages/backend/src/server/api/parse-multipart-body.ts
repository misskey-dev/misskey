/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import { Readable } from 'node:stream';
import type { ApiContext, ApiMultipartData } from './ApiServerTypes.js';

export type MultipartLimits = {
	/** ファイル1つあたりの最大バイト数 */
	fileSize: number;
	/** ファイル以外のフィールドの最大数 */
	fields: number;
	/** フィールド名・値それぞれの最大バイト数 */
	fieldSize: number;
};

/**
 * ファイルを1つだけ含むmultipartの本文を解釈する
 *
 * - 本文が不正な場合は400
 * - ファイルが複数ある場合や、フィールドの数・サイズが制限を超えていた場合は413
 *
 * をそれぞれResponseとして返す。ファイルが含まれていない場合はnullを返す。
 * ファイルサイズの超過はファイルを書き出した後に判定できるよう、truncatedとして返す。
 */
export async function parseMultipartBody(ctx: ApiContext, limits: MultipartLimits): Promise<ApiMultipartData | Response | null> {
	let body: Record<string, string | File | (string | File)[]>;
	try {
		body = await ctx.req.parseBody({ all: true });
	} catch {
		return ctx.body(null, 400);
	}

	let file: File | null = null;
	let fieldCount = 0;
	const fields: Record<string, unknown> = {};

	for (const [key, rawValue] of Object.entries(body)) {
		const values = Array.isArray(rawValue) ? rawValue : [rawValue];
		const files = values.filter((value): value is File => value instanceof File);
		if (files.length > 0) {
			// ファイルは1つまで
			if (file != null || files.length !== 1) {
				return ctx.body(null, 413);
			}
			// 同じ名前でファイルとフィールドが混在している
			if (values.length !== 1) {
				return ctx.body(null, 400);
			}

			file = files[0];
			continue;
		}

		fieldCount += values.length;
		if (fieldCount > limits.fields) {
			return ctx.body(null, 413);
		}

		if (Buffer.byteLength(key) > limits.fieldSize || values.some(value => typeof value === 'string' && Buffer.byteLength(value) > limits.fieldSize)) {
			return ctx.body(null, 413);
		}

		fields[key] = values.length === 1 ? values[0] : values;
	}

	if (file == null) {
		return null;
	}

	return {
		filename: file.name,
		file: Readable.fromWeb(file.stream()),
		truncated: file.size > limits.fileSize,
		fields,
	};
}
