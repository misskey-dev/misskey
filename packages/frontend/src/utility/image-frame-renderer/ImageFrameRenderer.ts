/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import { url } from '@@/js/config.js';
import ExifReader from 'exifreader';
import { FN_frame } from './frame.js';
import { ImageCompositor } from '@/lib/ImageCompositor.js';
import { qrOptions, qrcodeImageBitmap } from '@/utility/qr-code.js';
import { ensureSignin } from '@/i.js';

const $i = ensureSignin();

type LabelParams = {
	enabled: boolean;
	scale: number;
	padding: number;
	textBig: string;
	textSmall: string;
	centered: boolean;
	withQrCode: boolean;
};

export type ImageFrameParams = {
	borderThickness: number;
	labelTop: LabelParams;
	labelBottom: LabelParams;
	bgColor: [r: number, g: number, b: number];
	fgColor: [r: number, g: number, b: number];
	font: 'serif' | 'sans-serif';
	borderRadius: number; // TODO
};

export type ImageFramePreset = {
	id: string;
	name: string;
	params: ImageFrameParams;
};

export class ImageFrameRenderer {
	private compositor: ImageCompositor<{ frame: typeof FN_frame }>;
	private imageWidth: number;
	private imageHeight: number;
	private exif: ExifReader.Tags | null;
	private caption: string | null = null;
	private filename: string | null = null;
	private maxWidth: number;
	private maxHeight: number;
	private renderVersion = 0;

	constructor(options: {
		canvas: HTMLCanvasElement,
		image: HTMLImageElement | ImageBitmap,
		exif: ExifReader.Tags | null,
		filename: string | null,
		caption: string | null,
		renderAsPreview?: boolean,
		maxWidth?: number,
		maxHeight?: number,
		preserveDrawingBuffer?: boolean,
	}) {
		this.imageWidth = options.image.width;
		this.imageHeight = options.image.height;
		this.exif = options.exif;
		this.caption = options.caption ?? null;
		this.filename = options.filename ?? null;
		const previewLimit = options.renderAsPreview ? 1000 : Infinity;
		this.maxWidth = Math.min(previewLimit, options.maxWidth ?? Infinity);
		this.maxHeight = Math.min(previewLimit, options.maxHeight ?? Infinity);

		this.compositor = new ImageCompositor({
			canvas: options.canvas,
			renderWidth: 1,
			renderHeight: 1,
			image: null,
			functions: { frame: FN_frame },
			preserveDrawingBuffer: options.preserveDrawingBuffer,
		});

		try {
			const maxTextureSize = this.compositor.getMaxTextureSize();
			const scale = Math.min(maxTextureSize / this.imageWidth, maxTextureSize / this.imageHeight);
			if (scale < 1) {
				const canvas = window.document.createElement('canvas');
				canvas.width = Math.max(1, Math.floor(this.imageWidth * scale));
				canvas.height = Math.max(1, Math.floor(this.imageHeight * scale));
				const ctx = canvas.getContext('2d');
				if (ctx == null) throw new Error('Failed to initialize 2D canvas for image resizing');
				ctx.drawImage(options.image, 0, 0, canvas.width, canvas.height);
				this.compositor.registerTexture('image', canvas);
			} else {
				this.compositor.registerTexture('image', options.image);
			}
		} catch (err) {
			this.compositor.destroy(false);
			throw err;
		}
	}

	private interpolateTemplateText(text: string) {
		const DateTimeOriginal = this.exif == null ? '2012:03:04 5:06:07' : this.exif.DateTimeOriginal?.description;
		const Model = this.exif == null ? 'Example camera' : this.exif.Model?.description;
		const LensModel = this.exif == null ? 'Example lens 123mm f/1.23' : this.exif.LensModel?.description;
		const FocalLength = this.exif == null ? '123mm' : this.exif.FocalLength?.description;
		const FocalLengthIn35mmFilm = this.exif == null ? '123mm' : this.exif.FocalLengthIn35mmFilm?.description;
		const ExposureTime = this.exif == null ? '1/234' : this.exif.ExposureTime?.description;
		const FNumber = this.exif == null ? '1.23' : this.exif.FNumber?.description;
		const ISOSpeedRatings = this.exif == null ? '123' : this.exif.ISOSpeedRatings?.description;
		const GPSLatitude = this.exif == null ? '123.000000000000123' : this.exif.GPSLatitude?.description.toString();
		const GPSLongitude = this.exif == null ? '456.000000000000123' : this.exif.GPSLongitude?.description.toString();
		return text.replaceAll(/\{(\w+)\}/g, (_: string, key: string) => {
			let meta_date = DateTimeOriginal ?? '????:??:?? ??:??:??';
			if (meta_date.includes('T') || meta_date.includes('Z')) { // ISO 8601
				const parsed = new Date(meta_date);
				const yyyy = parsed.getFullYear().toString().padStart(4, '0');
				const mm = (parsed.getMonth() + 1).toString().padStart(2, '0');
				const dd = parsed.getDate().toString().padStart(2, '0');
				const hh = parsed.getHours().toString().padStart(2, '0');
				const min = parsed.getMinutes().toString().padStart(2, '0');
				const ss = parsed.getSeconds().toString().padStart(2, '0');
				meta_date = `${yyyy}:${mm}:${dd} ${hh}:${min}:${ss}`;
			}
			const date = meta_date.split(' ')[0].replaceAll(':', '/');
			switch (key) {
				case 'caption': return this.caption ?? '?';
				case 'filename': return this.filename ?? '?';
				case 'filename_without_ext': return this.filename?.replace(/\.[^/.]+$/, '') ?? '?';
				case 'year': return date.split('/')[0];
				case 'month': return date.split('/')[1].replace(/^0/, '');
				case 'day': return date.split('/')[2].replace(/^0/, '');
				case 'hour': return meta_date.split(' ')[1].split(':')[0].replace(/^0/, '');
				case 'minute': return meta_date.split(' ')[1].split(':')[1].replace(/^0/, '');
				case 'second': return meta_date.split(' ')[1].split(':')[2].replace(/^0/, '');
				case '0month': return date.split('/')[1];
				case '0day': return date.split('/')[2];
				case '0hour': return meta_date.split(' ')[1].split(':')[0];
				case '0minute': return meta_date.split(' ')[1].split(':')[1];
				case '0second': return meta_date.split(' ')[1].split(':')[2];
				case 'camera_model': return Model ?? '?';
				case 'camera_lens_model': return LensModel ?? '?';
				case 'camera_mm': return FocalLength?.replace(' mm', '').replace('mm', '') ?? '?';
				case 'camera_mm_35': return FocalLengthIn35mmFilm?.replace(' mm', '').replace('mm', '') ?? '?';
				case 'camera_f': return FNumber?.replace('f/', '') ?? '?';
				case 'camera_s': return ExposureTime ?? '?';
				case 'camera_iso': return ISOSpeedRatings ?? '?';
				case 'gps_lat': return GPSLatitude ?? '?';
				case 'gps_long': return GPSLongitude ?? '?';
				default: return '?';
			}
		});
	}

	private async renderLabel(renderWidth: number, renderHeight: number, paddingLeft: number, paddingRight: number, imageAreaH: number, fgColor: [number, number, number], font: string, params: LabelParams) {
		if (renderWidth < 1 || renderHeight < 1) return null;

		const scaleBase = imageAreaH * params.scale;
		const labelCanvasCtx = window.document.createElement('canvas').getContext('2d')!;
		labelCanvasCtx.canvas.width = renderWidth;
		labelCanvasCtx.canvas.height = renderHeight;
		const fontSize = scaleBase / 30;
		const textsMarginLeft = Math.max(fontSize * 2, paddingLeft);
		const textsMarginRight = textsMarginLeft;
		const withQrCode = params.withQrCode;
		const qrSize = scaleBase * 0.1;
		const qrMarginRight = Math.max((labelCanvasCtx.canvas.height - qrSize) / 2, paddingRight);

		labelCanvasCtx.fillStyle = `rgb(${Math.floor(fgColor[0] * 255)}, ${Math.floor(fgColor[1] * 255)}, ${Math.floor(fgColor[2] * 255)})`;
		labelCanvasCtx.font = `bold ${fontSize}px ${font}`;
		labelCanvasCtx.textBaseline = 'middle';

		const titleY = params.textSmall === '' ? (labelCanvasCtx.canvas.height / 2) : (labelCanvasCtx.canvas.height / 2) - (fontSize * 0.9);
		if (params.centered) {
			labelCanvasCtx.textAlign = 'center';
			labelCanvasCtx.fillText(this.interpolateTemplateText(params.textBig), labelCanvasCtx.canvas.width / 2, titleY, labelCanvasCtx.canvas.width - textsMarginLeft - textsMarginRight);
		} else {
			labelCanvasCtx.textAlign = 'left';
			labelCanvasCtx.fillText(this.interpolateTemplateText(params.textBig), textsMarginLeft, titleY, labelCanvasCtx.canvas.width - textsMarginLeft - (withQrCode ? (qrSize + qrMarginRight + (fontSize * 1)) : textsMarginRight));
		}

		labelCanvasCtx.fillStyle = `rgba(${Math.floor(fgColor[0] * 255)}, ${Math.floor(fgColor[1] * 255)}, ${Math.floor(fgColor[2] * 255)}, 0.5)`;
		labelCanvasCtx.font = `${fontSize * 0.85}px ${font}`;
		labelCanvasCtx.textBaseline = 'middle';

		const textY = params.textBig === '' ? (labelCanvasCtx.canvas.height / 2) : (labelCanvasCtx.canvas.height / 2) + (fontSize * 0.9);
		if (params.centered) {
			labelCanvasCtx.textAlign = 'center';
			labelCanvasCtx.fillText(this.interpolateTemplateText(params.textSmall), labelCanvasCtx.canvas.width / 2, textY, labelCanvasCtx.canvas.width - textsMarginLeft - textsMarginRight);
		} else {
			labelCanvasCtx.textAlign = 'left';
			labelCanvasCtx.fillText(this.interpolateTemplateText(params.textSmall), textsMarginLeft, textY, labelCanvasCtx.canvas.width - textsMarginLeft - (withQrCode ? (qrSize + qrMarginRight + (fontSize * 1)) : textsMarginRight));
		}

		if (withQrCode) {
			try {
				const qrImageBitmap = await qrcodeImageBitmap(`${url}/users/${$i.id}`, {
					...qrOptions,
					size: labelCanvasCtx.canvas.height,
					color: `rgb(${Math.floor(fgColor[0] * 255)}, ${Math.floor(fgColor[1] * 255)}, ${Math.floor(fgColor[2] * 255)})`,
					background: 'transparent',
				});

				labelCanvasCtx.drawImage(
					qrImageBitmap,
					labelCanvasCtx.canvas.width - qrSize - qrMarginRight,
					(labelCanvasCtx.canvas.height - qrSize) / 2,
					qrSize,
					qrSize,
				);
				qrImageBitmap.close();
			} catch (_) {
				// nop
			}
		}

		return labelCanvasCtx.getImageData(0, 0, labelCanvasCtx.canvas.width, labelCanvasCtx.canvas.height);
	}

	public async render(params: ImageFrameParams): Promise<void> {
		const renderVersion = ++this.renderVersion;
		const glLimit = this.compositor.getMaxRenderSize();
		let maxWidth = Math.max(1, Math.floor(Math.min(glLimit.width, this.maxWidth)));
		let maxHeight = Math.max(1, Math.floor(Math.min(glLimit.height, this.maxHeight)));

		const border = Math.floor(this.imageHeight * params.borderThickness);
		const top = params.labelTop.enabled ? Math.floor(this.imageHeight * params.labelTop.padding) : border;
		const bottom = params.labelBottom.enabled ? Math.floor(this.imageHeight * params.labelBottom.padding) : border;
		const framedWidth = this.imageWidth + border * 2;
		const framedHeight = this.imageHeight + top + bottom;

		const getLayout = () => {
			const scale = Math.min(1, maxWidth / framedWidth, maxHeight / framedHeight);
			const imageAreaW = Math.max(1, Math.floor(this.imageWidth * scale));
			const imageAreaH = Math.max(1, Math.floor(this.imageHeight * scale));
			const paddingSide = Math.floor(border * scale);
			const paddingTop = Math.floor(top * scale);
			const paddingBottom = Math.floor(bottom * scale);
			return {
				imageAreaH,
				paddingSide,
				paddingTop,
				paddingBottom,
				renderWidth: imageAreaW + paddingSide * 2,
				renderHeight: imageAreaH + paddingTop + paddingBottom,
			};
		};

		let layout;
		let buffer;
		do {
			layout = getLayout();
			this.compositor.changeResolution(layout.renderWidth, layout.renderHeight);
			buffer = this.compositor.getDrawingBufferSize();
			if (buffer.width < 1 || buffer.height < 1) throw new Error('WebGL drawing buffer is unavailable');

			// Chromium can shrink the backbuffer below the advertised WebGL limits.
			maxWidth = Math.min(maxWidth, buffer.width);
			maxHeight = Math.min(maxHeight, buffer.height);
		} while (buffer.width < layout.renderWidth || buffer.height < layout.renderHeight);

		const { imageAreaH, paddingSide, paddingTop, paddingBottom, renderWidth, renderHeight } = layout;
		const topLabelImage = params.labelTop.enabled
			? await this.renderLabel(renderWidth, paddingTop, paddingSide, paddingSide, imageAreaH, params.fgColor, params.font, params.labelTop)
			: null;
		const bottomLabelImage = params.labelBottom.enabled
			? await this.renderLabel(renderWidth, paddingBottom, paddingSide, paddingSide, imageAreaH, params.fgColor, params.font, params.labelBottom)
			: null;
		if (renderVersion !== this.renderVersion) return;
		if (topLabelImage != null) this.compositor.registerTexture('topLabel', topLabelImage);
		if (bottomLabelImage != null) this.compositor.registerTexture('bottomLabel', bottomLabelImage);

		this.compositor.render([{
			functionId: 'frame',
			id: 'a',
			params: {
				image: 'image',
				topLabel: 'topLabel',
				bottomLabel: 'bottomLabel',
				topLabelEnabled: topLabelImage != null,
				bottomLabelEnabled: bottomLabelImage != null,
				paddingLeft: paddingSide / renderWidth,
				paddingRight: paddingSide / renderWidth,
				paddingTop: paddingTop / renderHeight,
				paddingBottom: paddingBottom / renderHeight,
				bg: params.bgColor,
			},
		}]);
	}

	/*
	 * disposeCanvas = true だとloseContextを呼ぶため、コンストラクタで渡されたcanvasも再利用不可になるので注意
	 */
	public destroy(disposeCanvas = true): void {
		this.renderVersion++;
		this.compositor.destroy(disposeCanvas);
	}
}
