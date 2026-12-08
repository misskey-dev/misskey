/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import shader from './bloom.glsl';
import type { ImageEffectorUiDefinition } from '../image-effector/ImageEffector.js';
import { defineImageCompositorFunction } from '@/lib/ImageCompositor.js';
import { i18n } from '@/i18n.js';

export const fn = defineImageCompositorFunction<{
	threshold: number;
	strength: number;
	radius: number;
	additiveBlend: boolean;
}>({
	shader,
	main: ({ gl, u, params }) => {
		gl.uniform1f(u.threshold, params.threshold);
		gl.uniform1f(u.strength, params.strength);
		gl.uniform1f(u.radius, params.radius);
		gl.uniform1i(u.additiveBlend, params.additiveBlend ? 1 : 0);
	},
});

export const uiDefinition = {
	name: i18n.ts._imageEffector._fxs.bloom,
	params: {
		threshold: {
			label: i18n.ts._imageEffector._fxProps.threshold,
			type: 'number',
			default: 0.5,
			min: 0,
			max: 1,
			step: 0.01,
			toViewValue: v => Math.round(v * 100) + '%',
		},
		strength: {
			label: i18n.ts._imageEffector._fxProps.strength,
			type: 'number',
			default: 0.7,
			min: 0,
			max: 1,
			step: 0.01,
			toViewValue: v => Math.round(v * 100) + '%',
		},
		radius: {
			label: i18n.ts._imageEffector._fxProps.radius,
			type: 'number',
			default: 0.05,
			min: 0.01,
			max: 0.25,
			step: 0.005,
			toViewValue: v => (v * 100).toFixed(1) + '%',
		},
		additiveBlend: {
			label: i18n.ts._imageEffector._fxProps.additiveBlend,
			type: 'boolean',
			default: false,
		},
	},
} satisfies ImageEffectorUiDefinition<typeof fn>;
