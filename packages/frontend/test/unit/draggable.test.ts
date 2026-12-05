/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import { cleanup, fireEvent, render, within } from '@testing-library/vue';
import { afterEach, assert, expect, test, vi } from 'vitest';
import { h, nextTick, ref } from 'vue';
import type { Component } from 'vue';
import MkDraggable from '@/components/MkDraggable.vue';
import EmojiPalette from '@/pages/settings/emoji-palette.palette.vue';

vi.mock('@/os.js', () => ({}));
vi.mock('@/components/MkFolder.vue', () => ({ default: { name: 'MkFolder' } }));
vi.mock('@/components/MkButton.vue', () => ({ default: { name: 'MkButton' } }));
vi.mock('@/components/global/MkCustomEmoji.vue', () => ({ default: { name: 'MkCustomEmoji' } }));
vi.mock('@/components/global/MkEmoji.vue', () => ({ default: { name: 'MkEmoji' } }));

type Item = { id: string; };
type DraggableProps = Parameters<typeof MkDraggable<Item>>[0];
type ListProps = Pick<DraggableProps, 'direction' | 'group' | 'withGaps' | 'manualDragStart' | 'canNest'>;

function list(ids: string[], options: Partial<ListProps> = {}) {
	const items = ref(ids.map(id => ({ id })));
	const update = vi.fn((value: Item[]) => { items.value = value; });
	const view = render({
		setup: () => () => h(MkDraggable as unknown as Component<DraggableProps>, {
			'data-testid': 'list',
			direction: 'horizontal',
			...options,
			modelValue: items.value,
			'onUpdate:modelValue': update,
		}, {
			default: ({ item, dragStart }: { item: Item; dragStart: (event: DragEvent) => void; }) => h('button', {
				draggable: options.manualDragStart,
				onDragstart: options.manualDragStart ? (event: DragEvent) => {
					event.stopPropagation();
					dragStart(event);
				} : undefined,
			}, item.id),
			footer: () => h('button', { key: 'footer' }, 'Add'),
		}),
	}, { global: { stubs: { TransitionGroup: false } } });
	assert(view.container instanceof HTMLElement);
	const root = within(view.container).getByTestId('list');
	const handle = (id: string) => within(root).getByRole('button', { name: id });
	const item = (id: string) => {
		const element = handle(id).parentElement?.parentElement;
		assert(element instanceof HTMLElement);
		return element;
	};
	return {
		root,
		items,
		update,
		handle,
		item,
	};
}

function drag(target: Element, type: string, dataTransfer: DataTransfer, init?: MouseEventInit) {
	// Happy DOM aliases DragEvent to Event and omits drag data and coordinates.
	const event = Object.assign(new MouseEvent(type, { bubbles: true, cancelable: true, ...init }), { dataTransfer });
	target.dispatchEvent(event);
	return event;
}

function edge(item: HTMLElement, backward = false) {
	const area = backward ? item.lastElementChild : item.firstElementChild;
	assert(area instanceof HTMLElement);
	return area;
}

function marker(root: HTMLElement) {
	return root.querySelector('[class*="dropReady"]');
}

afterEach(() => {
	cleanup();
	vi.useRealTimers();
	vi.restoreAllMocks();
});

test.each([
	{ start: 3, end: 203, backward: true },
	{ start: 201, end: 12, backward: false },
])('moves an emoji from index $start to $end across wrapped rows', async ({ start, end, backward }) => {
	const ids = Array.from({ length: 216 }, (_, index) => `:emoji_${index}:`);
	const view = list(ids, { withGaps: true });
	for (const [index, item] of [...view.root.children].slice(0, ids.length).entries()) {
		const rect = new DOMRect(12 + index % 12 * 40, 12 + Math.floor(index / 12) * 34, 36, 26);
		vi.spyOn(item, 'getBoundingClientRect').mockReturnValue(rect);
	}
	const dataTransfer = new DataTransfer();
	const source = view.item(ids[start]);
	const target = view.item(ids[end]);
	const area = edge(target, backward);

	drag(source, 'dragstart', dataTransfer);
	expect(drag(area, 'dragover', dataTransfer).defaultPrevented).toBe(true);
	await nextTick();
	expect(marker(view.root)).toBe(area);
	const rect = target.getBoundingClientRect();
	const position = {
		clientX: backward ? rect.right + 6 : rect.left - 6,
		clientY: rect.top + rect.height / 2,
	};
	drag(area, 'dragleave', dataTransfer);
	expect(drag(view.root, 'dragover', dataTransfer, position).defaultPrevented).toBe(true);
	await nextTick();
	expect(marker(view.root)).toBe(area);
	expect(drag(view.root, 'drop', dataTransfer, position).defaultPrevented).toBe(true);
	await nextTick();

	const expected = [...ids];
	expected.splice(end, 0, expected.splice(start, 1)[0]);
	expect(view.items.value.map(item => item.id)).toEqual(expected);
	expect(marker(view.root)).toBeNull();
});

test.each([
	{ clientX: 150, clientY: 11, order: ['a', 'd', 'b', 'c'], anchor: 'a', backward: true },
	{ clientX: 5, clientY: 35, order: ['a', 'd', 'b', 'c'], anchor: 'b', backward: false },
	{ clientX: 62, clientY: 39, order: ['a', 'b', 'd', 'c'], anchor: 'b', backward: true },
	{ clientX: 106, clientY: 71, order: ['a', 'b', 'c', 'd'], anchor: 'c', backward: true },
])('uses one insertion target for padding and gaps at ($clientX, $clientY)', async ({ clientX, clientY, order, anchor, backward }) => {
	const view = list(['d', 'a', 'b', 'c'], { withGaps: true });
	const dataTransfer = new DataTransfer();
	vi.spyOn(view.item('d'), 'getBoundingClientRect').mockReturnValue(new DOMRect(12, 9, 40, 20));
	vi.spyOn(view.item('a'), 'getBoundingClientRect').mockReturnValue(new DOMRect(62, 9, 40, 20));
	vi.spyOn(view.item('b'), 'getBoundingClientRect').mockReturnValue(new DOMRect(12, 39, 40, 20));
	vi.spyOn(view.item('c'), 'getBoundingClientRect').mockReturnValue(new DOMRect(72, 39, 40, 20));

	drag(view.item('d'), 'dragstart', dataTransfer);
	expect(drag(view.root, 'dragover', dataTransfer, { clientX, clientY }).defaultPrevented).toBe(true);
	await nextTick();
	const item = view.item(anchor);
	expect(marker(view.root)).toBe(backward ? item.lastElementChild : item.firstElementChild);
	drag(view.root, 'drop', dataTransfer, { clientX, clientY });
	await nextTick();

	expect(view.items.value.map(value => value.id)).toEqual(order);
	expect(marker(view.root)).toBeNull();
});

test('clears a marker on a same-tick leave and preserves a newer marker when an old area leaves', async () => {
	const view = list(['a', 'b', 'c']);
	const dataTransfer = new DataTransfer();
	const b = edge(view.item('b'));
	const c = edge(view.item('c'), true);

	drag(view.item('a'), 'dragstart', dataTransfer);
	drag(b, 'dragover', dataTransfer);
	drag(b, 'dragleave', dataTransfer);
	await nextTick();
	expect(marker(view.root)).toBeNull();

	drag(b, 'dragover', dataTransfer);
	drag(c, 'dragover', dataTransfer);
	drag(b, 'dragleave', dataTransfer);
	await nextTick();
	expect(marker(view.root)).toBe(c);
});

test('uses the actual drop location when it differs from the last dragover', async () => {
	const view = list(['a', 'b', 'c']);
	const dataTransfer = new DataTransfer();
	const b = view.item('b');
	const c = view.item('c');
	vi.spyOn(b, 'getBoundingClientRect').mockReturnValue(new DOMRect(10, 10, 30, 20));
	vi.spyOn(c, 'getBoundingClientRect').mockReturnValue(new DOMRect(10, 40, 30, 20));

	drag(view.item('a'), 'dragstart', dataTransfer);
	drag(edge(b, true), 'dragover', dataTransfer);
	await nextTick();
	expect(marker(view.root)).toBe(b.lastElementChild);
	drag(view.root, 'drop', dataTransfer, { clientX: 80, clientY: 50 });

	expect(view.update).toHaveBeenCalledExactlyOnceWith([{ id: 'b' }, { id: 'c' }, { id: 'a' }]);
});

test.each([
	{ empty: false, padding: false },
	{ empty: true, padding: false },
	{ empty: true, padding: true },
])('moves between lists in the same group (empty: $empty, padding: $padding)', async ({ empty, padding }) => {
	const source = list(['a', 'b'], { group: 'group-a' });
	const destination = list(empty ? [] : ['c'], { group: 'group-a', direction: 'vertical' });
	const area = padding ? destination.root : edge(empty ? destination.root : destination.item('c'));
	const dataTransfer = new DataTransfer();
	dataTransfer.setData('text/plain', 'a');

	drag(source.item('a'), 'dragstart', dataTransfer);
	const readData = vi.spyOn(dataTransfer, 'getData').mockReturnValue('');
	expect(drag(area, 'dragover', dataTransfer).defaultPrevented).toBe(true);
	expect(readData).not.toHaveBeenCalled();
	readData.mockRestore();
	drag(area, 'drop', dataTransfer);
	await nextTick();

	expect(source.items.value.map(item => item.id)).toEqual(['b']);
	expect(destination.items.value.map(item => item.id)).toEqual(empty ? ['a'] : ['a', 'c']);
});

test.each([false, true])('rejects another group without updating either list (empty destination: %s)', async (empty) => {
	const source = list(['a']);
	const destination = list(empty ? [] : ['b']);
	const area = edge(empty ? destination.root : destination.item('b'));
	const dataTransfer = new DataTransfer();

	drag(source.item('a'), 'dragstart', dataTransfer);
	expect(drag(area, 'dragover', dataTransfer).defaultPrevented).toBe(false);
	await nextTick();
	expect(marker(destination.root)).toBeNull();
	drag(area, 'drop', dataTransfer);
	expect(source.update).not.toHaveBeenCalled();
	expect(destination.update).not.toHaveBeenCalled();
});

test('dragend clears the destination marker and cancels the pending overlay timer', async () => {
	vi.useFakeTimers();
	const source = list(['a'], { group: 'group-a' });
	const destination = list(['b'], { group: 'group-a' });
	const dataTransfer = new DataTransfer();

	drag(source.item('a'), 'dragstart', dataTransfer);
	drag(edge(destination.item('b')), 'dragover', dataTransfer);
	await nextTick();
	expect(marker(destination.root)).not.toBeNull();
	drag(source.item('a'), 'dragend', dataTransfer);
	vi.advanceTimersByTime(20);
	await nextTick();

	expect(marker(destination.root)).toBeNull();
	expect(destination.root.className).not.toContain('dragging');
	expect(source.update).not.toHaveBeenCalled();
	expect(destination.update).not.toHaveBeenCalled();
});

test('keeps vertical edge drops and manual handles for lists with nested content', async () => {
	const view = list(['a', 'b'], { direction: 'vertical', withGaps: true, canNest: true, manualDragStart: true });
	const dataTransfer = new DataTransfer();

	expect(view.item('a').getAttribute('draggable')).toBe('false');
	drag(view.handle('a'), 'dragstart', dataTransfer);
	expect(drag(view.handle('b'), 'dragover', dataTransfer).defaultPrevented).toBe(false);
	expect(drag(view.root, 'dragover', dataTransfer).defaultPrevented).toBe(false);
	const bottom = edge(view.item('b'), true);
	expect(drag(bottom, 'dragover', dataTransfer).defaultPrevented).toBe(true);
	await nextTick();
	expect(marker(view.root)).toBe(bottom);
	drag(bottom, 'drop', dataTransfer);
	expect(view.update).toHaveBeenCalledExactlyOnceWith([{ id: 'b' }, { id: 'a' }]);
});

test('uses unique emoji keys for saved and pasted palette contents', async () => {
	const emoji = ':emoji_1:';
	const other = ':emoji_2:';
	const view = render(EmojiPalette, {
		props: { palette: { id: 'palette-a', name: 'Palette A', emojis: [emoji, other, emoji] } },
		global: {
			directives: { panel: {} },
			stubs: {
				MkFolder: {
					setup: (_, { slots }) => () => h('div', [slots.default?.(), slots.footer?.()]),
				},
				MkButton: {
					setup: (_, { slots }) => () => h('button', slots.default?.()),
				},
				MkCustomEmoji: true,
				MkEmoji: true,
				TransitionGroup: false,
			},
		},
	});
	const emojiIds = () => [...view.container.querySelectorAll<HTMLElement>('[data-draggable-item]')]
		.map(item => item.dataset.draggableItem);
	expect(emojiIds()).toEqual([emoji, other]);

	vi.spyOn(navigator.clipboard, 'readText').mockResolvedValue(` ${other}  ${emoji} ${other} `);
	await fireEvent.click(view.getByRole('button', { name: 'Paste' }));
	await nextTick();

	expect(emojiIds()).toEqual([other, emoji]);
	expect(view.emitted().updateEmojis).toEqual([[[other, emoji]]]);
});
