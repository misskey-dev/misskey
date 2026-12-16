/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import { raw } from 'hono/utils/html';
import { comment, CommonPropsMinimum } from '@/server/web/views/_.js';
import type { MiMeta } from '@/models/Meta.js';

export function InfoCardPage(props: CommonPropsMinimum<{
	meta: MiMeta;
}>) {
	const doctypeTag = raw('<!DOCTYPE html>');
	const commentTag = raw(comment);
	const description = raw(props.meta.description ?? '');

	return (
		<>
			{doctypeTag}
			{commentTag}
			<html>
				<head>
					<meta charset="UTF-8" />
					<meta name="application-name" content="Misskey" />
					<meta name="viewport" content="width=device-width, initial-scale=1.0" />
					<title>{props.meta.name ?? props.config.url}</title>
					<link rel="stylesheet" href="/static-assets/misc/info-card.css" />
				</head>
				<body>
					<a id="a" href={props.config.url} target="_blank" rel="noopener noreferrer">
						<header id="banner" style={props.meta.bannerUrl != null ? `background-image: url(${props.meta.bannerUrl});` : ''}>
							<div id="title">{props.meta.name ?? props.config.url}</div>
						</header>
					</a>
					<div id="content">
						<div id="description">{description}</div>
					</div>
				</body>
			</html>
		</>
	);
}
