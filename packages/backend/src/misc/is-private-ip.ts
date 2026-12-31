/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import ipaddr from 'ipaddr.js';

// IPv4互換IPv6アドレス (RFC 4291で廃止済み)
const ipv4CompatibleRange = ipaddr.IPv6.parseCIDR('::/96');

/**
 * 接続を拒否すべき (公開ユニキャストではない) IPアドレスかどうかを判定する
 * @param ip IPアドレス
 * @param allowedPrivateNetworks 例外的に許可するネットワーク (CIDR表記)
 */
export function isPrivateIp(ip: string, allowedPrivateNetworks?: readonly string[] | null): boolean {
	const parsedIp = ipaddr.parse(ip);

	for (const net of allowedPrivateNetworks ?? []) {
		const cidr = ipaddr.parseCIDR(net);
		if (cidr[0].kind() === parsedIp.kind() && parsedIp.match(cidr)) {
			return false;
		}
	}

	// ipaddr.jsのrange()は、IPv4互換アドレスを表記やバージョンによってunicastと判定するため、個別に拒否する
	if (parsedIp instanceof ipaddr.IPv6 && parsedIp.match(ipv4CompatibleRange)) {
		return true;
	}

	return parsedIp.range() !== 'unicast';
}
