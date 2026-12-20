/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import RE2 from 're2';

const maxEntries = 256;
const maxPatternLength = 1024;
const cache = new Map<string, RE2>();

function getRe2(source: string, flags: string): RE2 {
	if (source.length + flags.length > maxPatternLength) return new RE2(source, flags);

	const key = JSON.stringify([source, flags]);
	const regex = cache.get(key) ?? new RE2(source, flags);

	// Refresh the insertion order on a cache hit.
	cache.delete(key);
	cache.set(key, regex);
	if (cache.size > maxEntries) {
		const oldest = cache.keys().next();
		if (!oldest.done) cache.delete(oldest.value);
	}

	return regex;
}

export function testRe2(source: string, flags: string, text: string): boolean {
	const regex = getRe2(source, flags);
	if (!regex.global && !regex.sticky) return regex.test(text);

	regex.lastIndex = 0;
	try {
		return regex.test(text);
	} finally {
		regex.lastIndex = 0;
	}
}
