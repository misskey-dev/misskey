/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import { dateTimeFormat } from '@@/js/intl-const.js';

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
		const v = value as MkDateTimeInputDateTimeObject;
		const date = new Date(
			v.year,
			v.month - 1,
			v.date,
			v.hour,
			v.minute,
		);
		return dateTimeFormat.format(date);
	}

	return null;
}
