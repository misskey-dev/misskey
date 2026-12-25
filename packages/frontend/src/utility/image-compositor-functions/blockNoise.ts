/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import seedrandom from 'seedrandom';
import shader from './blockNoise.glsl';
import type { ImageEffectorUiDefinition } from '../image-effector/ImageEffector.js';
import { defineImageCompositorFunction } from '@/lib/ImageCompositor.js';
import { i18n } from '@/i18n.js';

export const fn = defineImageCompositorFunction<{
	amount: number;
	strength: number;
	width: number;
	height: number;
	channelShift: number;
	seed: number;
}>({
	shader,
	main: ({ gl, u, params, bindDataTexture }) => {
		const amount = Math.min(128, Math.max(0, Math.trunc(params.amount) || 0));
		gl.uniform1i(u.amount, amount);
		gl.uniform1f(u.channelShift, params.channelShift);
		gl.uniform2f(u.shiftSize, params.width, params.height);

		const rnd = seedrandom(params.seed.toString());
		const shifts = new Float32Array(Math.max(1, amount) * 4);
		for (let i = 0; i < amount; i++) {
			const offset = i * 4;
			shifts[offset] = rnd();
			shifts[offset + 1] = rnd();
			shifts[offset + 2] = (1 - (rnd() * 2)) * params.strength;
		}
		bindDataTexture(u.shifts, shifts);
	},
});

export const uiDefinition = {
	name: i18n.ts._imageEffector._fxs.glitch + ': ' + i18n.ts._imageEffector._fxs.blockNoise,
	params: {
		amount: {
			label: i18n.ts._imageEffector._fxProps.amount,
			type: 'number',
			default: 50,
			min: 1,
			max: 100,
			step: 1,
		},
		strength: {
			label: i18n.ts._imageEffector._fxProps.strength,
			type: 'number',
			default: 0.05,
			min: -1,
			max: 1,
			step: 0.01,
			toViewValue: v => Math.round(v * 100) + '%',
		},
		width: {
			label: i18n.ts.width,
			type: 'number',
			default: 0.05,
			min: 0.01,
			max: 1,
			step: 0.01,
			toViewValue: v => Math.round(v * 100) + '%',
		},
		height: {
			label: i18n.ts.height,
			type: 'number',
			default: 0.01,
			min: 0.01,
			max: 1,
			step: 0.01,
			toViewValue: v => Math.round(v * 100) + '%',
		},
		channelShift: {
			label: i18n.ts._imageEffector._fxProps.glitchChannelShift,
			type: 'number',
			default: 0,
			min: 0,
			max: 10,
			step: 0.01,
			toViewValue: v => Math.round(v * 100) + '%',
		},
		seed: {
			label: i18n.ts._imageEffector._fxProps.seed,
			type: 'seed',
			default: 100,
		},
	},
} satisfies ImageEffectorUiDefinition<typeof fn>;
