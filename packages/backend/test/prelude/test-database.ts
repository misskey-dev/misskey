/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import { DI } from '@/di-symbols.js';
import { createPostgresDataSource } from '@/postgres.js';
import type { Config } from '@/config.js';

// ファイルごとに生成する。各ケースでデータを削除し、接続とサービスは作り直す。
export function createTestDatabase() {
	let clean = false;
	return {
		provider: {
			inject: [DI.config],
			async factory(config: Config) {
				if (process.env.NODE_ENV !== 'test') throw new Error('Test environment required');
				const db = createPostgresDataSource(config);
				if (clean) db.setOptions({ dropSchema: false, synchronize: false });
				clean = false;
				return db.initialize();
			},
		},
		async reset(cleanup: () => Promise<void>) {
			// 後処理に失敗した場合は次の初期化でスキーマを作り直す。
			clean = false;
			await cleanup();
			clean = true;
		},
	};
}
