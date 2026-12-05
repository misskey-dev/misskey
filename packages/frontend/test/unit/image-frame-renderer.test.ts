/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import { afterEach, describe, expect, test, vi } from 'vitest';
import type { ImageFrameParams } from '@/utility/image-frame-renderer/ImageFrameRenderer.js';
import { ImageFrameRenderer } from '@/utility/image-frame-renderer/ImageFrameRenderer.js';
import { ImageCompositor } from '@/lib/ImageCompositor.js';
import { createTexture } from '@/utility/webgl.js';

vi.mock('@@/js/config.js', () => ({ url: 'https://example.test' }));
vi.mock('@/i.js', () => ({ ensureSignin: () => ({ id: 'me' }) }));
vi.mock('@/utility/webgl.js', () => ({
	createTexture: vi.fn(() => ({})),
	initShaderProgram: vi.fn(() => ({})),
}));

const frameParams: ImageFrameParams = {
	borderThickness: 0.05,
	borderRadius: 0,
	labelTop: { enabled: false, padding: 0.2, scale: 1, textBig: '', textSmall: '', centered: false, withQrCode: false },
	labelBottom: { enabled: true, padding: 0.2, scale: 1, textBig: 'Title', textSmall: 'Caption', centered: false, withQrCode: false },
	bgColor: [1, 1, 1],
	fgColor: [0, 0, 0],
	font: 'sans-serif',
};

function mockCanvas(options: {
	maxTextureSize?: number;
	maxRenderbufferSize?: number;
	maxViewportDims?: [number, number];
	getBufferSize?: (width: number, height: number) => [number, number];
} = {}) {
	const canvas = document.createElement('canvas');
	const getBufferSize = () => options.getBufferSize?.(canvas.width, canvas.height) ?? [canvas.width, canvas.height];
	const gl = {
		MAX_TEXTURE_SIZE: 0x0D33,
		MAX_RENDERBUFFER_SIZE: 0x84E8,
		MAX_VIEWPORT_DIMS: 0x0D3A,
		FRAMEBUFFER: 0x8D40,
		TEXTURE_2D: 0x0DE1,
		RGBA: 0x1908,
		UNSIGNED_BYTE: 0x1401,
		get drawingBufferWidth() { return getBufferSize()[0]; },
		get drawingBufferHeight() { return getBufferSize()[1]; },
		getParameter(name: number) {
			switch (name) {
				case gl.MAX_TEXTURE_SIZE: return options.maxTextureSize ?? 8192;
				case gl.MAX_RENDERBUFFER_SIZE: return options.maxRenderbufferSize ?? 8192;
				case gl.MAX_VIEWPORT_DIMS: return new Int32Array(options.maxViewportDims ?? [8192, 8192]);
				default: throw new Error(`Unexpected GL parameter: ${name}`);
			}
		},
		viewport: vi.fn(),
		createBuffer: vi.fn(),
		bindBuffer: vi.fn(),
		bufferData: vi.fn(),
		activeTexture: vi.fn(),
		bindTexture: vi.fn(),
		texImage2D: vi.fn<(
			target: number, level: number, internalFormat: number, width: number, height: number,
			border: number, format: number, type: number, pixels: TexImageSource | null,
		) => void>(),
		getAttribLocation: vi.fn(),
		vertexAttribPointer: vi.fn(),
		enableVertexAttribArray: vi.fn(),
		createFramebuffer: vi.fn(() => ({})),
		bindFramebuffer: vi.fn(),
		framebufferTexture2D: vi.fn(),
		useProgram: vi.fn(),
		getUniformLocation: vi.fn((_program: WebGLProgram, name: string) => name),
		uniform2fv: vi.fn(),
		uniform1i: vi.fn(),
		uniform1f: vi.fn(),
		uniform3f: vi.fn(),
		drawArrays: vi.fn(),
	};
	const getContext = vi.spyOn(canvas, 'getContext').mockReturnValue(gl as unknown as WebGL2RenderingContext);

	const drawImage = vi.fn();
	const getImageData = vi.fn((_x: number, _y: number, width: number, height: number) => {
		if (width < 1 || height < 1) throw new Error('Invalid label dimensions');
		return { width, height };
	});
	vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(function (this: HTMLCanvasElement, contextId: string) {
		if (contextId !== '2d') throw new Error(`Unexpected canvas context: ${contextId}`);
		return { canvas: this, drawImage, getImageData, fillText: vi.fn() } as unknown as CanvasRenderingContext2D;
	});

	return { canvas, gl, getContext, drawImage, getImageData };
}

function createFrameRenderer(canvas: HTMLCanvasElement, width: number, height: number, options: {
	maxWidth?: number;
	maxHeight?: number;
	renderAsPreview?: boolean;
	preserveDrawingBuffer?: boolean;
} = {}) {
	const image = new Image(width, height);
	const renderer = new ImageFrameRenderer({ canvas, image, exif: null, caption: null, filename: null, ...options });
	return { renderer, image };
}

afterEach(() => {
	vi.restoreAllMocks();
	vi.mocked(createTexture).mockClear();
});

describe('ImageCompositor', () => {
	test('uses the drawing buffer for the viewport when resizing the canvas', () => {
		const { canvas, gl, getContext } = mockCanvas({
			getBufferSize: (width, height) => width === 8000 ? [4096, 3200] : [width, height],
		});
		const compositor = new ImageCompositor({ canvas, renderWidth: 1, renderHeight: 1, image: null, functions: {} });
		compositor.changeResolution(8000, 6250);

		expect(getContext).toHaveBeenCalledWith('webgl2', expect.objectContaining({ preserveDrawingBuffer: false }));
		expect([canvas.width, canvas.height]).toEqual([8000, 6250]);
		expect(gl.viewport).toHaveBeenLastCalledWith(0, 0, 4096, 3200);
	});

	test('allocates a result texture only for intermediate layers', () => {
		const { canvas, gl } = mockCanvas();
		const compositor = new ImageCompositor({
			canvas, renderWidth: 800, renderHeight: 600, image: null,
			functions: { effect: { shader: '', main: vi.fn() } },
		});
		const first = { id: 'first', functionId: 'effect', params: {} } as const;
		const last = { id: 'last', functionId: 'effect', params: {} } as const;
		vi.mocked(createTexture).mockClear();

		compositor.render([last]);
		expect(createTexture).not.toHaveBeenCalled();
		expect(gl.texImage2D).not.toHaveBeenCalled();
		expect(gl.bindFramebuffer).toHaveBeenLastCalledWith(gl.FRAMEBUFFER, null);
		expect(gl.drawArrays).toHaveBeenCalledTimes(1);

		compositor.render([first, last]);
		expect(createTexture).toHaveBeenCalledTimes(1);
		expect(gl.texImage2D).toHaveBeenCalledExactlyOnceWith(gl.TEXTURE_2D, 0, gl.RGBA, 800, 600, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
		expect(gl.framebufferTexture2D).toHaveBeenCalledTimes(1);
		expect(gl.bindFramebuffer).toHaveBeenLastCalledWith(gl.FRAMEBUFFER, null);
		expect(gl.drawArrays).toHaveBeenCalledTimes(3);
	});
});

describe('ImageFrameRenderer', () => {
	test.each([
		{ maxTextureSize: 8192, sourceSize: [7728, 5152], labelHeight: 1023 },
		{ maxTextureSize: 4096, sourceSize: [4096, 2730], labelHeight: 511 },
	])('fits a 40 MP framed photo within a $maxTextureSize texture limit', async ({ maxTextureSize, sourceSize, labelHeight }) => {
		const { canvas, gl, getImageData } = mockCanvas({ maxTextureSize });
		const { renderer } = createFrameRenderer(canvas, 7728, 5152);

		await renderer.render(frameParams);

		expect(canvas.width).toBeLessThanOrEqual(maxTextureSize);
		expect(canvas.width).toBeGreaterThanOrEqual(maxTextureSize - 2);
		expect(canvas.height).toBeLessThanOrEqual(maxTextureSize);
		expect(gl.texImage2D.mock.calls.map(call => call.slice(3, 5))).toEqual([
			sourceSize,
			[canvas.width, labelHeight],
		]);
		expect(getImageData).toHaveBeenCalledExactlyOnceWith(0, 0, canvas.width, labelHeight);
	});

	test('downscales the source before uploading a texture above the hardware limit', () => {
		const { canvas, gl, drawImage } = mockCanvas({ maxTextureSize: 4096 });
		const { image } = createFrameRenderer(canvas, 10000, 5000);

		expect(drawImage).toHaveBeenCalledExactlyOnceWith(image, 0, 0, 4096, 2048);
		expect(gl.texImage2D).toHaveBeenCalledExactlyOnceWith(gl.TEXTURE_2D, 0, gl.RGBA, 4096, 2048, 0, gl.RGBA, gl.UNSIGNED_BYTE, expect.any(HTMLCanvasElement));
		expect(drawImage.mock.invocationCallOrder[0]).toBeLessThan(gl.texImage2D.mock.invocationCallOrder[0]);
	});

	test('resizes the canvas and both labels after the drawing buffer is silently clamped', async () => {
		const { canvas, gl, getContext, getImageData } = mockCanvas({
			getBufferSize: (width, height) => width === 8000 && height === 6250 ? [4096, 3200] : [width, height],
		});
		const { renderer } = createFrameRenderer(canvas, 7500, 5000, { preserveDrawingBuffer: true });

		await renderer.render({ ...frameParams, labelTop: { ...frameParams.labelTop, enabled: true, padding: 0.05 } });

		expect(getContext).toHaveBeenCalledWith('webgl2', expect.objectContaining({ preserveDrawingBuffer: true }));
		expect(gl.viewport.mock.calls).toEqual([[0, 0, 1, 1], [0, 0, 4096, 3200], [0, 0, 4096, 3200]]);
		expect([canvas.width, canvas.height]).toEqual([4096, 3200]);
		expect([gl.drawingBufferWidth, gl.drawingBufferHeight]).toEqual([canvas.width, canvas.height]);
		expect(getImageData.mock.calls).toEqual([[0, 0, 4096, 128], [0, 0, 4096, 512]]);
		expect(getImageData.mock.invocationCallOrder[0]).toBeGreaterThan(gl.viewport.mock.invocationCallOrder[2]);
		expect(gl.texImage2D.mock.calls.slice(1).map(call => call.slice(3, 5))).toEqual([[4096, 128], [4096, 512]]);
		expect(gl.uniform1f).toHaveBeenCalledWith('u_paddingBottom', 512 / 3200);
	});

	test('fits the entire frame inside the compression target and preserves its proportions', async () => {
		const { canvas, gl, getImageData } = mockCanvas();
		const { renderer } = createFrameRenderer(canvas, 7728, 5152, { maxWidth: 1500, maxHeight: 1500 });

		await renderer.render(frameParams);

		expect([canvas.width, canvas.height]).toEqual([1498, 1170]);
		expect(canvas.width / canvas.height).toBeCloseTo(8242 / 6439, 2);
		expect(getImageData).toHaveBeenCalledExactlyOnceWith(0, 0, 1498, 187);
		expect(gl.uniform1f).toHaveBeenCalledWith('u_paddingLeft', 46 / 1498);
		expect(gl.uniform1f).toHaveBeenCalledWith('u_paddingTop', 46 / 1170);
		expect(gl.uniform1f).toHaveBeenCalledWith('u_paddingBottom', 187 / 1170);
	});

	test.each([
		{ limit: 'preview', maxRenderbufferSize: 8192, viewportHeight: 8192, expected: [611, 998], labelHeight: 159 },
		{ limit: 'renderbuffer', maxRenderbufferSize: 900, viewportHeight: 8192, expected: [550, 898], labelHeight: 143 },
		{ limit: 'viewport', maxRenderbufferSize: 8192, viewportHeight: 900, expected: [550, 898], labelHeight: 143 },
	])('fits portrait previews inside the $limit limit', async ({ maxRenderbufferSize, viewportHeight, expected, labelHeight }) => {
		const { canvas, getImageData } = mockCanvas({ maxRenderbufferSize, maxViewportDims: [8192, viewportHeight] });
		const { renderer } = createFrameRenderer(canvas, 5152, 7728, { renderAsPreview: true });

		await renderer.render(frameParams);

		expect([canvas.width, canvas.height]).toEqual(expected);
		expect(getImageData).toHaveBeenCalledExactlyOnceWith(0, 0, canvas.width, labelHeight);
	});

	test('only draws the latest preview if rasterizing labels yields to a new render', async () => {
		const { canvas, gl } = mockCanvas();
		const { renderer } = createFrameRenderer(canvas, 1500, 1000, { renderAsPreview: true });

		const first = renderer.render(frameParams);
		const second = renderer.render({ ...frameParams, labelBottom: { ...frameParams.labelBottom, padding: 0.5 } });
		await Promise.all([first, second]);

		expect(gl.drawArrays).toHaveBeenCalledTimes(1);
		expect(gl.texImage2D.mock.calls).toHaveLength(2);
		expect(gl.texImage2D.mock.lastCall?.slice(3, 5)).toEqual([canvas.width, 312]);
	});

	test('skips a label with zero pixels when the output is one pixel', async () => {
		const { canvas, gl, getImageData } = mockCanvas();
		const { renderer } = createFrameRenderer(canvas, 7728, 5152, { maxWidth: 1, maxHeight: 1 });

		await renderer.render(frameParams);

		expect([canvas.width, canvas.height]).toEqual([1, 1]);
		expect(getImageData).not.toHaveBeenCalled();
		expect(gl.uniform1i).toHaveBeenCalledWith('u_bottomLabelEnabled', 0);
		expect(gl.drawArrays).toHaveBeenCalledTimes(1);
	});
});
