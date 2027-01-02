/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */

// バックエンドがHTMLに埋め込む変数 (packages/backend/src/server/web/views/base.tsx, base-embed.tsx)

/** Viteの開発サーバーを使用する場合はnull */
declare const CLIENT_ENTRY: string | null;
/** 埋め込みページでは定義されない */
declare const CLIENT_MODULE_PRELOADS: string[] | undefined;
declare const LANGS: string[];

declare module '*.css?inline' {
	const css: string;
	export default css;
}

declare module '*.tsx?html' {
	const html: string;
	export default html;
}
