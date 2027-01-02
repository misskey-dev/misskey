/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import { message } from '../shared/messages.js';
import type { MessageKey } from '../shared/messages.js';

function SmallButtonLink(props: { href?: string; id?: string; label: MessageKey }) {
	return (
		<>
			<a href={props.href} id={props.id}>
				<button class="button-small">
					<span class="button-label-small" {...message(props.label)}></span>
				</button>
			</a>
			<br />
		</>
	);
}

// ビルド時に評価されるため、実行時の値は参照できない
export default function ErrorPage() {
	return (
		<>
			<svg class="icon-warning" xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" stroke-width="2" stroke="currentColor" fill="none" stroke-linecap="round" stroke-linejoin="round">
				<path stroke="none" d="M0 0h24v24H0z" fill="none"></path>
				<path d="M12 9v2m0 4v.01"></path>
				<path d="M5 19h14a2 2 0 0 0 1.84 -2.75l-7.1 -12.25a2 2 0 0 0 -3.5 0l-7.1 12.25a2 2 0 0 0 1.75 2.75"></path>
			</svg>
			<h1 {...message('title')}></h1>
			<button class="button-big" onclick="location.reload(true);">
				<span class="button-label-big" {...message('reload')}></span>
			</button>
			<p><b {...message('solution')}></b></p>
			<p {...message('solution1')}></p>
			<p {...message('solution2')}></p>
			<p {...message('solution3')}></p>
			<p {...message('solution4')}></p>
			<details style="color: #86b300;">
				<summary {...message('otherOption')}></summary>
				<SmallButtonLink id="safeModeLink" label="otherOption4" />
				<SmallButtonLink href="/flush" label="otherOption1" />
				<SmallButtonLink href="/cli" label="otherOption2" />
				<SmallButtonLink href="/bios" label="otherOption3" />
			</details>
			<br />
			<div id="errors"></div>
		</>
	);
}
