/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import { describe, expect, test } from 'vitest';
import { compareRedisStreamIds } from '@/misc/redis-stream-id.js';

describe('compareRedisStreamIds', () => {
	test('同一ミリ秒でシーケンスの桁数が異なっても数値として比較する', () => {
		expect(compareRedisStreamIds('1700000000000-9', '1700000000000-10')).toBe(-1);
		expect(compareRedisStreamIds('1700000000000-10', '1700000000000-9')).toBe(1);
	});

	test('時刻部分が異なる場合はシーケンスより時刻を優先する', () => {
		expect(compareRedisStreamIds('1700000000000-99', '1700000000001-0')).toBe(-1);
		expect(compareRedisStreamIds('999-5', '1000-0')).toBe(-1);
	});

	test('64bit のシーケンスを精度を失わずに比較する', () => {
		expect(compareRedisStreamIds('1-18446744073709551614', '1-18446744073709551615')).toBe(-1);
	});

	test('同じ ID は 0 を返す', () => {
		expect(compareRedisStreamIds('1700000000000-10', '1700000000000-10')).toBe(0);
	});
});
