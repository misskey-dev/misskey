/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import { Box, Circle, Polygon, Settings, World } from 'planck';
import type { Body, Contact, Shape } from 'planck';

/**
 * このモジュールの外側では、長さの単位は全てpx、速度の単位は全てpx/frameとして扱う
 */

const PX_PER_METER = 50; // 物理エンジンは0.1m～10m程度の物体で最も安定するので、それに収まる値にする
const FPS = 60;
const SUB_STEPS = 2; // 1だと積み上がったときに細かく揺れ続ける
const VELOCITY_ITERATIONS = 8;
const POSITION_ITERATIONS = 3;

// 既定の上限(12)では足りない形状があるため引き上げる
// 複数の形状に切り分けて上限に収めると、継ぎ目に他の物体の角が入り込んだときに震え続けてしまう
Settings.maxPolygonVertices = 32;

export type Vec = { x: number; y: number; };

export type PhysicsShape = {
	type: 'circle';
	radius: number;
} | {
	type: 'rectangle';
	width: number;
	height: number;
} | {
	/** 物体の中心を原点とした頂点。凹んでいる形状は凸包として扱う */
	type: 'polygon';
	vertices: Vec[];
};

export type PhysicsMaterial = {
	density: number;
	restitution: number;
	friction: number;
	damping: number; // 1秒あたりの減衰
};

/** 物体の位置と角度。PhysicsWorld#step のたびに更新され、物体を取り除いた後は最後の値が残る */
export type PhysicsBody = {
	readonly id: number;
	x: number;
	y: number;
	angle: number;
};

export type PhysicsCollision<T extends PhysicsBody> = {
	/** nullは壁 */
	bodyA: T | null;
	bodyB: T;
	/** 衝突する直前に互いに近づいていた速さ */
	speed: number;
};

function cross(o: Vec, a: Vec, b: Vec) {
	return ((a.x - o.x) * (b.y - o.y)) - ((a.y - o.y) * (b.x - o.x));
}

function getConvexHull(vertices: Vec[]): Vec[] {
	const sorted = vertices.toSorted((a, b) => a.x - b.x || a.y - b.y);

	const buildChain = (points: Vec[]) => {
		const chain: Vec[] = [];
		for (const point of points) {
			while (chain.length >= 2 && cross(chain[chain.length - 2], chain[chain.length - 1], point) <= 0) chain.pop();
			chain.push(point);
		}
		chain.pop(); // もう片方の始点と重複するため
		return chain;
	};

	return [...buildChain(sorted), ...buildChain(sorted.toReversed())];
}

function createShape(shape: PhysicsShape): Shape {
	switch (shape.type) {
		case 'circle': return new Circle(shape.radius / PX_PER_METER);
		case 'rectangle': return new Box(shape.width / 2 / PX_PER_METER, shape.height / 2 / PX_PER_METER);
		case 'polygon': return new Polygon(getConvexHull(shape.vertices).map(v => ({ x: v.x / PX_PER_METER, y: v.y / PX_PER_METER })));
	}
}

export class PhysicsWorld<T extends PhysicsBody> {
	private world: World;
	private bodies = new Map<T, Body>();
	private collisions = new Map<string, PhysicsCollision<T>>();

	/**
	 * @param gravity 重力加速度 (px/s²)
	 */
	constructor(gravity: number) {
		this.world = new World({ gravity: { x: 0, y: gravity / PX_PER_METER } });
		this.world.on('begin-contact', contact => this.onBeginContact(contact));
	}

	private onBeginContact(contact: Contact) {
		const a = contact.getFixtureA().getBody();
		const b = contact.getFixtureB().getBody();
		const dataA = a.getUserData() as T | null;
		const dataB = b.getUserData() as T | null;

		const manifold = contact.getWorldManifold(null);
		if (manifold == null) return;
		const point = manifold.points[0];
		const velocityA = a.getLinearVelocityFromWorldPoint(point);
		const velocityB = b.getLinearVelocityFromWorldPoint(point);
		const approach = ((velocityA.x - velocityB.x) * manifold.normal.x) + ((velocityA.y - velocityB.y) * manifold.normal.y);
		const speed = Math.max(0, approach) * PX_PER_METER / FPS;

		// サブステップごとに触れ直した場合は、1回の衝突としてまとめる
		const key = `${dataA?.id ?? '-'}:${dataB?.id ?? '-'}`;
		const existing = this.collisions.get(key);
		if (existing != null) {
			existing.speed = Math.max(existing.speed, speed);
		} else if (dataB != null) {
			this.collisions.set(key, { bodyA: dataA, bodyB: dataB, speed });
		} else if (dataA != null) {
			this.collisions.set(key, { bodyA: null, bodyB: dataA, speed });
		}
	}

	public addWall(x: number, y: number, width: number, height: number, friction: number) {
		this.world.createBody({ type: 'static', position: { x: x / PX_PER_METER, y: y / PX_PER_METER } })
			.createFixture({ shape: new Box(width / 2 / PX_PER_METER, height / 2 / PX_PER_METER), friction });
	}

	public add(data: T, shape: PhysicsShape, material: PhysicsMaterial) {
		const body = this.world.createBody({
			type: 'dynamic',
			position: { x: data.x / PX_PER_METER, y: data.y / PX_PER_METER },
			angle: data.angle,
			linearDamping: material.damping,
			angularDamping: material.damping,
			userData: data,
		});
		body.createFixture({
			shape: createShape(shape),
			density: material.density,
			restitution: material.restitution,
			friction: material.friction,
		});
		this.bodies.set(data, body);
	}

	public remove(data: T) {
		const body = this.bodies.get(data);
		if (body == null) return;
		this.world.destroyBody(body);
		this.bodies.delete(data);
	}

	public clear() {
		for (const data of [...this.bodies.keys()]) this.remove(data);
	}

	public getBodies(): Iterable<T> {
		return this.bodies.keys();
	}

	/**
	 * 1フレーム進める
	 * @returns このフレームで新しく発生した衝突
	 */
	public step(): PhysicsCollision<T>[] {
		this.collisions.clear();

		for (let i = 0; i < SUB_STEPS; i++) {
			this.world.step(1 / FPS / SUB_STEPS, VELOCITY_ITERATIONS, POSITION_ITERATIONS);
		}

		for (const [data, body] of this.bodies) {
			const position = body.getPosition();
			data.x = position.x * PX_PER_METER;
			data.y = position.y * PX_PER_METER;
			data.angle = body.getAngle();
		}

		return [...this.collisions.values()];
	}
}
