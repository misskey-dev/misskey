/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import tinycolor from 'tinycolor2';

/**
 * チャンネルの色を `#rrggbb` 形式に正規化する。色として解釈できない値は `#000000` になる
 */
export function safeChannelColor(color: string): string {
	return tinycolor(color).toHexString();
}
