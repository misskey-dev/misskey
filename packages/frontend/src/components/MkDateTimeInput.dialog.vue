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
				'--minWidth': `${minWidth}px`,
				maxHeight: maxHeight ? `${maxHeight}px` : 'auto',
			}">
			<!-- drawer 表示時は入力欄が背景に隠れるため、現在の値をここに表示する -->
			<div v-if="modalType === 'drawer'" :class="$style.drawerHeader">
				<MkButton v-if="!required" iconOnly rounded :class="$style.drawerHeaderClear" :disabled="valueObject == null" @click="clear"><i class="ti ti-eraser"></i></MkButton>
				<div :class="[$style.drawerHeaderValue, { [$style.empty]: currentValueText == null, [$style.outOfRange]: isOutOfRange }]">{{ currentValueText ?? i18n.ts.notSet }}</div>
				<!-- 値は選択時点で反映済みのため、閉じる操作を確定 (チェック) として見せる -->
				<MkButton iconOnly primary rounded :class="$style.drawerHeaderClose" @click="close"><i class="ti ti-check"></i></MkButton>
			</div>
			<div v-if="modalType === 'drawer' && isOutOfRange" :class="$style.drawerWarning">
				<i class="ti ti-alert-triangle" :class="$style.drawerWarningIcon"></i>
				<div>
					{{ rangeMessage }}
					<button class="_textButton" :class="$style.adjustButton" @click="adjustToRange">{{ i18n.ts._dateTimeInput.adjustToRange }}</button>
				</div>
			</div>
			<div :class="$style.body">
				<MkInfo v-if="isOutOfRange && modalType !== 'drawer'" warn :class="$style.rangeWarning">
					{{ rangeMessage }}
					<button class="_textButton" :class="$style.adjustButton" @click="adjustToRange">{{ i18n.ts._dateTimeInput.adjustToRange }}</button>
				</MkInfo>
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
						<div :class="$style.timeControls">
							<input
								ref="hourInputEl"
								v-adaptive-border
								type="text"
								inputmode="numeric"
								maxlength="2"
								placeholder="--"
								:value="hourText"
								:aria-label="i18n.ts._time.hour"
								:class="[$style.calendarInput, $style.timeInput]"
								@input="onTimeTextInput('hour', $event)"
								@blur="syncTimeTexts"
							/>
							<span :class="$style.calendarYearMonthSeparator">:</span>
							<input
								ref="minuteInputEl"
								v-adaptive-border
								type="text"
								inputmode="numeric"
								maxlength="2"
								placeholder="--"
								:value="minuteText"
								:aria-label="i18n.ts._time.minute"
								:class="[$style.calendarInput, $style.timeInput]"
								@input="onTimeTextInput('minute', $event)"
								@blur="syncTimeTexts"
							/>
						</div>
						<div :class="$style.timeLists">
							<div ref="hourListEl" role="radiogroup" :aria-label="i18n.ts._time.hour" :class="$style.timeList">
								<div v-for="h in HOURS" :key="h" :class="$style.timeItem" :data-value="h">
									<input
										:id="`${id}-hour-${h}`"
										v-model="hourModel"
										type="radio"
										:class="$style.timeItemRadio"
										:name="`${id}-hour`"
										:value="h"
										:disabled="isHourDisabled(h)"
									/>
									<label
										class="_button"
										:class="[$style.timeItemLabel, { [$style.disabled]: isHourDisabled(h) }]"
										:for="`${id}-hour-${h}`"
									>{{ pad2(h) }}</label>
								</div>
							</div>
							<div ref="minuteListEl" role="radiogroup" :aria-label="i18n.ts._time.minute" :class="$style.timeList">
								<div v-for="m in MINUTES" :key="m" :class="$style.timeItem" :data-value="m">
									<input
										:id="`${id}-minute-${m}`"
										v-model="minuteModel"
										type="radio"
										:class="$style.timeItemRadio"
										:name="`${id}-minute`"
										:value="m"
										:disabled="isMinuteDisabled(m)"
									/>
									<label
										class="_button"
										:class="[$style.timeItemLabel, { [$style.disabled]: isMinuteDisabled(m) }]"
										:for="`${id}-minute-${m}`"
									>{{ pad2(m) }}</label>
								</div>
							</div>
						</div>
					</div>
				</div>
				<!-- drawer ではヘッダー左上に表示する -->
				<div v-if="!required && modalType !== 'drawer'" :class="$style.footer">
					<MkButton small rounded :disabled="valueObject == null" @click="clear"><i class="ti ti-eraser"></i> {{ i18n.ts.clear }}</MkButton>
				</div>
			</div>
		</div>
	</MkModal>
</template>

<script lang="ts" setup generic="T extends MkDateTimeInputType">
import { computed, nextTick, onMounted, ref, useTemplateRef, watch } from 'vue';
import { genId } from '@/utility/id.js';
import MkModal from '@/components/MkModal.vue';
import MkButton from '@/components/MkButton.vue';
import MkInfo from '@/components/MkInfo.vue';
import { clampDateTimeInputValue, formatDateTimeInputValue, getDateTimeInputRangeMessage, isDateTimeInputValueInRange, parseDateString, toDateString } from '@/utility/date-time-input.js';
import type { MkDateTimeInputType, MkDateTimeInputDateObject, MkDateTimeInputTimeObject, MkDateTimeInputDateTimeObject, MkDateTimeInputValue } from '@/utility/date-time-input.js';
import { i18n } from '@/i18n.js';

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

//#region Popup Size
const BODY_PADDING = 24;
const CALENDAR_WIDTH = 32 * 7;
const TIME_MIN_WIDTH = 160;
// カレンダーと時刻を横に並べられる幅 (CALENDAR_WIDTH + 列間の gap 16px + TIME_MIN_WIDTH)。
// style の @container (min-width: 400px) と揃えること
const DATETIME_SIDE_BY_SIDE_WIDTH = 400;

const minWidth = (() => {
	switch (props.type) {
		case 'date': return CALENDAR_WIDTH + BODY_PADDING * 2;
		case 'time': return TIME_MIN_WIDTH + BODY_PADDING * 2;
		case 'datetime': return DATETIME_SIDE_BY_SIDE_WIDTH + BODY_PADDING * 2;
		default: return CALENDAR_WIDTH + BODY_PADDING * 2;
	}
})();
//#endregion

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

// 日付単位で判定する (datetime の場合も、その日のうちに範囲内の時刻があれば選べる)
function toDateObject(value: MkDateTimeInputValue<T> | undefined): MkDateTimeInputDateObject | null {
	if (value == null) return null;
	const v = value as MkDateTimeInputDateObject;
	return { year: v.year, month: v.month, date: v.date };
}
const minDateObject = computed(() => props.type !== 'time' ? toDateObject(props.min) : null);
const maxDateObject = computed(() => props.type !== 'time' ? toDateObject(props.max) : null);

function isDisabled(date: MkDateTimeInputDateObject): boolean {
	return !isDateTimeInputValueInRange('date', date, minDateObject.value, maxDateObject.value);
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
function setTime(hour: number, minute: number) {
	hourValue.value = hour;
	minuteValue.value = minute;
	isTimeSet.value = true;
}
// datetime で時刻を選ばずに日付だけ選んだ場合は 00:00 とみなし、時刻のリストにもそれを反映する
watch(dateValue, (to) => {
	if (props.type === 'datetime' && to !== '' && !isTimeSet.value) {
		setTime(hourValue.value, minuteValue.value);
	}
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

//#region Time Controls
const HOURS = Array.from({ length: 24 }, (_, i) => i);
const MINUTES = Array.from({ length: 60 }, (_, i) => i);

function pad2(n: number): string {
	return n.toString().padStart(2, '0');
}

// radio の v-model 用。未設定のときはどの項目も選択状態にしない
const hourModel = computed<number | null>({
	get: () => isTimeSet.value ? hourValue.value : null,
	set: (to) => {
		if (to != null) setTime(to, minuteValue.value);
	},
});
const minuteModel = computed<number | null>({
	get: () => isTimeSet.value ? minuteValue.value : null,
	set: (to) => {
		if (to != null) setTime(hourValue.value, to);
	},
});

// 時・分の候補を min / max と比較できる値にする。datetime で日付が未選択の場合は制限しない (null)
const selectedDate = computed(() => parseDateString(dateValue.value));
function toTimeCandidate(hour: number, minute: number): MkDateTimeInputValue<T> | null {
	if (props.type === 'time') {
		return { hour, minute } as MkDateTimeInputValue<T>;
	}
	if (props.type === 'datetime' && selectedDate.value != null) {
		return { ...selectedDate.value, hour, minute } as MkDateTimeInputValue<T>;
	}
	return null;
}

// その時のうちに範囲内の分が 1 つでもあれば選べる
function isHourDisabled(hour: number): boolean {
	const first = toTimeCandidate(hour, 0);
	const last = toTimeCandidate(hour, 59);
	if (first == null || last == null) return false;
	return !isDateTimeInputValueInRange<T>(props.type, last, props.min, null)
		|| !isDateTimeInputValueInRange<T>(props.type, first, null, props.max);
}

function isMinuteDisabled(minute: number): boolean {
	if (hourModel.value == null) return false;
	const candidate = toTimeCandidate(hourModel.value, minute);
	if (candidate == null) return false;
	return !isDateTimeInputValueInRange<T>(props.type, candidate, props.min, props.max);
}

const hourInputEl = useTemplateRef('hourInputEl');
const minuteInputEl = useTemplateRef('minuteInputEl');
const hourListEl = useTemplateRef('hourListEl');
const minuteListEl = useTemplateRef('minuteListEl');
const hourText = ref(isTimeSet.value ? pad2(hourValue.value) : '');
const minuteText = ref(isTimeSet.value ? pad2(minuteValue.value) : '');

function syncTimeTexts() {
	hourText.value = isTimeSet.value ? pad2(hourValue.value) : '';
	minuteText.value = isTimeSet.value ? pad2(minuteValue.value) : '';
}

// リストから選んだときやクリアしたときに入力欄へ反映する。
// 入力中の欄まで書き換えると「1」→「01」→「014」のようになるため、フォーカス中の欄は blur 時に揃える
watch([hourValue, minuteValue, isTimeSet], () => {
	const active = window.document.activeElement;
	if (active !== hourInputEl.value) hourText.value = isTimeSet.value ? pad2(hourValue.value) : '';
	if (active !== minuteInputEl.value) minuteText.value = isTimeSet.value ? pad2(minuteValue.value) : '';
});

function scrollToTimeItem(listEl: HTMLElement | null, value: number, behavior: ScrollBehavior = 'auto') {
	if (listEl == null) return;
	const item = listEl.querySelector<HTMLElement>(`[data-value="${value}"]`);
	if (item == null) return;
	// scrollIntoView はダイアログ全体までスクロールさせてしまうため、リスト内だけを動かす
	listEl.scrollTo({ top: item.offsetTop - (listEl.clientHeight - item.offsetHeight) / 2, behavior });
}

function onTimeTextInput(part: 'hour' | 'minute', ev: Event) {
	const text = (ev.target as HTMLInputElement).value;
	if (part === 'hour') {
		hourText.value = text;
	} else {
		minuteText.value = text;
	}

	// 不正な値や範囲外・選択不可の値は確定させず、blur 時に元の値へ戻す
	if (!/^\d{1,2}$/.test(text)) return;
	const value = parseInt(text, 10);

	if (part === 'hour') {
		if (value > 23 || isHourDisabled(value)) return;
		setTime(value, minuteValue.value);
		scrollToTimeItem(hourListEl.value, value, 'smooth');
	} else {
		if (value > 59 || isMinuteDisabled(value)) return;
		setTime(hourValue.value, value);
		scrollToTimeItem(minuteListEl.value, value, 'smooth');
	}
}

onMounted(() => {
	nextTick(() => {
		// 未設定のときは現在時刻のあたりを表示しておく
		scrollToTimeItem(hourListEl.value, isTimeSet.value ? hourValue.value : now.getHours());
		scrollToTimeItem(minuteListEl.value, isTimeSet.value ? minuteValue.value : now.getMinutes());
	});
});
//#endregion

const currentValueText = computed(() => formatDateTimeInputValue(props.type, valueObject.value));

function clear() {
	dateValue.value = '';
	isTimeSet.value = false;
}

//#region Range Check
// 時刻を先に選んでから min / max と同じ日を選んだ場合や、初期値が範囲外の場合に起こりうる
const isOutOfRange = computed(() => !isDateTimeInputValueInRange<T>(props.type, valueObject.value, props.min, props.max));
const rangeMessage = computed(() => getDateTimeInputRangeMessage<T>(props.type, props.min, props.max));

function adjustToRange() {
	if (valueObject.value == null) return;
	const adjusted = clampDateTimeInputValue<T>(props.type, valueObject.value, props.min, props.max);

	if (props.type === 'date' || props.type === 'datetime') {
		const d = adjusted as MkDateTimeInputDateObject;
		dateValue.value = toDateString(d);
		year.value = d.year;
		month.value = d.month;
	}
	if (props.type === 'time' || props.type === 'datetime') {
		const t = adjusted as MkDateTimeInputTimeObject;
		setTime(t.hour, t.minute);
		scrollToTimeItem(hourListEl.value, t.hour, 'smooth');
		scrollToTimeItem(minuteListEl.value, t.minute, 'smooth');
	}
}
//#endregion

watch(valueObject, (to) => {
	emit('chosen', to);
});
</script>

<style module lang="scss">
.root {
	display: flex;
	flex-direction: column;
	box-sizing: border-box;
	max-width: 100vw;
	overflow: hidden;
	position: relative;

	&:focus-visible {
		outline: none;
	}

	&:not(.asDrawer) {
		min-width: min(var(--minWidth), calc(100vw - 32px));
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
		width: 100%;
		border-radius: 24px;
		border-bottom-right-radius: 0;
		border-bottom-left-radius: 0;
	}
}

.body {
	flex: 1 1 auto;
	min-height: 0;
	padding: 24px;
	box-sizing: border-box;
	overflow: auto;
	overscroll-behavior: contain;
	container-type: inline-size;

	.asDrawer > & {
		padding-bottom: max(env(safe-area-inset-bottom, 0px), 24px);
	}
}

.drawerHeader {
	flex: none;
	display: grid;
	// 値を中央に置いたまま右端にボタンを置くため、左右に同じ幅の列を確保する
	grid-template-columns: 1fr auto 1fr;
	align-items: center;
	gap: 8px;
	padding: 12px 16px;
	border-bottom: solid 0.5px var(--MI_THEME-divider);
	text-align: center;
}

// MkInfo (warn) と同じ配色
.drawerWarning {
	flex: none;
	display: flex;
	align-items: center;
	gap: 4px;
	padding: 10px 16px;
	font-size: 90%;
	background: var(--MI_THEME-infoWarnBg);
	color: var(--MI_THEME-infoWarnFg);
	border-bottom: solid 0.5px var(--MI_THEME-divider);
}

.drawerWarningIcon {
	flex-shrink: 0;
}

.drawerHeaderClear {
	grid-column: 1;
	grid-row: 1;
	justify-self: start;
}

.drawerHeaderClose {
	grid-column: 3;
	grid-row: 1;
	justify-self: end;
}

.timeRoot {
	display: flex;
	flex-direction: column;
}

// .calendarControls と同じ高さ・文字サイズにして、横並びのときに行を揃える
.timeControls {
	display: flex;
	justify-content: center;
	align-items: center;
	gap: 4px;
	min-height: 35px;
	margin-bottom: var(--MI-margin);
	font-weight: bold;
	font-size: 1.1em;
}

.timeInput {
	width: 3em;
}

.timeLists {
	display: grid;
	grid-template-columns: 1fr 1fr;
	// 行の高さを中身 (24 / 60 項目) に合わせず、コンテナの高さに収めてリスト内でスクロールさせる
	grid-template-rows: minmax(0, 1fr);
	gap: 4px;
	height: 200px;
}

.timeList {
	position: relative;
	overflow-y: auto;
	overscroll-behavior: contain;
	scrollbar-width: thin;
	padding: 2px;
	border: solid 1px var(--MI_THEME-divider);
	border-radius: 6px;
	box-sizing: border-box;
}

.timeItem {
	position: relative;
}

.timeItemLabel {
	display: block;
	height: 32px;
	line-height: 32px;
	text-align: center;
	// 外枠 (.timeList) の角丸 6px から内側の余白 2px を引いた値
	border-radius: 4px;
	cursor: pointer;

	&:hover {
		background: var(--MI_THEME-panelHighlight);
	}

	&.disabled {
		opacity: 0.3;
		cursor: not-allowed;

		&:hover {
			background: transparent;
		}
	}
}

.timeItemRadio:checked + .timeItemLabel {
	color: var(--MI_THEME-fgOnAccent);
	background: var(--MI_THEME-accent);
}

// 選択中の値が後から範囲外になった場合 (時刻を選んだ後に min / max と同じ日を選んだ場合など)
.timeItemRadio:checked:disabled + .timeItemLabel {
	opacity: 1;
	color: var(--MI_THEME-fgOnAccent);
	background: var(--MI_THEME-error);
}

.timeItemRadio:focus-visible + .timeItemLabel {
	outline: 2px solid var(--MI_THEME-focus);
	outline-offset: -2px;
}

.rangeWarning {
	margin-bottom: var(--MI-margin);
}

.adjustButton {
	margin-left: 4px;
}

.footer {
	display: flex;
	justify-content: center;
	margin-top: var(--MI-margin);
}

.drawerHeaderValue {
	grid-column: 2;
	grid-row: 1;
	font-weight: bold;
	font-size: 1.1em;

	&.empty {
		font-weight: normal;
		opacity: 0.7;
	}

	&.outOfRange {
		text-decoration: line-through;
		color: var(--MI_THEME-error);
	}
}

.formRoot {
	display: grid;
	grid-template-columns: 1fr;
	gap: var(--MI-margin);
}

@container (min-width: 400px) {
	.formRoot.datetime {
		grid-template-columns: max-content 1fr;

		.calendarRoot {
			margin: 0;
		}

		// 横並びのときは時刻のリストの高さをカレンダーに揃える。
		// contain: size で時刻側の内容 (24 + 60 項目) が行の高さに影響しないようにし、stretch でカレンダーの高さまで伸ばす
		.timeRoot {
			contain: size;
		}

		.timeLists {
			flex: 1;
			min-height: 0;
			height: auto;
		}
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
	min-height: 35px;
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

.calendarDayRadio,
.timeItemRadio {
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

// 初期値が範囲外の場合など、選択中の日付が選べない日付になっている場合
.calendarDayRadio:checked:disabled + .calendarDayLabel {
	opacity: 1;

	&:before {
		background: var(--MI_THEME-error);
		border-color: var(--MI_THEME-error);
	}

	&:after {
		background: var(--MI_THEME-fgOnAccent);
	}
}
</style>
