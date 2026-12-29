/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';

export const stableTag = /^\d{4}\.(?:[1-9]|1[0-2])\.(?:0|[1-9]\d*)$/;

type GitHubRelease = {
	draft: boolean;
	prerelease: boolean;
	tag_name: string;
};

/** ワークフローの実行元リポジトリに対して GitHub REST API を呼び出す。 */
function github<T>(path: string): T {
	const endpoint = `repos/${process.env.GITHUB_REPOSITORY}/${path}`;
	return JSON.parse(execFileSync('gh', ['api', endpoint], { encoding: 'utf8' }));
}

/** 通常公開は指定の安定版を、手動再ビルドは最新安定版を照合し、Git タグの SHA を返す。 */
export function releaseSha(tag: string, rebuild: boolean): string {
	assert.match(tag, stableTag);

	const release = github<GitHubRelease>(rebuild ? 'releases/latest' : `releases/tags/${tag}`);
	assert(
		!release.draft && !release.prerelease && release.tag_name === tag,
		rebuild ? 'Expected the latest stable release' : 'Expected a published stable release',
	);

	const { sha } = github<{ sha: string }>(`commits/refs/tags/${tag}`);
	assert.match(sha, /^[a-f0-9]{40}$/);

	return sha;
}

/** Git タグの移動に影響されないよう、確定したコミットを指定してファイルを取得する。 */
function sourceFile(path: string, sha: string): string {
	const { content } = github<{ content: string }>(`contents/${path}?ref=${sha}`);
	return Buffer.from(content, 'base64').toString();
}

/** Misskey の版を照合し、Dockerfile から Node.js の既定バージョンと OS の指定を取得する。 */
export function readReleaseSource(tag: string, sha: string): { nodeVersion: string; variant: string } {
	const pkg = JSON.parse(sourceFile('package.json', sha));
	assert.equal(pkg.version, tag);

	const dockerfile = sourceFile('Dockerfile', sha);
	const match = dockerfile.match(/^ARG NODE_VERSION=(\d+\.\d+\.\d+)(-[a-z0-9-]+)$/m);
	assert(match, 'Missing NODE_VERSION in the release Dockerfile');

	const [, nodeVersion, variant] = match;
	return { nodeVersion, variant };
}
