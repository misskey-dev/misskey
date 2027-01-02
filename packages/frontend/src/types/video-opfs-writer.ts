/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import type { StreamTargetChunk } from 'mediabunny';

export type VideoOpfsRequest = {
	type: 'init';
	folderName: string;
	fileName: string;
} | {
	type: 'write';
	chunk: StreamTargetChunk;
} | {
	type: 'close';
};

/** リクエスト1件につき必ず1件、リクエストと同じ順序で返る */
export type VideoOpfsResponse = {
	success: true;
} | {
	success: false;
	error: string;
};
