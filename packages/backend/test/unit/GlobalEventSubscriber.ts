/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import { EventEmitter } from 'node:events';
import { afterEach, beforeEach, describe, expect, expectTypeOf, test, vi } from 'vitest';
import { GlobalEventSubscriber } from '@/core/GlobalEventSubscriber.js';
import { logManager } from '@/logging/logging-runtime.js';
import type { Redis } from 'ioredis';

describe('GlobalEventSubscriber', () => {
	let redis: EventEmitter;
	let subscriber: GlobalEventSubscriber;
	const message = { type: 'localUserUpdated', body: { id: 'alice' } };
	const data = JSON.stringify({ channel: 'internal', message });

	beforeEach(() => {
		redis = new EventEmitter();
		subscriber = new GlobalEventSubscriber(redis as Redis);
	});

	afterEach(() => {
		subscriber.onApplicationShutdown();
	});

	test('exposes deeply readonly payloads to internal and stream subscribers', () => {
		type Internal = Parameters<Parameters<typeof subscriber.subscribeInternal>[0]>[0];
		type Stream = Parameters<Parameters<typeof subscriber.subscribe>[0]>[0];
		type Antenna = Extract<Internal, { type: 'antennaUpdated' }>['body'];
		type Note = Extract<Stream, { channel: 'notesStream' }>['message'];

		expectTypeOf<Extract<Internal, { type: 'localUserUpdated' }>['body']>().toEqualTypeOf<{ readonly id: string }>();
		expectTypeOf<Antenna['keywords']>().toEqualTypeOf<readonly (readonly string[])[]>();
		expectTypeOf<Pick<Note['user'], 'id'>>().toEqualTypeOf<{ readonly id: string }>();
		expectTypeOf<Note['fileIds']>().toEqualTypeOf<readonly string[] | undefined>();
	});

	test('parses an internal event once and shares it with all subscribers', () => {
		const first = vi.fn();
		const second = vi.fn();
		const stream = vi.fn();
		subscriber.subscribeInternal(first);
		subscriber.subscribeInternal(second);
		subscriber.subscribe(stream);

		expect(redis.listenerCount('message')).toBe(1);
		const parse = vi.spyOn(JSON, 'parse');
		redis.emit('message', 'misskey', data);
		expect(parse).toHaveBeenCalledTimes(1);
		expect(first).toHaveBeenCalledExactlyOnceWith(message);
		expect(second).toHaveBeenCalledExactlyOnceWith(message);
		expect(stream).toHaveBeenCalledExactlyOnceWith({ channel: 'internal', message });
		expect(first.mock.calls[0][0]).toBe(second.mock.calls[0][0]);
		expect(first.mock.calls[0][0]).toBe(stream.mock.calls[0][0].message);
	});

	test('sends stream events only to stream subscribers', () => {
		const internal = vi.fn();
		const stream = vi.fn();
		subscriber.subscribeInternal(internal);
		subscriber.subscribe(stream);
		const note = { channel: 'notesStream', message: { id: 'note' } };
		redis.emit('message', 'misskey', JSON.stringify(note));
		expect(internal).not.toHaveBeenCalled();
		expect(stream).toHaveBeenCalledExactlyOnceWith(note);
	});

	test('isolates synchronous and asynchronous failures without delaying delivery', async () => {
		const log = vi.spyOn(logManager, 'write').mockImplementation(() => {});
		const internal = vi.fn();
		const stream = vi.fn();
		subscriber.subscribeInternal(() => { throw new Error('sync'); });
		subscriber.subscribeInternal(async () => { throw new Error('async'); });
		subscriber.subscribeInternal(internal);
		subscriber.subscribe(stream);

		redis.emit('message', 'misskey', data);
		expect(internal).toHaveBeenCalledExactlyOnceWith(message);
		expect(stream).toHaveBeenCalledTimes(1);
		await Promise.resolve();
		expect(log).toHaveBeenCalledTimes(2);
	});

	test('ignores malformed messages and continues receiving events', () => {
		vi.spyOn(logManager, 'write').mockImplementation(() => {});
		const internal = vi.fn();
		const stream = vi.fn();
		subscriber.subscribeInternal(internal);
		subscriber.subscribe(stream);

		for (const invalid of ['{', 'null', '{}', '{"channel":"internal","message":null}']) {
			redis.emit('message', 'misskey', invalid);
		}
		redis.emit('message', 'misskey', data);
		expect(internal).toHaveBeenCalledExactlyOnceWith(message);
		expect(stream).toHaveBeenCalledTimes(1);
	});

	test('removes subscriptions independently and detaches from Redis on shutdown', () => {
		const internal = vi.fn();
		const stream = vi.fn();
		const unsubscribe = subscriber.subscribeInternal(internal);
		const unsubscribeStream = subscriber.subscribe(stream);

		unsubscribe();
		redis.emit('message', 'misskey', data);
		expect(internal).not.toHaveBeenCalled();
		expect(stream).toHaveBeenCalledTimes(1);
		unsubscribeStream();
		redis.emit('message', 'misskey', data);
		expect(stream).toHaveBeenCalledTimes(1);
		subscriber.onApplicationShutdown();
		expect(redis.listenerCount('message')).toBe(0);
	});
});
