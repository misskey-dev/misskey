/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import * as fs from 'node:fs';
import { Transform } from 'node:stream';
import * as stream from 'node:stream/promises';
import { Inject, Injectable } from '@nestjs/common';
import chalk from 'chalk';
import got, * as Got from 'got';
import { parse } from 'content-disposition';
import { DI } from '@/di-symbols.js';
import type { Config } from '@/config.js';
import { HttpRequestService } from '@/core/HttpRequestService.js';
import { createTemp } from '@/misc/create-temp.js';
import { StatusError } from '@/misc/status-error.js';
import { LoggerService } from '@/core/LoggerService.js';
import type Logger from '@/logger.js';

import { bindThis } from '@/decorators.js';

export class DownloadSizeExceededError extends Error {
	constructor(public readonly filename: string, public readonly contentType?: string) {
		super('Download exceeds the configured maximum file size.');
		this.name = 'DownloadSizeExceededError';
	}
}

@Injectable()
export class DownloadService {
	private logger: Logger;

	constructor(
		@Inject(DI.config)
		private config: Config,

		private httpRequestService: HttpRequestService,
		private loggerService: LoggerService,
	) {
		this.logger = this.loggerService.getLogger('download');
	}

	@bindThis
	public async downloadUrl(url: string, path: string): Promise<{
		filename: string;
	}> {
		this.logger.info(`Downloading ${chalk.cyan(url)} to ${chalk.cyanBright(path)} ...`);

		const timeout = 30 * 1000;
		const operationTimeout = 60 * 1000;
		const maxSize = this.config.maxFileSize;

		const urlObj = new URL(url);
		let filename = urlObj.pathname.split('/').pop() ?? 'untitled';
		let contentType: string | undefined;
		let sizeError: DownloadSizeExceededError | undefined;

		const req = got.stream(url, {
			headers: {
				'User-Agent': this.config.userAgent,
			},
			timeout: {
				lookup: timeout,
				connect: timeout,
				secureConnect: timeout,
				socket: timeout,	// read timeout
				response: timeout,
				send: timeout,
				request: operationTimeout,	// whole operation timeout
			},
			agent: {
				http: this.httpRequestService.getAgentForHttp(urlObj),
				https: this.httpRequestService.getAgentForHttps(urlObj),
			},
			hooks: {
				beforeRedirect: [
					(options) => {
						// リダイレクト先ごとにエージェントを選択し直し、
						// proxyBypassHosts 経由のリダイレクトでローカルアドレスチェックが素通しになるのを防ぐ
						const redirectUrl = options.url;
						if (redirectUrl == null) return;
						options.agent = {
							http: this.httpRequestService.getAgentForHttp(redirectUrl),
							https: this.httpRequestService.getAgentForHttps(redirectUrl),
						};
					},
				],
			},
			http2: false,	// default
			retry: {
				limit: 0,
			},
			enableUnixSockets: false,
		}).on('response', (res: Got.Response) => {
			contentType = res.headers['content-type'];
			const contentDisposition = res.headers['content-disposition'];
			if (contentDisposition != null) {
				try {
					const parsed = parse(contentDisposition);
					if (parsed.parameters.filename) {
						filename = parsed.parameters.filename;
					}
				} catch (e) {
					this.logger.warn(`Failed to parse content-disposition: ${contentDisposition}`, { stack: e });
				}
			}
			const size = Number(res.headers['content-length']);
			if (size > maxSize) {
				this.logger.warn(`maxSize exceeded (${size} > ${maxSize}) on response`);
				sizeError = new DownloadSizeExceededError(filename, contentType);
				req.destroy();
			}
		});

		let received = 0;
		const sizeLimit = new Transform({
			transform: (chunk: Buffer, _encoding, callback) => {
				received += chunk.length;
				if (received > maxSize) {
					this.logger.warn(`maxSize exceeded (${received} > ${maxSize}) during download`);
					callback(new DownloadSizeExceededError(filename, contentType));
					return;
				}
				callback(null, chunk);
			},
		});

		try {
			await stream.pipeline(req, sizeLimit, fs.createWriteStream(path));
		} catch (e) {
			if (sizeError) throw sizeError;
			if (e instanceof Got.HTTPError) {
				throw new StatusError(`${e.response.statusCode} ${e.response.statusMessage}`, e.response.statusCode, e.response.statusMessage);
			} else {
				throw e;
			}
		}

		this.logger.succ(`Download finished: ${chalk.cyan(url)}`);

		return {
			filename,
		};
	}

	@bindThis
	public async downloadTextFile(url: string): Promise<string> {
		// Create temp file
		const [path, cleanup] = await createTemp();

		this.logger.info(`text file: Temp file is ${path}`);

		try {
			// write content at URL to temp file
			await this.downloadUrl(url, path);

			const text = await fs.promises.readFile(path, 'utf8');

			return text;
		} finally {
			cleanup();
		}
	}
}
