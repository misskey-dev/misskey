/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import { ref } from 'vue';
import type { Ref } from 'vue';

// A long press drifts a little (Android users slide the finger to avoid the context menu,
// and iOS jitters or rubber-bands), so touch tooltips only close once the anchor really moved.
const TOUCH_SCROLL_DISMISS_THRESHOLD = 32;

export function createTooltipTrigger(
	el: Element,
	onShow: (showing: Ref<boolean>) => false | void,
	showDelay: number,
	hideDelay = 0,
) {
	let active: AbortController | null = null;
	let showing: Ref<boolean> | null = null;
	let timer: number | undefined;
	let checkTimer: number | undefined;
	let touchOrigin: DOMRect | null = null;

	function dismiss() {
		window.clearTimeout(timer);
		window.clearInterval(checkTimer);
		timer = undefined;
		checkTimer = undefined;
		touchOrigin = null;
		active?.abort();
		active = null;
		const previous = showing;
		showing = null;
		if (previous?.value) previous.value = false;
	}

	function leave() {
		if (showing == null || hideDelay === 0) {
			dismiss();
		} else {
			timer ??= window.setTimeout(dismiss, hideDelay);
		}
	}

	function touchAnchorLost() {
		if (touchOrigin == null || !el.isConnected || window.document.hidden) return true;
		const rect = el.getBoundingClientRect();
		const inViewport = rect.bottom >= 0 && rect.right >= 0 && rect.top <= window.innerHeight && rect.left <= window.innerWidth;
		return !inViewport || Math.hypot(rect.left - touchOrigin.left, rect.top - touchOrigin.top) > TOUCH_SCROLL_DISMISS_THRESHOLD;
	}

	// Browsers cancel a touch when it turns into a pan or a system gesture, often before the finger lifts.
	function touchCancel() {
		if (touchAnchorLost()) dismiss();
	}

	function start(touch = false) {
		if (active != null) {
			if (showing != null) {
				window.clearTimeout(timer);
				timer = undefined;
			}
			return;
		}

		const controller = new AbortController();
		active = controller;
		touchOrigin = touch ? el.getBoundingClientRect() : null;
		const options = { signal: controller.signal, passive: true };
		window.addEventListener('blur', dismiss, options);
		window.document.addEventListener('visibilitychange', () => {
			if (window.document.hidden) dismiss();
		}, options);
		// Capture scrolls inside nested containers and presses stopped by other components.
		window.addEventListener('scroll', (ev) => {
			// Scrolling a container that does not hold the anchor cannot move it.
			if (ev.target instanceof Node && el.isConnected && !ev.target.contains(el)) return;
			if (!touch || touchAnchorLost()) dismiss();
		}, { ...options, capture: true });
		window.addEventListener('pointerdown', dismiss, { ...options, capture: true });
		if (!touch) {
			window.document.documentElement.addEventListener('mouseleave', dismiss, options);
			window.addEventListener('mouseout', (ev) => {
				if (ev.relatedTarget == null) dismiss();
			}, { ...options, capture: true });
			window.addEventListener('pointermove', (ev) => {
				if (ev.pointerType !== 'touch' && !ev.composedPath().includes(el)) leave();
			}, { ...options, capture: true });
		}

		const canShow = () => el.isConnected && !window.document.hidden && (touch || el.matches(':hover'));
		const show = () => {
			timer = undefined;
			if (!canShow()) {
				dismiss();
				return;
			}

			showing = ref(true);
			if (onShow(showing) === false) dismiss();
			if (active === controller) {
				// Hover or connection can change without an event reaching the anchor.
				checkTimer = window.setInterval(() => {
					if (timer == null && !canShow()) dismiss();
				}, 1000);
			}
		};

		if (showDelay === 0) show();
		else timer = window.setTimeout(show, showDelay);
	}

	return { start, leave, dismiss, touchCancel };
}
