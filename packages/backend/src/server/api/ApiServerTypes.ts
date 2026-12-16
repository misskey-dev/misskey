/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import type { Context } from 'hono';

export type ApiEnv = { Variables: { ip: string; ips: string[] } };

export type ApiContext = Context<ApiEnv>;

export interface ApiMultipartData {
	filename: string;
	/** アップロードされたファイルを書き出した一時ファイルのパス */
	path: string;
	/** 一時ファイルを削除する */
	cleanup: () => void;
	fields: Record<string, unknown>;
}
