/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */

export class EmojiUpdateError extends Error {
	constructor() {
		super('emoji update failed');
	}
}
