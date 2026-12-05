<!--
SPDX-FileCopyrightText: syuilo and misskey-project
SPDX-License-Identifier: AGPL-3.0-only
-->

<template>
<TransitionGroup
	tag="div"
	:enterActiveClass="$style.transition_items_enterActive"
	:leaveActiveClass="$style.transition_items_leaveActive"
	:enterFromClass="$style.transition_items_enterFrom"
	:leaveToClass="$style.transition_items_leaveTo"
	:moveClass="$style.transition_items_move"
	:class="[$style.items, { [$style.dragging]: draggingGroup === group, [$style.horizontal]: direction === 'horizontal', [$style.vertical]: direction === 'vertical', [$style.withGaps]: withGaps, [$style.canNest]: canNest }]"
	@dragover.self="onDragover($event)"
	@dragleave.self="onDragleave"
	@drop.self="onDrop($event)"
>
	<slot name="header"></slot>
	<div
		v-if="modelValue.length === 0"
		:class="$style.emptyDropArea"
		@dragover="onDragover($event, 'empty')"
		@drop="onDrop($event, 'empty')"
	>
	</div>
	<div
		v-for="(item, i) in modelValue"
		:key="`MkDraggableRoot:${item.id}`"
		:class="$style.item"
		:data-draggable-item="item.id"
		:draggable="!manualDragStart"
		@dragstart.stop="onDragstart($event, item)"
	>
		<div
			:class="[$style.forwardArea, { [$style.dropReady]: dropReady?.itemId === item.id && !dropReady.backward }]"
			@dragover="onDragover($event, { itemId: item.id, backward: false })"
			@dragleave="onDragleave"
			@drop="onDrop($event, { itemId: item.id, backward: false })"
		></div>
		<div :key="`MkDraggableItem:${item.id}`" style="position: relative; z-index: 0;">
			<slot :item="item" :index="i" :dragStart="(ev) => onDragstart(ev, item)"></slot>
		</div>
		<div
			:class="[$style.backwardArea, { [$style.dropReady]: dropReady?.itemId === item.id && dropReady.backward }]"
			@dragover="onDragover($event, { itemId: item.id, backward: true })"
			@dragleave="onDragleave"
			@drop="onDrop($event, { itemId: item.id, backward: true })"
		></div>
	</div>
	<slot name="footer"></slot>
</TransitionGroup>
</template>

<script lang="ts">
import { computed, onBeforeUnmount, ref, shallowRef, useCssModule } from 'vue';

type Insertion = { itemId: string; backward: boolean; };
type DropTarget = Insertion | 'empty';
type DragSession = {
	instanceId: string;
	group: string;
	itemId: string;
	source: HTMLElement;
	remove: () => boolean;
	end: () => void;
};

// 別インスタンスへの移動と、移動先の挿入線の後片付けに同じドラッグ状態を使う。
let dragSession: DragSession | null = null;
const draggingGroup = ref<string | null>(null);
const dropIndicator = shallowRef<(Insertion & { instanceId: string; element: EventTarget; }) | null>(null);
</script>

<script lang="ts" setup generic="T extends { id: string; }">
import { checkDragDataType, getDragData, setDragData } from '@/drag-and-drop.js';
import { genId } from '@/utility/id.js';

defineSlots<{
	default(props: { item: T; index: number; dragStart: (ev: DragEvent) => void }): any;
	header(): any;
	footer(): any;
}>();

const props = withDefaults(defineProps<{
	modelValue: T[];
	direction: 'horizontal' | 'vertical';
	group?: string | null;
	manualDragStart?: boolean;
	withGaps?: boolean;
	canNest?: boolean;
}>(), {
	group: null,
	manualDragStart: false,
	withGaps: false,
	canNest: false,
});

const emit = defineEmits<{
	(ev: 'update:modelValue', value: T[]): void;
}>();

const style = useCssModule();
const instanceId = genId();
const group = computed(() => props.group ?? instanceId);
const dropReady = computed(() => dropIndicator.value?.instanceId === instanceId ? dropIndicator.value : null);

function onDragstart(ev: DragEvent, item: T) {
	if (ev.dataTransfer == null || !(ev.target instanceof Element)) return;
	const source = ev.target.closest<HTMLElement>('[data-draggable-item]');
	if (source == null) return;

	dragSession?.end();
	const target = ev.target;
	const session: DragSession = {
		instanceId,
		group: group.value,
		itemId: item.id,
		source,
		remove: () => {
			const newValue = props.modelValue.filter(x => x.id !== item.id);
			if (newValue.length === props.modelValue.length) return false;
			emit('update:modelValue', newValue);
			return true;
		},
		end: () => {
			target.removeEventListener('dragend', session.end);
			window.clearTimeout(timer);
			dragSession = null;
			draggingGroup.value = null;
			dropIndicator.value = null;
		},
	};
	ev.dataTransfer.effectAllowed = 'move';
	setDragData(ev, 'MkDraggable', { item, instanceId, group: session.group });
	dragSession = session;
	target.addEventListener('dragend', session.end);

	// Chromeのバグで、Dragstartハンドラ内ですぐにDOMを変更する(=リアクティブなプロパティを変更する)とDragが終了してしまう
	// SEE: https://issues.chromium.org/issues/41150279
	const timer = window.setTimeout(() => {
		draggingGroup.value = session.group;
	}, 10);
}

onBeforeUnmount(() => {
	if (dragSession?.instanceId === instanceId) dragSession.end();
	if (dropReady.value != null) dropIndicator.value = null;
});

function getGapInsertion(ev: DragEvent): Insertion | undefined {
	if (props.canNest || !(ev.currentTarget instanceof HTMLElement)) return;
	const horizontal = props.direction === 'horizontal';
	let insertion: Insertion | undefined;
	let bestRowDistance = Infinity;
	let bestItemDistance = Infinity;

	// 折り返しではポインターに近い行を優先し、その行のアイテムの前後を選ぶ。
	for (const el of ev.currentTarget.children) {
		if (!(el instanceof HTMLElement) || el.classList.contains(style.transition_items_leaveActive)) continue;
		const itemId = el.dataset.draggableItem;
		if (itemId == null) continue;
		const rect = el.getBoundingClientRect();
		const rowDistance = horizontal ? Math.max(rect.top - ev.clientY, ev.clientY - rect.bottom, 0) : 0;
		const position = horizontal ? ev.clientX : ev.clientY;
		const start = horizontal ? rect.left : rect.top;
		const end = horizontal ? rect.right : rect.bottom;
		const itemDistance = Math.max(start - position, position - end, 0);
		if (rowDistance < bestRowDistance || (rowDistance === bestRowDistance && itemDistance < bestItemDistance)) {
			bestRowDistance = rowDistance;
			bestItemDistance = itemDistance;
			insertion = { itemId, backward: position >= (start + end) / 2 };
		}
	}
	return insertion;
}

function getDropTarget(ev: DragEvent, target?: DropTarget): DropTarget | undefined {
	if (dragSession == null || dragSession.group !== group.value || !checkDragDataType(ev, ['MkDraggable'])) return;
	if (ev.currentTarget instanceof Node && dragSession.source.contains(ev.currentTarget)) return;

	const insertion = target ?? (props.modelValue.length === 0 ? 'empty' : getGapInsertion(ev));
	if (insertion === 'empty') return props.modelValue.length === 0 ? insertion : undefined;
	return insertion?.itemId === dragSession.itemId ? undefined : insertion;
}

function onDragover(ev: DragEvent, target?: DropTarget) {
	const insertion = getDropTarget(ev, target);
	if (insertion == null || ev.currentTarget == null || ev.dataTransfer == null) {
		if (dropReady.value != null) dropIndicator.value = null;
		return;
	}

	ev.preventDefault();
	ev.stopPropagation();
	ev.dataTransfer.dropEffect = 'move';
	if (insertion === 'empty') {
		dropIndicator.value = null;
	} else if (dropReady.value?.itemId !== insertion.itemId || dropReady.value.backward !== insertion.backward || dropReady.value.element !== ev.currentTarget) {
		dropIndicator.value = { ...insertion, instanceId, element: ev.currentTarget };
	}
}

function onDragleave(ev: DragEvent) {
	if (dropReady.value?.element === ev.currentTarget) dropIndicator.value = null;
}

function onDrop(ev: DragEvent, target?: DropTarget) {
	const session = dragSession;
	const insertion = getDropTarget(ev, target);
	if (dropReady.value != null) dropIndicator.value = null;
	if (session == null || insertion == null) return;

	const dragged = getDragData(ev, 'MkDraggable');
	if (dragged == null || dragged.group !== session.group || dragged.instanceId !== session.instanceId || dragged.item.id !== session.itemId) return;
	const newValue = props.modelValue.filter(x => x.id !== session.itemId);
	const index = insertion === 'empty' ? 0 : newValue.findIndex(x => x.id === insertion.itemId);
	if (index === -1) return;

	ev.preventDefault();
	ev.stopPropagation();
	const item = session.instanceId === instanceId
		? props.modelValue.find(x => x.id === session.itemId)
		: dragged.item as T;
	session.end();
	if (item == null || (session.instanceId !== instanceId && !session.remove())) return;
	newValue.splice(index + (insertion !== 'empty' && insertion.backward ? 1 : 0), 0, item);
	emit('update:modelValue', newValue);
}
</script>

<style lang="scss" module>
.transition_items_move,
.transition_items_enterActive,
.transition_items_leaveActive {
	transition: all 0.15s ease;
}
.transition_items_enterFrom,
.transition_items_leaveTo {
	opacity: 0;
}
.transition_items_leaveActive {
	position: absolute;
	pointer-events: none;
}

.items {
	display: flex;
	align-items: center;
	justify-content: left;
	flex-wrap: wrap;
}

.items.horizontal {
	flex-direction: row;
}
.items.vertical {
	flex-direction: column;
}

.item {
	position: relative;
}

.items.vertical > .item {
	width: 100%;
}

.items.horizontal.withGaps {
	row-gap: var(--MI-margin);
}

.items.horizontal.withGaps > .item {
	padding-left: calc(var(--MI-margin) / 2);
	padding-right: calc(var(--MI-margin) / 2);
}

.items.vertical.withGaps > .item {
	padding-top: calc(var(--MI-margin) / 2);
	padding-bottom: calc(var(--MI-margin) / 2);
}

.forwardArea, .backwardArea {
	position: absolute;
	z-index: 1;
	pointer-events: none;
}

.items.dragging > .item:not(.transition_items_leaveActive) {
	> .forwardArea, > .backwardArea {
		pointer-events: auto;
	}
}

.items.horizontal > .item {
	> .forwardArea {
		top: 0;
		left: 0;
		width: 50%;
		height: 100%;
	}

	> .backwardArea {
		top: 0;
		right: 0;
		width: 50%;
		height: 100%;
	}
}

.items.vertical > .item {
	> .forwardArea {
		top: 0;
		left: 0;
		width: 100%;
		height: 50%;
	}

	> .backwardArea {
		bottom: 0;
		left: 0;
		width: 100%;
		height: 50%;
	}
}

.items.canNest.horizontal > .item {
	> .forwardArea, > .backwardArea {
		width: 30px;
	}
}

.items.canNest.vertical > .item {
	> .forwardArea, > .backwardArea {
		height: 30px;
	}
}

.dropReady::before {
	content: '';
	position: absolute;
	z-index: 99999;
	background: var(--MI_THEME-accent);
	border-radius: 999px;
	pointer-events: none;
}

.items.horizontal > .item {
	> .forwardArea.dropReady::before {
		top: 0;
		left: -1px;
		width: 2px;
		height: 100%;
	}

	> .backwardArea.dropReady::before {
		top: 0;
		right: -1px;
		width: 2px;
		height: 100%;
	}
}

.items.vertical > .item {
	> .forwardArea.dropReady::before {
		top: -1px;
		left: 0;
		width: 100%;
		height: 2px;
	}

	> .backwardArea.dropReady::before {
		bottom: -1px;
		left: 0;
		width: 100%;
		height: 2px;
	}
}

.items.horizontal > .emptyDropArea {
	width: 40px;
	height: 40px;
}

.items.vertical > .emptyDropArea {
	width: 100%;
	height: 50px;
}
</style>
