/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */

export const DEFAULT_CHANNEL_COLOR = '#86b300';

const channelColorRegexp = /^#(?:[0-9a-fA-F]{3}){1,2}$/;

/**
 * チャンネルの色として描画してよい値を返す。カラーコードとして解釈できない値は既定の色に置き換える
 */
export function safeChannelColor(color: string | null | undefined): string {
	return color != null && channelColorRegexp.test(color) ? color : DEFAULT_CHANNEL_COLOR;
}
