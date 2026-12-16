/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { setTimeout as delay } from 'node:timers/promises';
import aws4 from 'aws4';
import fetch, { FetchError } from 'node-fetch';
import sax from 'sax';
import type { Agent } from 'node:http';

export type S3Target = {
	url: URL;
	region: string;
	credentials: aws4.Credentials;
	agent: Agent;
};

type FilePart = {
	path: string;
	offset: number;
	length: number;
};

type RequestOptions = {
	headers?: Record<string, string>;
	query?: Record<string, string>;
	body?: Buffer | FilePart;
};

function openPart(part: FilePart) {
	return createReadStream(part.path, { start: part.offset, end: part.offset + part.length - 1 });
}

// 署名用に対象範囲だけハッシュする。再送時にもパート全体をメモリに保持する必要はない
async function hashPart(body: Buffer | FilePart): Promise<string> {
	const hash = createHash('sha256');

	if (Buffer.isBuffer(body)) {
		hash.update(body);
	} else {
		const stream = openPart(body);
		for await (const chunk of stream) {
			hash.update(chunk);
		}
		if (stream.bytesRead !== body.length) throw new Error('Unexpected end of file during S3 upload');
	}

	return hash.digest('hex');
}

function parseXml(text: string) {
	const parser = sax.parser(true, { xmlns: true });
	let root = '';
	let element = '';
	let code = '';
	let uploadId = '';

	parser.onopentag = tag => {
		element = 'local' in tag ? tag.local : tag.name;
		if (root === '') root = element;
	};
	parser.ontext = value => {
		if (element === 'Code') code += value;
		if (element === 'UploadId') uploadId += value;
	};
	parser.oncdata = parser.ontext;
	parser.onclosetag = () => {
		element = '';
	};
	parser.onerror = err => {
		throw err;
	};

	try {
		parser.write(text.trim()).close();
	} catch {
		// プロキシの HTML エラーなどでは HTTP ステータスで再送可否を判断する
		return undefined;
	}

	const errorCode = code.trim();
	return {
		root,
		code: errorCode === '' ? null : errorCode,
		uploadId: uploadId.trim(),
	};
}

class S3Error extends Error {
	constructor(public readonly status: number, code: string) {
		super(`S3 request failed (${status}): ${code}`);
		this.name = code;
	}
}

function isRetryable(err: unknown): boolean {
	if (err instanceof S3Error) return [408, 429, 500, 502, 503, 504].includes(err.status);
	if (err instanceof FetchError) return ['ECONNRESET', 'ETIMEDOUT', 'EPIPE', 'EAI_AGAIN'].includes(err.code ?? '');
	return err instanceof Error && err.name === 'AbortError';
}

export async function sendS3Request(target: S3Target, method: 'PUT' | 'POST' | 'DELETE', options: RequestOptions = {}) {
	const { url, region, credentials, agent } = target;
	const { body, query } = options;
	const path = url.pathname + (query != null ? '?' + new URLSearchParams(query).toString() : '');
	const headers = { ...options.headers };
	if (body != null) {
		headers['Content-Length'] = String(body.length);
		headers['X-Amz-Content-Sha256'] = await hashPart(body);
	}

	for (let attempt = 0; ; attempt++) {
		const signed = aws4.sign({
			service: 's3',
			region,
			host: url.host,
			method,
			path,
			headers,
		}, credentials);
		const data = body != null && !Buffer.isBuffer(body) ? openPart(body) : body;

		try {
			const response = await fetch(url.origin + signed.path, {
				method,
				headers: signed.headers as Record<string, string>,
				body: data,
				agent,
				redirect: 'error',
				signal: AbortSignal.timeout(5 * 60 * 1000),
				size: 1024 * 1024,
			});

			// CompleteMultipartUpload は 200 OK の本文に Error を返すことがある
			const text = await response.text();
			const result = text.trimStart().startsWith('<') ? parseXml(text) : undefined;
			if (!response.ok || result?.root === 'Error') {
				const code = result?.code ?? response.statusText;
				throw new S3Error(response.status, code === '' ? 'UnknownError' : code);
			}

			return { etag: response.headers.get('etag'), result };
		} catch (err) {
			// 開始・完了リクエストは結果が不明な状態で再実行しない
			if (method === 'POST' || attempt >= 2 || !isRetryable(err)) throw err;
		} finally {
			if (data != null && !Buffer.isBuffer(data)) data.destroy();
		}

		await delay(Math.random() * 200 * 2 ** attempt);
	}
}
