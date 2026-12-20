#version 300 es
precision mediump float;

/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */

in vec2 in_uv;
uniform sampler2D in_texture;
uniform vec2 in_resolution;
uniform float u_brightness;
uniform float u_contrast;
uniform float u_hue;
uniform float u_lightness;
uniform float u_saturation;
uniform mat3 u_whiteBalanceMatrix;
out vec4 out_color;

vec3 srgb2linear(vec3 c) {
	return mix(c / 12.92, pow((c + 0.055) / 1.055, vec3(2.4)), step(vec3(0.04045), c));
}

vec3 linear2srgb(vec3 c) {
	return mix(c * 12.92, 1.055 * pow(c, vec3(1.0 / 2.4)) - 0.055, step(vec3(0.0031308), c));
}

// RGB to HSL
vec3 rgb2hsl(vec3 c) {
	float maxc = max(max(c.r, c.g), c.b);
	float minc = min(min(c.r, c.g), c.b);
	float l = (maxc + minc) * 0.5;
	float s = 0.0;
	float h = 0.0;
	if (maxc != minc) {
		float d = maxc - minc;
		// 範囲外の入力 (輝度やホワイトバランスで 1 を超えた成分など) では分母が 0 になり得るため保護する
		float sDenom = l > 0.5 ? 2.0 - maxc - minc : maxc + minc;
		s = abs(sDenom) > 1e-6 ? d / sDenom : 0.0;
		if (maxc == c.r) {
			h = (c.g - c.b) / d + (c.g < c.b ? 6.0 : 0.0);
		} else if (maxc == c.g) {
			h = (c.b - c.r) / d + 2.0;
		} else {
			h = (c.r - c.g) / d + 4.0;
		}
		h /= 6.0;
	}
	return vec3(h, s, l);
}

// HSL to RGB
float hue2rgb(float p, float q, float t) {
	if (t < 0.0) t += 1.0;
	if (t > 1.0) t -= 1.0;
	if (t < 1.0/6.0) return p + (q - p) * 6.0 * t;
	if (t < 1.0/2.0) return q;
	if (t < 2.0/3.0) return p + (q - p) * (2.0/3.0 - t) * 6.0;
	return p;
}

vec3 hsl2rgb(vec3 hsl) {
	float r, g, b;
	float h = hsl.x;
	float s = hsl.y;
	float l = hsl.z;
	if (s == 0.0) {
		r = g = b = l;
	} else {
		float q = l < 0.5 ? l * (1.0 + s) : l + s - l * s;
		float p = 2.0 * l - q;
		r = hue2rgb(p, q, h + 1.0/3.0);
		g = hue2rgb(p, q, h);
		b = hue2rgb(p, q, h - 1.0/3.0);
	}
	return vec3(r, g, b);
}

void main() {
	vec4 in_color = texture(in_texture, in_uv);
	vec3 color = in_color.rgb;

	// ホワイトバランスは線形光で Bradford 色順応行列を掛けて補正する
	// 1 を超える成分は輝度などの調整で階調を取り戻せるよう保持し、pow に渡せない負値のみ切り捨てる
	color = linear2srgb(max(u_whiteBalanceMatrix * srgb2linear(color), 0.0));

	color = color * u_brightness;
	color += vec3(u_lightness);
	color = (color - 0.5) * u_contrast + 0.5;

	// HSL は [0, 1] の色を前提とし、1 を超える色では彩度が負になって無彩色化してしまう
	// そのためホワイトバランス有効時は、1 を超える色を最大成分で正規化してから色相・彩度を調整し、後で戻す
	float highlightScale = u_whiteBalanceMatrix != mat3(1.0)
		? max(max(max(color.r, color.g), color.b), 1.0)
		: 1.0;

	vec3 hsl = rgb2hsl(color / highlightScale);
	hsl.x = mod(hsl.x + u_hue, 1.0);
	hsl.y = clamp(hsl.y * u_saturation, 0.0, 1.0);

	color = hsl2rgb(hsl) * highlightScale;
	out_color = vec4(color, in_color.a);
}
