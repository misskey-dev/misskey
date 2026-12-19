/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import shader from './colorAdjust.glsl';
import type { ImageEffectorUiDefinition } from '../image-effector/ImageEffector.js';
import { defineImageCompositorFunction } from '@/lib/ImageCompositor.js';
import { i18n } from '@/i18n.js';

// ホワイトバランスの基準色温度 (補正なし) と、スライダー端での補正量 (ミレッド)
// ミレッド (1e6 / K) は知覚的にほぼ等間隔になるため、スライダーとの対応に用いる
// ±100 ミレッドで約 3900K ～ 18600K 相当になる
const WHITE_BALANCE_REFERENCE_KELVIN = 6500;
const WHITE_BALANCE_MAX_MIRED_SHIFT = 100;

/**
 * 黒体放射の色度 (CIE 1931 xy) を返す
 * Kim et al. による Planckian locus の 3 次近似 (1667K ～ 25000K で有効)
 */
function planckianLocusXy(kelvin: number): [x: number, y: number] {
	const t = Math.min(Math.max(kelvin, 1667), 25000);
	const x = t <= 4000
		? -0.2661239e9 / t ** 3 - 0.2343589e6 / t ** 2 + 0.8776956e3 / t + 0.179910
		: -3.0258469e9 / t ** 3 + 2.1070379e6 / t ** 2 + 0.2226347e3 / t + 0.240390;
	const y = t <= 2222
		? -1.1063814 * x ** 3 - 1.34811020 * x ** 2 + 2.18555832 * x - 0.20219683
		: t <= 4000
			? -0.9549476 * x ** 3 - 1.37418593 * x ** 2 + 2.09137015 * x - 0.16748867
			: 3.0817580 * x ** 3 - 5.87338670 * x ** 2 + 3.75112997 * x - 0.37001483;
	return [x, y];
}

/** 黒体放射の色を線形 sRGB で返す (Y = 1) */
function planckianLinearRgb(kelvin: number): [r: number, g: number, b: number] {
	const [x, y] = planckianLocusXy(kelvin);
	const X = x / y;
	const Z = (1 - x - y) / y;
	return [
		3.2404542 * X - 1.5371385 - 0.4985314 * Z,
		-0.9692660 * X + 1.8760108 + 0.0415560 * Z,
		0.0556434 * X - 0.2040259 + 1.0572252 * Z,
	];
}

/**
 * ホワイトバランスのスライダー値 (-1 ～ 1) から、線形光で掛ける RGB ゲインを求める
 * 黒体軌跡に沿って色温度を動かすので、色温度に伴うグリーン/マゼンタ方向の変化 (色かぶり) も自然に追従する
 * 正で暖色 (低色温度の光で照らした色味)、負で寒色
 */
function getWhiteBalanceGain(value: number): [r: number, g: number, b: number] {
	if (value === 0) return [1, 1, 1];
	const kelvin = 1e6 / (1e6 / WHITE_BALANCE_REFERENCE_KELVIN + value * WHITE_BALANCE_MAX_MIRED_SHIFT);
	const target = planckianLinearRgb(kelvin);
	const reference = planckianLinearRgb(WHITE_BALANCE_REFERENCE_KELVIN);
	const gain = target.map((v, i) => v / reference[i]);
	// 無彩色の輝度が変わらないよう正規化する
	const luminance = 0.2126 * gain[0] + 0.7152 * gain[1] + 0.0722 * gain[2];
	return [gain[0] / luminance, gain[1] / luminance, gain[2] / luminance];
}

export const fn = defineImageCompositorFunction<{
	lightness: number;
	contrast: number;
	hue: number;
	brightness: number;
	saturation: number;
	whiteBalance: number;
}>({
	shader,
	main: ({ gl, u, params }) => {
		gl.uniform1f(u.brightness, params.brightness);
		gl.uniform1f(u.contrast, params.contrast);
		gl.uniform1f(u.hue, params.hue / 2);
		gl.uniform1f(u.lightness, params.lightness);
		gl.uniform1f(u.saturation, params.saturation);
		gl.uniform3fv(u.whiteBalanceGain, getWhiteBalanceGain(params.whiteBalance));
	},
});

export const uiDefinition = {
	name: i18n.ts._imageEffector._fxs.colorAdjust,
	params: {
		// 一般的な画像編集ソフトの非 RAW 画像向け表示に合わせ、ケルビンではなく -100 ～ +100 の相対値で表示する
		// (元画像の光源の色温度が分からないため、ケルビンの絶対値を表示しても意味を持たない)
		whiteBalance: {
			label: i18n.ts._imageEffector._fxProps.whiteBalance,
			type: 'number',
			default: 0,
			min: -1,
			max: 1,
			step: 0.01,
			toViewValue: v => {
				const n = Math.round(v * 100);
				return n > 0 ? `+${n}` : n.toString();
			},
		},
		lightness: {
			label: i18n.ts._imageEffector._fxProps.lightness,
			type: 'number',
			default: 0,
			min: -1,
			max: 1,
			step: 0.01,
			toViewValue: v => Math.round(v * 100) + '%',
		},
		contrast: {
			label: i18n.ts._imageEffector._fxProps.contrast,
			type: 'number',
			default: 1,
			min: 0,
			max: 4,
			step: 0.01,
			toViewValue: v => Math.round(v * 100) + '%',
		},
		hue: {
			label: i18n.ts._imageEffector._fxProps.hue,
			type: 'number',
			default: 0,
			min: -1,
			max: 1,
			step: 0.01,
			toViewValue: v => Math.round(v * 180) + '°',
		},
		brightness: {
			label: i18n.ts._imageEffector._fxProps.brightness,
			type: 'number',
			default: 1,
			min: 0,
			max: 4,
			step: 0.01,
			toViewValue: v => Math.round(v * 100) + '%',
		},
		saturation: {
			label: i18n.ts._imageEffector._fxProps.saturation,
			type: 'number',
			default: 1,
			min: 0,
			max: 4,
			step: 0.01,
			toViewValue: v => Math.round(v * 100) + '%',
		},
	},
} satisfies ImageEffectorUiDefinition<typeof fn>;
