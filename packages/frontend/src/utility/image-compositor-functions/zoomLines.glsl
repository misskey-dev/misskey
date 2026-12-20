#version 300 es
precision highp float;

/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */

// エイリアスを解決してくれないので、プロジェクトルートからの絶対パスにする必要がある
#include /src/shaders/snoise;

in vec2 in_uv;
uniform sampler2D in_texture;
uniform vec2 u_pos;
uniform float u_frequency;
uniform float u_threshold;
uniform float u_outlineThickness;
uniform float u_maskSize;
out vec4 out_color;

void main() {
	vec4 in_color = texture(in_texture, in_uv);
	if (u_threshold >= 1.0) {
		out_color = in_color;
		return;
	}

	vec2 offset = in_uv - vec2(0.5) - u_pos;
	float radius = length(offset);
	vec2 noiseUV = offset / max(radius, 0.000001);
	vec2 noiseCoord = (noiseUV + 1.0) * u_frequency;
	float noise = (1.0 + snoise(vec3(noiseCoord, 0.0))) / 2.0;

	float halfWidth = max(0.5 * fwidth(noise), 0.000001);
	float fillThreshold = mix(u_threshold, 1.0, u_outlineThickness);
	float lineCoverage = smoothstep(u_threshold - halfWidth, u_threshold + halfWidth, noise);
	float fillCoverage = u_outlineThickness < 1.0
		? smoothstep(fillThreshold - halfWidth, fillThreshold + halfWidth, noise)
		: 0.0;

	// TODO: マスクの形自体も揺らぎを与える
	float mask = clamp((2.0 * radius - u_maskSize) * (1.0 + u_maskSize * 2.0), 0.0, 1.0);
	// 線全体の被覆率には白い部分も含まれる
	vec3 color = in_color.rgb * (1.0 - mask * lineCoverage) + vec3(mask * fillCoverage);
	out_color = vec4(color, in_color.a);
}
