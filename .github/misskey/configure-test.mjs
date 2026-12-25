/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import { appendFileSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { dump, load } from 'js-yaml';

// GitHub Actions がコンテナごとに割り当てたホスト側のポートを使う
const services = JSON.parse(process.env.JOB_SERVICES);

function hostPort(service, port) {
	const value = Number(services[service].ports[port]);
	if (!Number.isInteger(value) || value < 1 || value > 65535) {
		throw new Error(`Missing port mapping for ${service}:${port}`);
	}
	return value;
}

const postgresPort = hostPort('postgres', 5432);
const redisPort = services.redis && hostPort('redis', 6379);

// start:test が test.yml をコピーし直すため、CI 専用の設定ファイルを指定する
// 診断ジョブでは base と head がそれぞれの設定で同じサービスに接続する
for (const dir of process.argv.slice(2)) {
	const config = load(readFileSync(join(dir, '.github/misskey/test.yml'), 'utf8'));
	config.db.port = postgresPort;
	if (redisPort) config.redis.port = redisPort;
	writeFileSync(join(dir, '.config/ci.yml'), dump(config));
}

// DB を直接操作する診断ツールと Meilisearch のテストにもポートを渡す
const env = [
	'MISSKEY_CONFIG_YML=ci.yml',
	`MK_TEST_POSTGRES_PORT=${postgresPort}`,
];
if (redisPort) env.push(`MK_TEST_REDIS_PORT=${redisPort}`);
if (services.meilisearch) env.push(`MK_TEST_MEILISEARCH_PORT=${hostPort('meilisearch', 7700)}`);
appendFileSync(process.env.GITHUB_ENV, env.join('\n') + '\n');
