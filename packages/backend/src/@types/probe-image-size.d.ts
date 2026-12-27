/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */

declare module 'probe-image-size/stream.js' {
	import type { Readable } from 'node:stream';

	type ProbeResult = {
		width: number;
		height: number;
		type: string;
		mime: string;
		wUnits: 'in' | 'mm' | 'cm' | 'pt' | 'pc' | 'px' | 'em' | 'ex';
		hUnits: 'in' | 'mm' | 'cm' | 'pt' | 'pc' | 'px' | 'em' | 'ex';
		orientation?: number;
	};

	function probeImageSize(src: Readable, keepOpen?: boolean): Promise<ProbeResult>;

	// eslint-disable-next-line import/no-default-export
	export { probeImageSize as default };
}
