/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import { findPackageJSON } from 'node:module';
import { dirname } from 'node:path';

/**
 * 実行中のバックエンドパッケージのルートディレクトリ
 *
 * 自身から最も近い package.json の場所を使うので、次のどこから実行されても同じ書き方でアセットを参照できる
 * - `packages/backend/src` (ユニットテスト)
 * - `packages/backend/built`, `packages/backend/built-test` (開発時、E2Eテスト)
 * - `built/_backend_dist_/built` (production。scripts/build_dist.js が出力する)
 */
// eslint-disable-next-line @typescript-eslint/no-non-null-assertion
export const backendDir = dirname(findPackageJSON('.', import.meta.url)!);

/** バックエンドのアセット置き場。production 用の出力にはディレクトリごとコピーされる */
export const backendAssetsDir = `${backendDir}/assets`;
