/*
 * SPDX-FileCopyrightText: Ebise Lutica and GitHub Contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 */

// package.json のバージョン表記を検査する。
// semver として不正だと compareVersions が例外になり、アップデート告知が出なくなる。
// 使い方: node scripts/check-version.mjs [タグ名]

import { readFileSync } from 'node:fs';

// 例: 2026.12.0-sh.1 / 2026.12.0-sh.2a / 2026.12.0-sh.1-beta.0 / 2026.12.0-beta.0-sh.1
const pre = '(?:-(?:alpha|beta|rc)\\.\\d+)?';
const pattern = new RegExp(`^\\d{4}\\.\\d{1,2}\\.\\d+${pre}-sh\\.\\d+[a-z]?${pre}$`);

const read = (path) => JSON.parse(readFileSync(new URL(`../${path}`, import.meta.url), 'utf8')).version;
const version = read('package.json');
const sdkVersion = read('packages/misskey-js/package.json');
const tag = process.argv[2];

const errors = [];
if (!pattern.test(version)) errors.push(`package.json のバージョン "${version}" が不正です (例: 2026.12.0-sh.1)`);
if (sdkVersion !== version) errors.push(`packages/misskey-js/package.json のバージョン "${sdkVersion}" が package.json の "${version}" と一致しません`);
if (tag !== undefined && tag !== `v${version}`) errors.push(`タグ "${tag}" が package.json のバージョンと一致しません (期待値: v${version})`);

if (errors.length > 0) {
	for (const error of errors) console.error(`::error::${error}`);
	process.exit(1);
}
console.log(`Version: OK (${version})`);
