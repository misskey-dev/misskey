/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import assert from 'node:assert/strict';
import { stableTag } from './github.ts';
import { digestPattern } from './registry.ts';
import type { ImageIndex, PlatformDigests, Registry, ReleaseInput, ReleasePlan } from './types.ts';

export const nodeVersionPattern = /^(?:0|[1-9]\d{0,3})(?:\.(?:0|[1-9]\d{0,3})){2}$/;

/** Node.js のパッチバージョンまで指定した固定タグを組み立てる。 */
export function fixedTag(tag: string, nodeVersion: string): string {
	return `${tag}--node-${nodeVersion}`;
}

/** 同じ Node.js メジャー系列の更新に追従するタグを組み立てる。 */
export function majorTag(tag: string, nodeVersion: string): string {
	return `${tag}--node-${nodeVersion.split('.')[0]}`;
}

/** 対象アーキテクチャのイメージが指定コミットから作られたことを確認する。 */
function inspectPlatform(index: ImageIndex, arch: keyof PlatformDigests, sha: string) {
	const platform = index.manifest.manifests.find(entry =>
		entry.platform?.os === 'linux' && entry.platform.architecture === arch);
	assert(platform, `Missing linux/${arch} image`);
	assert.match(platform.digest, digestPattern);

	const { config } = index.images[`linux/${arch}`];
	assert.equal(config.Labels['org.opencontainers.image.revision'], sha);

	const nodeVersion = config.Env.find(value => value.startsWith('NODE_VERSION='))?.slice('NODE_VERSION='.length);
	assert(nodeVersion, `Missing NODE_VERSION for linux/${arch}`);
	assert.match(nodeVersion, nodeVersionPattern);

	return { nodeVersion, digest: platform.digest };
}

/** 同じ Node.js を使う amd64 と arm64 の組み合わせだけを配布対象とする。 */
export function describe(index: ImageIndex, sha: string): { nodeVersion: string; parts: PlatformDigests } {
	assert.equal(index.manifest.manifests.length, 2);

	const amd64 = inspectPlatform(index, 'amd64', sha);
	const arm64 = inspectPlatform(index, 'arm64', sha);
	assert.equal(amd64.nodeVersion, arm64.nodeVersion);

	return {
		nodeVersion: amd64.nodeVersion,
		parts: { amd64: amd64.digest, arm64: arm64.digest },
	};
}

/** 配布中の版を照合し、再試行の場合は固定タグのイメージを起動試験に回す。 */
export function plan(store: Registry, input: ReleaseInput): ReleasePlan {
	const { tag, sha, nodeVersion, rebuild } = input;
	assert.match(tag, stableTag);
	assert.match(nodeVersion, nodeVersionPattern);

	const currentDigest = store.resolve(tag);
	const targetDigest = store.resolve(fixedTag(tag, nodeVersion));
	const current = currentDigest === null ? null : {
		digest: currentDigest,
		nodeVersion: describe(store.inspect(currentDigest), sha).nodeVersion,
	};

	if (rebuild) {
		assert(current, 'The stable release has not been published yet');

		const newer = nodeVersion.localeCompare(current.nodeVersion, 'en', { numeric: true }) > 0;
		assert(newer || current.digest === targetDigest, 'Expected a newer Node.js version or a retry of the pinned image');
	} else {
		assert(!current || current.digest === targetDigest, 'Refusing to replace an existing stable image on release');
	}

	if (targetDigest === null) {
		return { ...input, current, target: null };
	}

	const candidate = describe(store.inspect(targetDigest), sha);
	assert.equal(candidate.nodeVersion, nodeVersion);

	return { ...input, current, target: { digest: targetDigest, parts: candidate.parts } };
}
