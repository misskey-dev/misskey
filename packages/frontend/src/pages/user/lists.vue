<!--
SPDX-FileCopyrightText: syuilo and misskey-project
SPDX-License-Identifier: AGPL-3.0-only
-->

<template>
<MkStickyContainer>
	<div class="_spacer" style="--MI_SPACER-w: 700px;">
		<div>
			<MkPagination v-slot="{items}" :paginator="paginator" withControl>
				<MkUserListPreview v-for="list in items" :key="list.id" :list="list" :to="`/list/${ list.id }`"/>
			</MkPagination>
		</div>
	</div>
</MkStickyContainer>
</template>

<script lang="ts" setup>
import { markRaw } from 'vue';
import * as Misskey from 'misskey-js';
import MkPagination from '@/components/MkPagination.vue';
import MkStickyContainer from '@/components/global/MkStickyContainer.vue';
import MkUserListPreview from '@/components/MkUserListPreview.vue';
import { Paginator } from '@/utility/paginator.js';

const props = defineProps<{
	user: Misskey.entities.UserDetailed;
}>();

const paginator = markRaw(new Paginator('users/lists/list', {
	noPaging: true,
	limit: 10,
	params: {
		userId: props.user.id,
	},
}));
</script>
