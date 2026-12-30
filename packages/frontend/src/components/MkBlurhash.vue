<!--
SPDX-FileCopyrightText: syuilo and misskey-project
SPDX-License-Identifier: AGPL-3.0-only
-->

<template>
<canvas
	v-show="show"
	ref="canvas"
	:width="canvasWidth"
	:height="canvasHeight"
	draggable="false"
	tabindex="-1"
	style="-webkit-user-drag: none;"
></canvas>
</template>

<script lang="ts">
import DrawBlurhash from '@/workers/draw-blurhash?worker';
import TestWebGL2 from '@/workers/test-webgl2?worker';
import { WorkerMultiDispatch } from '@@/js/worker-multi-dispatch.js';

// テスト環境で Web Worker インスタンスは作成できない
// eslint-disable-next-line @typescript-eslint/ban-ts-comment
// @ts-expect-error
const isTest = (import.meta.env.MODE === 'test' || window.isPlaywright);

// Worker で描画できない環境では null になり、メインスレッドで表示用キャンバスへ直接描画する
const workersPromise = new Promise<WorkerMultiDispatch | null>(resolve => {
	if (isTest) {
		resolve(null);
		return;
	}

	const testWorker = new TestWebGL2();
	testWorker.addEventListener('message', event => {
		if (event.data.result) {
			const workers = new WorkerMultiDispatch(
				() => new DrawBlurhash(),
				Math.min(navigator.hardwareConcurrency - 1, 4),
			);
			resolve(workers);
		} else {
			resolve(null);
		}
		testWorker.terminate();
	});
});

</script>

<script lang="ts" setup>
import { watch, ref, shallowRef, useTemplateRef, onMounted, onUnmounted } from 'vue';
import { genId } from '@/utility/id.js';
import { extractAvgColorFromBlurhash } from '@@/js/extract-avg-color-from-blurhash.js';

const props = withDefaults(defineProps<{
	blurhash: string | null;
	onlyAvgColor?: boolean;
	width?: number;
	height?: number;
	// v-showが何故か動作しないため
	show?: boolean;
}>(), {
	onlyAvgColor: false,
	width: 64,
	height: 64,
	show: true,
});

const canvas = useTemplateRef('canvas');
const canvasWidth = ref(64);
const canvasHeight = ref(64);
const viewId = genId();
const bitmapTmp = shallowRef<CanvasImageSource | undefined>();
// メインスレッドで描画しようとしたときに canvas がまだなかった
let renderPending = false;

watch([() => props.width, () => props.height, canvas], () => {
	const ratio = props.width / props.height;
	if (!Number.isFinite(ratio) || ratio <= 0) {
		canvasWidth.value = 64;
		canvasHeight.value = 64;
	} else if (ratio > 1) {
		canvasWidth.value = Math.round(64 * ratio);
		canvasHeight.value = 64;
	} else {
		canvasWidth.value = 64;
		canvasHeight.value = Math.round(64 / ratio);
	}
}, {
	immediate: true,
});

watch(() => props.blurhash, () => {
	draw();
});

function drawImage(bitmap: CanvasImageSource) {
	// canvasがない（mountedされていない）場合はTmpに保存しておく
	if (!canvas.value) {
		bitmapTmp.value = bitmap;
		return;
	}

	// canvasがあれば描画する
	bitmapTmp.value = undefined;
	const ctx = canvas.value.getContext('2d');
	if (!ctx) return;
	ctx.drawImage(bitmap, 0, 0, canvasWidth.value, canvasHeight.value);
}

function drawAvg() {
	if (!canvas.value) return;

	const color = (props.blurhash != null && extractAvgColorFromBlurhash(props.blurhash)) || '#888';

	const ctx = canvas.value.getContext('2d');
	if (!ctx) return;

	// avgColorでお茶をにごす
	ctx.beginPath();
	ctx.fillStyle = color;
	ctx.fillRect(0, 0, canvasWidth.value, canvasHeight.value);
}

async function draw() {
	if (isTest && props.blurhash == null) return;

	drawAvg();

	if (props.blurhash == null) return;

	if (props.onlyAvgColor) return;

	const workers = await workersPromise;
	if (workers != null) {
		workers.postMessage(
			{
				id: viewId,
				hash: props.blurhash,
			},
			undefined,
		);
	} else {
		await renderOnMainThread();
	}
}

async function renderOnMainThread() {
	try {
		const { render } = await import('buraha');
		// 読み込みを待つ間に表示内容が変わっているかもしれないので、最新の状態を見る
		if (props.blurhash == null || props.onlyAvgColor) return;
		if (!canvas.value) {
			renderPending = true;
			return;
		}
		renderPending = false;
		render(props.blurhash, canvas.value);
	} catch (error) {
		console.error('Error occurred during drawing blurhash', error);
	}
}

function workerOnMessage(event: MessageEvent) {
	if (event.data.id !== viewId) return;
	drawImage(event.data.bitmap as ImageBitmap);
}

workersPromise.then(workers => {
	if (workers != null) {
		workers.addListener(workerOnMessage);
	}

	draw();
});

onMounted(() => {
	// drawImageがmountedより先に呼ばれている場合はここで描画する
	if (bitmapTmp.value) {
		drawImage(bitmapTmp.value);
	}
	if (renderPending) {
		// マウント前は平均色も塗れていないので、描画に失敗したときのために先に塗っておく
		drawAvg();
		renderOnMainThread();
	}
});

onUnmounted(() => {
	workersPromise.then(workers => {
		if (workers != null) {
			workers.removeListener(workerOnMessage);
		}
	});
});
</script>
