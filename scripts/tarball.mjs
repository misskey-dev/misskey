/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import { glob, mkdir } from 'node:fs/promises';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import walk from 'ignore-walk';
import { create } from 'tar';
import meta from '../package.json' with { type: "json" };

const cwd = fileURLToPath(new URL('..', import.meta.url));
const ignore = [
	'**/.git/**/*',
	'**/*ignore',
	'**/.gitmodules',
	// Exclude files you don't want to include in the tarball here
];

export async function buildTarball() {
	const mkdirPromise = mkdir(resolve(cwd, 'built', 'tarball'), { recursive: true });
	const patterns = await walk({ path: cwd, ignoreFiles: ['.gitignore'] });

	const entries = [];
	for await (const entry of glob(patterns, { cwd, ignore, dot: true })) {
		entries.push(entry);
	}

	await mkdirPromise;

	await create({
		cwd,
		gzip: true,
		file: resolve(cwd, 'built', 'tarball', `misskey-${meta.version}.tar.gz`),
	}, entries);
}
