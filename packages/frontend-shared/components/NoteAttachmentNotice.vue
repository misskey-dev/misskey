<!--
SPDX-FileCopyrightText: syuilo and misskey-project
SPDX-License-Identifier: AGPL-3.0-only
-->

<template>
<div :class="$style.root">
	<span>{{ message }}</span>
	<a v-if="originalNoteUrl" :href="originalNoteUrl" target="_blank" rel="nofollow noopener noreferrer">{{ linkLabel }}</a>
</div>
</template>

<script lang="ts" setup>
defineProps<{
	originalNoteUrl?: string | null;
	message: string;
	linkLabel: string;
}>();
</script>

<style lang="scss" module>
.root {
	box-sizing: border-box;
	display: flex;
	flex-direction: column;
	justify-content: safe center;
	align-items: center;
	gap: 4px;
	padding: 8px;
	overflow: auto;
	text-align: center;
	font-size: 0.85em;
	background: var(--MI_THEME-bg);
	cursor: auto;
}

.root a {
	text-decoration: underline;
}
</style>
