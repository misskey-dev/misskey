/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import type { Config } from '@/config.js';

// バージョンと公開URLはビルド時点では確定していないため、配信側で組み立てる
export function getOpenApiMetadata(config: Pick<Config, 'version' | 'apiUrl'>) {
	return {
		openapi: '3.1.0',
		info: {
			version: config.version,
			title: 'Misskey API',
		},
		externalDocs: {
			description: 'Repository',
			url: 'https://github.com/misskey-dev/misskey',
		},
		servers: [{
			url: config.apiUrl,
		}],
	};
}
