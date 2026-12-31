/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import { describe, expect, test } from 'vitest';
import { isPrivateIp } from '@/misc/is-private-ip.js';

describe('isPrivateIp', () => {
	test.each([
		'8.8.8.8',
		'2606:4700:4700::1111',
		'2001:4860:4860::8888',
	])('公開アドレスを許可する: %s', (ip) => {
		expect(isPrivateIp(ip)).toBe(false);
	});

	test.each([
		'127.0.0.1',
		'10.0.0.1',
		'169.254.169.254',
		'::',
		'::1',
		'fe80::1',
		'fc00::1',
		'::ffff:127.0.0.1',
		'::ffff:8.8.8.8',
	])('公開ユニキャストではないアドレスを拒否する: %s', (ip) => {
		expect(isPrivateIp(ip)).toBe(true);
	});

	// 同じアドレスのドット区切り表記と16進表記
	test.each([
		'::127.0.0.1',
		'::7f00:1',
		'0:0:0:0:0:0:7f00:1',
		'::8.8.8.8',
		'::808:808',
	])('IPv4互換IPv6アドレスを表記によらず拒否する: %s', (ip) => {
		expect(isPrivateIp(ip)).toBe(true);
	});

	test('::/96 のすぐ外側のアドレスは巻き込まない', () => {
		expect(isPrivateIp('::1:0:0')).toBe(false);
	});

	describe('allowedPrivateNetworks', () => {
		// 設定ファイルで値を省略するとnullになる
		test.each([null, undefined])('未設定 (%s) なら例外的な許可なしで判定する', (networks) => {
			expect(isPrivateIp('127.0.0.1', networks)).toBe(true);
			expect(isPrivateIp('8.8.8.8', networks)).toBe(false);
		});

		test('一致するアドレスを許可する', () => {
			expect(isPrivateIp('127.0.0.1', ['10.0.0.0/8', '127.0.0.1/32'])).toBe(false);
			expect(isPrivateIp('fc00::1', ['127.0.0.1/32', 'fc00::/7'])).toBe(false);
			expect(isPrivateIp('::7f00:1', ['::/96'])).toBe(false);
		});

		test('一致しないアドレスは拒否する', () => {
			expect(isPrivateIp('127.0.0.2', ['127.0.0.1/32'])).toBe(true);
		});

		test('IPv4の許可設定はIPv4互換IPv6アドレスに適用されない', () => {
			expect(isPrivateIp('::127.0.0.1', ['127.0.0.1/32'])).toBe(true);
			expect(isPrivateIp('::7f00:1', ['127.0.0.1/32'])).toBe(true);
		});
	});
});
