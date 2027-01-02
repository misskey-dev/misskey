/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import { EventEmitter } from 'eventemitter3';
import seedrandom from 'seedrandom';
import { PhysicsWorld } from './physics.js';
import { NORAML_MONOS, SQUARE_MONOS, SWEETS_MONOS, YEN_MONOS } from './monos.js';
import type { PhysicsBody, PhysicsCollision, PhysicsShape, Vec } from './physics.js';

export type Mono = {
	id: string;
	level: number;
	sizeX: number;
	sizeY: number;
	shape: 'circle' | 'rectangle' | 'custom';
	vertices?: Vec[][];
	verticesSize?: number;
	score: number;
	dropCandidate: boolean;
};

/** フィールドに出ているアイテム */
export type MonoBody = PhysicsBody & {
	readonly mono: Mono;
};

type Log = {
	frame: number;
	operation: 'drop';
	x: number;
} | {
	frame: number;
	operation: 'hold';
} | {
	frame: number;
	operation: 'surrender';
};

export class DropAndFusionGame extends EventEmitter<{
	changeScore: (newScore: number) => void;
	changeCombo: (newCombo: number) => void;
	changeStock: (newStock: { id: string; mono: Mono }[]) => void;
	changeHolding: (newHolding: { id: string; mono: Mono } | null) => void;
	dropped: (x: number) => void;
	fusioned: (x: number, y: number, nextMono: Mono | null, scoreDelta: number) => void;
	/** speedは衝突の勢い(px/frame)、xは衝突したおおよその位置 */
	collision: (speed: number, x: number) => void;
	monoAdded: (mono: Mono) => void;
	gameOver: () => void;
}> {
	private COMBO_INTERVAL = 60; // frame
	public readonly GAME_VERSION = 5;
	public readonly GAME_WIDTH = 450;
	public readonly GAME_HEIGHT = 600;
	public readonly DROP_COOLTIME = 30; // frame
	public readonly PLAYAREA_MARGIN = 25;
	private readonly GRAVITY = 4000; // px/s²
	private readonly OVERFLOW_LINE_Y = 100;
	private readonly OVERFLOW_GRACE = 12; // frame
	private STOCK_MAX = 4;
	public readonly TICK_DELTA = 1000 / 60; // 60fps

	public frame = 0;
	private world: PhysicsWorld<MonoBody>;
	private latestBodyId = 0;
	private tickCallbackQueue: { frame: number; callback: () => void; }[] = [];
	private isGameOver = false;
	private gameMode: 'normal' | 'yen' | 'square' | 'sweets';
	private rng: () => number;
	private logs: Log[] = [];

	/**
	 * フィールドに出ていて、かつ合体の対象となるアイテム
	 */
	private fusionReadyBodyIds: MonoBody['id'][] = [];

	private gameOverReadyBodyIds: MonoBody['id'][] = [];

	/**
	 * ハコからあふれているアイテムと、あふれ始めたフレーム
	 */
	private overflowedAt = new Map<MonoBody['id'], number>();

	/**
	 * fusion予約アイテムのペア
	 * TODO: これらのモノは光らせるなどの演出をすると視覚的に楽しそう
	 */
	private fusionReservedPairs: { bodyA: MonoBody; bodyB: MonoBody }[] = [];

	private latestDroppedAt = 0; // frame
	private latestFusionedAt = 0; // frame
	private stock: { id: string; mono: Mono }[] = [];
	private holding: { id: string; mono: Mono } | null = null;

	public get monoDefinitions() {
		switch (this.gameMode) {
			case 'normal': return NORAML_MONOS;
			case 'yen': return YEN_MONOS;
			case 'square': return SQUARE_MONOS;
			case 'sweets': return SWEETS_MONOS;
		}
	}

	private _combo = 0;
	private get combo() {
		return this._combo;
	}
	private set combo(value: number) {
		this._combo = value;
		this.emit('changeCombo', value);
	}

	private _score = 0;
	private get score() {
		return this._score;
	}
	private set score(value: number) {
		this._score = value;
		this.emit('changeScore', value);
	}

	public replayPlaybackRate = 1;

	constructor(env: {
		seed: string;
		gameMode: DropAndFusionGame['gameMode'];
	}) {
		super();

		//#region BIND
		this.tick = this.tick.bind(this);
		//#endregion

		this.gameMode = env.gameMode;
		this.rng = seedrandom(env.seed);

		this.world = new PhysicsWorld(this.GRAVITY);

		//#region walls
		const thickness = 100;
		const friction = 0.7;
		const wallHeight = this.GAME_HEIGHT * 3; // 高く積み上がっても外に出ないよう、画面外まで伸ばしておく
		this.world.addWall(this.GAME_WIDTH / 2, this.GAME_HEIGHT + (thickness / 2) - this.PLAYAREA_MARGIN, this.GAME_WIDTH, thickness, friction);
		this.world.addWall(this.GAME_WIDTH + (thickness / 2) - this.PLAYAREA_MARGIN, this.GAME_HEIGHT - (wallHeight / 2), thickness, wallHeight, friction);
		this.world.addWall(-((thickness / 2) - this.PLAYAREA_MARGIN), this.GAME_HEIGHT - (wallHeight / 2), thickness, wallHeight, friction);
		//#endregion
	}

	public msToFrame(ms: number) {
		return Math.round(ms / this.TICK_DELTA);
	}

	public frameToMs(frame: number) {
		return frame * this.TICK_DELTA;
	}

	private getMonoShape(mono: Mono): PhysicsShape {
		switch (mono.shape) {
			case 'circle': return { type: 'circle', radius: mono.sizeX / 2 };
			case 'rectangle': return { type: 'rectangle', width: mono.sizeX, height: mono.sizeY };
			case 'custom': {
				const { vertices, verticesSize } = mono;
				if (vertices == null || verticesSize == null) throw new Error('vertices not defined');
				return {
					type: 'polygon',
					vertices: vertices.flat().map(v => ({
						x: ((v.x / verticesSize) - 0.5) * mono.sizeX,
						y: ((v.y / verticesSize) - 0.5) * mono.sizeY,
					})),
				};
			}
		}
	}

	private addBody(mono: Mono, x: number, y: number): MonoBody {
		const body: MonoBody = { id: ++this.latestBodyId, mono, x, y, angle: 0 };
		this.world.add(body, this.getMonoShape(mono), {
			density: 1,
			restitution: 0.2,
			friction: 0.7,
			damping: 1.2,
		});
		return body;
	}

	private fusion(bodyA: MonoBody, bodyB: MonoBody) {
		if (this.latestFusionedAt > this.frame - this.COMBO_INTERVAL) {
			this.combo++;
		} else {
			this.combo = 1;
		}
		this.latestFusionedAt = this.frame;

		const newX = (bodyA.x + bodyB.x) / 2;
		const newY = (bodyA.y + bodyB.y) / 2;

		this.fusionReadyBodyIds = this.fusionReadyBodyIds.filter(x => x !== bodyA.id && x !== bodyB.id);
		this.gameOverReadyBodyIds = this.gameOverReadyBodyIds.filter(x => x !== bodyA.id && x !== bodyB.id);
		this.overflowedAt.delete(bodyA.id);
		this.overflowedAt.delete(bodyB.id);
		this.world.remove(bodyA);
		this.world.remove(bodyB);

		const currentMono = bodyA.mono;
		const nextMono = this.monoDefinitions.find(x => x.level === currentMono.level + 1) ?? null;

		if (nextMono) {
			const body = this.addBody(nextMono, newX, newY);

			// 連鎖してfusionした場合の分かりやすさのため少し間を置いてからfusion対象になるようにする
			this.tickCallbackQueue.push({
				frame: this.frame + this.msToFrame(100),
				callback: () => {
					this.fusionReadyBodyIds.push(body.id);
				},
			});

			this.emit('monoAdded', nextMono);
		}

		const hasComboBonus = this.gameMode !== 'yen' && this.gameMode !== 'sweets';
		const comboBonus = hasComboBonus ? 1 + ((this.combo - 1) / 5) : 1;
		const additionalScore = Math.round(currentMono.score * comboBonus);
		this.score += additionalScore;

		this.emit('fusioned', newX, newY, nextMono, additionalScore);
	}

	private onCollision({ bodyA, bodyB, speed }: PhysicsCollision<MonoBody>) {
		if (bodyA == null) {
			this.emit('collision', speed, bodyB.x);
			return;
		}

		const shouldFusion = (bodyA.mono.id === bodyB.mono.id) &&
			!this.fusionReservedPairs.some(x =>
				x.bodyA.id === bodyA.id ||
				x.bodyA.id === bodyB.id ||
				x.bodyB.id === bodyA.id ||
				x.bodyB.id === bodyB.id);

		if (shouldFusion) {
			if (this.fusionReadyBodyIds.includes(bodyA.id) && this.fusionReadyBodyIds.includes(bodyB.id)) {
				this.fusion(bodyA, bodyB);
			} else {
				this.fusionReservedPairs.push({ bodyA, bodyB });
				this.tickCallbackQueue.push({
					frame: this.frame + this.msToFrame(100),
					callback: () => {
						this.fusionReservedPairs = this.fusionReservedPairs.filter(x => x.bodyA.id !== bodyA.id && x.bodyB.id !== bodyB.id);
						this.fusion(bodyA, bodyB);
					},
				});
			}
		} else {
			if (!this.gameOverReadyBodyIds.includes(bodyA.id)) this.gameOverReadyBodyIds.push(bodyA.id);
			if (!this.gameOverReadyBodyIds.includes(bodyB.id)) this.gameOverReadyBodyIds.push(bodyB.id);

			this.emit('collision', speed, (bodyA.x + bodyB.x) / 2);
		}
	}

	/**
	 * ハコからあふれたかどうかの判定
	 *
	 * 合体の勢いなどで一瞬はみ出しただけでゲームオーバーにならないよう、中心がラインを越えた状態が続いた場合のみあふれたとみなす
	 */
	private checkOverflow() {
		if (this.isGameOver) return;

		for (const body of this.world.getBodies()) {
			if (body.y >= this.OVERFLOW_LINE_Y || !this.gameOverReadyBodyIds.includes(body.id)) {
				this.overflowedAt.delete(body.id);
				continue;
			}

			const overflowedAt = this.overflowedAt.get(body.id);
			if (overflowedAt == null) {
				this.overflowedAt.set(body.id, this.frame);
			} else if (this.frame - overflowedAt >= this.OVERFLOW_GRACE) {
				this.gameOver();
				return;
			}
		}
	}

	public surrender() {
		this.logs.push({
			frame: this.frame,
			operation: 'surrender',
		});

		this.gameOver();
	}

	private gameOver() {
		this.isGameOver = true;
		this.emit('gameOver');
	}

	public start() {
		for (let i = 0; i < this.STOCK_MAX; i++) {
			this.stock.push({
				id: this.rng().toString(),
				mono: this.monoDefinitions.filter(x => x.dropCandidate)[Math.floor(this.rng() * this.monoDefinitions.filter(x => x.dropCandidate).length)],
			});
		}
		this.emit('changeStock', this.stock);
	}

	public getLogs() {
		return this.logs;
	}

	public tick() {
		this.frame++;

		if (this.latestFusionedAt < this.frame - this.COMBO_INTERVAL) {
			this.combo = 0;
		}

		this.tickCallbackQueue = this.tickCallbackQueue.filter(x => {
			if (x.frame === this.frame) {
				x.callback();
				return false;
			} else {
				return true;
			}
		});

		for (const collision of this.world.step()) {
			this.onCollision(collision);
		}
		this.checkOverflow();

		const hasNextTick = !this.isGameOver;

		return hasNextTick;
	}

	public getBodies(): Iterable<Readonly<MonoBody>> {
		return this.world.getBodies();
	}

	public getActiveMonos() {
		return Array.from(this.world.getBodies(), x => x.mono);
	}

	public drop(_x: number) {
		if (this.isGameOver) return;
		if (this.frame - this.latestDroppedAt < this.DROP_COOLTIME) return;

		const head = this.stock.shift();
		if (!head) return;

		this.stock.push({
			id: this.rng().toString(),
			mono: this.monoDefinitions.filter(x => x.dropCandidate)[Math.floor(this.rng() * this.monoDefinitions.filter(x => x.dropCandidate).length)],
		});
		this.emit('changeStock', this.stock);

		const inputX = Math.round(_x);
		const x = Math.min(this.GAME_WIDTH - this.PLAYAREA_MARGIN - (head.mono.sizeX / 2), Math.max(this.PLAYAREA_MARGIN + (head.mono.sizeX / 2), inputX));
		this.logs.push({
			frame: this.frame,
			operation: 'drop',
			x: inputX,
		});

		const body = this.addBody(head.mono, x, 50 + head.mono.sizeY / 2);

		this.fusionReadyBodyIds.push(body.id);
		this.latestDroppedAt = this.frame;

		this.emit('dropped', x);
		this.emit('monoAdded', head.mono);
	}

	public hold() {
		if (this.isGameOver) return;

		this.logs.push({
			frame: this.frame,
			operation: 'hold',
		});

		if (this.holding) {
			const head = this.stock.shift();
			if (!head) return;
			this.stock.unshift(this.holding);
			this.holding = head;
			this.emit('changeHolding', this.holding);
			this.emit('changeStock', this.stock);
		} else {
			const head = this.stock.shift();
			if (!head) return;
			this.holding = head;
			this.stock.push({
				id: this.rng().toString(),
				mono: this.monoDefinitions.filter(x => x.dropCandidate)[Math.floor(this.rng() * this.monoDefinitions.filter(x => x.dropCandidate).length)],
			});
			this.emit('changeHolding', this.holding);
			this.emit('changeStock', this.stock);
		}
	}

	public static serializeLogs(logs: Log[]) {
		const _logs: number[][] = [];

		for (let i = 0; i < logs.length; i++) {
			const log = logs[i];
			const frameDelta = i === 0 ? log.frame : log.frame - logs[i - 1].frame;

			switch (log.operation) {
				case 'drop':
					_logs.push([frameDelta, 0, log.x]);
					break;
				case 'hold':
					_logs.push([frameDelta, 1]);
					break;
				case 'surrender':
					_logs.push([frameDelta, 2]);
					break;
			}
		}

		return _logs;
	}

	public static deserializeLogs(logs: number[][]) {
		const _logs: Log[] = [];

		let frame = 0;

		for (const log of logs) {
			const frameDelta = log[0];
			frame += frameDelta;

			const operation = log[1];

			switch (operation) {
				case 0:
					_logs.push({
						frame,
						operation: 'drop',
						x: log[2],
					});
					break;
				case 1:
					_logs.push({
						frame,
						operation: 'hold',
					});
					break;
				case 2:
					_logs.push({
						frame,
						operation: 'surrender',
					});
					break;
			}
		}

		return _logs;
	}

	public dispose() {
		this.world.clear();
	}
}
