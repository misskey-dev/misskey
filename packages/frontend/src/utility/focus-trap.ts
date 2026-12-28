/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */
import { getHTMLElementOrNull } from '@/utility/get-dom-node-or-null.js';

type FocusTrapOptions = {
	zIndex: number;
	hasInteractionWithOtherFocusTrappedEls?: boolean;
};

const focusTrapElements = new Map<HTMLElement, number>();
// Elements made inert by each trap. Release only re-inerts elements that a remaining trap
// owns, so elements added to the DOM later by third-party scripts (e.g. CAPTCHA challenges)
// are not left inert.
const inertOwners = new Map<HTMLElement, Set<HTMLElement>>();
const ignoreElements = [
	'script',
	'style',
];

function containsFocusTrappedElements(el: HTMLElement): boolean {
	return Array.from(focusTrapElements.keys()).some((focusTrapElement) => {
		return el.contains(focusTrapElement);
	});
}

function getHighestZIndexElement(): { el: HTMLElement; zIndex: number; } | null {
	let highestZIndexElement: HTMLElement | null = null;
	let highestZIndex = -Infinity;

	focusTrapElements.forEach((zIndex, el) => {
		if (zIndex > highestZIndex) {
			highestZIndex = zIndex;
			highestZIndexElement = el;
		}
	});

	return highestZIndexElement == null ? null : {
		el: highestZIndexElement,
		zIndex: highestZIndex,
	};
}

function isOwnedByRemainingTrap(siblingEl: HTMLElement): boolean {
	return Array.from(inertOwners.values()).some((owned) => owned.has(siblingEl));
}

function releaseFocusTrap(el: HTMLElement, isRoot = true): void {
	if (isRoot) {
		focusTrapElements.delete(el);
		inertOwners.delete(el);
	}
	if (el.inert === true) {
		el.inert = false;
	}

	if (el.parentElement != null && el !== window.document.body) {
		const highestZIndexElement = getHighestZIndexElement();

		el.parentElement.childNodes.forEach((siblingNode) => {
			const siblingEl = getHTMLElementOrNull(siblingNode);
			if (!siblingEl) return;
			if (
				siblingEl !== el &&
				(
					highestZIndexElement == null ||
					siblingEl === highestZIndexElement.el ||
					siblingEl.contains(highestZIndexElement.el)
				)
			) {
				siblingEl.inert = false;
			} else if (
				highestZIndexElement != null &&
				siblingEl !== highestZIndexElement.el &&
				!siblingEl.contains(highestZIndexElement.el) &&
				isOwnedByRemainingTrap(siblingEl) &&
				!ignoreElements.includes(siblingEl.tagName.toLowerCase())
			) {
				siblingEl.inert = true;
			} else {
				siblingEl.inert = false;
			}
		});
		releaseFocusTrap(el.parentElement, false);
	}
}

// With recordOnly, only records which elements the trap of `owner` would make inert, without
// touching the DOM. A lower trap registered under an active upper trap uses this, so the
// background stays inert while the lower trap remains after the upper one is released.
function applyFocusTrap(el: HTMLElement, hasInteractionWithOtherFocusTrappedEls: boolean, owner: HTMLElement, recordOnly = false): void {
	if (!recordOnly && el.inert === true) {
		el.inert = false;
	}

	if (el.parentElement != null && el !== window.document.body) {
		el.parentElement.childNodes.forEach((siblingNode) => {
			const siblingEl = getHTMLElementOrNull(siblingNode);
			if (!siblingEl) return;
			if (
				siblingEl !== el &&
				(
					hasInteractionWithOtherFocusTrappedEls === false ||
					(!focusTrapElements.has(siblingEl) && !containsFocusTrappedElements(siblingEl))
				) &&
				!ignoreElements.includes(siblingEl.tagName.toLowerCase())
			) {
				if (!recordOnly) siblingEl.inert = true;
				let owned = inertOwners.get(owner);
				if (owned == null) {
					owned = new Set();
					inertOwners.set(owner, owned);
				}
				owned.add(siblingEl);
			}
		});
		applyFocusTrap(el.parentElement, hasInteractionWithOtherFocusTrappedEls, owner, recordOnly);
	}
}

export function focusTrap(el: HTMLElement, { zIndex, hasInteractionWithOtherFocusTrappedEls = false }: FocusTrapOptions): { release: () => void; } {
	const highestZIndexElement = getHighestZIndexElement();

	if (highestZIndexElement != null && zIndex < highestZIndexElement.zIndex) {
		// Keep the lower layer registered so it can become active when the higher layer is released.
		focusTrapElements.set(el, zIndex);
		applyFocusTrap(el, hasInteractionWithOtherFocusTrappedEls, el, true);
		applyFocusTrap(highestZIndexElement.el, hasInteractionWithOtherFocusTrappedEls, highestZIndexElement.el);
	} else {
		applyFocusTrap(el, hasInteractionWithOtherFocusTrappedEls, el);
		focusTrapElements.set(el, zIndex);
	}

	return {
		release: () => {
			releaseFocusTrap(el);
		},
	};
}
