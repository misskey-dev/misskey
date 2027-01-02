/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import { beforeEach, describe, expect, test, vi } from 'vitest';
import type { SoundStore } from '@/preferences/def.js';
import { playMisskeySfxFile } from '@/utility/sound.js';
import { preferState } from '../setup.unit.js';

const startMock = vi.fn();
const resumeMock = vi.fn(async () => {});
const decodeAudioDataMock = vi.fn(async () => ({ duration: 0.1 }) as unknown as AudioBuffer);

let audioContextState = 'running';

class FakeAudioContext {
	get state() {
		return audioContextState;
	}

	destination = {};
	close = vi.fn();
	resume = resumeMock;
	decodeAudioData = decodeAudioDataMock;

	createStereoPanner() {
		return { pan: { value: 0 }, connect: (dest: unknown) => dest };
	}

	createGain() {
		return { gain: { value: 0 }, connect: (dest: unknown) => dest };
	}

	createBufferSource() {
		return {
			buffer: null,
			playbackRate: { value: 0 },
			connect: (dest: unknown) => dest,
			start: startMock,
		};
	}
}

vi.stubGlobal('AudioContext', FakeAudioContext);

const soundStore: SoundStore = {
	type: 'syuilo/n-ea',
	volume: 1,
};

async function waitForCanPlay() {
	await new Promise(resolve => setTimeout(resolve, 30));
}

describe('playMisskeySfxFile', () => {
	beforeEach(async () => {
		preferState['sound.masterVolume'] = 0.5;
		preferState['sound.notUseSound'] = false;
		preferState['sound.useSoundOnlyWhenActive'] = false;

		vi.stubGlobal('fetch', vi.fn(async () => new Response(new Uint8Array(8))));
		audioContextState = 'running';
		startMock.mockClear();
		resumeMock.mockClear();
		resumeMock.mockImplementation(async () => {});

		// 連続再生の抑制 (25ms) が解除されるのを待つ
		await waitForCanPlay();
	});

	test('AudioContextがrunningのときは再生される', async () => {
		const result = await playMisskeySfxFile(soundStore);

		expect(result).toBe(true);
		expect(startMock).toHaveBeenCalledTimes(1);
		expect(resumeMock).not.toHaveBeenCalled();
	});

	test('AudioContextがinterrupted (ページ非アクティブ時のiOS) のときは再生せず、再開だけ試みる', async () => {
		audioContextState = 'interrupted';

		const result = await playMisskeySfxFile(soundStore);

		expect(result).toBe(true);
		expect(startMock).not.toHaveBeenCalled();
		expect(resumeMock).toHaveBeenCalledTimes(1);
	});

	test('AudioContextがsuspendedのときは再生せず、再開だけ試みる', async () => {
		audioContextState = 'suspended';

		const result = await playMisskeySfxFile(soundStore);

		expect(result).toBe(true);
		expect(startMock).not.toHaveBeenCalled();
		expect(resumeMock).toHaveBeenCalledTimes(1);
	});

	test('AudioContextがclosedのときは再生しない', async () => {
		audioContextState = 'closed';
		resumeMock.mockRejectedValueOnce(new Error('InvalidStateError'));

		const result = await playMisskeySfxFile(soundStore);

		expect(result).toBe(true);
		expect(startMock).not.toHaveBeenCalled();
		expect(resumeMock).toHaveBeenCalledTimes(1);
	});

	test('AudioContextがrunningに戻ると再生される', async () => {
		audioContextState = 'interrupted';

		await playMisskeySfxFile(soundStore);
		expect(startMock).not.toHaveBeenCalled();

		audioContextState = 'running';
		await waitForCanPlay();

		await playMisskeySfxFile(soundStore);
		expect(startMock).toHaveBeenCalledTimes(1);
	});
});
