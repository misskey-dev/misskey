/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import { onActivated, onDeactivated, onUnmounted, watch } from 'vue';
import type { Ref } from 'vue';
import { getScrollContainer, scrollToTop } from '@@/js/scroll.js';
import { useDocumentVisibility } from '@@/js/use-document-visibility.js';
import type { IPaginator } from '@/utility/paginator.js';

// useScrollPositionKeeperによるスクロール位置の復元が終わるのを待つ時間 (ms)
const SCROLL_RESTORATION_DELAY = 150;

/**
 * ストリーミングで更新されるリストにおいて、新着をすぐに表示するかキューに積むかの判断と、キューの反映を行う。
 *
 * 次のいずれかの間は、新着をキューに積む:
 * - 先頭以外を表示している
 * - ブラウザのタブなどが非表示になっている
 * - KeepAliveによって非表示になっている
 */
export function useStreamingQueue(rootEl: Readonly<Ref<HTMLElement | null>>, paginator: IPaginator) {
	const visibility = useDocumentVisibility();
	let scrollContainer: HTMLElement | null = null;
	let isDeactivated = false;
	let wasTop = true; // 最後にスクロールした時点で先頭にいたかどうか
	let restorationTimer: number | null = null;

	function isTop() {
		if (scrollContainer == null) return true;
		if (rootEl.value == null) return true;
		const scrollTop = scrollContainer.scrollTop;
		const tlTop = rootEl.value.offsetTop - scrollContainer.offsetTop;
		return scrollTop <= tlTop;
	}

	/** 新着をすぐに表示してよいかどうか。falseの場合はキューに積む */
	function canShowImmediately() {
		// KeepAliveで非表示の間はDOMから切り離されてscrollTopが0になり、isTop()が常にtrueを返すため、先に判定する
		return !isDeactivated && visibility.value !== 'hidden' && isTop();
	}

	/** 新着をすぐに表示してよい状態であれば、キューを反映する */
	function flushQueue() {
		if (canShowImmediately()) paginator.releaseQueue();
	}

	/** 先頭に移動してキューを反映する */
	function releaseQueue() {
		paginator.releaseQueue();
		if (rootEl.value != null) scrollToTop(rootEl.value);
	}

	function onScroll() {
		if (isDeactivated) return;
		wasTop = isTop();
		flushQueue();
	}

	function attachScrollContainer() {
		if (scrollContainer != null || rootEl.value == null) return;
		scrollContainer = getScrollContainer(rootEl.value);
		scrollContainer?.addEventListener('scroll', onScroll, { passive: true }); // ほんとはscrollendにしたいけどiosが非対応
	}

	function clearRestorationTimer() {
		if (restorationTimer == null) return;
		window.clearTimeout(restorationTimer);
		restorationTimer = null;
	}

	watch(rootEl, attachScrollContainer, { immediate: true });

	watch(visibility, () => {
		if (canShowImmediately()) releaseQueue();
	});

	onDeactivated(() => {
		isDeactivated = true;
		clearRestorationTimer();
	});

	onActivated(() => {
		if (!isDeactivated) return; // 初回マウント時
		isDeactivated = false;

		// 非表示の間に読み込みが終わった場合、DOMから切り離されていてスクロールコンテナを取得できていない
		attachScrollContainer();

		// この時点ではスクロール位置がまだ復元されていないため、離れる前に先頭にいたかどうかで判定する
		if (wasTop) flushQueue();

		// 離れる前は先頭にいなくても、復元の結果先頭になることがある
		restorationTimer = window.setTimeout(() => {
			restorationTimer = null;
			flushQueue();
		}, SCROLL_RESTORATION_DELAY);
	});

	onUnmounted(() => {
		clearRestorationTimer();
		scrollContainer?.removeEventListener('scroll', onScroll);
	});

	return {
		canShowImmediately,
		flushQueue,
		releaseQueue,
	};
}
