<!--
SPDX-FileCopyrightText: syuilo and misskey-project
SPDX-License-Identifier: AGPL-3.0-only
-->

<template>
<div class="_panel" :class="$style.root">
	<MkA :class="$style.link" :to="to">{{ list.name }} <slot name="suffix"></slot></MkA>
	<MkAvatars v-if="list.userIds != null" :class="$style.avatars" :userIds="list.userIds" :limit="limit"/>
</div>
</template>

<script lang="ts" setup>
import * as Misskey from 'misskey-js';
import MkAvatars from '@/components/MkAvatars.vue';

defineProps<{
	list: Misskey.entities.UserList;
	to: string;
	limit?: number;
}>();
</script>

<style lang="scss" module>
.root {
	position: relative;
	display: block;
	padding: 16px;
	border: solid 1px var(--MI_THEME-divider);
	border-radius: 6px;
	margin-bottom: 8px;

	&:hover {
		border: solid 1px var(--MI_THEME-accent);
	}
}

.link {
	display: block;
	margin-bottom: 4px;

	&::after {
		content: '';
		position: absolute;
		inset: 0;
	}
}

.avatars {
	position: relative;
	z-index: 1;
	pointer-events: none;

	/* アバター以外へのクリックはリストへのリンクに通す */
	:global(a) {
		pointer-events: auto;
	}
}
</style>
