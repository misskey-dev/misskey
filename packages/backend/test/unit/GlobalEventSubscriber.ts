/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import { EventEmitter } from 'node:events';
import { afterEach, beforeEach, describe, expect, expectTypeOf, test, vi } from 'vitest';
import { loadConfig } from '@/config.js';
import { GlobalEventService } from '@/core/GlobalEventService.js';
import { GlobalEventSubscriber } from '@/core/GlobalEventSubscriber.js';
import { logManager } from '@/logging/logging-runtime.js';
import type { Redis } from 'ioredis';

describe('GlobalEventSubscriber', () => {
	const config = loadConfig();
	const channels = config.redisEventChannels;
	let redis: Redis;
	let subscriber: GlobalEventSubscriber;
	const message = { type: 'localUserUpdated', body: { id: 'alice' } };
	const data = JSON.stringify({ channel: 'internal', message });

	beforeEach(() => {
		redis = new EventEmitter() as Redis;
		redis.subscribe = vi.fn().mockResolvedValue(2);
		redis.unsubscribe = vi.fn().mockResolvedValue(1);
		subscriber = new GlobalEventSubscriber(redis, config);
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

	test('publishes each event once on its host-specific Redis channel', () => {
		redis.publish = vi.fn().mockResolvedValue(1);
		const publisher = new GlobalEventService(config, redis);
		publisher.publishInternalEvent('localUserUpdated', message.body);
		publisher.publishMainStream('alice', 'readAllNotifications');
		publisher.publishBroadcastStream('emojiUpdated', { emojis: [] });

		expect(redis.publish).toHaveBeenCalledTimes(3);
		expect(redis.publish).toHaveBeenNthCalledWith(1, `${config.host}:internal`, data);
		expect(redis.publish).toHaveBeenNthCalledWith(2, `${config.host}:streaming`, JSON.stringify({
			channel: 'mainStream:alice', message: { type: 'readAllNotifications', body: null },
		}));
		expect(redis.publish).toHaveBeenNthCalledWith(3, channels.streaming, JSON.stringify({
			channel: 'broadcast', message: { type: 'emojiUpdated', body: { emojis: [] } },
		}));
	});

	test('only subscribes to the streaming channel while stream listeners exist', async () => {
		subscriber.subscribeInternal(vi.fn());
		expect(redis.subscribe).not.toHaveBeenCalled();

		const [first, second] = await Promise.all([subscriber.subscribe(vi.fn()), subscriber.subscribe(vi.fn())]);
		expect(redis.subscribe).toHaveBeenCalledExactlyOnceWith(channels.streaming);
		first();
		expect(redis.unsubscribe).not.toHaveBeenCalled();
		second();
		second();
		expect(redis.unsubscribe).toHaveBeenCalledExactlyOnceWith(channels.streaming);

		// UNSUBSCRIBE の応答を待つ間に届いたイベントは解析しない。
		const parse = vi.spyOn(JSON, 'parse');
		redis.emit('message', channels.streaming, JSON.stringify({ channel: 'notesStream', message: { id: 'note' } }));
		expect(parse).not.toHaveBeenCalled();
	});

	test('does not retain listeners after a failed Redis subscription and can retry', async () => {
		const failed = vi.fn();
		const retried = vi.fn();
		vi.mocked(redis.subscribe).mockRejectedValueOnce(new Error('failed'));
		await expect(subscriber.subscribe(failed)).rejects.toThrow('failed');
		await subscriber.subscribe(retried);
		redis.emit('message', channels.internal, data);
		expect(failed).not.toHaveBeenCalled();
		expect(retried).toHaveBeenCalledExactlyOnceWith({ channel: 'internal', message });
	});

	test('parses an internal event once and shares it with all subscribers', async () => {
		const first = vi.fn();
		const second = vi.fn();
		const stream = vi.fn();
		subscriber.subscribeInternal(first);
		subscriber.subscribeInternal(second);
		await subscriber.subscribe(stream);

		expect(redis.listenerCount('message')).toBe(1);
		const parse = vi.spyOn(JSON, 'parse');
		redis.emit('message', channels.internal, data);
		expect(parse).toHaveBeenCalledTimes(1);
		expect(first).toHaveBeenCalledExactlyOnceWith(message);
		expect(second).toHaveBeenCalledExactlyOnceWith(message);
		expect(stream).toHaveBeenCalledExactlyOnceWith({ channel: 'internal', message });
		expect(first.mock.calls[0][0]).toBe(second.mock.calls[0][0]);
		expect(first.mock.calls[0][0]).toBe(stream.mock.calls[0][0].message);
	});

	test('sends stream events only to stream subscribers', async () => {
		const internal = vi.fn();
		const stream = vi.fn();
		subscriber.subscribeInternal(internal);
		await subscriber.subscribe(stream);
		const note = { channel: 'notesStream', message: { id: 'note' } };
		redis.emit('message', channels.streaming, JSON.stringify(note));
		expect(internal).not.toHaveBeenCalled();
		expect(stream).toHaveBeenCalledExactlyOnceWith(note);
	});

	test('parses a stream event once for all interested listeners and skips other channels', async () => {
		redis.publish = async (channel, payload) => {
			redis.emit('message', channel, payload);
			return 1;
		};
		const publisher = new GlobalEventService(config, redis);
		const ignored = vi.fn();
		const first = vi.fn();
		const second = vi.fn();
		await subscriber.subscribe(ignored, channel => channel === 'mainStream:bob');
		await subscriber.subscribe(first, channel => channel === 'mainStream:alice');
		await subscriber.subscribe(second, channel => channel === 'mainStream:alice');

		const parse = vi.spyOn(JSON, 'parse');
		publisher.publishMainStream('carol', 'readAllNotifications');
		publisher.publishBroadcastStream('emojiUpdated', { emojis: [] });
		expect(parse).not.toHaveBeenCalled();

		publisher.publishMainStream('alice', 'readAllNotifications');
		expect(parse).toHaveBeenCalledTimes(1);
		expect(ignored).not.toHaveBeenCalled();
		expect(first).toHaveBeenCalledOnce();
		expect(second).toHaveBeenCalledOnce();
		expect(first.mock.calls[0][0]).toBe(second.mock.calls[0][0]);
	});

	test('skips internal events without listeners but never applies the stream filter to them', async () => {
		const parse = vi.spyOn(JSON, 'parse');
		redis.emit('message', channels.internal, data);
		expect(parse).not.toHaveBeenCalled();

		const stream = vi.fn();
		const filter = vi.fn(() => false);
		await subscriber.subscribe(stream, filter);
		redis.emit('message', channels.internal, data);
		expect(parse).toHaveBeenCalledTimes(1);
		expect(filter).not.toHaveBeenCalled();
		expect(stream).toHaveBeenCalledExactlyOnceWith({ channel: 'internal', message });
	});

	test('filters on the decoded channel when the name is escaped or the JSON layout differs', async () => {
		const stream = vi.fn();
		const channel = 'mainStream:a"b';
		const event = { channel, message: { type: 'readAllNotifications', body: null } };
		await subscriber.subscribe(stream, name => name === channel);

		redis.emit('message', channels.streaming, JSON.stringify(event));
		redis.emit('message', channels.streaming, JSON.stringify({ message: event.message, channel }, null, 2));
		redis.emit('message', channels.streaming, JSON.stringify({ message: event.message, channel: 'mainStream:bob' }));
		expect(stream).toHaveBeenCalledTimes(2);
		expect(stream).toHaveBeenCalledWith(event);
	});

	test('isolates synchronous and asynchronous failures without delaying delivery', async () => {
		const log = vi.spyOn(logManager, 'write').mockImplementation(() => {});
		const internal = vi.fn();
		const stream = vi.fn();
		subscriber.subscribeInternal(() => { throw new Error('sync'); });
		subscriber.subscribeInternal(async () => { throw new Error('async'); });
		subscriber.subscribeInternal(internal);
		await subscriber.subscribe(stream);

		redis.emit('message', channels.internal, data);
		expect(internal).toHaveBeenCalledExactlyOnceWith(message);
		expect(stream).toHaveBeenCalledTimes(1);
		await Promise.resolve();
		expect(log).toHaveBeenCalledTimes(2);
	});

	test('ignores malformed or misrouted messages and continues receiving events', async () => {
		vi.spyOn(logManager, 'write').mockImplementation(() => {});
		const internal = vi.fn();
		const stream = vi.fn();
		subscriber.subscribeInternal(internal);
		await subscriber.subscribe(stream);

		for (const invalid of ['{', 'null', '{}', '{"channel":"internal","message":null}']) {
			redis.emit('message', channels.internal, invalid);
		}
		redis.emit('message', config.host, data);
		redis.emit('message', channels.streaming, data);
		redis.emit('message', channels.streaming, '{"channel":"notesStream","message":');
		redis.emit('message', channels.streaming, '{"channel":"notesStream","message":{},"channel":"internal"}');
		redis.emit('message', channels.internal, JSON.stringify({ channel: 'notesStream', message: { id: 'note' } }));
		redis.emit('message', channels.internal, data);
		expect(internal).toHaveBeenCalledExactlyOnceWith(message);
		expect(stream).toHaveBeenCalledTimes(1);
	});

	test('removes subscriptions independently and detaches from Redis on shutdown', async () => {
		const internal = vi.fn();
		const stream = vi.fn();
		const unsubscribe = subscriber.subscribeInternal(internal);
		const unsubscribeStream = await subscriber.subscribe(stream);

		unsubscribe();
		redis.emit('message', channels.internal, data);
		expect(internal).not.toHaveBeenCalled();
		expect(stream).toHaveBeenCalledTimes(1);
		unsubscribeStream();
		redis.emit('message', channels.internal, data);
		expect(stream).toHaveBeenCalledTimes(1);
		subscriber.onApplicationShutdown();
		expect(redis.listenerCount('message')).toBe(0);
	});
});
