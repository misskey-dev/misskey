/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */

/**
 * 先頭から length コードポイントを切り出す (スキーマの maxLength と同じ数え方)
 */
export function sliceCodePoints(str: string, length: number): string {
	let count = 0;
	let index = 0;
	for (const char of str) {
		if (count === length) break;
		count++;
		index += char.length;
	}
	return str.slice(0, index);
}

/**
 * 先頭から length コード単位を切り出す。境界でサロゲートペアを分断する場合はその文字を含めない
 */
export function sliceCodeUnits(str: string, length: number): string {
	if (str.length <= length) return str;
	const last = str.charCodeAt(length - 1);
	return str.slice(0, last >= 0xD800 && last <= 0xDBFF ? length - 1 : length);
}
