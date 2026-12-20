/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */

function twoDigits(value: number): string {
	return value.toString().padStart(2, '0');
}

export function formatLocalTime(date: Date, separator = ':'): string {
	return [date.getHours(), date.getMinutes(), date.getSeconds()].map(twoDigits).join(separator);
}

export function formatDateTimeForFilename(date: Date): string {
	const year = date.getFullYear().toString().padStart(4, '0');
	return [year, twoDigits(date.getMonth() + 1), twoDigits(date.getDate()), formatLocalTime(date, '-')].join('-');
}
