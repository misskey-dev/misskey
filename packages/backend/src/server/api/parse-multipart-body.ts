/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import * as fs from 'node:fs';
import { Readable } from 'node:stream';
import * as stream from 'node:stream/promises';
import { Busboy } from '@fastify/busboy';
import { createTemp } from '@/misc/create-temp.js';
import type { BusboyFileStream, BusboyInstance } from '@fastify/busboy';
import type { ReadableStream as NodeWebReadableStream } from 'node:stream/web';
import type { ApiContext, ApiMultipartData } from './ApiServerTypes.js';

export type MultipartLimits = {
	/** ファイル1つあたりの最大バイト数 */
	fileSize: number;
	/** ファイル以外のフィールドの最大数 */
	fields: number;
	/** フィールド名・値それぞれの最大バイト数 */
	fieldSize: number;
};

type UploadedFile = {
	fieldName: string;
	filename: string;
	stream: BusboyFileStream;
	/** 一時ファイルへの書き出しが終わると、そのパスと後始末用の関数で解決する */
	written: Promise<[string, () => void]>;
};

/**
 * ファイルの受信を始める直前に呼ばれる。
 * 受信を続けない場合は、その時点で返すResponseを返す。
 */
export type BeforeFileHandler = (fieldsBeforeFile: Readonly<Record<string, unknown>>) => Promise<Response | null>;

/**
 * ファイルを1つだけ含むmultipartの本文を、メモリへ溜めずに一時ファイルへ書き出しながら解釈する
 *
 * - 本文が不正な場合は400
 * - ファイルが複数ある場合や、ファイル・フィールドの数・サイズが制限を超えていた場合は413
 * - beforeFileがResponseを返した場合はそのResponse
 *
 * をそれぞれResponseとして返す。ファイルが含まれていない場合はnullを返す。
 * フィールドはファイルの前後どちらに置かれていても受け付ける。
 * beforeFileにはファイルより前に届いたフィールドだけが渡され、それが解決するまで一時ファイルは作られない。
 * 成功した場合、呼び出し元は使い終わった一時ファイルをcleanupで削除すること。
 */
export async function parseMultipartBody(ctx: ApiContext, limits: MultipartLimits, beforeFile?: BeforeFileHandler): Promise<ApiMultipartData | Response | null> {
	const contentType = ctx.req.header('content-type');
	const body = ctx.req.raw.body;
	if (contentType == null || body == null || !/^multipart\/form-data(?:;|$)/i.test(contentType.trim())) {
		return ctx.body(null, 400);
	}

	let busboy: BusboyInstance;
	try {
		busboy = Busboy({
			headers: { 'content-type': contentType },
			limits: {
				fileSize: limits.fileSize,
				files: 1,
				fields: limits.fields,
				fieldSize: limits.fieldSize,
				fieldNameSize: limits.fieldSize,
			},
		});
	} catch {
		// boundaryが無いなど、Content-Typeが解釈できない
		return ctx.body(null, 400);
	}

	// bodyLimitによる本文全体の上限を効かせるため、Nodeのリクエストではなくctx.req.rawの本文を読む
	const input = Readable.fromWeb(body as NodeWebReadableStream<Uint8Array>);
	const fields: Record<string, unknown> = Object.create(null);
	// コールバック内で代入するため、nullへの絞り込みを避ける
	let file = null as UploadedFile | null;
	let failure = null as 400 | 413 | Response | null;

	// 制限を超えた時点や受信を拒否した時点で読み取りを打ち切る。残りの本文を読み捨てるより先に応答を返すため。
	// 本文を読み終えた後に検出した場合もpipelineを終わらせるため、busboy自体も破棄する。
	const fail = (status: 400 | 413 | Response) => {
		failure ??= status;
		input.destroy();
		busboy.destroy();
		file?.stream.destroy();
	};

	// busboyはmultipartのフィールド名の長さを制限しないため、自前で判定する
	const isTooLongName = (name: string) => Buffer.byteLength(name) > limits.fieldSize;

	busboy.on('field', (name, value, _nameTruncated, valueTruncated) => {
		if (valueTruncated || isTooLongName(name)) return fail(413);
		// 同じ名前でファイルとフィールドが混在している
		if (file?.fieldName === name) return fail(400);

		const existing = fields[name];
		fields[name] = existing === undefined ? value : Array.isArray(existing) ? [...existing, value] : [existing, value];
	});

	busboy.on('file', (name, fileStream, filename) => {
		// 書き出しを始める前に本文が途切れるとerrorが発生するため、すぐにlistenerを付けてプロセスが落ちないようにする。
		// 発生したerrorはbusboy側のerrorとしても通知され、400として扱われる。
		fileStream.on('error', () => {});

		// 既に失敗している場合は、破棄済みのbusboyに残っていたpartなので書き出さない
		if (failure != null) {
			fileStream.resume();
			return;
		}
		// 同じ名前でファイルとフィールドが混在している
		if (Object.hasOwn(fields, name)) {
			fileStream.resume();
			return fail(400);
		}
		if (isTooLongName(name)) {
			fileStream.resume();
			return fail(413);
		}

		fileStream.on('limit', () => fail(413));

		// ファイルを読み進めるまで後続のpartは解釈されないため、この時点のフィールドはファイルより前に届いたものだけになる
		const fieldsBeforeFile = Object.assign(Object.create(null), fields) as Record<string, unknown>;

		const written = (async (): Promise<[string, () => void]> => {
			const rejected = await beforeFile?.(fieldsBeforeFile);
			if (rejected != null) {
				fail(rejected);
				throw new Error('The multipart request was rejected');
			}
			// beforeFileの解決を待つ間に失敗していた場合は、一時ファイルを作らない
			if (failure != null || fileStream.destroyed) throw new Error('The multipart request was aborted');

			const [path, cleanup] = await createTemp();
			try {
				// 一時ファイルの作成中に失敗していた場合、破棄済みのstreamをfsへpipelineすると決着しないため先に打ち切る
				if (fileStream.destroyed) throw new Error('The multipart request was aborted');
				await stream.pipeline(fileStream, fs.createWriteStream(path));
			} catch (err) {
				cleanup();
				throw err;
			}
			return [path, cleanup];
		})();
		// 失敗時はparse全体のエラーとして扱うため、ここではunhandled rejectionにしない
		written.catch(() => {});

		file = { fieldName: name, filename, stream: fileStream, written };
	});

	// ファイルは1つまで。フィールド数の上限もbusboyが数える
	busboy.on('filesLimit', () => fail(413));
	busboy.on('fieldsLimit', () => fail(413));

	// busboyのfinishはファイルの読み出しが終わった時点で発火するため、書き出しの完了は別に待つ
	const parsed = await stream.pipeline(input, busboy).then(() => true, () => false);
	const uploaded = file == null ? null : await file.written.catch(() => null);

	if (failure != null || !parsed || (file != null && uploaded == null)) {
		uploaded?.[1]();
		return failure instanceof Response ? failure : ctx.body(null, failure ?? 400);
	}

	if (file == null || uploaded == null) {
		return null;
	}

	return {
		filename: file.filename,
		path: uploaded[0],
		cleanup: uploaded[1],
		fields,
	};
}
