#version 300 es
precision mediump float;

/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */

in vec2 in_uv;
uniform sampler2D in_texture;
uniform float u_strength;
uniform float u_radius;
out vec4 out_color;

void main() {
	vec4 color = texture(in_texture, in_uv);
	float distanceFromCenter = length(in_uv * 2.0 - 1.0);
	float darkness = u_strength * smoothstep(u_radius, sqrt(2.0), distanceFromCenter);
	out_color = vec4(color.rgb * (1.0 - darkness), color.a);
}
