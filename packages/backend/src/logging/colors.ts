/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */

export const logColors = {
	blue: [0, 0, 255],
	cyan: [0, 255, 255],
	gray: [128, 128, 128],
	green: [0, 128, 0],
	magenta: [255, 0, 255],
	orange: [255, 165, 0],
	red: [255, 0, 0],
	white: [255, 255, 255],
	yellow: [255, 255, 0],
} satisfies Record<string, [number, number, number]>;

export type LogColor = keyof typeof logColors;
