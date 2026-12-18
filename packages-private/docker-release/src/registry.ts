/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import type { ImageIndex, Registry } from './types.ts';

export const digestPattern = /^sha256:[a-f0-9]{64}$/;

/** Docker Buildx の imagetools を実行し、失敗時は呼び出し元で標準エラーを確認できるようにする。 */
function imagetools(...args: string[]): string {
	return execFileSync('docker', ['buildx', 'imagetools', ...args], {
		encoding: 'utf8',
		stdio: ['ignore', 'pipe', 'pipe'],
	}).trim();
}

/** Buildx が返すマニフェストまたはプラットフォーム別の設定を読み込む。 */
function inspect<T>(ref: string, field: 'Manifest' | 'Image'): T {
	return JSON.parse(imagetools('inspect', ref, '--format', `{{json .${field}}}`));
}

/** タグの不存在が明示された場合だけ null を返す。通信・認証エラー時は公開を止める。 */
function resolveDigest(ref: string): string | null {
	try {
		const { digest } = inspect<{ digest: string }>(ref, 'Manifest');
		assert.match(digest, digestPattern);

		return digest;
	} catch (error) {
		if (error instanceof Error && 'stderr' in error && typeof error.stderr === 'string') {
			if (error.stderr.trim().endsWith(`${ref}: not found`)) {
				return null;
			}
		}

		throw error;
	}
}

/** すべての照会と書き込みを指定された配布先に限定する。 */
export function registry(image: string): Registry {
	return {
		resolve(tag) {
			return resolveDigest(`${image}:${tag}`);
		},

		/** 検査中にタグが移動しても同じイメージを参照できるよう digest を使う。 */
		inspect(digest): ImageIndex {
			const ref = `${image}@${digest}`;

			return {
				manifest: inspect(ref, 'Manifest'),
				images: inspect(ref, 'Image'),
			};
		},

		/** 既存のインデックスを複製するか、両アーキテクチャのイメージをまとめて公開する。 */
		create(tag, digests) {
			console.log('Publishing', tag, digests);
			const sources = digests.map(digest => `${image}@${digest}`);

			imagetools('create', '-t', `${image}:${tag}`, ...sources);
		},
	};
}
