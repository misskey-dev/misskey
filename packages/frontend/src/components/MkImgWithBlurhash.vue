<!--
SPDX-FileCopyrightText: syuilo and misskey-project
SPDX-License-Identifier: AGPL-3.0-only
-->

<template>
<div :class="['chromatic-ignore', $style.root, { [$style.cover]: cover }]" :title="title ?? ''">
	<MkBlurhash
		:class="$style.canvas"
		:blurhash="hash ?? null"
		:height="props.height"
		:width="props.width"
		:show="hide"
	/>
	<img
		v-show="!hide"
		ref="img"
		:height="props.height"
		:width="props.width"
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

<script lang="ts" setup>
import { computed, nextTick, useTemplateRef, watch, ref } from 'vue';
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
	marker?: string;
}>(), {
	src: null,
	alt: '',
	title: null,
	height: 64,
	width: 64,
	cover: true,
	forceBlurhash: false,
});

const img = useTemplateRef('img');
const loaded = ref(false);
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
