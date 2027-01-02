/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import { message } from '../shared/messages.js';

// ビルド時に評価されるため、実行時の値は参照できない
export default function ErrorPage() {
	return (
		<>
			<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" class="icon">
				<path stroke="none" d="M0 0h24v24H0z" fill="none" />
				<path d="M12 12m-9 0a9 9 0 1 0 18 0a9 9 0 1 0 -18 0" />
				<path d="M12 9v4" />
				<path d="M12 16v.01" />
			</svg>
			<div class="message" {...message('title')}></div>
			<div class="submessage" id="errorCode"></div>
			<button onclick="location.reload(!0)">
				<div {...message('reload')}></div>
			</button>
		</>
	);
}
