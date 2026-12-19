<!--
SPDX-FileCopyrightText: Ebise Lutica and GitHub Contributors
SPDX-License-Identifier: AGPL-3.0-only
-->

<template>
	<MkWindow ref="window"
		:initialWidth="520"
		:initialHeight="274"
		:canResize="true"
		:mini="true"
		:front="true"
		@closed="emit('closed')">
	<MkPostForm fixed style="margin: 0" v-bind="props" autofocus/>
</MkWindow>
</template>

<script lang="ts" setup>
import type { PostFormProps } from '@/types/post-form.js';
import MkWindow from '@/components/MkWindow.vue';
import MkPostForm from '@/components/MkPostForm.vue';

const props = defineProps<PostFormProps>();

const emit = defineEmits<{
	(ev: 'closed'): void;
}>();
</script>
