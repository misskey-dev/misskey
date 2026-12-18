/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */

// @ts-check

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { describe, plan, publish } from './docker-release.mjs';

/** @import {ImageIndex, Registry} from './docker-release.mjs' */

const tag = '2026.12.0';
const sha = 'a'.repeat(40);

/**
 * テストで区別しやすいように、同じ文字を並べた擬似 digest を作る。
 *
 * @param {string} c 16 進数の 1 桁
 * @returns {string}
 */
const hash = c => 'sha256:' + c.repeat(64);

const old = hash('0');
const next = hash('1');
const parts = { amd64: hash('a'), arm64: hash('b') };
const input = { tag, sha, node: '26.15.1', rebuild: true };

const aliases = [tag, '2026.12', '2026', 'latest'];
const pin = tag + '--node-26.15.1';
const oldPin = tag + '--node-26.13.1';

/**
 * GitHub への問い合わせに代えて、テスト対象のコミットを返す。
 *
 * @returns {string} コミット SHA
 */
const latest = () => sha;

/**
 * 両アーキテクチャの設定を含む Buildx の検査結果を作る。
 *
 * @param {string} node イメージに記録する Node.js のバージョン
 * @param {string} [misskey] イメージに記録する Misskey のバージョン
 * @returns {ImageIndex}
 */
function index(node, misskey = tag) {
	const manifests = Object.entries(parts).map(([architecture, digest]) => ({
		digest, platform: { architecture, os: 'linux' },
	}));

	const images = Object.fromEntries(Object.keys(parts).map(arch => [`linux/${arch}`, {
		config: {
			Env: [`NODE_VERSION=${node}`],
			Labels: { 'org.opencontainers.image.revision': sha, 'org.opencontainers.image.version': misskey },
		},
	}]));

	return { manifest: { manifests }, images };
}

/**
 * 配布中のタグをメモリ上で管理し、実際のレジストリに書き込まずに公開処理を試す。
 *
 * @param {string} [node] 更新後の Node.js のバージョン
 * @returns {Registry & { tags: Map<string, string> }} テストからタグの状態を変更できるレジストリ
 */
function registry(node = input.node) {
	const tags = new Map(aliases.map(alias => [alias, old]));

	return {
		tags,

		/**
		 * メモリ上でタグを検索する。
		 *
		 * @param {string} name Docker タグ
		 * @returns {string | null} 対応する digest。未登録なら null
		 */
		resolve: name => tags.get(name) ?? null,

		/**
		 * 初回公開前は前月のイメージが共有タグに残っている状態を再現する。
		 *
		 * @param {string} digest 検査対象の digest
		 * @returns {ImageIndex}
		 */
		inspect: digest => digest === old ? index('26.13.1', tags.has(tag) ? tag : '2026.11.0') : index(node),

		/**
		 * 既存の digest の複製と、両アーキテクチャからの新規作成を区別する。
		 *
		 * @param {string} name 公開先のタグ
		 * @param {string[]} hashes 複製元または各イメージの digest
		 * @returns {void}
		 */
		create(name, hashes) {
			if (hashes.length > 1) {
				assert.deepEqual(hashes, Object.values(parts));
			}

			tags.set(name, hashes.length === 1 ? hashes[0] : next);
		},
	};
}

test('initial stable release publishes the Node tags as well as existing aliases', () => {
	const store = registry();
	store.tags.delete(tag);
	store.tags.delete('2026.12');

	const release = plan(store, { ...input, rebuild: false });
	publish(store, release, parts, latest);

	assert.deepEqual([...store.tags.keys()].sort(), [...aliases, pin, tag + '--node', tag + '--node-26'].sort());

	for (const digest of store.tags.values()) {
		assert.equal(digest, next);
	}
});

test('an older regular release can finish without moving newer aliases back', () => {
	const store = registry();
	store.tags.delete(tag);
	store.tags.set('latest', hash('c')).set('2026', hash('d')).set('2026.12', hash('d'));

	const inspect = store.inspect;
	store.inspect = digest => {
		if (digest === hash('c')) {
			return index('28.0.0', '2027.1.0');
		}

		if (digest === hash('d')) {
			return index('26.15.1', '2026.12.1');
		}

		return inspect(digest);
	};

	const release = plan(store, { ...input, rebuild: false });
	publish(store, release, parts, (name, rebuild) => {
		assert.equal(rebuild, false);
		assert.equal(name, tag);

		return sha;
	});

	assert.equal(store.resolve('latest'), hash('c'));
	assert.equal(store.resolve('2026'), hash('d'));
	assert.equal(store.resolve('2026.12'), hash('d'));
	assert.equal(store.resolve(tag), next);
});

test('first rebuild preserves the old index and never touches prereleases', () => {
	const store = registry();
	const untouched = ['2026.12.1-alpha.0', '2026.12.0-beta.1', '2026.12.0-rc.0', 'develop', 'edge'];

	for (const name of untouched) {
		store.tags.set(name, old);
	}

	publish(store, plan(store, input), parts, latest);

	for (const name of [...untouched, oldPin]) {
		assert.equal(store.resolve(name), old);
	}

	for (const name of [...aliases, tag + '--node', tag + '--node-26', pin]) {
		assert.equal(store.resolve(name), next);
	}

	assert.throws(() => plan(store, { ...input, rebuild: false, node: '26.13.1' }));
});

test('a major upgrade leaves the previous major available', () => {
	const store = registry('28.0.0');

	publish(store, plan(store, { ...input, node: '28.0.0' }), parts, latest);

	assert.equal(store.resolve(tag + '--node-26'), old);
	assert.equal(store.resolve(tag + '--node-28'), next);
	assert.equal(store.resolve(tag + '--node'), next);
});

test('a fresh dispatch resumes a partial publication without rewriting fixed tags', () => {
	const store = registry();
	store.tags.set(oldPin, old).set(pin, next).set('2026.12', next);

	const create = store.create;
	store.create = (name, hashes) => {
		assert(![pin, oldPin, '2026.12'].includes(name));
		create(name, hashes);
	};

	const release = plan(store, input);
	assert.deepEqual(release.parts, parts);

	publish(store, release, parts, latest);

	store.create = () => assert.fail('already published');
	publish(store, plan(store, input), parts, latest);
});

test('reject invalid inputs, missing stable image and downgrades', () => {
	const store = registry();

	for (const node of ['26.13.1', '26.9.0', '27', '27.0.0-rc.1', '27.0.0\nARG=1']) {
		assert.throws(() => plan(store, { ...input, node }));
	}

	for (const value of ['2026.12.0-alpha.0', '2026.12.0-beta.0', '2026.12.0-rc.0', pin, 'master']) {
		assert.throws(() => plan(store, { ...input, tag: value }));
	}

	store.tags.delete(tag);
	assert.throws(() => plan(store, input));
});

test('both architectures must agree on revision and Node version', () => {
	const image = index('26.15.1');
	assert.throws(() => describe(image, 'b'.repeat(40)));

	image.images['linux/arm64'].config.Env = ['NODE_VERSION=26.13.1'];
	assert.throws(() => describe(image, sha));

	image.manifest.manifests.pop();
	assert.throws(() => describe(image, sha));
});

test('abort on a changed source, conflicting digest or missing smoke result', () => {
	for (const name of [tag, 'latest', oldPin, pin, tag + '--node-26']) {
		const store = registry();
		const release = plan(store, input);
		store.tags.set(name, hash('c'));
		store.create = () => assert.fail('unexpected write');

		assert.throws(
			() => publish(store, release, parts, latest),
			error => /** @type {Error} */ (error).message !== 'unexpected write',
		);
	}

	const store = registry();
	const release = plan(store, input);

	assert.throws(() => publish(store, release, parts, () => 'b'.repeat(40)));
	// @ts-expect-error arm64 の起動試験結果が欠けた不正な入力を渡す。
	assert.throws(() => publish(store, release, { amd64: parts.amd64 }, latest));
	assert.equal(store.resolve(pin), null);

	let checks = 0;
	assert.throws(() => publish(store, release, parts, () => ++checks === 1 ? sha : 'b'.repeat(40)));
	assert.equal(store.resolve(pin), next);
	assert.equal(store.resolve(tag), old);
	assert.equal(store.resolve('latest'), old);
});

test('a concurrent publisher creates the new fixed tag while the old image is being pinned', () => {
	const store = registry();
	const release = plan(store, input);

	const create = store.create;
	store.create = (name, hashes) => {
		create(name, hashes);

		if (name === oldPin) {
			store.tags.set(pin, hash('c'));
		}
	};

	assert.throws(() => publish(store, release, parts, latest), /Fixed tag appeared/);
	assert.equal(store.resolve(pin), hash('c'));
	assert.equal(store.resolve(tag), old);
});
