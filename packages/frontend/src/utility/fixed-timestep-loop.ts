/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */

/** タブが非表示だった後や処理落ちしたときに、溜まった時間を一気に進めてしまわないための上限 */
const MAX_ELAPSED = 100;

/** 画面の更新間隔がstepとほぼ同じ場合に、わずかな誤差で「進まないフレーム」と「2回進むフレーム」が生じるのを防ぐための許容値 */
const TOLERANCE = 3;

/**
 * 画面のリフレッシュレートに関わらず、実時間で一定の間隔ごとに処理を呼び出す
 *
 * @param step 呼び出す間隔 (ms)
 * @param callback falseを返すとループを終了する
 * @returns ループを止める関数
 */
export function startFixedTimestepLoop(step: number, callback: () => boolean): () => void {
	let raf: number | null = null;
	let previous: number | null = null;
	let accumulated = 0;
	let stopped = false;

	const stop = () => {
		stopped = true;
		if (raf != null) window.cancelAnimationFrame(raf);
		raf = null;
	};

	const loop = (now: number) => {
		if (previous != null) accumulated += Math.min(now - previous, MAX_ELAPSED);
		previous = now;

		while (accumulated >= step - TOLERANCE) {
			accumulated -= step;
			if (!callback()) stop();
			if (stopped) return; // callbackの中から止められた場合も含む
		}

		raf = window.requestAnimationFrame(loop);
	};

	raf = window.requestAnimationFrame(loop);

	return stop;
}
