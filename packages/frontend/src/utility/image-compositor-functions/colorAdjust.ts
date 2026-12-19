/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import shader from './colorAdjust.glsl';
import type { ImageEffectorUiDefinition } from '../image-effector/ImageEffector.js';
import { defineImageCompositorFunction } from '@/lib/ImageCompositor.js';
import { i18n } from '@/i18n.js';

//#region ホワイトバランス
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

type Vec3 = [number, number, number];
type Mat3 = [Vec3, Vec3, Vec3]; // 行優先

const IDENTITY_MAT3: Mat3 = [[1, 0, 0], [0, 1, 0], [0, 0, 1]];

// 線形 sRGB (D65) ⇔ CIE XYZ
const XYZ_FROM_LINEAR_SRGB: Mat3 = [
	[0.4124564, 0.3575761, 0.1804375],
	[0.2126729, 0.7151522, 0.0721750],
	[0.0193339, 0.1191920, 0.9503041],
];
const LINEAR_SRGB_FROM_XYZ: Mat3 = [
	[3.2404542, -1.5371385, -0.4985314],
	[-0.9692660, 1.8760108, 0.0415560],
	[0.0556434, -0.2040259, 1.0572252],
];

// CIE XYZ ⇔ Bradford 錐体応答空間
const BRADFORD_FROM_XYZ: Mat3 = [
	[0.8951, 0.2664, -0.1614],
	[-0.7502, 1.7135, 0.0367],
	[0.0389, -0.0685, 1.0296],
];
const XYZ_FROM_BRADFORD: Mat3 = [
	[0.9869929, -0.1470543, 0.1599627],
	[0.4323053, 0.5183603, 0.0492912],
	[-0.0085287, 0.0400428, 0.9684867],
];

function mulMat3(a: Mat3, b: Mat3): Mat3 {
	return a.map(row => [0, 1, 2].map(j => row[0] * b[0][j] + row[1] * b[1][j] + row[2] * b[2][j])) as Mat3;
}

function mulMat3Vec3(m: Mat3, v: Vec3): Vec3 {
	return m.map(row => row[0] * v[0] + row[1] * v[1] + row[2] * v[2]) as Vec3;
}

/** 黒体放射の色を CIE XYZ で返す (Y = 1) */
function planckianXyz(kelvin: number): Vec3 {
	const [x, y] = planckianLocusXy(kelvin);
	return [x / y, 1, (1 - x - y) / y];
}

/**
 * ホワイトバランスのスライダー値 (-1 ～ 1) から、線形 sRGB に掛ける 3x3 の色順応行列を求める
 * 基準色温度の白が目標色温度の白になるよう、Bradford 錐体応答空間で各成分をスケールする (Bradford 色順応変換)
 * 黒体軌跡に沿って色温度を動かすので、色温度に伴うグリーン/マゼンタ方向の変化 (色かぶり) も自然に追従する
 * 正で暖色 (低色温度の光で照らした色味)、負で寒色
 */
function getWhiteBalanceMatrix(value: number): Mat3 {
	if (value === 0) return IDENTITY_MAT3;
	const kelvin = 1e6 / (1e6 / WHITE_BALANCE_REFERENCE_KELVIN + value * WHITE_BALANCE_MAX_MIRED_SHIFT);
	const targetLms = mulMat3Vec3(BRADFORD_FROM_XYZ, planckianXyz(kelvin));
	const referenceLms = mulMat3Vec3(BRADFORD_FROM_XYZ, planckianXyz(WHITE_BALANCE_REFERENCE_KELVIN));
	const scale: Mat3 = [
		[targetLms[0] / referenceLms[0], 0, 0],
		[0, targetLms[1] / referenceLms[1], 0],
		[0, 0, targetLms[2] / referenceLms[2]],
	];
	const m = mulMat3(LINEAR_SRGB_FROM_XYZ, mulMat3(XYZ_FROM_BRADFORD, mulMat3(scale, mulMat3(BRADFORD_FROM_XYZ, XYZ_FROM_LINEAR_SRGB))));
	// 無彩色の輝度が変わらないよう正規化する
	const white = mulMat3Vec3(m, [1, 1, 1]);
	const luminance = 0.2126 * white[0] + 0.7152 * white[1] + 0.0722 * white[2];
	return m.map(row => row.map(v => v / luminance)) as Mat3;
}
//#endregion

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
		const wb = getWhiteBalanceMatrix(params.whiteBalance);
		// WebGL の行列は列優先なので転置して渡す
		gl.uniformMatrix3fv(u.whiteBalanceMatrix, false, [0, 1, 2].flatMap(j => wb.map(row => row[j])));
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
