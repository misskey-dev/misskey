/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import { raw } from 'hono/html';

// メールクライアントの多くは <style> を無視・削除するため、スタイルはすべて style 属性に直接書く。
// インライン化できない擬似クラス (:hover) のみ <style> に残す。
// hono/jsx は子要素と属性値をエスケープするため、URL 属性もそのまま渡してよい。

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
	return (
		<>
			{raw('<!doctype html>')}
			<html style={styles.html}>
				<head>
					<meta charset="utf-8" />
					<title>{props.subject}</title>
					<style>{'a:hover { text-decoration: underline; }'}</style>
				</head>
				<body style={styles.body}>
					<main style={styles.main}>
						<header style={styles.header}>
							<img src={props.logoUrl} style={styles.logo} />
						</header>
						<article style={styles.article}>
							<h1 style={styles.title}>{props.subject}</h1>
							<div dangerouslySetInnerHTML={{ __html: props.sanitizedBodyHtml }}></div>
						</article>
						<footer style={styles.footer}>
							<a href={props.emailSettingUrl} style={emailLinkStyle}>Email setting</a>
						</footer>
					</main>
					<nav style={styles.nav}>
						<a href={props.instanceUrl} style={styles.navLink}>{props.instanceHost}</a>
					</nav>
				</body>
			</html>
		</>
	).toString();
}
