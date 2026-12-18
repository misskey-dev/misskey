/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */

// @ts-check

import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { appendFileSync, readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

const stable = /^\d{4}\.(?:[1-9]|1[0-2])\.(?:0|[1-9]\d*)$/;
const version = /^(?:0|[1-9]\d{0,3})(?:\.(?:0|[1-9]\d{0,3})){2}$/;
const digest = /^sha256:[a-f0-9]{64}$/;

/** @type {readonly ['amd64', 'arm64']} */
const architectures = ['amd64', 'arm64'];

/** @typedef {Record<typeof architectures[number], string>} PlatformDigests */

/**
 * @typedef {object} Registry
 * @property {(tag: string) => string | null} resolve タグから digest を取得する
 * @property {(hash: string) => ImageIndex} inspect イメージの構成を調べる
 * @property {(tag: string, hashes: string[]) => void} create タグを付けて公開する
 */

/**
 * GitHub Actions で指定した公開対象。
 *
 * @typedef {object} ReleaseInput
 * @property {string} tag Misskey の安定版 Git タグ
 * @property {string} sha タグが指すコミット SHA
 * @property {string} node 配布する Node.js の完全なバージョン
 * @property {boolean} rebuild Node.js の更新を目的とする手動再ビルドなら true
 */

/**
 * 準備時点の配布状況。公開直前に再照合し、途中で別のイメージに変わっていたら停止する。
 *
 * @typedef {object} PublicationState
 * @property {string | null} current Misskey のバージョンタグ（例 `2026.12.0`）が指す digest。初回公開時は null
 * @property {string | null} previous 配布中の Node.js のバージョン。初回公開時は null
 * @property {string | null} target 更新先の固定タグが既に存在する場合の digest
 * @property {Partial<PlatformDigests>} parts 再利用できる固定イメージの内訳。新規ビルド時は空
 */

/** @typedef {ReleaseInput & PublicationState} ReleasePlan */

/**
 * Node.js のパッチバージョンまで指定した固定タグを組み立てる。
 *
 * @param {string} tag Misskey のバージョン
 * @param {string} node Node.js のバージョン
 * @returns {string} 例 `2026.12.0--node-26.15.1`
 */
const fixed = (tag, node) => `${tag}--node-${node}`;

/**
 * 同じ Node.js メジャー系列の更新に追従するタグを組み立てる。
 *
 * @param {string} tag Misskey のバージョン
 * @param {string} node Node.js のバージョン
 * @returns {string} 例 `2026.12.0--node-26`
 */
const major = (tag, node) => fixed(tag, node.split('.')[0]);

/**
 * コマンドを実行し、標準出力の前後の空白を取り除く。
 *
 * @param {string} file 実行ファイル名
 * @param {...string} args コマンド引数
 * @returns {string}
 */
function command(file, ...args) {
	return execFileSync(file, args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
}

/**
 * ワークフローの実行元リポジトリから GitHub REST API で情報を取得する。
 *
 * @template T
 * @param {string} path リポジトリからの相対パス
 * @returns {T} JSON レスポンス
 */
function github(path) {
	return JSON.parse(command('gh', 'api', `repos/${process.env.GITHUB_REPOSITORY}/${path}`));
}

/**
 * 公開済みの安定版であることを確認し、Git タグが指すコミットを解決する。
 * 手動再ビルドの場合だけ、対象が最新安定版であることも確認する。
 *
 * @param {string} tag Misskey の Git タグ
 * @param {boolean} rebuild 手動再ビルドかどうか
 * @returns {string} コミット SHA
 */
function releaseSha(tag, rebuild) {
	assert.match(tag, stable);

	/** @type {{ draft: boolean, prerelease: boolean, tag_name: string }} */
	const release = github(rebuild ? 'releases/latest' : `releases/tags/${tag}`);
	assert(!release.draft && !release.prerelease && release.tag_name === tag,
		rebuild ? 'Expected the latest stable release' : 'Expected a published stable release');

	/** @type {{ sha: string }} */
	const { sha } = github(`commits/refs/tags/${tag}`);
	assert.match(sha, /^[a-f0-9]{40}$/);

	return sha;
}

/**
 * 指定コミットのファイルを GitHub から取得し、Base64 をデコードする。
 *
 * @param {string} path リポジトリルートからの相対パス
 * @param {string} sha コミット SHA
 * @returns {string} ファイルの内容
 */
function sourceFile(path, sha) {
	return Buffer.from(github(`contents/${path}?ref=${sha}`).content, 'base64').toString();
}

/**
 * Buildx の検査結果のうち、配布対象の照合に使う項目。
 *
 * @typedef {{ platform: { os: string, architecture: string }, digest: string }} PlatformManifest
 * @typedef {{ config: { Labels: Record<string, string>, Env: string[] } }} PlatformImage
 *
 * @typedef {object} ImageIndex
 * @property {{ manifests: PlatformManifest[] }} manifest
 * @property {Record<string, PlatformImage>} images プラットフォーム別の設定
 */

/**
 * 配布先のイメージに対するタグの照会・作成操作をまとめる。
 *
 * @param {string} image タグを含まないイメージ名（例 `misskey/misskey`）
 * @returns {Registry}
 */
export function registry(image) {
	/**
	 * Docker Buildx の imagetools サブコマンドを実行する。
	 *
	 * @param {...string} args サブコマンドと引数
	 * @returns {string} 標準出力
	 */
	const tools = (...args) => command('docker', 'buildx', 'imagetools', ...args);

	/**
	 * タグまたは digest で指定したイメージから検査結果の一項目を取り出す。
	 *
	 * @template T
	 * @param {string} ref イメージの参照先
	 * @param {'Manifest' | 'Image'} field 取得する項目
	 * @returns {T} 検査結果の JSON を解析した値
	 */
	function inspect(ref, field) {
		return JSON.parse(tools('inspect', ref, '--format', `{{json .${field}}}`));
	}

	return {
		/**
		 * タグが指す digest を取得する。通信や認証の失敗は呼び出し元へ伝える。
		 *
		 * @param {string} tag Docker タグ
		 * @returns {string | null} タグが存在しないと確認できた場合だけ null
		 */
		resolve(tag) {
			const ref = `${image}:${tag}`;

			try {
				/** @type {{ digest: string }} */
				const manifest = inspect(ref, 'Manifest');
				assert.match(manifest.digest, digest);

				return manifest.digest;
			} catch (error) {
				// 照会に失敗しただけで固定タグを上書きしないよう、エラーの種類を限定する。
				if (/** @type {{ stderr?: string }} */ (error).stderr?.trim().endsWith(`${ref}: not found`)) {
					return null;
				}

				throw error;
			}
		},

		/**
		 * 同じ digest からマニフェストと各アーキテクチャの設定を取得する。
		 *
		 * @param {string} hash イメージインデックスの digest
		 * @returns {ImageIndex}
		 */
		inspect(hash) {
			const ref = `${image}@${hash}`;

			return { manifest: inspect(ref, 'Manifest'), images: inspect(ref, 'Image') };
		},

		/**
		 * 既存のインデックスを別のタグに複製するか、各アーキテクチャのイメージをまとめて公開する。
		 *
		 * @param {string} tag 公開先の Docker タグ
		 * @param {string[]} hashes 既存インデックスの digest 1 件、または各イメージの digest
		 * @returns {void}
		 */
		create(tag, hashes) {
			console.log('Publishing', tag, hashes);
			tools('create', '-t', `${image}:${tag}`, ...hashes.map(hash => `${image}@${hash}`));
		},
	};
}

/** @typedef {{ node: string, parts: PlatformDigests }} ImageDescription */

/**
 * amd64 と arm64 が指定コミットから作られ、同じ Node.js を使っていることを確認する。
 *
 * @param {ImageIndex} index Buildx で取得した検査結果
 * @param {string} sha 期待するコミット SHA
 * @returns {ImageDescription} Node.js のバージョンと各イメージの digest
 */
export function describe({ manifest, images }, sha) {
	assert.equal(manifest.manifests.length, architectures.length);

	const parts = /** @type {PlatformDigests} */ ({});
	let node;

	for (const arch of architectures) {
		const platform = /** @type {PlatformManifest} */ (manifest.manifests.find(m =>
			m.platform?.os === 'linux' && m.platform.architecture === arch));
		assert.match(platform?.digest, digest);
		parts[arch] = platform.digest;

		const { config } = images[`linux/${arch}`];
		assert.equal(config.Labels['org.opencontainers.image.revision'], sha);

		const value = /** @type {string} */ (
			config.Env.find(s => s.startsWith('NODE_VERSION='))?.split('=')[1]
		);
		assert.match(value, version);
		node ??= value;
		assert.equal(value, node);
	}

	return /** @type {ImageDescription} */ ({ node, parts });
}

/**
 * 配布中の版と更新先の固定タグを照合し、ビルドが必要か判断する。
 * 途中で停止した公開を再開するときは、固定タグのイメージを再検証に回す。
 *
 * @param {Registry} store 配布先レジストリ
 * @param {ReleaseInput} input 公開対象
 * @returns {ReleasePlan} ビルドと公開に引き継ぐ情報
 */
export function plan(store, { tag, sha, node, rebuild }) {
	assert.match(tag, stable);
	assert.match(node, version);

	const current = store.resolve(tag);
	const target = store.resolve(fixed(tag, node));
	const previous = current && describe(store.inspect(current), sha).node;

	if (rebuild) {
		assert(current, 'The stable release has not been published yet');
		assert(
			node.localeCompare(/** @type {string} */ (previous), 'en', { numeric: true }) > 0 || current === target,
			'Expected a newer Node.js version or a retry of the pinned image',
		);
	} else {
		assert(!current || current === target, 'Refusing to replace an existing stable image on release');
	}

	const candidate = /** @type {ImageDescription | null} */ (
		target && describe(store.inspect(target), sha)
	);

	if (candidate) {
		assert.equal(candidate.node, node);
	}

	return { tag, sha, node, rebuild, current, previous, target, parts: candidate?.parts ?? {} };
}

/**
 * 共有タグの巻き戻しを防ぐため、配布中の Misskey のバージョンをラベルから読み取る。
 *
 * @param {Registry} store 配布先レジストリ
 * @param {string} hash 共有タグが指す digest
 * @returns {string} 両アーキテクチャで一致した Misskey のバージョン
 */
function publishedVersion(store, hash) {
	const { images } = store.inspect(hash);
	const versions = architectures.map(arch => images[`linux/${arch}`].config.Labels['org.opencontainers.image.version']);

	assert.match(versions[0], stable);
	assert.equal(versions[0], versions[1]);

	return versions[0];
}

/**
 * 起動試験を通過したイメージに固定タグを付け、配布タグを順に切り替える。
 *
 * @param {Registry} store 配布先レジストリ
 * @param {ReleasePlan} release 準備時点の公開対象と配布状況
 * @param {PlatformDigests} parts 起動試験を通過した各イメージの digest
 * @param {(tag: string, rebuild: boolean) => string} [resolveSha] 公開直前に Git タグを再照合する関数
 * @returns {string} 公開したイメージインデックスの digest
 */
export function publish(store, release, parts, resolveSha = releaseSha) {
	const { tag, sha, node, rebuild, current, previous, target } = release;
	const [year, month] = tag.split('.');
	const shared = [`${year}.${month}`, year, 'latest'];
	const aliases = [major(tag, node), `${tag}--node`, ...shared, tag];
	const pin = fixed(tag, node);

	for (const arch of architectures) {
		assert.match(parts[arch], digest);
	}

	assert.notEqual(parts.amd64, parts.arm64);

	if (target) {
		assert.deepEqual(parts, release.parts);
	}

	// 再開時に更新前のイメージを特定できるよう、Misskey のバージョンタグ（例 `2026.12.0`）は最後に切り替える。
	const before = new Map(aliases.map(alias => [alias, store.resolve(alias)]));
	assert.equal(before.get(tag), current);

	// 通常リリースで後続版の公開が先に済んでいた場合、その共有タグは更新対象から外す。
	/** @type {Map<string, string>} */
	const versions = new Map();

	for (const [alias, value] of before) {
		if (value && (value === current || value === target)) {
			continue;
		}

		if (!value && (!current || alias.includes('--node'))) {
			continue;
		}

		if (!rebuild && value && shared.includes(alias)) {
			if (!versions.has(value)) {
				versions.set(value, publishedVersion(store, value));
			}

			const comparison = /** @type {string} */ (versions.get(value)).localeCompare(tag, 'en', { numeric: true });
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

	assert.equal(store.resolve(pin), target);
	assert.equal(resolveSha(tag, rebuild), sha);

	// 固定タグ導入前のリリースでも、配布中のイメージを引き続き参照できるようにする。
	if (current) {
		const oldPin = fixed(tag, /** @type {string} */ (previous));
		const existing = store.resolve(oldPin);

		if (!existing) {
			store.create(oldPin, [current]);
		}

		assert.equal(store.resolve(oldPin), current);

		// メジャー更新の場合は、旧系列の最終ビルドも残す。
		const oldMajor = major(tag, /** @type {string} */ (previous));
		if (oldMajor !== major(tag, node)) {
			if (!store.resolve(oldMajor)) {
				store.create(oldMajor, [current]);
			}

			assert.equal(store.resolve(oldMajor), current);
		}
	}

	// 旧イメージの保存中に別の公開処理が固定タグを作った可能性があるため、作成直前に再確認する。
	if (!target) {
		assert.equal(store.resolve(pin), null, `Fixed tag appeared during publication: ${pin}`);
		store.create(pin, [parts.amd64, parts.arm64]);
	}

	const hash = /** @type {string} */ (store.resolve(pin));
	assert.match(hash, digest);

	if (target) {
		assert.equal(hash, target);
	}

	assert.deepEqual(describe(store.inspect(hash), sha), { node, parts });

	// 公開対象と各タグの参照先が変わっていないことを確認しながら切り替える。
	assert.equal(resolveSha(tag, rebuild), sha);

	for (const [alias, value] of before) {
		if (value === hash) {
			continue;
		}

		assert.equal(store.resolve(alias), value, `Tag changed during publication: ${alias}`);
		store.create(alias, [hash]);
	}

	for (const alias of [pin, ...before.keys()]) {
		assert.equal(store.resolve(alias), hash);
	}

	return hash;
}

/**
 * GitHub Actions のイベントと入力値から公開対象を決め、後続ジョブに出力する。
 *
 * @param {Registry} store 配布先レジストリ
 * @returns {void}
 */
function prepare(store) {
	const {
		GITHUB_REF_TYPE, GITHUB_REF_NAME, GITHUB_SHA,
		STABLE_TAG, NODE_VERSION,
	} = /** @type {Record<string, string>} */ (process.env);

	const rebuild = Boolean(STABLE_TAG || NODE_VERSION);
	const tag = rebuild ? STABLE_TAG : GITHUB_REF_NAME;

	if (rebuild) {
		assert(GITHUB_REF_TYPE === 'branch' && GITHUB_REF_NAME === process.env.DEFAULT_BRANCH);
		assert.match(NODE_VERSION, version);
	} else if (GITHUB_REF_TYPE !== 'tag' || !stable.test(tag)) {
		// ブランチとプレリリースのタグ生成は従来どおり metadata-action に任せる。
		return;
	}

	const sha = releaseSha(tag, rebuild);

	if (!rebuild) {
		assert.equal(sha, GITHUB_SHA);
	}

	assert.equal(JSON.parse(sourceFile('package.json', sha)).version, tag);

	// リリース時の Dockerfile からディストリビューションの指定を引き継ぐ。
	const [, original, variant] = sourceFile('Dockerfile', sha)
		.match(/^ARG NODE_VERSION=(\d+\.\d+\.\d+)(-[a-z0-9-]+)$/m) ?? [];
	assert.match(original, version);

	const node = rebuild ? NODE_VERSION : original;
	const release = plan(store, { tag, sha, node, rebuild });

	appendFileSync(
		/** @type {string} */ (process.env.GITHUB_OUTPUT),
		`release=${JSON.stringify({ ...release, base: node + variant })}\n`,
	);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
	const store = registry(/** @type {string} */ (process.env.REGISTRY_IMAGE));

	if (process.argv[2] === 'prepare') {
		prepare(store);
	} else {
		assert.equal(process.argv[2], 'publish');

		/** @type {ReleasePlan} */
		const release = JSON.parse(/** @type {string} */ (process.env.RELEASE));

		const parts = /** @type {PlatformDigests} */ (Object.fromEntries(
			architectures.map(arch => [arch, readFileSync(`/tmp/digests/${arch}`, 'utf8').trim()]),
		));

		const hash = publish(store, release, parts);

		appendFileSync(
			/** @type {string} */ (process.env.GITHUB_STEP_SUMMARY),
			`${release.tag} (${release.sha}), Node.js ${release.node}\n\n${release.current ?? 'Initial release'} → ${hash}\n`,
		);
	}
}
