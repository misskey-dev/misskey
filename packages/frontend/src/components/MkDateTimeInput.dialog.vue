<!--
SPDX-FileCopyrightText: syuilo and misskey-project
SPDX-License-Identifier: AGPL-3.0-only
-->

<template>
	<MkModal
		ref="modal"
		v-slot="{ type: modalType, maxHeight }"
		:zPriority="'high'"
		:anchorElement="anchorElement"
		:transparentBg="true"
		:returnFocusTo="returnFocusTo"
		@click="close"
		@close="onModalClose"
		@closed="onModalClosed"
	>
		<div
			class="_popup _shadow"
			:class="[$style.root, {
				[$style.asDrawer]: modalType === 'drawer',
				[$style.widthSpecified]: width != null,
			}]"
			:style="{
				'--width': width != null ? `${width}px` : 'auto',
				maxHeight: maxHeight ? `${maxHeight}px` : 'auto',
			}">
			<!-- drawer 表示時は入力欄が背景に隠れるため、現在の値をここに表示する -->
			<div v-if="modalType === 'drawer'" :class="$style.drawerHeader">
				<div :class="[$style.drawerHeaderValue, { [$style.empty]: currentValueText == null }]">{{ currentValueText ?? i18n.ts.notSet }}</div>
				<!-- 値は選択時点で反映済みのため、閉じる操作を確定 (チェック) として見せる -->
				<MkButton iconOnly primary rounded :class="$style.drawerHeaderClose" :aria-label="i18n.ts.done" @click="close"><i class="ti ti-check"></i></MkButton>
			</div>
			<div :class="[$style.formRoot, { [$style.datetime]: type === 'datetime' }]">
				<div v-if="type === 'date' || type === 'datetime'" :class="$style.dateRoot">
					<div :class="$style.calendarRoot">
						<div :class="$style.calendarControls">
							<MkButton iconOnly @click="prevMonth"><i class="ti ti-chevron-left"></i></MkButton>
							<div :class="$style.calendarYearMonth">
								<input v-model.number="year" v-adaptive-border type="number" inputmode="numeric" min="1" max="9999" :class="[$style.calendarInput, $style.calendarYearInput]"/>
								<span :class="$style.calendarYearMonthSeparator">/</span>
								<input v-model.number="month" v-adaptive-border type="number" inputmode="numeric" min="1" max="12" :class="[$style.calendarInput, $style.calendarMonthInput]"/>
							</div>
							<MkButton iconOnly @click="nextMonth"><i class="ti ti-chevron-right"></i></MkButton>
						</div>
						<template v-if="isCalInvalid">
							<div :class="$style.calendarInvalid">{{ i18n.ts.calendarInvalidDateError }}</div>
						</template>
						<template v-else>
							<div :class="$style.calendarHeader">
								<div>{{ i18n.ts._weekdayShort.sunday }}</div>
								<div>{{ i18n.ts._weekdayShort.monday }}</div>
								<div>{{ i18n.ts._weekdayShort.tuesday }}</div>
								<div>{{ i18n.ts._weekdayShort.wednesday }}</div>
								<div>{{ i18n.ts._weekdayShort.thursday }}</div>
								<div>{{ i18n.ts._weekdayShort.friday }}</div>
								<div>{{ i18n.ts._weekdayShort.saturday }}</div>
							</div>
							<div v-for="date in calDateArray" :key="date.radioValue">
								<input
									type="radio"
									:class="$style.calendarDayRadio"
									:name="id"
									:id="`${id}-day-${date.radioValue}`"
									:disabled="date.disabled"
									:value="date.radioValue"
									v-model="dateValue"
								/>
								<label
									class="_button"
									:class="[$style.calendarDayLabel, {
										[$style.today]: date.isToday,
										[$style.saturday]: date.day === 6,
										[$style.sunday]: date.day === 0,
										[$style.notCurrentMonth]: !date.isCurrentMonth,
										[$style.initiallySelected]: date.isInitiallySelected,
										[$style.disabled]: date.disabled,
									}]"
									:for="`${id}-day-${date.radioValue}`"
								>{{ date.date.date }}</label>
							</div>
						</template>
					</div>
				</div>
				<div v-if="type === 'time' || type === 'datetime'" :class="$style.timeRoot">

				</div>
			</div>
			<div v-if="!required" :class="$style.footer">
				<MkButton small rounded :disabled="valueObject == null" @click="clear"><i class="ti ti-eraser"></i> {{ i18n.ts.clear }}</MkButton>
			</div>
		</div>
	</MkModal>
</template>

<script lang="ts" setup generic="T extends MkDateTimeInputType">
import { computed, ref, shallowRef, useTemplateRef, watch } from 'vue';
import { genId } from '@/utility/id.js';
import MkModal from '@/components/MkModal.vue';
import MkButton from '@/components/MkButton.vue';
import { formatDateTimeInputValue } from '@/utility/date-time-input.js';
import type { MkDateTimeInputType, MkDateTimeInputDateObject, MkDateTimeInputTimeObject, MkDateTimeInputDateTimeObject, MkDateTimeInputValue } from '@/utility/date-time-input.js';
import { i18n } from '@/i18n';

const props = defineProps<{
	type: T;
	initialValue: MkDateTimeInputValue<T> | null;
	min?: MkDateTimeInputValue<T>;
	max?: MkDateTimeInputValue<T>;
	required?: boolean;
	width?: number;
	anchorElement?: HTMLElement | null;
	returnFocusTo?: HTMLElement | null;
}>();

const emit = defineEmits<{
	(ev: 'chosen', value: MkDateTimeInputValue<T> | null): void;
	(ev: 'closing'): void;
	(ev: 'closed'): void;
}>();

const fixedInitialValue = props.initialValue;

const id = genId();

const modal = useTemplateRef('modal');

function close() {
	modal.value?.close();
}

function onModalClose() {
	emit('closing');
}

function onModalClosed() {
	emit('closed');
}

const now = new Date();

function createDate(year: number, monthIndex: number, date: number): Date {
	const d = new Date(0);
	// new Date(y, m, d) は y が 0〜99 のとき 1900 年代として解釈されるので setFullYear を使わないといけない
	d.setFullYear(year, monthIndex, date);
	d.setHours(0, 0, 0, 0);
	return d;
}

const minDate = shallowRef<Date | null>(null);
const maxDate = shallowRef<Date | null>(null);
watch(() => props.min, (to) => {
	minDate.value = props.type !== 'time' && to != null ? createDate((to as MkDateTimeInputDateObject).year, (to as MkDateTimeInputDateObject).month - 1, (to as MkDateTimeInputDateObject).date) : null;
}, { immediate: true });
watch(() => props.max, (to) => {
	maxDate.value = props.type !== 'time' && to != null ? createDate((to as MkDateTimeInputDateObject).year, (to as MkDateTimeInputDateObject).month - 1, (to as MkDateTimeInputDateObject).date) : null;
}, { immediate: true });

//#region Calendar Controls
const year = ref((props.initialValue as MkDateTimeInputDateObject)?.year ?? now.getFullYear());
const month = ref((props.initialValue as MkDateTimeInputDateObject)?.month ?? now.getMonth() + 1);
// v-model.number は入力欄が空のとき '' を代入するため、数値型であることも検証する
function isValidYear(value: unknown): value is number {
	return Number.isInteger(value) && (value as number) >= 1 && (value as number) <= 9999;
}
function isValidMonth(value: unknown): value is number {
	return Number.isInteger(value) && (value as number) >= 1 && (value as number) <= 12;
}
const isCalInvalid = computed(() => {
	return !isValidYear(year.value) || !isValidMonth(month.value);
});
function normalizeYearMonth() {
	if (!isValidYear(year.value)) year.value = now.getFullYear();
	if (!Number.isInteger(month.value)) month.value = now.getMonth() + 1;
}
function prevMonth() {
	normalizeYearMonth();
	if (month.value <= 1) {
		month.value = 12;
		year.value -= 1;
	} else {
		month.value--;
	}
}
function nextMonth() {
	normalizeYearMonth();
	if (month.value >= 12) {
		month.value = 1;
		year.value += 1;
	} else {
		month.value++;
	}
}
//#endregion

//#region Calendar Values
type CalendarValue = {
	radioValue: string;
	date: MkDateTimeInputDateObject;
	day: number;
	isToday: boolean;
	isCurrentMonth: boolean;
	isInitiallySelected: boolean;
	disabled: boolean;
};

function isSameDay(date1: Date, date2: Date): boolean {
	return date1.getFullYear() === date2.getFullYear()
		&& date1.getMonth() === date2.getMonth()
		&& date1.getDate() === date2.getDate();
}

function isSameDateObject(date1: MkDateTimeInputDateObject, date2: MkDateTimeInputDateObject): boolean {
	return date1.year === date2.year
		&& date1.month === date2.month
		&& date1.date === date2.date;
}

function isDisabled(date: MkDateTimeInputDateObject): boolean {
	if (props.min == null && props.max == null) {
		return false;
	}

	const dateInstance = createDate(date.year, date.month - 1, date.date);

	if (minDate.value != null) {
		if (dateInstance < minDate.value) {
			return true;
		}
	}

	if (maxDate.value != null) {
		if (dateInstance > maxDate.value) {
			return true;
		}
	}

	return false;
}

const calDateArray = computed<CalendarValue[]>(() => {
	const dateArray: CalendarValue[] = [];

	const firstDay = createDate(year.value, month.value - 1, 1).getDay();
	const lastDate = createDate(year.value, month.value, 0).getDate();

	for (let i = firstDay; i > 0; i--) {
		// 前月の日付で埋める
		const dateInstance = createDate(year.value, month.value - 1, 0);
		dateInstance.setDate(dateInstance.getDate() - i + 1);
		const dayYear = dateInstance.getFullYear();
		const dayMonth = dateInstance.getMonth() + 1;
		const dayDate = dateInstance.getDate();
		const dateString = `${dayYear.toString().padStart(4, '0')}-${dayMonth.toString().padStart(2, '0')}-${dayDate.toString().padStart(2, '0')}`;

		dateArray.push({
			radioValue: dateString,
			date: { year: dayYear, month: dayMonth, date: dayDate },
			day: (firstDay - i) % 7,
			isCurrentMonth: false,
			isToday: isSameDay(dateInstance, now),
			isInitiallySelected: fixedInitialValue != null && isSameDateObject(fixedInitialValue as MkDateTimeInputDateObject, { year: dayYear, month: dayMonth, date: dayDate }),
			disabled: isDisabled({ year: dayYear, month: dayMonth, date: dayDate }),
		});
	}

	for (let i = 1; i <= lastDate; i++) {
		const dateInstance = createDate(year.value, month.value - 1, i);
		const dateString = `${year.value.toString().padStart(4, '0')}-${month.value.toString().padStart(2, '0')}-${i.toString().padStart(2, '0')}`;

		dateArray.push({
			radioValue: dateString,
			date: { year: year.value, month: month.value, date: i },
			day: (firstDay + i - 1) % 7,
			isCurrentMonth: true,
			isToday: isSameDay(dateInstance, now),
			isInitiallySelected: fixedInitialValue != null && isSameDateObject(fixedInitialValue as MkDateTimeInputDateObject, { year: year.value, month: month.value, date: i }),
			disabled: isDisabled({ year: year.value, month: month.value, date: i }),
		});
	}

	const remainingDays = 7 - (dateArray.length % 7);

	for (let i = 1; i <= remainingDays; i++) {
		// 翌月の日付で埋める
		const dateInstance = createDate(year.value, month.value, i);
		const dayYear = dateInstance.getFullYear();
		const dayMonth = dateInstance.getMonth() + 1;
		const dayDate = dateInstance.getDate();
		const dateString = `${dayYear.toString().padStart(4, '0')}-${dayMonth.toString().padStart(2, '0')}-${dayDate.toString().padStart(2, '0')}`;

		dateArray.push({
			radioValue: dateString,
			date: { year: dayYear, month: dayMonth, date: dayDate },
			day: (firstDay + lastDate + i - 1) % 7,
			isCurrentMonth: false,
			isToday: isSameDay(dateInstance, now),
			isInitiallySelected: fixedInitialValue != null && isSameDateObject(fixedInitialValue as MkDateTimeInputDateObject, { year: dayYear, month: dayMonth, date: dayDate }),
			disabled: isDisabled({ year: dayYear, month: dayMonth, date: dayDate }),
		});
	}

	return dateArray;
});
//#endregion

//#region Date Value
const dateValue = ref<string>((() => {
	if (props.initialValue == null) {
		return '';
	}
	if (props.type === 'date' || props.type === 'datetime') {
		const val = props.initialValue as MkDateTimeInputDateObject;
		return `${val.year.toString().padStart(4, '0')}-${val.month.toString().padStart(2, '0')}-${val.date.toString().padStart(2, '0')}`;
	}

	return '';
})());
const hourValue = ref<number>((() => {
	if (props.initialValue == null) {
		return 0;
	}
	if (props.type === 'time' || props.type === 'datetime') {
		const val = props.initialValue as MkDateTimeInputTimeObject;
		return val.hour;
	}

	return 0;
})());
const minuteValue = ref<number>((() => {
	if (props.initialValue == null) {
		return 0;
	}
	if (props.type === 'time' || props.type === 'datetime') {
		const val = props.initialValue as MkDateTimeInputTimeObject;
		return val.minute;
	}
	return 0;
})());
// time は hour / minute が常に数値を持つため、未設定状態を別途管理する
const isTimeSet = ref(props.initialValue != null);
watch([hourValue, minuteValue], () => {
	isTimeSet.value = true;
});
const valueObject = computed<MkDateTimeInputValue<T> | null>(() => {
	if (props.type === 'date') {
		if (dateValue.value) {
			const [yearStr, monthStr, dateStr] = dateValue.value.split('-');
			return {
				year: parseInt(yearStr, 10),
				month: parseInt(monthStr, 10),
				date: parseInt(dateStr, 10),
			} as MkDateTimeInputDateObject as MkDateTimeInputValue<T>;
		}
	} else if (props.type === 'time') {
		if (!isTimeSet.value) return null;
		return {
			hour: hourValue.value,
			minute: minuteValue.value,
		} as MkDateTimeInputTimeObject as MkDateTimeInputValue<T>;
	} else if (props.type === 'datetime') {
		if (dateValue.value) {
			const [yearStr, monthStr, dateStr] = dateValue.value.split('-');
			return {
				year: parseInt(yearStr, 10),
				month: parseInt(monthStr, 10),
				date: parseInt(dateStr, 10),
				hour: hourValue.value,
				minute: minuteValue.value,
			} as MkDateTimeInputDateTimeObject as MkDateTimeInputValue<T>;
		}
	}

	return null;
});
//#endregion

const currentValueText = computed(() => formatDateTimeInputValue(props.type, valueObject.value));

function clear() {
	dateValue.value = '';
	isTimeSet.value = false;
}

watch(valueObject, (to) => {
	emit('chosen', to);
});
</script>

<style module lang="scss">
.root {
	padding: 24px;
	box-sizing: border-box;
	max-width: 100vw;
	min-width: 200px;
	overflow: auto;
	overscroll-behavior: contain;
	container-type: inline-size;
	position: relative;

	&:focus-visible {
		outline: none;
	}

	&:not(.asDrawer).widthSpecified {
		width: var(--width);
	}

	&:not(.asDrawer):not(.widthSpecified) {
		max-width: 400px;
	}

	&.asDrawer {
		max-width: 600px;
		margin: auto;
		padding: 24px 24px max(env(safe-area-inset-bottom, 0px), 24px);
		width: 100%;
		border-radius: 24px;
		border-bottom-right-radius: 0;
		border-bottom-left-radius: 0;
	}
}

.drawerHeader {
	position: sticky;
	top: 0;
	z-index: 1;
	display: grid;
	// 値を中央に置いたまま右端にボタンを置くため、左右に同じ幅の列を確保する
	grid-template-columns: 1fr auto 1fr;
	align-items: center;
	gap: 8px;
	margin: -24px -24px var(--MI-margin);
	padding: 12px 16px;
	background: var(--MI_THEME-popup);
	border-bottom: solid 0.5px var(--MI_THEME-divider);
	text-align: center;
}

.drawerHeaderClose {
	grid-column: 3;
	justify-self: end;
}

.footer {
	display: flex;
	justify-content: center;
	margin-top: var(--MI-margin);
}

.drawerHeaderValue {
	grid-column: 2;
	font-weight: bold;
	font-size: 1.1em;

	&.empty {
		font-weight: normal;
		opacity: 0.7;
	}
}

.formRoot {
	display: grid;
	grid-template-columns: 1fr;
	gap: var(--MI-margin);
}

@container (min-width: 400px) {
	.formRoot.datetime {
		grid-template-columns: 2fr 1fr;
	}
}

.calendarRoot {
	display: grid;
	grid-template-columns: repeat(7, 32px);
	grid-template-rows: auto auto repeat(6, 32px);
	text-align: center;
	width: max-content;
	margin: 0 auto;
}

.calendarInvalid {
	grid-column: 1 / -1;
	grid-row: 2 / -1;
	color: var(--MI_THEME-error);
	text-align: center;
	font-size: 0.9em;
	font-weight: bold;
}

.calendarControls {
	grid-column: 1 / -1;
	display: flex;
	justify-content: space-between;
	align-items: center;
	margin-bottom: var(--MI-margin);
	font-weight: bold;
	font-size: 1.1em;
}

.calendarYearMonth {
	display: flex;
	align-items: center;
	gap: 4px;
}

.calendarYearMonthSeparator {
	opacity: 0.7;
}

.calendarInput {
	appearance: none;
	-webkit-appearance: none;
	-moz-appearance: textfield;
	display: block;
	height: 28px;
	margin: 0;
	padding: 0 4px;
	font: inherit;
	font-weight: normal;
	font-size: 0.85em;
	text-align: center;
	color: var(--MI_THEME-fg);
	background: var(--MI_THEME-panel);
	border: solid 1px var(--MI_THEME-panel);
	border-radius: 5px;
	outline: none;
	box-shadow: none;
	box-sizing: border-box;
	transition: border-color 0.1s ease-out;

	&::-webkit-inner-spin-button,
	&::-webkit-outer-spin-button {
		-webkit-appearance: none;
		margin: 0;
	}

	&:hover {
		border-color: var(--MI_THEME-inputBorderHover) !important;
	}

	&:focus {
		border-color: var(--MI_THEME-accent) !important;
	}
}

.calendarYearInput {
	width: 4.5em;
}

.calendarMonthInput {
	width: 3em;
}

.calendarHeader {
	grid-column: 1 / -1;
	display: grid;
	grid-template-columns: repeat(7, 32px);
	text-align: center;
	font-weight: bold;
	font-size: 0.8em;
	margin-bottom: 4px;
}

.calendarDayRadio {
	position: absolute;
	width: 1px;
	height: 1px;
	padding: 0;
	margin: -1px;
	overflow: hidden;
	clip: rect(0, 0, 0, 0);
	border: 0;
}

.calendarDayLabel {
	position: relative;
	display: block;
	width: 32px;
	height: 32px;
	line-height: 32px;
	text-align: center;
	cursor: pointer;

	&.today {
		font-weight: bold;
	}

	&.saturday {
		color: #2563eb;
	}

	&.sunday {
		color: #dc2626;
	}

	&.notCurrentMonth {
		color: color(from var(--MI_THEME-fg) srgb r g b / 0.5);
	}

	&.disabled {
		opacity: 0.3;
		cursor: not-allowed;

		&:after {
			content: '';
			position: absolute;
			width: 2px;
			height: 32px;
			background: var(--MI_THEME-fg);
			top: 0;
			left: 50%;
			transform: translateX(-50%) rotate(45deg);
		}
	}

	&:before {
		content: '';
		display: block;
		width: 32px;
		height: 32px;
		box-sizing: border-box;
		border-width: 2px;
		border-style: solid;
		border-color: transparent;
		border-radius: 50%;
		background-color: transparent;
		position: absolute;
		z-index: -1;
		top: 0;
		left: 0;
	}

	&.initiallySelected::before {
		border-color: color(from var(--MI_THEME-accent) srgb r g b / 0.5);
		border-style: dashed;
	}

	&.today::before {
		border-color: color(from var(--MI_THEME-fg) srgb r g b / 0.5);
	}

	&:hover::before {
		background: var(--MI_THEME-panelHighlight);
	}
}

.calendarDayRadio:checked + .calendarDayLabel {
	color: var(--MI_THEME-fgOnAccent);

	&:before {
		background: var(--MI_THEME-accent);
		border-color: var(--MI_THEME-accent);
		border-style: solid;
	}
}
</style>
