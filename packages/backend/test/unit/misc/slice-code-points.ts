/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import { describe, expect, test } from 'vitest';
import { sliceCodeUnits } from '@/misc/slice-code-points.js';

describe('sliceCodeUnits', () => {
	test('does not split a surrogate pair', () => {
		expect(sliceCodeUnits('a🌱b', 2)).toBe('a');
		expect(sliceCodeUnits('a🌱b', 3)).toBe('a🌱');
		expect(sliceCodeUnits('abc', 5)).toBe('abc');
	});
});
