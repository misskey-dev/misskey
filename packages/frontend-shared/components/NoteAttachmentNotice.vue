<!--
SPDX-FileCopyrightText: syuilo and misskey-project
SPDX-License-Identifier: AGPL-3.0-only
-->

<template>
<p v-if="note.hasOversizedAttachments && !note.isHidden">
	{{ message }}
	<a v-if="note.url || note.uri" :href="note.url || note.uri" target="_blank" rel="nofollow noopener noreferrer">{{ linkLabel }}</a>
</p>
</template>

<script lang="ts" setup>
import type { entities } from 'misskey-js';

defineProps<{
	note: Pick<entities.Note, 'hasOversizedAttachments' | 'isHidden' | 'url' | 'uri'>;
	message: string;
	linkLabel: string;
}>();
</script>
