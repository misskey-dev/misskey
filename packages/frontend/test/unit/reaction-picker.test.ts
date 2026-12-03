/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import { cleanup, fireEvent, render, waitFor } from '@testing-library/vue';
import { afterEach, expect, test, vi } from 'vitest';
import { defineComponent, h, nextTick, ref, toHandlers } from 'vue';
import type { entities } from 'misskey-js';
import { preferReactive, preferState } from '../setup.unit.js';
import { customEmojis } from '@/custom-emojis.js';
import { claimZIndex, popups } from '@/os.js';
import { reactionPicker } from '@/utility/reaction-picker.js';

vi.mock('@/i.js', async (importOriginal) => ({
	...await importOriginal<typeof import('@/i.js')>(),
	$i: { host: null, roles: [], policies: {} },
}));

vi.mock('@/utility/misskey-api.js', async (importOriginal) => ({
	...await importOriginal<typeof import('@/utility/misskey-api.js')>(),
	misskeyApi: vi.fn().mockResolvedValue({}),
	misskeyApiGet: vi.fn().mockResolvedValue({}),
}));

const PopupHost = defineComponent(() => () => [
	h('button', { type: 'button' }, 'Local note'),
	h('button', { type: 'button' }, 'Remote note'),
	...popups.value.map(({ component, props, events, id }) => h(component, { ...props, ...toHandlers(events), key: id })),
]);

function note(host: string | null): entities.Note {
	return { user: { host }, reactionAcceptance: null } as entities.Note;
}

afterEach(() => {
	cleanup();
	popups.value = [];
});

test('reuses the reaction picker across notes and releases Escape while hidden', async () => {
	const category = 'Test emoji';
	const emoji: entities.EmojiSimple = { name: 'local_only', category, aliases: [], localOnly: true, url: '/emoji/local_only.webp' };
	customEmojis.value = [emoji];

	preferState.animation = true;
	preferState.emojiPickerStyle = 'popup';
	preferReactive.emojiPaletteForReaction = ref(null);
	preferReactive.emojiPalettes = ref([{ emojis: [`:${emoji.name}:`, '👍'] }]);
	preferReactive.emojiPickerScale = ref(1);
	preferReactive.emojiPickerWidth = ref(1);
	preferReactive.emojiPickerHeight = ref(1);
	reactionPicker.init();

	const renderEmoji = defineComponent(() => () => null);
	const view = render(PopupHost, {
		global: {
			components: { MkCustomEmoji: renderEmoji, MkEmoji: renderEmoji },
			directives: { panel: {}, tooltip: {} },
			stubs: { transition: false },
		},
	});
	const localAnchor = view.getByRole('button', { name: 'Local note' });
	const remoteAnchor = view.getByRole('button', { name: 'Remote note' });
	const localNote = note(null);
	const localChosen = vi.fn();
	const localClosed = vi.fn();

	expect(popups.value).toHaveLength(0);
	reactionPicker.show(localAnchor, localNote, localChosen, localClosed);
	await nextTick();

	const search = view.getByRole<HTMLInputElement>('searchbox');
	const section = view.getByText(category, { exact: false });
	const localEmoji = view.container.querySelector<HTMLButtonElement>(`button[data-emoji=":${emoji.name}:"]`)!;
	const modalRoot = view.getByTestId('bg').parentElement!;

	await waitFor(() => expect(document.activeElement).toBe(search));
	expect(localEmoji.disabled).toBe(false);
	await fireEvent.update(search, 'unmatched query');
	localEmoji.focus();
	await fireEvent.keyDown(localEmoji, { key: 'Escape' });
	await waitFor(() => expect(localClosed).toHaveBeenCalledOnce());
	expect(document.activeElement).toBe(localAnchor);
	expect(localAnchor.style.pointerEvents).toBe('auto');
	expect(modalRoot.style.display).toBe('none');

	const escape = new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true });
	document.dispatchEvent(escape);
	expect(escape.defaultPrevented).toBe(false);

	const newerZIndex = claimZIndex('middle');
	const remoteChosen = vi.fn();
	const remoteClosed = vi.fn();
	reactionPicker.show(remoteAnchor, note('remote.example'), remoteChosen, remoteClosed);
	await nextTick();

	expect(popups.value).toHaveLength(1);
	expect(view.getByRole('searchbox')).toBe(search);
	expect(view.getByText(category, { exact: false })).toBe(section);
	expect(search.value).toBe('');
	expect(localEmoji.disabled).toBe(true);
	expect(Number(modalRoot.style.zIndex)).toBeGreaterThan(newerZIndex);
	await waitFor(() => expect(document.activeElement).toBe(search));

	await fireEvent.update(search, '👍');
	await fireEvent.keyDown(search, { key: 'Enter' });
	expect(remoteChosen).toHaveBeenCalledExactlyOnceWith('👍');
	expect(localChosen).not.toHaveBeenCalled();

	// 閉じるアニメーション中に開き直しても次の操作に前回のコールバックが残らない
	const reopenedClosed = vi.fn();
	reactionPicker.show(localAnchor, localNote, undefined, reopenedClosed);
	await nextTick();
	expect(remoteClosed).toHaveBeenCalledOnce();
	expect(reopenedClosed).not.toHaveBeenCalled();
	expect(view.getByRole('searchbox')).toBe(search);
	expect(localEmoji.disabled).toBe(false);
	expect(remoteAnchor.style.pointerEvents).toBe('auto');

	await fireEvent.click(view.getByTestId('bg'));
	await waitFor(() => expect(reopenedClosed).toHaveBeenCalledOnce());
	expect(popups.value).toHaveLength(1);
});
