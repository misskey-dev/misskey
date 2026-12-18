/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */

/**
 * Redis Stream ID (`<ms>-<seq>`) を数値として比較する
 * (文字列比較だと桁数の異なるシーケンス (例: `1-9` と `1-10`) の大小が逆転するため)
 * @returns a が小さければ負、等しければ 0、大きければ正
 */
export function compareRedisStreamIds(a: string, b: string): number {
	const [aTime, aSeq = '0'] = a.split('-');
	const [bTime, bSeq = '0'] = b.split('-');
	const timeDiff = BigInt(aTime) - BigInt(bTime);
	if (timeDiff !== 0n) return timeDiff < 0n ? -1 : 1;
	const seqDiff = BigInt(aSeq) - BigInt(bSeq);
	if (seqDiff !== 0n) return seqDiff < 0n ? -1 : 1;
	return 0;
}
