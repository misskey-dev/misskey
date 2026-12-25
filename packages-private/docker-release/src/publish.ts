/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import assert from 'node:assert/strict';
import { releaseSha, stableTag } from './github.ts';
import { describe, fixedTag, majorTag } from './plan.ts';
import { digestPattern } from './registry.ts';
import type { PlatformDigests, Registry, ReleasePlan } from './types.ts';

/** 片方の起動試験が欠けた場合や、再試行時に別のイメージが渡された場合は公開しない。 */
function verifySmokeResults(release: ReleasePlan, parts: Partial<PlatformDigests>): asserts parts is PlatformDigests {
	assert(parts.amd64 && parts.arm64, 'Missing smoke test result');
	assert.match(parts.amd64, digestPattern);
	assert.match(parts.arm64, digestPattern);
	assert.notEqual(parts.amd64, parts.arm64);

	if (release.target) {
		assert.deepEqual(parts, release.target.parts);
	}
}

/** 共有タグの巻き戻しを防ぐため、配布中の Misskey のバージョンをラベルから読み取る。 */
function publishedVersion(store: Registry, digest: string): string {
	const { images } = store.inspect(digest);
	const label = 'org.opencontainers.image.version';
	const version = images['linux/amd64'].config.Labels[label];

	assert.match(version, stableTag);
	assert.equal(images['linux/arm64'].config.Labels[label], version);

	return version;
}

/** 変更するタグと現在の参照先を記録する。通常リリースでは後続版が公開済みの共有タグを除外する。 */
function collectAliases(store: Registry, release: ReleasePlan): Map<string, string | null> {
	const { tag, nodeVersion, current, target, rebuild } = release;
	const [year, month] = tag.split('.');
	const shared = [`${year}.${month}`, year, 'latest'];

	// 途中で停止しても更新前のイメージを特定できるよう、Misskey のバージョンタグは最後に切り替える。
	const aliases = [majorTag(tag, nodeVersion), `${tag}--node`, ...shared, tag];
	const before = new Map(aliases.map(alias => [alias, store.resolve(alias)]));
	assert.equal(before.get(tag), current?.digest ?? null);

	const versions = new Map<string, string>();

	for (const [alias, digest] of before) {
		if (digest === current?.digest || digest === target?.digest) {
			continue;
		}

		if (digest === null && (!current || alias.includes('--node'))) {
			continue;
		}

		if (!rebuild && digest && shared.includes(alias)) {
			const version = versions.get(digest) ?? publishedVersion(store, digest);
			versions.set(digest, version);

			const comparison = version.localeCompare(tag, 'en', { numeric: true });

			if (comparison > 0) {
				before.delete(alias);
				continue;
			}

			if (comparison < 0 && !current) {
				continue;
			}
		}

		throw new Error(`Unexpected digest for ${alias}`);
	}

	return before;
}

/** 固定タグ導入前のイメージを保存する。既存タグが別のイメージを指していたら停止する。 */
function preserveTag(store: Registry, tag: string, digest: string): void {
	if (store.resolve(tag) === null) {
		store.create(tag, [digest]);
	}

	assert.equal(store.resolve(tag), digest);
}

/** 旧版と新版の固定タグを確保し、公開するインデックスが起動試験の結果と一致することを確認する。 */
function pinImages(store: Registry, release: ReleasePlan, parts: PlatformDigests): string {
	const { tag, sha, nodeVersion, current, target } = release;

	if (current) {
		preserveTag(store, fixedTag(tag, current.nodeVersion), current.digest);

		// メジャー更新の場合は旧系列の最終ビルドも残す。
		const oldMajor = majorTag(tag, current.nodeVersion);

		if (oldMajor !== majorTag(tag, nodeVersion)) {
			preserveTag(store, oldMajor, current.digest);
		}
	}

	const pin = fixedTag(tag, nodeVersion);

	if (!target) {
		// 旧版の保存中に別の公開処理が固定タグを作っていないか再確認する。
		assert.equal(store.resolve(pin), null, `Fixed tag appeared during publication: ${pin}`);
		store.create(pin, [parts.amd64, parts.arm64]);
	}

	const digest = store.resolve(pin);
	assert(digest, `Missing fixed tag: ${pin}`);
	assert.match(digest, digestPattern);

	if (target) {
		assert.equal(digest, target.digest);
	}

	assert.deepEqual(describe(store.inspect(digest), sha), { nodeVersion, parts });

	return digest;
}

/** 参照先の競合を検出しながら、未更新のタグだけを切り替える。 */
function updateAliases(store: Registry, before: Map<string, string | null>, digest: string): void {
	for (const [alias, previous] of before) {
		if (previous === digest) {
			continue;
		}

		assert.equal(store.resolve(alias), previous, `Tag changed during publication: ${alias}`);
		store.create(alias, [digest]);
	}
}

/** 固定タグの作成前と配布タグの切り替え前に Git タグを再照合し、公開後の digest を返す。 */
export function publish(
	store: Registry,
	release: ReleasePlan,
	parts: Partial<PlatformDigests>,
	resolveSha = releaseSha,
): string {
	verifySmokeResults(release, parts);

	const { tag, nodeVersion, sha, rebuild, target } = release;
	const pin = fixedTag(tag, nodeVersion);
	const before = collectAliases(store, release);

	assert.equal(store.resolve(pin), target?.digest ?? null);
	assert.equal(resolveSha(tag, rebuild), sha);
	const digest = pinImages(store, release, parts);

	assert.equal(resolveSha(tag, rebuild), sha);
	updateAliases(store, before, digest);

	for (const alias of [pin, ...before.keys()]) {
		assert.equal(store.resolve(alias), digest);
	}

	return digest;
}
