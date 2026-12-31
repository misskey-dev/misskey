<!--
SPDX-FileCopyrightText: syuilo and misskey-project
SPDX-License-Identifier: AGPL-3.0-only
-->

<template>
<div ref="root" :class="['chromatic-ignore', $style.root, { [$style.cover]: cover }]" :title="title ?? ''">
	<MkBlurhash
		:class="$style.canvas"
		:blurhash="hash ?? null"
		:height="props.height"
		:width="props.width"
		:onlyAvgColor="props.onlyAvgColor"
		:show="hide"
	/>
	<img
		v-show="!hide"
		ref="img"
		:height="imgHeight ?? undefined"
		:width="imgWidth ?? undefined"
		:class="$style.img"
		:src="src ?? undefined"
		:title="title ?? undefined"
		:alt="alt ?? undefined"
		:data-marker="marker ?? undefined"
		loading="eager"
		decoding="async"
		draggable="false"
		tabindex="-1"
		style="-webkit-user-drag: none;"
	/>
</div>
</template>

<script lang="ts">
const onMeasuredSymbol = Symbol();

type MeasurableElement = HTMLElement & {
	[onMeasuredSymbol]?: (width: number) => void;
};

// 要素の表示幅を、レイアウトを強制せずに取得するためのもの
const observer = new ResizeObserver((entries) => {
	for (const entry of entries) {
		const el = entry.target as MeasurableElement;
		// NOTE: レイアウト計算の直後に呼ばれるので、ここでclientWidthを読んでもレイアウトは強制されない
		el[onMeasuredSymbol]?.(el.clientWidth);
	}
});
</script>

<script lang="ts" setup>
import { computed, nextTick, onBeforeUnmount, useTemplateRef, watch, ref } from 'vue';
import MkBlurhash from '@/components/MkBlurhash.vue';

const props = withDefaults(defineProps<{
	src?: string | null;
	hash?: string | null;
	alt?: string | null;
	title?: string | null;
	height?: number;
	width?: number;
	cover?: boolean;
	forceBlurhash?: boolean;
	onlyAvgColor?: boolean; // 軽量化のためにBlurhashを使わずに平均色だけを描画
	marker?: string;
}>(), {
	src: null,
	alt: '',
	title: null,
	height: 64,
	width: 64,
	cover: true,
	forceBlurhash: false,
	onlyAvgColor: false,
});

const root = useTemplateRef('root');
const img = useTemplateRef('img');
const loaded = ref(false);
const rootWidth = ref<number | null>(null);
const imgWidth = computed(() => rootWidth.value ?? 300);
const imgHeight = computed(() => Math.round(imgWidth.value / (props.width / props.height)));
const hide = computed(() => !loaded.value || props.forceBlurhash);

function waitForDecode() {
	if (props.src != null && props.src !== '') {
		nextTick()
			.then(() => img.value?.decode())
			.then(() => {
				loaded.value = true;
			}, error => {
				console.log('Error occurred during decoding image', img.value, error);
			});
	} else {
		loaded.value = false;
	}
}

function unobserve(el: MeasurableElement | null) {
	if (el == null) return;
	observer.unobserve(el);
	delete el[onMeasuredSymbol];
}

/** 表示幅を一度だけ計測する */
function measure(el: MeasurableElement) {
	el[onMeasuredSymbol] = (width) => {
		rootWidth.value = width;
		unobserve(el);
	};
	observer.observe(el);
}

watch(root, (el: MeasurableElement | null, oldEl: MeasurableElement | null | undefined) => {
	unobserve(oldEl ?? null);
	if (el != null) measure(el);
}, {
	immediate: true,
});

watch([() => props.width, () => props.height], () => {
	if (root.value != null) measure(root.value);
});

onBeforeUnmount(() => {
	unobserve(root.value);
});

watch(() => props.src, () => {
	waitForDecode();
}, {
	immediate: true,
});
</script>

<style lang="scss" module>
.root {
	position: relative;
	width: 100%;
	height: 100%;

	&.cover {
		> .canvas,
		> .img {
			object-fit: cover;
		}
	}
}

.canvas,
.img {
	display: block;
	width: 100%;
	height: 100%;
}

.canvas {
	object-fit: contain;
}

.img {
	object-fit: contain;
}
</style>
