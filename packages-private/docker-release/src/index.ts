/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import assert from 'node:assert/strict';
import { appendFileSync, readFileSync } from 'node:fs';
import { readReleaseSource, releaseSha, stableTag } from './github.ts';
import { nodeVersionPattern, plan } from './plan.ts';
import { publish } from './publish.ts';
import { registry } from './registry.ts';
import type { Registry, ReleasePlan } from './types.ts';

/** GitHub Actions から渡される必須の環境変数を読み取る。 */
function required(name: string): string {
	const value = process.env[name];
	assert(value, `Missing environment variable: ${name}`);

	return value;
}

/** 安定版の公開対象を確定し、ビルドと起動試験に必要な情報を後続ジョブに渡す。 */
function prepare(store: Registry): void {
	const { GITHUB_REF_TYPE, GITHUB_REF_NAME, STABLE_TAG, NODE_VERSION } = process.env;
	const rebuild = Boolean(STABLE_TAG) || Boolean(NODE_VERSION);

	if (rebuild) {
		assert(GITHUB_REF_TYPE === 'branch' && GITHUB_REF_NAME === required('DEFAULT_BRANCH'));
		assert(STABLE_TAG && NODE_VERSION, 'Specify both stable_tag and node_version');
		assert.match(NODE_VERSION, nodeVersionPattern);
	} else if (GITHUB_REF_TYPE !== 'tag' || !GITHUB_REF_NAME || !stableTag.test(GITHUB_REF_NAME)) {
		// ブランチとプレリリースのタグ生成は従来どおり metadata-action に任せる。
		return;
	}

	const tag = rebuild ? required('STABLE_TAG') : required('GITHUB_REF_NAME');
	const sha = releaseSha(tag, rebuild);

	if (!rebuild) {
		assert.equal(sha, required('GITHUB_SHA'));
	}

	const source = readReleaseSource(tag, sha);
	assert.match(source.nodeVersion, nodeVersionPattern);

	const nodeVersion = rebuild ? required('NODE_VERSION') : source.nodeVersion;
	const release = plan(store, { tag, sha, nodeVersion, rebuild });
	const base = nodeVersion + source.variant;

	appendFileSync(required('GITHUB_OUTPUT'), `release=${JSON.stringify({ ...release, base })}\n`);
}

/** 両ランナーの起動試験結果を集めて公開し、更新前後の digest を記録する。 */
function publishRelease(store: Registry): void {
	const release: ReleasePlan = JSON.parse(required('RELEASE'));
	const parts = {
		amd64: readFileSync('/tmp/digests/amd64', 'utf8').trim(),
		arm64: readFileSync('/tmp/digests/arm64', 'utf8').trim(),
	};

	const digest = publish(store, release, parts);
	const previous = release.current?.digest ?? 'Initial release';

	appendFileSync(
		required('GITHUB_STEP_SUMMARY'),
		`${release.tag} (${release.sha}), Node.js ${release.nodeVersion}\n\n${previous} → ${digest}\n`,
	);
}

const store = registry(required('REGISTRY_IMAGE'));

switch (process.argv[2]) {
	case 'prepare':
		prepare(store);
		break;

	case 'publish':
		publishRelease(store);
		break;

	default:
		throw new Error('Expected prepare or publish');
}
