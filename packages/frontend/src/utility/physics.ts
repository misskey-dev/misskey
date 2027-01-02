/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import { Box, Circle, MouseJoint, Polygon, World } from 'planck';
import type { Body, Shape } from 'planck';
import { startFixedTimestepLoop } from '@/utility/fixed-timestep-loop.js';

const PX_PER_METER = 50; // 物理エンジンは0.1m～10m程度の物体で最も安定するので、それに収まる値にする
const FPS = 60;
const GRAVITY = 1000; // px/s²
const GROUND_THICKNESS = 1024;
const CORNER_SEGMENTS = 2; // 角丸1つあたりの分割数。物理エンジンの頂点数の上限(12)に収まる値にする

function createRoundedRectangle(width: number, height: number, radius: number): Shape {
	const halfWidth = width / 2;
	const halfHeight = height / 2;
	const r = Math.min(radius, halfWidth, halfHeight);
	if (!(r >= 1)) return new Box(halfWidth / PX_PER_METER, halfHeight / PX_PER_METER);

	const vertices: { x: number; y: number; }[] = [];
	for (const [corner, [signX, signY]] of [[1, 1], [-1, 1], [-1, -1], [1, -1]].entries()) {
		for (let i = 0; i <= CORNER_SEGMENTS; i++) {
			const angle = (corner + (i / CORNER_SEGMENTS)) * (Math.PI / 2);
			vertices.push({
				x: ((signX * (halfWidth - r)) + (Math.cos(angle) * r)) / PX_PER_METER,
				y: ((signY * (halfHeight - r)) + (Math.sin(angle) * r)) / PX_PER_METER,
			});
		}
	}
	return new Polygon(vertices);
}

export function physics(container: HTMLElement) {
	const containerWidth = container.offsetWidth;
	const containerHeight = container.offsetHeight;

	// サイズ固定化(要らないかも？)
	container.style.position = 'relative';
	container.style.boxSizing = 'border-box';
	container.style.width = `${containerWidth}px`;
	container.style.height = `${containerHeight}px`;

	const world = new World({ gravity: { x: 0, y: GRAVITY / PX_PER_METER } });

	const ground = world.createBody({
		type: 'static',
		position: {
			x: containerWidth / 2 / PX_PER_METER,
			y: (containerHeight + (GROUND_THICKNESS / 2)) / PX_PER_METER,
		},
	});
	ground.createFixture({
		shape: new Box(containerWidth / 2 / PX_PER_METER, GROUND_THICKNESS / 2 / PX_PER_METER),
		restitution: 0.1,
		friction: 0.5,
	});

	const bodies = new Map<HTMLElement, Body>();
	for (const el of Array.from(container.children) as HTMLElement[]) {
		const left = el.dataset.physicsX ? parseInt(el.dataset.physicsX) : el.offsetLeft;
		const top = el.dataset.physicsY ? parseInt(el.dataset.physicsY) : el.offsetTop;
		// 大きさが0だと物理エンジンで扱えない
		const width = Math.max(el.offsetWidth, 1);
		const height = Math.max(el.offsetHeight, 1);

		const body = world.createBody({
			type: 'dynamic',
			position: {
				x: (left + (width / 2)) / PX_PER_METER,
				y: (top + (height / 2)) / PX_PER_METER,
			},
			linearDamping: 0.6,
			angularDamping: 0.6,
		});
		body.createFixture({
			shape: el.classList.contains('_physics_circle_')
				? new Circle(Math.max(width, height) / 2 / PX_PER_METER)
				: createRoundedRectangle(width, height, parseInt(window.getComputedStyle(el).borderRadius, 10)),
			density: 1,
			restitution: 0.5,
			friction: 0.5,
		});
		bodies.set(el, body);
	}

	for (const el of bodies.keys()) {
		el.style.position = 'absolute';
		el.style.top = '0';
		el.style.left = '0';
		el.style.margin = '0';
	}

	function render() {
		for (const [el, body] of bodies) {
			const { x, y } = body.getPosition();
			el.style.transform = `translate(${x * PX_PER_METER}px, ${y * PX_PER_METER}px) translate(-50%, -50%) rotate(${body.getAngle()}rad)`;
		}
	}

	render();

	//#region ドラッグ
	let drag: { pointerId: number; body: Body; joint: MouseJoint; } | null = null;

	function getPointerPosition(ev: PointerEvent) {
		const rect = container.getBoundingClientRect();
		return {
			x: (ev.clientX - rect.left) / PX_PER_METER,
			y: (ev.clientY - rect.top) / PX_PER_METER,
		};
	}

	function endDrag() {
		if (drag == null) return;
		world.destroyJoint(drag.joint);
		drag = null;
	}

	function onPointerdown(ev: PointerEvent) {
		if (drag != null || ev.button !== 0) return;

		const target = ev.target as Node;
		const body = Array.from(bodies).find(([el]) => el.contains(target))?.[1];
		if (body == null) return;

		const joint = new MouseJoint({
			maxForce: 1000 * body.getMass(),
			collideConnected: true, // 既定ではジョイントで繋いだ物体同士（ここでは床）と衝突しなくなるため
		}, ground, body, getPointerPosition(ev));
		world.createJoint(joint);
		body.setAwake(true);
		drag = { pointerId: ev.pointerId, body, joint };

		// コンテナの外に出てもドラッグを続けられるように
		container.setPointerCapture(ev.pointerId);
	}

	function onPointermove(ev: PointerEvent) {
		if (drag?.pointerId !== ev.pointerId) return;
		drag.joint.setTarget(getPointerPosition(ev));
	}

	function onPointerend(ev: PointerEvent) {
		if (drag?.pointerId !== ev.pointerId) return;
		endDrag();
	}

	container.style.touchAction = 'none'; // タッチでのドラッグ中にスクロールしないように
	container.addEventListener('pointerdown', onPointerdown);
	container.addEventListener('pointermove', onPointermove);
	container.addEventListener('pointerup', onPointerend);
	container.addEventListener('pointercancel', onPointerend);
	//#endregion

	const stopLoop = startFixedTimestepLoop(1000 / FPS, () => {
		world.step(1 / FPS);

		// 奈落に落ちたオブジェクトは消す
		for (const [el, body] of bodies) {
			if (body.getPosition().y * PX_PER_METER <= containerHeight + GROUND_THICKNESS) continue;
			if (drag?.body === body) endDrag();
			world.destroyBody(body);
			bodies.delete(el);
			el.style.visibility = 'hidden';
		}

		render();

		return true;
	});

	return {
		stop: () => {
			stopLoop();
			endDrag();
			container.removeEventListener('pointerdown', onPointerdown);
			container.removeEventListener('pointermove', onPointermove);
			container.removeEventListener('pointerup', onPointerend);
			container.removeEventListener('pointercancel', onPointerend);
		},
	};
}
