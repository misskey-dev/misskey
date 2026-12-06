<!--
SPDX-FileCopyrightText: syuilo and misskey-project
SPDX-License-Identifier: AGPL-3.0-only
-->

<template>
<div :class="$style.root">
	<i class="ti ti-alert-triangle" :class="$style.icon" aria-hidden="true"></i>
	<span>{{ message }}</span>
	<a v-if="originalNoteUrl" :class="$style.link" :href="originalNoteUrl" target="_blank" rel="nofollow noopener noreferrer">{{ linkLabel }}</a>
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
	font-size: 0.8em;
	padding: 16px;
	background: var(--MI_THEME-infoWarnBg);
	color: var(--MI_THEME-fg);
	border-radius: var(--MI-radius);

	&:not(:first-child) {
		margin-top: 8px;
	}
}

.icon {
	margin-inline-end: 8px;
	color: var(--MI_THEME-infoWarnFg);
}

.link {
	margin-inline-start: 4px;
	text-decoration: underline;
}
</style>
