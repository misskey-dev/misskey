/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import { comment, defaultDescription } from '@/server/web/views/_.js';
import { Splash } from '@/server/web/views/_splash.js';
import type { CommonProps, ViteFiles } from '@/server/web/views/_.js';
import type { PropsWithChildren, Children } from '@kitajs/html';

/**
 * フロントエンドのエントリとその静的依存を modulepreload するインラインスクリプトを生成する。
 *
 * スクリプトは言語ごとに `/vite/{lang}/` 以下へ出力されるため、サーバー側では URL を確定できない。
 * そこで boot.js と同じ方法で言語を判定し、クライアント側で link 要素を挿入する。
 * (判定が boot.js とずれても無駄な取得が発生するだけで、動作には影響しない)
 *
 * 先行するスタイルシートの読み込み中はインラインスクリプトの実行がブロックされるため、
 * CSS の link より前に置くこと。
 */
function modulePreloadScript(files: ViteFiles, langs: string[]): string | null {
	if (files.entryJs == null) return null;
	const scripts = [files.entryJs, ...files.modulePreloads].filter(f => f.endsWith('.js'));
	return `(() => {
	try {
		const langs = ${JSON.stringify(langs)};
		let lang = localStorage.getItem('lang');
		if (lang == null || !langs.includes(lang)) {
			lang = langs.includes(navigator.language) ? navigator.language : (langs.find(x => x.split('-')[0] === navigator.language) ?? 'en-US');
		}
		for (const file of ${JSON.stringify(scripts)}) {
			const link = document.createElement('link');
			link.rel = 'modulepreload';
			link.href = '/vite/' + file.replace('scripts', lang);
			document.head.appendChild(link);
		}
	} catch { /* boot.js 側で処理されるため無視 */ }
})();`;
}

export function Layout(props: PropsWithChildren<CommonProps<{
	title?: string;
	noindex?: boolean;
	desc?: string;
	img?: string;
	serverErrorImageUrl?: string;
	infoImageUrl?: string;
	notFoundImageUrl?: string;
	metaJson?: string;
	clientCtxJson?: string;

	titleSlot?: Children;
	descSlot?: Children;
	metaSlot?: Children;
	ogSlot?: Children;
}>>) {
	const now = Date.now();

	// 変数名をsafeで始めることでエラーをスキップ
	const safeMetaJson = props.metaJson;
	const safeClientCtxJson = props.clientCtxJson;
	const safeModulePreloadScript = props.frontendViteFiles != null ? modulePreloadScript(props.frontendViteFiles, props.langs) : null;

	return (
		<>
			{'<!DOCTYPE html>'}
			{comment}
			<html>
				<head>
					<meta charset="UTF-8" />
					<meta name="application-name" content="Misskey" />
					<meta name="referer" content="origin" />
					<meta name="theme-color" content={props.themeColor ?? '#86b300'} />
					<meta name="theme-color-orig" content={props.themeColor ?? '#86b300'} />
					<meta property="og:site_name" content={props.instanceName || 'Misskey'} />
					<meta property="instance_url" content={props.instanceUrl} />
					<meta name="viewport" content="width=device-width, initial-scale=1, minimum-scale=1, maximum-scale=1, user-scalable=no, viewport-fit=cover" />
					<meta name="format-detection" content="telephone=no,date=no,address=no,email=no,url=no" />
					<link rel="icon" href={props.icon || '/favicon.ico'} />
					<link rel="apple-touch-icon" href={props.appleTouchIcon || '/apple-touch-icon.png'} />
					<link rel="manifest" href="/manifest.json" />
					<link rel="search" type="application/opensearchdescription+xml" title={props.title || 'Misskey'} href={`${props.config.url}/opensearch.xml`} />
					{props.serverErrorImageUrl != null ? <link rel="prefetch" as="image" href={props.serverErrorImageUrl} /> : null}
					{props.infoImageUrl != null ? <link rel="prefetch" as="image" href={props.infoImageUrl} /> : null}
					{props.notFoundImageUrl != null ? <link rel="prefetch" as="image" href={props.notFoundImageUrl} /> : null}

					{props.frontendViteFiles == null ? <script type="module" src="/vite/@vite/client"></script> : null}

					{safeModulePreloadScript != null ? <script>{safeModulePreloadScript}</script> : null}

					{(props.frontendViteFiles?.css ?? []).map((href) => (
						<link rel="stylesheet" href={`/vite/${href}`} />
					))}

					{props.titleSlot ?? <title safe>{props.title || 'Misskey'}</title>}

					{props.noindex ? <meta name="robots" content="noindex" /> : null}

					{props.descSlot ?? (props.desc != null ? <meta name="description" content={props.desc || defaultDescription} /> : null)}

					{props.metaSlot}

					{props.ogSlot ?? (
						<>
							<meta property="og:title" content={props.title || 'Misskey'} />
							<meta property="og:description" content={props.desc || defaultDescription} />
							{props.img != null ? <meta property="og:image" content={props.img} /> : null}
							<meta property="twitter:card" content="summary" />
						</>
					)}

					{props.frontendBootloaderCss != null ? <style safe>{props.frontendBootloaderCss}</style> : <link rel="stylesheet" href="/vite/loader/style.css" />}

					<script>
						const VERSION = '{props.version}';
						const CLIENT_ENTRY = {JSON.stringify(props.frontendViteFiles?.entryJs ?? null)};
						const LANGS = {JSON.stringify(props.langs)};
					</script>

					{safeMetaJson != null ? <script type="application/json" id="misskey_meta" data-generated-at={now}>{safeMetaJson}</script> : null}
					{safeClientCtxJson != null ? <script type="application/json" id="misskey_clientCtx" data-generated-at={now}>{safeClientCtxJson}</script> : null}

					{props.frontendBootloaderJs != null ? <script>{props.frontendBootloaderJs}</script> : <script src="/vite/loader/boot.js"></script>}
				</head>
				<body>
					<noscript>
						<p>
							JavaScriptを有効にしてください<br />
							Please turn on your JavaScript
						</p>
					</noscript>
					<Splash icon={props.icon} />
					{props.children}
				</body>
			</html>
		</>
	);
}

export { Layout as BasePage };

