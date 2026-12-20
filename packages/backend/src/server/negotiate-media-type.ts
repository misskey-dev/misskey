/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import Negotiator from 'negotiator';
import type { IncomingMessage } from 'node:http';

// 拡張子の変換に必要な mime-db を読み込まないよう、候補は MIME タイプで指定する
export function negotiateMediaType(request: Pick<IncomingMessage, 'headers'>, types: readonly [string, ...string[]]): string | undefined {
	// accepts と同様、Accept が空の場合もヘッダーがない場合と同じ扱いにする
	if (!request.headers.accept) return types[0];

	return new Negotiator(request).mediaType(types);
}
