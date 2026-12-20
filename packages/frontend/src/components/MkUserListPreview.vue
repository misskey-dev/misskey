<!--
SPDX-FileCopyrightText: syuilo and misskey-project
SPDX-License-Identifier: AGPL-3.0-only
-->

<template>
<MkA class="_panel" :class="$style.root" :to="to">
	<div :class="$style.name">{{ list.name }} <slot name="suffix"></slot></div>
	<MkAvatars v-if="list.userIds != null" :userIds="list.userIds" :limit="limit" :link="false"/>
</MkA>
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
	display: block;
	padding: 16px;
	border: solid 1px var(--MI_THEME-divider);
	border-radius: 6px;
	margin-bottom: 8px;

	&:hover {
		border: solid 1px var(--MI_THEME-accent);
	}
}

.name {
	margin-bottom: 4px;
}
</style>
