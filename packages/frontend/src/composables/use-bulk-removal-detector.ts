/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import { nextTick, readonly, ref, watch } from 'vue';
import type { MisskeyEntity } from '@/utility/paginator.js';
import type { Ref } from 'vue';

// 一度にこれより多くの要素が取り除かれた場合は、大量に取り除かれたとみなす
const BULK_REMOVAL_THRESHOLD = 10;

/**
 * リストの要素が一度に大量に取り除かれたかどうかを検知する。返り値は、取り除かれた状態がレンダリングされる間だけtrueになる。
 *
 * TransitionGroupは要素ひとつひとつに対してスタイルやレイアウトの計算を強制するため、
 * 遡って大量に読み込んだタイムラインが先頭に戻って切り詰められるときなどに、数秒間画面が固まることがある。
 * 返り値がtrueの間TransitionGroupのアニメーションを無効にすることで、それを回避する。
 */
export function useBulkRemovalDetector(items: Ref<readonly MisskeyEntity[]>): Readonly<Ref<boolean>> {
	const isBulkRemoving = ref(false);

	// 追加と削除が同時に行われると件数には現れないため、IDで比較する
	watch(() => items.value.map(item => item.id), (ids, prevIds) => {
		const idSet = new Set(ids);
		const removedCount = prevIds.filter(id => !idSet.has(id)).length;
		if (removedCount <= BULK_REMOVAL_THRESHOLD) return;

		isBulkRemoving.value = true;
		nextTick(() => {
			isBulkRemoving.value = false;
		});
	}, { flush: 'pre' }); // レンダリングの前に有効にする必要がある

	return readonly(isBulkRemoving);
}
