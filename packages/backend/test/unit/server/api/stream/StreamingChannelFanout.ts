/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import { EventEmitter } from 'events';
import { describe, expect, test, vi } from 'vitest';
import { StreamingChannelFanout } from '@/server/api/stream/StreamingChannelFanout.js';

describe('StreamingChannelFanout', () => {
	test('delivers messages only to connections subscribed to the channel', () => {
		const fanout = new StreamingChannelFanout();
		const alice = new EventEmitter();
		const bob = new EventEmitter();
		fanout.attach(alice);
		fanout.attach(bob);
		const onAlice = vi.fn();
		const onBob = vi.fn();
		alice.on('mainStream:alice', onAlice);
		bob.on('mainStream:bob', onBob);

		const message = { type: 'notification' };
		fanout.dispatch('mainStream:alice', message);
		fanout.dispatch('unknown', {});

		expect(onAlice).toHaveBeenCalledExactlyOnceWith(message);
		expect(onBob).not.toHaveBeenCalled();
	});

	test('delivers the same message object to every subscriber', () => {
		const fanout = new StreamingChannelFanout();
		const received: unknown[] = [];
		for (let i = 0; i < 3; i++) {
			const ev = new EventEmitter();
			fanout.attach(ev);
			ev.on('notesStream', (note: unknown) => received.push(note));
		}

		const note = { id: 'note' };
		fanout.dispatch('notesStream', note);

		expect(received).toEqual([note, note, note]);
		expect(received.every(x => x === note)).toBe(true);
	});

	test('keeps a subscription while another listener on the same connection remains', () => {
		const fanout = new StreamingChannelFanout();
		const ev = new EventEmitter();
		fanout.attach(ev);
		const localTimeline = vi.fn();
		const globalTimeline = vi.fn();
		ev.on('notesStream', localTimeline);
		ev.on('notesStream', globalTimeline);
		expect(fanout.getSubscriberCount('notesStream')).toBe(1);

		ev.off('notesStream', localTimeline);
		fanout.dispatch('notesStream', {});
		expect(globalTimeline).toHaveBeenCalledOnce();
		expect(fanout.getSubscriberCount('notesStream')).toBe(1);

		ev.off('notesStream', globalTimeline);
		expect(fanout.getSubscriberCount('notesStream')).toBe(0);
	});

	test('unsubscribes once listeners fire', () => {
		const fanout = new StreamingChannelFanout();
		const ev = new EventEmitter();
		fanout.attach(ev);
		const listener = vi.fn();
		ev.once('noteStream:note', listener);

		fanout.dispatch('noteStream:note', {});
		fanout.dispatch('noteStream:note', {});

		expect(listener).toHaveBeenCalledOnce();
		expect(fanout.getSubscriberCount('noteStream:note')).toBe(0);
	});

	test('cleans up every subscription when the connection is closed', () => {
		const fanout = new StreamingChannelFanout();
		const ev = new EventEmitter();
		const detach = fanout.attach(ev);
		ev.on('broadcast', vi.fn());
		ev.on('mainStream:alice', vi.fn());

		// StreamingApiServerService と同じ順序で後始末する
		ev.removeAllListeners();
		detach();

		expect(fanout.getSubscriberCount('broadcast')).toBe(0);
		expect(fanout.getSubscriberCount('mainStream:alice')).toBe(0);
	});

	test('detach alone removes subscriptions and stops tracking the connection', () => {
		const fanout = new StreamingChannelFanout();
		const ev = new EventEmitter();
		const detach = fanout.attach(ev);
		const listener = vi.fn();
		ev.on('broadcast', listener);

		detach();
		fanout.dispatch('broadcast', {});
		ev.on('mainStream:alice', vi.fn());

		expect(listener).not.toHaveBeenCalled();
		expect(fanout.getSubscriberCount('broadcast')).toBe(0);
		expect(fanout.getSubscriberCount('mainStream:alice')).toBe(0);
	});

	test('tolerates subscription changes while dispatching', () => {
		const fanout = new StreamingChannelFanout();
		const first = new EventEmitter();
		const second = new EventEmitter();
		fanout.attach(first);
		fanout.attach(second);
		const late = vi.fn();
		const onSecond = vi.fn();
		first.on('notesStream', () => {
			// 配信中に別の接続が購読を外し、新しいリスナーも追加される
			second.off('notesStream', onSecond);
			first.on('notesStream', late);
		});
		second.on('notesStream', onSecond);

		fanout.dispatch('notesStream', {});

		expect(onSecond).not.toHaveBeenCalled();
		expect(late).not.toHaveBeenCalled();
		fanout.dispatch('notesStream', {});
		expect(late).toHaveBeenCalledOnce();
	});
});
