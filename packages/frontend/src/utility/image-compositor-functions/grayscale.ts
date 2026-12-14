/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import shader from './grayscale.glsl';
import type { ImageEffectorUiDefinition } from '../image-effector/ImageEffector.js';
import { defineImageCompositorFunction } from '@/lib/ImageCompositor.js';
import { i18n } from '@/i18n.js';

export const fn = defineImageCompositorFunction<{
	strength: number;
}>({
	shader,
	main: ({ gl, u, params }) => {
		gl.uniform1f(u.strength, params.strength);
	},
});

export const uiDefinition = {
	name: i18n.ts._imageEffector._fxs.grayscale,
	params: {
		strength: {
			label: i18n.ts._imageEffector._fxProps.strength,
			type: 'number',
			default: 1,
			min: 0,
			max: 1,
			step: 0.01,
			toViewValue: v => Math.round(v * 100) + '%',
		},
	},
} satisfies ImageEffectorUiDefinition<typeof fn>;
