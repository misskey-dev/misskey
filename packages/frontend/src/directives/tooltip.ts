/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import { defineAsyncComponent } from 'vue';
import type { Directive } from 'vue';
import { isTouchUsing } from '@/utility/touch.js';
import { popup, alert } from '@/os.js';
import { createTooltipTrigger } from '@/utility/tooltip-trigger.js';

const touch = isTouchUsing;
const start = touch ? 'touchstart' : 'mouseenter';
const end = touch ? 'touchend' : 'mouseleave';

type TooltipDirectiveState = {
	text: string | null | undefined;
	cleanup: () => void;
};

const states = new WeakMap<HTMLElement, TooltipDirectiveState>();

type TooltipDirectiveModifiers = 'left' | 'right' | 'top' | 'bottom' | 'mfm' | 'noDelay';
type TooltipDirectiveArg = 'dialog';

export const tooltipDirective = {
	mounted(el, binding) {
		const delay = binding.modifiers.noDelay ? 0 : 100;

		const controller = new AbortController();
		const options = { signal: controller.signal };

		const trigger = createTooltipTrigger(el, (showing) => {
			if (state.text == null) return false;

			const { dispose } = popup(defineAsyncComponent(() => import('@/components/MkTooltip.vue')), {
				showing,
				text: state.text,
				asMfm: binding.modifiers.mfm,
				direction: binding.modifiers.left ? 'left' : binding.modifiers.right ? 'right' : binding.modifiers.top ? 'top' : binding.modifiers.bottom ? 'bottom' : 'top',
				anchorElement: el,
			}, {
				closed: () => dispose(),
			});
			return undefined;
		}, delay, delay);

		const state = {
			text: binding.value,
			cleanup: () => {
				trigger.dismiss();
				controller.abort();
			},
		};

		if (binding.arg === 'dialog') {
			el.addEventListener('click', (ev) => {
				const text = state.text ?? undefined;
				if (text == null) return;
				ev.preventDefault();
				ev.stopPropagation();
				alert({
					type: 'info',
					text,
				});
				return false;
			}, options);
		}

		el.addEventListener('selectstart', (ev) => {
			ev.preventDefault();
		}, options);

		const passiveOptions = { ...options, passive: true };
		el.addEventListener(start, () => {
			if (state.text != null) trigger.start(touch);
		}, passiveOptions);
		el.addEventListener(end, trigger.leave, passiveOptions);
		if (touch) el.addEventListener('touchcancel', trigger.dismiss, passiveOptions);
		el.addEventListener('click', trigger.dismiss, passiveOptions);

		states.set(el, state);
	},

	updated(el, binding) {
		const state = states.get(el);
		if (!state) return;
		state.text = binding.value;
	},

	beforeUnmount(el) {
		const state = states.get(el);
		if (!state) return;

		state.cleanup();
		states.delete(el);
	},
} as Directive<HTMLElement, string | null | undefined, TooltipDirectiveModifiers, TooltipDirectiveArg>;
