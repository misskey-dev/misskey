/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { appendFileSync, readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

const stable = /^\d{4}\.(?:[1-9]|1[0-2])\.(?:0|[1-9]\d*)$/;
const version = /^(?:0|[1-9]\d{0,3})(?:\.(?:0|[1-9]\d{0,3})){2}$/;
const digest = /^sha256:[a-f0-9]{64}$/;
const architectures = ['amd64', 'arm64'];
const fixed = (tag, node) => `${tag}--node-${node}`;
const major = (tag, node) => fixed(tag, node.split('.')[0]);

function command(file, ...args) {
	return execFileSync(file, args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
}

function github(path) {
	return JSON.parse(command('gh', 'api', `repos/${process.env.GITHUB_REPOSITORY}/${path}`));
}

function releaseSha(tag, rebuild) {
	assert.match(tag, stable);
	const release = github(rebuild ? 'releases/latest' : `releases/tags/${tag}`);
	assert(!release.draft && !release.prerelease && release.tag_name === tag,
		rebuild ? 'Expected the latest stable release' : 'Expected a published stable release');
	const { sha } = github(`commits/refs/tags/${tag}`);
	assert.match(sha, /^[a-f0-9]{40}$/);
	return sha;
}

function sourceFile(path, sha) {
	return Buffer.from(github(`contents/${path}?ref=${sha}`).content, 'base64').toString();
}

export function registry(image) {
	const tools = (...args) => command('docker', 'buildx', 'imagetools', ...args);
	function inspect(ref, field) {
		return JSON.parse(tools('inspect', ref, '--format', `{{json .${field}}}`));
	}
	return {
		resolve(tag) {
			const ref = `${image}:${tag}`;
			try {
				const manifest = inspect(ref, 'Manifest');
				assert.match(manifest.digest, digest);
				return manifest.digest;
			} catch (error) {
				// Only an explicit missing reference permits creation of a fixed tag.
				if (error.stderr?.trim().endsWith(`${ref}: not found`)) return null;
				throw error;
			}
		},
		inspect(hash) {
			const ref = `${image}@${hash}`;
			return { manifest: inspect(ref, 'Manifest'), images: inspect(ref, 'Image') };
		},
		create(tag, hashes) {
			console.log('Publishing', tag, hashes);
			tools('create', '-t', `${image}:${tag}`, ...hashes.map(hash => `${image}@${hash}`));
		},
	};
}

export function describe({ manifest, images }, sha) {
	assert.equal(manifest.manifests.length, architectures.length);
	const parts = {};
	let node;
	for (const arch of architectures) {
		const platform = manifest.manifests.find(m => m.platform?.os === 'linux' && m.platform.architecture === arch);
		assert.match(platform?.digest, digest);
		parts[arch] = platform.digest;
		const { config } = images[`linux/${arch}`];
		assert.equal(config.Labels['org.opencontainers.image.revision'], sha);
		const value = config.Env.find(s => s.startsWith('NODE_VERSION='))?.split('=')[1];
		assert.match(value, version);
		node ??= value;
		assert.equal(value, node);
	}
	return { node, parts };
}

export function plan(store, { tag, sha, node, rebuild }) {
	assert.match(tag, stable);
	assert.match(node, version);
	const current = store.resolve(tag);
	const target = store.resolve(fixed(tag, node));
	const previous = current && describe(store.inspect(current), sha).node;
	if (rebuild) {
		assert(current, 'The stable release has not been published yet');
		assert(node.localeCompare(previous, 'en', { numeric: true }) > 0 || current === target,
			'Expected a newer Node.js version or a retry of the pinned image');
	} else {
		assert(!current || current === target, 'Refusing to replace an existing stable image on release');
	}
	const candidate = target && describe(store.inspect(target), sha);
	if (candidate) assert.equal(candidate.node, node);
	return { tag, sha, node, rebuild, current, previous, target, parts: candidate?.parts ?? {} };
}

// A regular release can finish after another release, including across a month/year boundary.
function publishedVersion(store, hash) {
	const { images } = store.inspect(hash);
	const versions = architectures.map(arch => images[`linux/${arch}`].config.Labels['org.opencontainers.image.version']);
	assert.match(versions[0], stable);
	assert.equal(versions[0], versions[1]);
	return versions[0];
}

export function publish(store, release, parts, resolveSha = releaseSha) {
	const { tag, sha, node, rebuild, current, previous, target } = release;
	const [year, month] = tag.split('.');
	const shared = [`${year}.${month}`, year, 'latest'];
	const aliases = [major(tag, node), `${tag}--node`, ...shared, tag];
	const pin = fixed(tag, node);
	for (const arch of architectures) assert.match(parts[arch], digest);
	assert.notEqual(parts.amd64, parts.arm64);
	if (target) assert.deepEqual(parts, release.parts);

	// Move the bare version last so an interrupted rebuild can resume from the old index.
	const before = new Map(aliases.map(alias => [alias, store.resolve(alias)]));
	assert.equal(before.get(tag), current);
	const versions = new Map();
	for (const [alias, value] of before) {
		if (value && (value === current || value === target)) continue;
		if (!value && (!current || alias.includes('--node'))) continue;
		if (!rebuild && value && shared.includes(alias)) {
			if (!versions.has(value)) versions.set(value, publishedVersion(store, value));
			const comparison = versions.get(value).localeCompare(tag, 'en', { numeric: true });
			if (comparison > 0) {
				before.delete(alias);
				continue;
			}
			if (comparison < 0 && !current) continue;
		}
		throw new Error(`Unexpected digest for ${alias}`);
	}
	assert.equal(store.resolve(pin), target);
	assert.equal(resolveSha(tag, rebuild), sha);
	if (current) {
		const oldPin = fixed(tag, previous);
		const existing = store.resolve(oldPin);
		if (!existing) store.create(oldPin, [current]);
		assert.equal(store.resolve(oldPin), current);
		// Preserve the last build on the old major, including on the first rebuild.
		const oldMajor = major(tag, previous);
		if (oldMajor !== major(tag, node)) {
			if (!store.resolve(oldMajor)) store.create(oldMajor, [current]);
			assert.equal(store.resolve(oldMajor), current);
		}
	}
	if (!target) {
		// Another publisher could have created it while we preserved the previous build.
		assert.equal(store.resolve(pin), null, `Fixed tag appeared during publication: ${pin}`);
		store.create(pin, [parts.amd64, parts.arm64]);
	}
	const hash = store.resolve(pin);
	assert.match(hash, digest);
	if (target) assert.equal(hash, target);
	assert.deepEqual(describe(store.inspect(hash), sha), { node, parts });
	assert.equal(resolveSha(tag, rebuild), sha);
	for (const [alias, value] of before) {
		if (value === hash) continue;
		assert.equal(store.resolve(alias), value, `Tag changed during publication: ${alias}`);
		store.create(alias, [hash]);
	}
	for (const alias of [pin, ...before.keys()]) assert.equal(store.resolve(alias), hash);
	return hash;
}

function prepare(store) {
	const { GITHUB_REF_TYPE, GITHUB_REF_NAME, GITHUB_SHA, STABLE_TAG, NODE_VERSION } = process.env;
	const rebuild = Boolean(STABLE_TAG || NODE_VERSION);
	const tag = rebuild ? STABLE_TAG : GITHUB_REF_NAME;
	if (rebuild) {
		assert(GITHUB_REF_TYPE === 'branch' && GITHUB_REF_NAME === process.env.DEFAULT_BRANCH);
		assert.match(NODE_VERSION, version);
	} else if (GITHUB_REF_TYPE !== 'tag' || !stable.test(tag)) {
		return; // Keep metadata-action's branch and prerelease handling.
	}
	const sha = releaseSha(tag, rebuild);
	if (!rebuild) assert.equal(sha, GITHUB_SHA);
	assert.equal(JSON.parse(sourceFile('package.json', sha)).version, tag);
	const [, original, variant] = sourceFile('Dockerfile', sha)
		.match(/^ARG NODE_VERSION=(\d+\.\d+\.\d+)(-[a-z0-9-]+)$/m) ?? [];
	assert.match(original, version);
	const node = rebuild ? NODE_VERSION : original;
	const release = plan(store, { tag, sha, node, rebuild });
	appendFileSync(process.env.GITHUB_OUTPUT, `release=${JSON.stringify({ ...release, base: node + variant })}\n`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
	const store = registry(process.env.REGISTRY_IMAGE);
	if (process.argv[2] === 'prepare') {
		prepare(store);
	} else {
		assert.equal(process.argv[2], 'publish');
		const release = JSON.parse(process.env.RELEASE);
		const parts = Object.fromEntries(architectures.map(arch =>
			[arch, readFileSync(`/tmp/digests/${arch}`, 'utf8').trim()]));
		const hash = publish(store, release, parts);
		appendFileSync(process.env.GITHUB_STEP_SUMMARY,
			`${release.tag} (${release.sha}), Node.js ${release.node}\n\n${release.current ?? 'Initial release'} → ${hash}\n`);
	}
}
