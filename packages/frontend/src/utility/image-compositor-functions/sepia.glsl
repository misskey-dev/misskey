#version 300 es
precision mediump float;

/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */

in vec2 in_uv;
uniform sampler2D in_texture;
uniform vec2 in_resolution;
uniform float u_strength;
uniform bool u_keepOriginalColor;
out vec4 out_color;

const float DARKEN = 0.9;
const float ORIGINAL_COLOR_AMOUNT = 0.3;

void main() {
	vec4 in_color = texture(in_texture, in_uv);
	vec3 sepia = vec3(
		dot(in_color.rgb, vec3(0.393, 0.769, 0.189)),
		dot(in_color.rgb, vec3(0.349, 0.686, 0.168)),
		dot(in_color.rgb, vec3(0.272, 0.534, 0.131))
	) * DARKEN;
	if (u_keepOriginalColor) {
		float luminance = dot(in_color.rgb, vec3(0.299, 0.587, 0.114));
		sepia += (in_color.rgb - luminance) * ORIGINAL_COLOR_AMOUNT;
	}
	sepia = clamp(sepia, 0.0, 1.0);
	out_color = vec4(mix(in_color.rgb, sepia, u_strength), in_color.a);
}
