/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import { watch, onBeforeUnmount } from 'vue';
import type { Ref } from 'vue';
import { createTooltipTrigger } from '@/utility/tooltip-trigger.js';

export function useTooltip(
	elRef: Ref<HTMLElement | { $el: HTMLElement } | null | undefined>,
	onShow: (showing: Ref<boolean>) => void,
	delay = 300,
): void {
	// iOS(Androidも？)では、要素をタップした直後に(おせっかいで)mouseoverイベントを発火させたりするため、それを無視するためのフラグ
	// 無視しないと、画面に触れてないのにツールチップが出たりし、ユーザビリティが損なわれる
	// TODO: 一度でもタップすると二度とマウスでツールチップ出せなくなるのをどうにかする 定期的にfalseに戻すとか...？
	let shouldIgnoreMouseover = false;

	// 要素が差し替えられた場合 (動的コンポーネントの切り替え等) は旧要素のツールチップを閉じ、リスナーを付け替える
	const stop = watch(() => elRef.value == null ? null : elRef.value instanceof Element ? elRef.value : elRef.value.$el, (el, _, onCleanup) => {
		if (!(el instanceof Element)) return;

		const trigger = createTooltipTrigger(el, onShow, delay);
		const controller = new AbortController();
		const options = { passive: true, signal: controller.signal };

		el.addEventListener('mouseover', () => {
			if (!shouldIgnoreMouseover) trigger.start();
		}, options);
		el.addEventListener('mouseleave', trigger.leave, options);
		el.addEventListener('touchstart', () => {
			shouldIgnoreMouseover = true;
			trigger.start(true);
		}, options);
		el.addEventListener('touchend', trigger.leave, options);
		el.addEventListener('touchcancel', trigger.touchCancel, options);
		el.addEventListener('click', trigger.dismiss, options);

		onCleanup(() => {
			trigger.dismiss();
			controller.abort();
		});
	}, {
		immediate: true,
		flush: 'post',
	});

	onBeforeUnmount(stop);
}
