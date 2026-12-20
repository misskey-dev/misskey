/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import { dateTimeFormat } from '@@/js/intl-const.js';
import { i18n } from '@/i18n.js';

export interface MkDateTimeInputDateObject {
	year: number;
	month: number;
	date: number;
}

export interface MkDateTimeInputTimeObject {
	hour: number;
	minute: number;
}

export interface MkDateTimeInputDateTimeObject extends MkDateTimeInputDateObject, MkDateTimeInputTimeObject {}

export type MkDateTimeInputType = 'date' | 'time' | 'datetime';

export type MkDateTimeInputValue<T extends MkDateTimeInputType> =
	T extends 'date'
		? MkDateTimeInputDateObject
	: T extends 'time'
		? MkDateTimeInputTimeObject
	: T extends 'datetime'
		? MkDateTimeInputDateTimeObject
	: never;

export function formatDateTimeInputValue<T extends MkDateTimeInputType>(type: T, value: MkDateTimeInputValue<T> | null): string | null {
	if (value == null) {
		return null;
	}

	if (type === 'date') {
		const v = value as MkDateTimeInputDateObject;
		return `${v.year.toString().padStart(4, '0')}/${v.month.toString().padStart(2, '0')}/${v.date.toString().padStart(2, '0')}`;
	} else if (type === 'time') {
		const v = value as MkDateTimeInputTimeObject;
		return `${v.hour.toString().padStart(2, '0')}:${v.minute.toString().padStart(2, '0')}`;
	} else if (type === 'datetime') {
		// new Date(y, ...) は y が 0〜99 のとき 1900 年代として解釈されるため dateTimeInputValueToDate を使う
		return dateTimeFormat.format(dateTimeInputValueToDate(value as MkDateTimeInputDateTimeObject));
	}

	return null;
}

export function dateToDateTimeInputValue<T extends MkDateTimeInputType>(type: T, date: Date): MkDateTimeInputValue<T> {
	const dateObject: MkDateTimeInputDateObject = {
		year: date.getFullYear(),
		month: date.getMonth() + 1,
		date: date.getDate(),
	};
	const timeObject: MkDateTimeInputTimeObject = {
		hour: date.getHours(),
		minute: date.getMinutes(),
	};

	if (type === 'date') {
		return dateObject as MkDateTimeInputValue<T>;
	} else if (type === 'time') {
		return timeObject as MkDateTimeInputValue<T>;
	} else {
		return { ...dateObject, ...timeObject } as MkDateTimeInputValue<T>;
	}
}

export function dateTimeInputValueToDate(value: MkDateTimeInputDateObject | MkDateTimeInputDateTimeObject): Date {
	const d = new Date(0);
	// new Date(y, m, d) は y が 0〜99 のとき 1900 年代として解釈されるため setFullYear を使う
	d.setFullYear(value.year, value.month - 1, value.date);
	d.setHours('hour' in value ? value.hour : 0, 'minute' in value ? value.minute : 0, 0, 0);
	return d;
}

/**
 * 'yyyy-MM-dd' 形式の文字列を入力欄の値に変換する
 * 不正な文字列の場合は null
 */
export function parseDateString(str: string | null | undefined): MkDateTimeInputDateObject | null {
	if (str == null) return null;
	const match = /^(\d{4,})-(\d{2})-(\d{2})$/.exec(str);
	if (match == null) return null;
	return {
		year: parseInt(match[1], 10),
		month: parseInt(match[2], 10),
		date: parseInt(match[3], 10),
	};
}

/**
 * 入力欄の値を 'yyyy-MM-dd' 形式の文字列に変換する
 */
export function toDateString(value: MkDateTimeInputDateObject): string {
	return `${value.year.toString().padStart(4, '0')}-${value.month.toString().padStart(2, '0')}-${value.date.toString().padStart(2, '0')}`;
}

export function isSameDateTimeInputValue<T extends MkDateTimeInputType>(a: MkDateTimeInputValue<T> | null | undefined, b: MkDateTimeInputValue<T> | null | undefined): boolean {
	if (a == null || b == null) return a === b;
	const x = a as Partial<MkDateTimeInputDateTimeObject>;
	const y = b as Partial<MkDateTimeInputDateTimeObject>;
	return x.year === y.year
		&& x.month === y.month
		&& x.date === y.date
		&& x.hour === y.hour
		&& x.minute === y.minute;
}

/**
 * 大小比較用の数値に変換する (time は 0:00 からの分、それ以外はローカル時刻の UNIX ミリ秒)
 */
function toComparableValue<T extends MkDateTimeInputType>(type: T, value: MkDateTimeInputValue<T>): number {
	if (type === 'time') {
		const v = value as MkDateTimeInputTimeObject;
		return v.hour * 60 + v.minute;
	}
	return dateTimeInputValueToDate(value as MkDateTimeInputDateObject | MkDateTimeInputDateTimeObject).getTime();
}

/**
 * 値が min / max の範囲内かどうか
 * null (未設定) は範囲内として扱う
 */
export function isDateTimeInputValueInRange<T extends MkDateTimeInputType>(
	type: T,
	value: MkDateTimeInputValue<T> | null,
	min?: MkDateTimeInputValue<T> | null,
	max?: MkDateTimeInputValue<T> | null,
): boolean {
	if (value == null) return true;
	const v = toComparableValue(type, value);
	if (min != null && v < toComparableValue(type, min)) return false;
	if (max != null && v > toComparableValue(type, max)) return false;
	return true;
}

/**
 * 範囲外の値を最も近い境界値に寄せる
 */
export function clampDateTimeInputValue<T extends MkDateTimeInputType>(
	type: T,
	value: MkDateTimeInputValue<T>,
	min?: MkDateTimeInputValue<T> | null,
	max?: MkDateTimeInputValue<T> | null,
): MkDateTimeInputValue<T> {
	const v = toComparableValue(type, value);
	if (min != null && v < toComparableValue(type, min)) return { ...min };
	if (max != null && v > toComparableValue(type, max)) return { ...max };
	return value;
}

/**
 * 指定できる範囲を案内するメッセージ
 */
export function getDateTimeInputRangeMessage<T extends MkDateTimeInputType>(
	type: T,
	min?: MkDateTimeInputValue<T> | null,
	max?: MkDateTimeInputValue<T> | null,
): string | null {
	const minText = min != null ? formatDateTimeInputValue(type, min) : null;
	const maxText = max != null ? formatDateTimeInputValue(type, max) : null;

	if (minText != null && maxText != null) {
		return i18n.tsx._dateTimeInput.outOfRangeMinMax({ min: minText, max: maxText });
	} else if (minText != null) {
		return i18n.tsx._dateTimeInput.outOfRangeMin({ min: minText });
	} else if (maxText != null) {
		return i18n.tsx._dateTimeInput.outOfRangeMax({ max: maxText });
	}
	return null;
}
