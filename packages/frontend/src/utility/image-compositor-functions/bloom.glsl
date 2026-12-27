#version 300 es
precision highp float;

/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */

in vec2 in_uv;
uniform sampler2D in_texture;
uniform vec2 in_resolution;
uniform float u_threshold;
uniform float u_strength;
uniform float u_radius;
uniform bool u_additiveBlend;
out vec4 out_color;

const int sampleCount = 256;
const float goldenAngle = 2.39996323;
const float thresholdSoftness = 0.05;

vec3 extractHighlight(vec4 color) {
	float brightness = dot(color.rgb, vec3(0.2126, 0.7152, 0.0722));
	float highlight = smoothstep(u_threshold - thresholdSoftness, u_threshold + thresholdSoftness, brightness);
	return color.rgb * (highlight * color.a);
}

void main() {
	vec4 color = texture(in_texture, in_uv);
	if (u_strength == 0.0 || color.a == 0.0) {
		out_color = color;
		return;
	}

	vec2 radius = u_radius * min(in_resolution.x, in_resolution.y) / in_resolution;
	vec3 glow = extractHighlight(color);
	float totalWeight = 1.0;
	for (int i = 0; i < sampleCount; i++) {
		float distanceSquared = (float(i) + 0.5) / float(sampleCount);
		float angle = float(i) * goldenAngle;
		vec2 direction = vec2(cos(angle), sin(angle));
		vec2 offset = direction * sqrt(distanceSquared) * radius;
		float weight = exp(-4.0 * distanceSquared);
		glow += extractHighlight(texture(in_texture, in_uv + offset)) * weight;
		totalWeight += weight;
	}

	glow *= u_strength / totalWeight;
	vec3 blended = u_additiveBlend
		? min(color.rgb + glow, vec3(1.0))
		: color.rgb + (1.0 - color.rgb) * glow;
	out_color = vec4(blended, color.a);
}
