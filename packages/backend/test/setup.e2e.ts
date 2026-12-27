/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import { beforeAll } from 'vitest';
import { sendEnvResetRequest } from './utils.js';

beforeAll(async () => {
	if (process.env.NODE_ENV !== 'test') throw new Error('NODE_ENV is not a test');

	// /env-reset が前のアプリを破棄してから、新しいアプリの GlobalModule でスキーマを再作成する。
	await sendEnvResetRequest();
});
