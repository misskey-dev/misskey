/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import { escapeHtml } from '@/misc/escape-html.js';

// メールクライアントの多くは <style> を無視・削除するため、スタイルはすべて style 属性に直接書く。
// インライン化できない擬似クラス (:hover) のみ <style> に残す。
// @kitajs/html は属性値の " しかエスケープしないため、URL 属性は escapeHtml を通して & などもエスケープする。

export const emailLinkStyle = 'text-decoration: none; color: #86b300;';

const styles = {
	html: 'background: #eee;',
	body: 'padding: 16px; margin: 0; font-family: sans-serif; font-size: 14px;',
	main: 'max-width: 500px; margin: 0 auto; background: #fff; color: #555;',
	header: 'padding: 32px; background: #86b300;',
	logo: 'max-width: 128px; max-height: 28px; vertical-align: bottom;',
	article: 'padding: 32px;',
	title: 'margin: 0 0 1em 0;',
	footer: 'padding: 32px; border-top: solid 1px #eee;',
	nav: 'box-sizing: border-box; max-width: 500px; margin: 16px auto 0 auto; padding: 0 32px;',
	navLink: 'text-decoration: none; color: #888;',
} as const;

export function EmailTemplate(props: {
	subject: string;
	logoUrl: string;
	/** sanitize-html でサニタイズ済みの HTML */
	sanitizedBodyHtml: string;
	emailSettingUrl: string;
	instanceUrl: string;
	instanceHost: string;
}): string {
	// 変数名をsafeで始めることでエラーをスキップ
	const safeBodyHtml = props.sanitizedBodyHtml;

	return (
		<>
			{'<!doctype html>'}
			<html style={styles.html}>
				<head>
					<meta charset="utf-8" />
					<title safe>{props.subject}</title>
					<style>{'a:hover { text-decoration: underline; }'}</style>
				</head>
				<body style={styles.body}>
					<main style={styles.main}>
						<header style={styles.header}>
							<img src={escapeHtml(props.logoUrl)} style={styles.logo} />
						</header>
						<article style={styles.article}>
							<h1 style={styles.title} safe>{props.subject}</h1>
							<div>{safeBodyHtml}</div>
						</article>
						<footer style={styles.footer}>
							<a href={escapeHtml(props.emailSettingUrl)} style={emailLinkStyle}>Email setting</a>
						</footer>
					</main>
					<nav style={styles.nav}>
						<a href={escapeHtml(props.instanceUrl)} style={styles.navLink} safe>{props.instanceHost}</a>
					</nav>
				</body>
			</html>
		</>
	) as string;
}
