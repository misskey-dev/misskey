/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import type { DropAndFusionGame, Mono } from 'misskey-bubble-game';

type Sprite = {
	image: HTMLImageElement;
	/** 当たり判定の大きさに対する画像の大きさの倍率 */
	scale: number;
};

/**
 * バブルゲームのフィールドに出ているアイテムをcanvasに描画する
 */
export class BubbleGameRenderer {
	private readonly ctx: CanvasRenderingContext2D;
	private readonly pixelRatio = Math.max(2, window.devicePixelRatio);
	private raf: number | null = null;

	constructor(
		private readonly game: DropAndFusionGame,
		canvas: HTMLCanvasElement,
		private readonly getSprite: (mono: Mono) => Sprite | null,
	) {
		canvas.width = game.GAME_WIDTH * this.pixelRatio;
		canvas.height = game.GAME_HEIGHT * this.pixelRatio;

		const ctx = canvas.getContext('2d');
		if (ctx == null) throw new Error('Failed to get 2d context');
		this.ctx = ctx;
	}

	public start() {
		if (this.raf != null) return;

		const loop = () => {
			this.render();
			this.raf = window.requestAnimationFrame(loop);
		};
		loop();
	}

	public stop() {
		if (this.raf == null) return;
		window.cancelAnimationFrame(this.raf);
		this.raf = null;
	}

	private render() {
		const { ctx, game, pixelRatio } = this;

		ctx.setTransform(pixelRatio, 0, 0, pixelRatio, 0, 0);
		ctx.clearRect(0, 0, game.GAME_WIDTH, game.GAME_HEIGHT);

		for (const body of game.getBodies()) {
			const sprite = this.getSprite(body.mono);
			if (sprite == null || !sprite.image.complete || sprite.image.naturalWidth === 0) continue;

			const width = body.mono.sizeX * sprite.scale;
			const height = body.mono.sizeY * sprite.scale;
			const cos = Math.cos(body.angle) * pixelRatio;
			const sin = Math.sin(body.angle) * pixelRatio;
			ctx.setTransform(cos, sin, -sin, cos, body.x * pixelRatio, body.y * pixelRatio);
			ctx.drawImage(sprite.image, -width / 2, -height / 2, width, height);
		}
	}
}
