#version 300 es
precision highp float;

/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */

in vec2 in_uv;
uniform sampler2D in_texture;
uniform vec2 in_resolution;
uniform sampler2D u_image;
uniform sampler2D u_topLabel;
uniform sampler2D u_bottomLabel;
uniform bool u_topLabelEnabled;
uniform bool u_bottomLabelEnabled;
uniform float u_paddingTop;
uniform float u_paddingBottom;
uniform float u_paddingLeft;
uniform float u_paddingRight;
uniform float u_borderRadius;
uniform vec3 u_bg;
// true のとき、外周の角丸で透明になる部分に背景色を敷いて不透明にする (alpha を持てない形式で出力するため)
uniform bool u_opaque;
out vec4 out_color;

float remap(float value, float inputMin, float inputMax, float outputMin, float outputMax) {
	return outputMin + (outputMax - outputMin) * ((value - inputMin) / (inputMax - inputMin));
}

vec3 blendAlpha(vec3 bg, vec4 fg) {
	return fg.a * fg.rgb + (1.0 - fg.a) * bg;
}

float squircleCoverage(vec2 uv, vec2 size) {
	float radius = 0.5 * min(size.x, size.y) * u_borderRadius;
	vec2 corner = radius - min(uv, 1.0 - uv) * size;
	if (min(corner.x, corner.y) <= 0.0) return 1.0;

	vec2 squared = corner * corner;
	float distanceToEdge = sqrt(sqrt(dot(squared, squared))) - radius;
	return clamp(0.5 - distanceToEdge, 0.0, 1.0);
}

// 枠の外周マスク (frameCoverage) を適用した、straight alpha の色
vec4 frameColor(float frameCoverage) {
	if (frameCoverage == 0.0) {
		return vec4(0.0);
	}

	vec4 bg = vec4(u_bg, 1.0);
	vec2 imageStart = vec2(u_paddingLeft, u_paddingTop);
	vec2 imageSize = vec2(1.0 - u_paddingRight, 1.0 - u_paddingBottom) - imageStart;
	vec2 imageUv = (in_uv - imageStart) / imageSize;
	vec4 image_color = texture(u_image, imageUv);

	vec4 topLabel_color = u_topLabelEnabled ? texture(u_topLabel, vec2(
		in_uv.x,
		remap(in_uv.y, 0.0, u_paddingTop, 0.0, 1.0)
	)) : bg;

	vec4 bottomLabel_color = u_bottomLabelEnabled ? texture(u_bottomLabel, vec2(
		in_uv.x,
		remap(in_uv.y, 1.0 - u_paddingBottom, 1.0, 0.0, 1.0)
	)) : bg;

	vec4 color;
	if (in_uv.y < u_paddingTop) {
		color = vec4(blendAlpha(bg.rgb, topLabel_color), 1.0);
	} else if (in_uv.y > (1.0 - u_paddingBottom)) {
		color = vec4(blendAlpha(bg.rgb, bottomLabel_color), 1.0);
	} else if (in_uv.x > u_paddingLeft && in_uv.x < (1.0 - u_paddingRight)) {
		color = image_color;
		float imageCoverage = squircleCoverage(imageUv, imageSize * in_resolution);
		if (imageCoverage < frameCoverage) {
			float frameAlpha = frameCoverage - imageCoverage;
			float imageAlpha = imageCoverage * image_color.a;
			float alpha = imageAlpha + frameAlpha;
			return vec4(mix(bg.rgb, image_color.rgb, imageAlpha / alpha), alpha);
		}
	} else {
		color = bg;
	}
	color.a *= frameCoverage;
	return color;
}

void main() {
	float frameCoverage = squircleCoverage(in_uv, in_resolution);
	vec4 color = frameColor(frameCoverage);

	if (u_opaque && frameCoverage < 1.0) {
		// 外周マスクで失われた分 (1 - frameCoverage) だけ背景色を敷く
		// frameCoverage < 1.0 なので fillAlpha > 0 となり、alpha は 0 にならない
		float fillAlpha = 1.0 - frameCoverage;
		float alpha = color.a + fillAlpha;
		color = vec4((color.rgb * color.a + u_bg * fillAlpha) / alpha, alpha);
	}

	out_color = color;
}
