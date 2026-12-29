/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import { describe, expect, test } from 'vitest';
import { negotiateMediaType } from '@/server/negotiate-media-type.js';

describe('negotiateMediaType', () => {
	const html = 'text/html';
	const activity = 'application/activity+json; charset=utf-8';
	const ld = 'application/ld+json; profile="https://www.w3.org/ns/activitystreams"; charset=utf-8';

	test.each([
		{ accept: undefined, expected: html },
		{ accept: '', expected: html },
		{ accept: '*/*', expected: html },
		{ accept: 'application/activity+json, */*', expected: activity },
		{ accept: 'text/html;q=0.5, application/activity+json', expected: activity },
		{ accept: 'application/ld+json; profile="https://www.w3.org/ns/activitystreams"', expected: ld },
		{ accept: 'application/ld+json; profile="other"', expected: undefined },
		{ accept: 'text/html;q=0, application/*;q=0', expected: undefined },
		{ accept: 'image/png', expected: undefined },
	])('Accept: $accept → $expected', ({ accept, expected }) => {
		expect(negotiateMediaType({ headers: { accept } }, [html, activity, ld])).toBe(expected);
	});
});
