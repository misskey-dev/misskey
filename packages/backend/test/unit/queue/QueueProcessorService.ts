/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import { EventEmitter } from 'node:events';
import { beforeEach, describe, expect, test, vi } from 'vitest';
import { UnrecoverableError, type Job } from 'bullmq';
import { ReplyError } from 'ioredis';
import { FetchError } from 'node-fetch';
import { S3ServiceException } from '@aws-sdk/client-s3';
import { mockDeep } from 'vitest-mock-extended';
import type { Config } from '@/config.js';
import { HttpRequestService } from '@/core/HttpRequestService.js';
import { LoggerService } from '@/core/LoggerService.js';
import Logger from '@/logger.js';
import { StatusError } from '@/misc/status-error.js';
import { IdentifiableError } from '@/misc/identifiable-error.js';
import { JsonConsoleBackend } from '@/logging/JsonConsoleBackend.js';
import { LogManager } from '@/logging/LogManager.js';
import { PrettyConsoleBackend } from '@/logging/PrettyConsoleBackend.js';
import { logManager } from '@/logging/logging-runtime.js';
import { QueueProcessorService } from '@/queue/QueueProcessorService.js';
import { QueueLoggerService } from '@/queue/QueueLoggerService.js';
import { QUEUE } from '@/queue/const.js';
import { DeliverProcessorService } from '@/queue/processors/DeliverProcessorService.js';
import { InboxProcessorService } from '@/queue/processors/InboxProcessorService.js';
import { UserWebhookDeliverProcessorService } from '@/queue/processors/UserWebhookDeliverProcessorService.js';
import { SystemWebhookDeliverProcessorService } from '@/queue/processors/SystemWebhookDeliverProcessorService.js';

const workers = vi.hoisted(() => new Map<string, {
	process: (job: Job) => Promise<unknown>;
	onError?: (error: Error) => void;
	notifyLockRenewalFailed: (jobIds: string[]) => void;
}>());

vi.mock('bullmq', async importOriginal => {
	const actual = await importOriginal<typeof import('bullmq')>();
	return {
		...actual,
		Worker: class extends EventEmitter {
			constructor(queue: string, process: (job: Job) => Promise<unknown>) {
				super();
				workers.set(queue, {
					process,
					onError: error => { this.emit('error', error); },
					notifyLockRenewalFailed: jobIds => { this.emit('lockRenewalFailed', jobIds); },
				});
			}
		},
	};
});

function createJob(name: string, data: Record<string, unknown>): Job {
	return {
		id: 'job-1',
		name,
		attemptsMade: 2,
		timestamp: Date.now(),
		opts: { attempts: 5 },
		data,
	} as Job;
}

function createDeliveryJob(): Job {
	return createJob('example.invalid/private-delivery-path?marker=private-delivery-query', {
		to: 'https://example.invalid/private-delivery-path/inbox?marker=private-delivery-query',
		content: 'test-job-payload',
	});
}

async function getCredentialUrlError(url: string): Promise<unknown> {
	const http = new HttpRequestService({ userAgent: 'Misskey test' } as Config);
	try {
		await http.send(url);
	} catch (error) {
		return error;
	} finally {
		http.httpAgent.destroy();
		http.httpsAgent.destroy();
	}
	throw new Error('Expected a failed HTTP request');
}

describe('QueueProcessorService failure logs', () => {
	const output = vi.fn<(line: string) => void>();
	const captureMessage = vi.fn();
	const process = vi.fn<(job: Job) => Promise<unknown>>();
	let manager: LogManager;

	beforeEach(() => {
		workers.clear();
		output.mockClear();
		captureMessage.mockClear();
		process.mockReset();

		manager = new LogManager(new JsonConsoleBackend({ output }), { isQuiet: () => false });
		vi.spyOn(logManager, 'write').mockImplementation(input => manager.write(input));

		const dependencies = [
			{ redisForJobQueue: {} },
			{ logger: new Logger('queue') },
			{ captureMessage, startSpan: <T>(_name: string, run: () => T): T => run() },
		] as unknown as ConstructorParameters<typeof QueueProcessorService>;
		dependencies[3] = { process } as unknown as typeof dependencies[3];
		dependencies[4] = { process } as unknown as typeof dependencies[4];
		dependencies[7] = { process } as unknown as typeof dependencies[7];
		dependencies[8] = { process } as unknown as typeof dependencies[8];
		new QueueProcessorService(...dependencies);
	});

	test('includes job metadata and stack without including the delivery URL or job payload', async () => {
		const error = new Error('Delivery failed');
		const job = createDeliveryJob();
		vi.spyOn(Date, 'now').mockReturnValue(job.timestamp + 120_000);
		process.mockRejectedValue(error);

		await expect(workers.get(QUEUE.DELIVER)!.process(job)).rejects.toBe(error);

		expect(output).toHaveBeenCalledOnce();
		const [line] = output.mock.calls[0];
		const record = JSON.parse(line);
		expect(record).toMatchObject({
			loggerName: 'queue.deliver',
			eventName: 'queue.job.failed',
			error: { type: 'Error', message: '', stack: expect.stringMatching(/^Error\n\s+at /) },
		});
		expect(record.attributes).toEqual({
			'job.id': 'job-1',
			'job.name': 'deliver',
			'job.attempt': 3,
			'job.maxAttempts': 5,
			'job.ageMs': 120_000,
			'server.address': 'example.invalid',
		});
		expect(line).not.toContain('private-delivery-path');
		expect(line).not.toContain('private-delivery-query');
		expect(line).not.toContain('test-job-payload');
		expect(captureMessage).toHaveBeenCalledWith(
			`Queue: Deliver: ${error.name}: ${error.message}`,
			{ level: 'error', extra: { job, err: error } },
		);
	});

	test.each([
		[503, 'Error', 'HTTP request failed (503)'],
		[404, 'UnrecoverableError', 'HTTP request failed (404)'],
		[410, 'UnrecoverableError', 'Shared inbox is gone (410)'],
	])('preserves delivery retry behavior and the shared inbox suspension for HTTP %s', async (status, errorName, reason) => {
		type Dependencies = ConstructorParameters<typeof DeliverProcessorService>;
		const metadata = mockDeep<Dependencies[0]>({ enableStatsForFederatedInstances: false, enableChartsForFederatedInstances: false });
		const instances = mockDeep<Dependencies[1]>();
		instances.find.mockResolvedValue([]);
		const utility = mockDeep<Dependencies[2]>();
		utility.isFederationAllowedUri.mockReturnValue(true);
		utility.toPuny.mockReturnValue('example.invalid');
		const federation = mockDeep<Dependencies[3]>();
		federation.fetch.mockResolvedValue(null);
		federation.fetchOrRegister.mockResolvedValue(mockDeep<Awaited<ReturnType<Dependencies[3]['fetchOrRegister']>>>({
			id: 'instance-id',
			isNotResponding: true,
			suspensionState: 'none',
		}));
		const requester = mockDeep<Dependencies[5]>();
		requester.signedPost.mockRejectedValue(new StatusError('HTTP error', status, 'fixture-remote-reason'));
		const processor = new DeliverProcessorService(
			metadata, instances, utility, federation, mockDeep(), requester,
			mockDeep(), mockDeep(), mockDeep(), new QueueLoggerService(new LoggerService()),
		);
		const job = createDeliveryJob();
		job.data.isSharedInbox = true;
		process.mockImplementation(() => processor.process(job));
		await expect(workers.get(QUEUE.DELIVER)!.process(job)).rejects.toMatchObject({ name: errorName });

		const [[line]] = output.mock.calls;
		expect(JSON.parse(line).error).toMatchObject({ type: errorName, message: reason });
		expect(line).not.toContain('fixture-remote-reason');
		if (status === 410) {
			expect(federation.update).toHaveBeenCalledWith('instance-id', { suspensionState: 'goneSuspended' });
		} else {
			expect(federation.update).not.toHaveBeenCalled();
		}
	});

	test('uses an operation name instead of the remote activity URL for Inbox failures', async () => {
		const error = new Error('Inbox processing failed');
		const job = createJob('example.invalid/private-activity-path?marker=private-activity-query', {
			activity: { id: 'https://example.invalid/activity/private-activity-path?marker=private-activity-query' },
		});
		process.mockRejectedValue(error);

		await expect(workers.get(QUEUE.INBOX)!.process(job)).rejects.toBe(error);

		expect(output).toHaveBeenCalledOnce();
		const [line] = output.mock.calls[0];
		expect(JSON.parse(line)).toMatchObject({
			loggerName: 'queue.inbox',
			eventName: 'queue.job.failed',
			attributes: { 'job.id': 'job-1', 'job.name': 'inbox', 'job.attempt': 3, 'job.maxAttempts': 5, 'server.address': 'example.invalid' },
		});
		expect(line).not.toContain('private-activity-path');
		expect(line).not.toContain('private-activity-query');
	});

	test('omits the host of a non-HTTP Inbox activity ID', async () => {
		const error = new StatusError('fixture-private-reason', 503, 'fixture-private-phrase');
		const job = createJob('inbox-job', { activity: { id: 'fixture://fixture-private-host%20here/id' } });
		process.mockRejectedValue(error);
		await expect(workers.get(QUEUE.INBOX)!.process(job)).rejects.toBe(error);

		const [[line]] = output.mock.calls;
		const record = JSON.parse(line);
		expect(record.attributes).not.toHaveProperty('server.address');
		expect(record.error).toMatchObject({ type: 'StatusError', message: 'HTTP request failed (503)' });
		expect(line).not.toContain('fixture-private-');
	});

	test.each([
		[new S3ServiceException({ name: 'AccessDenied', message: 'fixture-private-text', $fault: 'client', $metadata: {} }), 'Object storage error (AccessDenied)'],
		[new S3ServiceException({ name: 'SignatureDoesNotMatch', message: 'fixture-private-text', $fault: 'client', $metadata: {} }), 'Object storage error (SignatureDoesNotMatch)'],
		[new S3ServiceException({ name: 'FixturePrivateName', message: 'fixture-private-text', $fault: 'client', $metadata: {} }), ''],
		[new IdentifiableError('c6244ed2-a39a-4e1c-bf93-f0fbd7764fa6', 'fixture-private-text'), 'Error ID (c6244ed2-a39a-4e1c-bf93-f0fbd7764fa6)'],
		[Object.assign(new Error('fixture-private-text'), { code: 'ABCDE' }), ''],
	])('retains only approved diagnostic identifiers in worker causes for %s', (cause, message) => {
		workers.get(QUEUE.DELIVER)!.onError!(new Error('outer fixture-private-text', { cause }));
		const [[line]] = output.mock.calls;
		expect(JSON.parse(line).error.cause.message).toBe(message);
		expect(line).not.toMatch(/fixture-private|FixturePrivateName|ABCDE/);
	});

	test.each([
		['CERT_HAS_EXPIRED', 'CERT_HAS_EXPIRED'],
		['DEPTH_ZERO_SELF_SIGNED_CERT', 'DEPTH_ZERO_SELF_SIGNED_CERT'],
		['ESERVFAIL', 'ESERVFAIL'],
		['HPE_HEADER_OVERFLOW', 'HPE_HEADER_OVERFLOW'],
		['HPE_PRIVATE_FIXTURE', 'system'],
	])('records known request code %s and falls back for unknown codes', (code, reason) => {
		const error = new FetchError('fixture-private-address', 'system', { code });
		workers.get(QUEUE.DELIVER)!.onError!(error);
		const [[line]] = output.mock.calls;
		expect(JSON.parse(line).error.message).toBe(`Request failed (${reason})`);
		expect(line).not.toMatch(/fixture-private-address|HPE_PRIVATE_FIXTURE/);
	});

	test.each([
		[new ReplyError('READONLY fixture-private-reply'), 'Redis request failed (READONLY)'],
		[new ReplyError('NOAUTH fixture-private-reply'), 'Redis request failed (NOAUTH)'],
		[new ReplyError('WRONGPASS fixture-private-reply'), 'Redis request failed (WRONGPASS)'],
		[new ReplyError('OOM fixture-private-reply'), 'Redis request failed (OOM)'],
		[new ReplyError('MISCONF fixture-private-reply'), 'Redis request failed (MISCONF)'],
		[new ReplyError('NOAUTH_PRIVATE fixture-private-reply'), ''],
		[new Error('READONLY fixture-private-reply'), ''],
	])('retains only known Redis reply codes for %s', (error, message) => {
		workers.get(QUEUE.DELIVER)!.onError!(error);
		const [[line]] = output.mock.calls;
		expect(JSON.parse(line).error.message).toBe(message);
		expect(line).not.toMatch(/fixture-private-reply|NOAUTH_PRIVATE/);
	});

	test('uses the same system code for allowlist lookup and log output', () => {
		let reads = 0;
		const error = Object.defineProperty(new Error('fixture-private-message'), 'code', {
			get: () => reads++ < 2 ? 'ENOENT' : 'fixture-private-code',
		});
		workers.get(QUEUE.DELIVER)!.onError!(error);
		const [[line]] = output.mock.calls;
		expect(JSON.parse(line).error.message).toBe('System error (ENOENT)');
		expect(line).not.toContain('fixture-private-');
	});

	test('uses the same fetch error type for allowlist lookup and log output', () => {
		let reads = 0;
		const error = Object.defineProperty(new FetchError('fixture-private-message', 'max-size'), 'type', {
			get: () => reads++ === 0 ? 'max-size' : 'fixture-private-type',
		});
		workers.get(QUEUE.DELIVER)!.onError!(error);
		const [[line]] = output.mock.calls;
		expect(JSON.parse(line).error.message).toBe('Request failed (max-size)');
		expect(line).not.toContain('fixture-private-');
	});

	test.each([
		[Error, 'https://'],
		[UnrecoverableError, 'https://'],
		[Error, 'https:'],
	])('redacts an Inbox actor URL from %s with prefix %s', async (ErrorType, prefix) => {
		const activityId = 'https://remote.example/activity/1';
		const job = createJob('inbox-job', { activity: { id: activityId } });
		const error = new ErrorType(`Error in actor ${prefix}remote.example/private-path whitespace-suffix\n?key=private-query`);
		process.mockRejectedValue(error);

		await expect(workers.get(QUEUE.INBOX)!.process(job)).rejects.toBe(error);
		const [line] = output.mock.calls[0];
		const loggedError = JSON.parse(line).error;
		expect(loggedError.message).toBe(ErrorType === Error ? '' : 'Job cannot be retried');
		if (ErrorType === Error) {
			expect(loggedError.stack).toMatch(/^Error\n\s+at /);
		} else {
			expect(loggedError).not.toHaveProperty('stack');
		}
		expect(line).not.toMatch(/private-path|whitespace-suffix|private-query/);
	});

	test.each([
		[null, 'UnrecoverableError', 'Unable to resolve the Inbox actor'],
		[404, 'UnrecoverableError', 'Inbox actor is unavailable (404)'],
		[503, 'Error', 'Inbox actor lookup failed (503)'],
	])('records an Inbox actor lookup failure with status %s without exposing the actor identifier', async (status, errorName, message) => {
		const apDb = mockDeep<ConstructorParameters<typeof InboxProcessorService>[7]>();
		apDb.getAuthUserFromKeyId.mockResolvedValue(null);
		if (status == null) apDb.getAuthUserFromApId.mockResolvedValue(null);
		else apDb.getAuthUserFromApId.mockRejectedValue(new StatusError('HTTP error', status));
		const utility = mockDeep<ConstructorParameters<typeof InboxProcessorService>[1]>();
		utility.isFederationAllowedHost.mockReturnValue(true);
		const processor = new InboxProcessorService(
			mockDeep(), utility, mockDeep(), mockDeep(), mockDeep(), mockDeep(), mockDeep(), apDb,
			mockDeep(), mockDeep(), mockDeep(), new QueueLoggerService(new LoggerService()),
		);
		const job = createJob('inbox-job', {
			activity: { type: 'Create', actor: 'private-actor-identifier', id: 'https://remote.example/activity/1' },
			signature: { keyId: 'https://remote.example/key' },
		});
		process.mockImplementation(() => processor.process(job));
		await expect(workers.get(QUEUE.INBOX)!.process(job)).rejects.toMatchObject({ name: errorName });
		const line = output.mock.calls.map(([line]) => line).find(line => JSON.parse(line).eventName === 'queue.job.failed');
		expect(line).toBeDefined();
		expect(JSON.parse(line!).error).toMatchObject({ type: errorName, message });
		expect(line).not.toContain('private-actor-identifier');
	});

	test.each([QUEUE.DELIVER, QUEUE.USER_WEBHOOK_DELIVER, QUEUE.SYSTEM_WEBHOOK_DELIVER])('logs network failure for %s without the request URL', async queue => {
		const job = createJob('job-name', { to: 'https://remote.example:8443/private-path?key=private-query' });
		job.attemptsMade = 0;
		job.opts.attempts = 0;
		const error = new FetchError(`request to ${job.data.to} failed, reason: connect ECONNREFUSED`, 'system', { code: 'ECONNREFUSED' });
		process.mockRejectedValue(error);

		await expect(workers.get(queue)!.process(job)).rejects.toBe(error);

		const [line] = output.mock.calls[0];
		const record = JSON.parse(line);
		expect(record.attributes).toMatchObject({ 'job.attempt': 1, 'job.maxAttempts': 1, 'server.address': 'remote.example' });
		expect(record.error).toMatchObject({
			type: 'FetchError',
			message: 'Request failed (ECONNREFUSED)',
			stack: expect.stringMatching(/^FetchError: Request failed \(ECONNREFUSED\)\n\s+at /),
		});
		expect(line).not.toContain('private-path');
		expect(line).not.toContain('private-query');
	});

	test.each([QUEUE.USER_WEBHOOK_DELIVER, QUEUE.SYSTEM_WEBHOOK_DELIVER])('logs an invalid credential-bearing URL safely for %s', async queue => {
		const config = { url: 'https://example.test', host: 'example.test', userAgent: 'Misskey test' } as Config;
		const http = new HttpRequestService(config);
		const loggerService = new QueueLoggerService(new LoggerService());
		manager.configure({ level: 'debug' });
		const to = 'https://fixture-user:fixture-password@remote.example/webhook/fixture-token?key=fixture-query';
		const job = createJob('webhook-id', { webhookId: 'webhook-id', to, secret: 'fixture-secret' });
		if (queue === QUEUE.USER_WEBHOOK_DELIVER) {
			const processor = new UserWebhookDeliverProcessorService(config, mockDeep(), http, loggerService);
			process.mockImplementation(() => processor.process(job));
		} else {
			const processor = new SystemWebhookDeliverProcessorService(config, mockDeep(), http, loggerService);
			process.mockImplementation(() => processor.process(job));
		}

		try {
			await expect(workers.get(queue)!.process(job)).rejects.toBeInstanceOf(TypeError);
		} finally {
			http.httpAgent.destroy();
			http.httpsAgent.destroy();
		}

		const lines = output.mock.calls.map(([line]) => line);
		expect(lines.join('\n')).not.toMatch(/fixture-(user|password|token|query|secret)/);
		const failures = lines.map(line => JSON.parse(line)).filter(record => record.level === 'error');
		expect(failures).toHaveLength(1);
		expect(failures[0]).toMatchObject({
			eventName: 'queue.job.failed',
			attributes: { 'server.address': 'remote.example' },
			error: {
				type: 'TypeError',
				message: 'Request URL contains embedded credentials',
				stack: expect.stringMatching(/^TypeError: Request URL contains embedded credentials\n\s+at /),
			},
		});
	});

	test.each([
		[QUEUE.USER_WEBHOOK_DELIVER, 503, Error],
		[QUEUE.SYSTEM_WEBHOOK_DELIVER, 403, UnrecoverableError],
	] as const)('records the HTTP code for %s without the remote reason phrase', async (queue, code, ErrorType) => {
		const http = mockDeep<HttpRequestService>();
		http.send.mockRejectedValue(new StatusError(`${code} fixture-remote-reason`, code, 'fixture-remote-reason'));
		const loggerService = new QueueLoggerService(new LoggerService());
		const job = createJob('webhook-id', { webhookId: 'webhook-id', to: 'https://remote.example/hook' });
		if (queue === QUEUE.USER_WEBHOOK_DELIVER) {
			const processor = new UserWebhookDeliverProcessorService(mockDeep(), mockDeep(), http, loggerService);
			process.mockImplementation(() => processor.process(job));
		} else {
			const processor = new SystemWebhookDeliverProcessorService(mockDeep(), mockDeep(), http, loggerService);
			process.mockImplementation(() => processor.process(job));
		}

		const failure = await workers.get(queue)!.process(job).catch((error: Error) => error);
		expect(failure).toBeInstanceOf(ErrorType);
		expect(failure).toHaveProperty('name', ErrorType.name);
		const line = output.mock.calls.map(([line]) => line).find(line => JSON.parse(line).eventName === 'queue.job.failed');
		expect(line).toBeDefined();
		expect(JSON.parse(line!).error.message).toBe(`HTTP request failed (${code})`);
		expect(output.mock.calls.map(([line]) => line).join('\n')).not.toContain('fixture-remote-reason');
	});

	test.each([QUEUE.USER_WEBHOOK_DELIVER, QUEUE.SYSTEM_WEBHOOK_DELIVER])('sanitizes a wrapped request error for %s', async queue => {
		const to = 'https://fixture-user:fixture-password@remote.example/webhook/fixture-token?key=fixture-query';
		const job = createJob('webhook-id', { to });
		const requestError = await getCredentialUrlError(to);
		expect(requestError).toBeInstanceOf(TypeError);
		const wrapper = { name: 'fixture-private-name', message: 'fixture-private-message', cause: requestError };
		const error = new Error('fixture-private-dispatch\n    at fake (/fixture-private-frame.js:1:1)', { cause: wrapper });
		process.mockRejectedValue(error);

		await expect(workers.get(queue)!.process(job)).rejects.toBe(error);

		const [line] = output.mock.calls[0];
		expect(JSON.parse(line).error).toMatchObject({
			type: 'Error',
			message: '',
			stack: expect.stringMatching(/^Error\n\s+at /),
			cause: {
				type: 'Error',
				message: '',
				cause: { type: 'TypeError', message: 'Request URL contains embedded credentials' },
			},
		});
		expect(line).not.toMatch(/fixture-(user|password|token|query|private)/);
		expect(wrapper.cause).toBe(requestError);
	});

	test('does not classify a worker TypeError by its message', () => {
		workers.get(QUEUE.DELIVER)!.onError!(new TypeError('worker-fixture is an url with embedded credentials.'));
		const [[line]] = output.mock.calls;
		expect(JSON.parse(line).error).toMatchObject({ type: 'TypeError', message: '' });
		expect(line).not.toContain('worker-fixture');
	});

	test('retains a recognized frame without trailing text from an altered stack', () => {
		const error = new Error('worker-fixture');
		error.stack = [
			'Error: worker-fixture',
			'    at run (/app/worker.js:1:2)',
			'    at fixture-private-stack-text',
		].join('\n');
		workers.get(QUEUE.DELIVER)!.onError!(error);
		const [[line]] = output.mock.calls;
		expect(JSON.parse(line).error.stack).toBe('Error\n    at run (/app/worker.js:1:2)');
		expect(line).not.toContain('fixture-private-stack-text');
	});

	test('retains private method stack frames when a delivery fails', async () => {
		class SigningFixture {
			public createSignedPost(): never {
				return this.#signToRequest();
			}

			#signToRequest(): never {
				throw new Error('fixture-private-signing-error');
			}
		}
		const signer = new SigningFixture();
		process.mockImplementation(async () => signer.createSignedPost());

		await expect(workers.get(QUEUE.DELIVER)!.process(createDeliveryJob())).rejects.toThrow('fixture-private-signing-error');

		const [[line]] = output.mock.calls;
		const { stack } = JSON.parse(line).error;
		expect(stack).toMatch(/\n {4}at (?:SigningFixture\.)?#signToRequest \(/);
		expect(stack).toContain('SigningFixture.createSignedPost');
		expect(line).not.toContain('fixture-private-signing-error');
	});

	test('retains real frames after a Node.js error-code header with a multiline message', () => {
		const encoding = 'fixture-private-encoding\n    at fake (/fixture-private-frame.js:1:1)' as BufferEncoding;
		const prepareStackTrace = Error.prepareStackTrace;
		let failure: Error | undefined;
		try {
			// Vitest のスタック整形を外し、Node.js の見出しを生成する。
			Reflect.deleteProperty(Error, 'prepareStackTrace');
			Buffer.from('test', encoding);
		} catch (error) {
			if (!(error instanceof Error)) throw error;
			expect(error.stack).toMatch(/^TypeError \[ERR_UNKNOWN_ENCODING\]:/);
			failure = error;
		} finally {
			Error.prepareStackTrace = prepareStackTrace;
		}
		expect(failure).toBeInstanceOf(TypeError);
		workers.get(QUEUE.DELIVER)!.onError!(failure!);
		const [[line]] = output.mock.calls;
		expect(JSON.parse(line).error).toMatchObject({
			type: 'TypeError',
			stack: expect.stringMatching(/^TypeError\n\s+at /),
		});
		expect(line).not.toContain('fixture-private-');
	});

	test('keeps the normalizer’s handling of circular causes', async () => {
		const error = new Error('Circular cause');
		error.cause = error;
		process.mockRejectedValue(error);

		await expect(workers.get(QUEUE.DELIVER)!.process(createDeliveryJob())).rejects.toBe(error);

		const [line] = output.mock.calls[0];
		expect(JSON.parse(line).error.cause).toEqual({ type: 'CircularError', message: '[Circular]' });
	});

	test('keeps the name of an error with a private-field getter', async () => {
		class DeliveryError extends Error {
			#type = 'DeliveryError';

			override get name() {
				return this.#type;
			}
		}
		const error = new DeliveryError('Dispatch failed', { cause: new Error('Retry failed') });
		process.mockRejectedValue(error);

		await expect(workers.get(QUEUE.DELIVER)!.process(createDeliveryJob())).rejects.toBe(error);
		const [line] = output.mock.calls[0];
		expect(JSON.parse(line).error).toMatchObject({ type: 'DeliveryError', stack: expect.stringMatching(/^DeliveryError\n\s+at /) });
	});

	test('keeps a plain worker AbortError compact', () => {
		workers.get(QUEUE.DELIVER)!.onError!({ name: 'AbortError', message: 'Aborted', stack: 'internal stack' });
		const [line] = output.mock.calls[0];
		expect(JSON.parse(line).error).toEqual({ type: 'AbortError', message: 'Operation aborted' });
	});

	test.each(['max-size', 'max-redirect', 'no-redirect', 'invalid-redirect', 'system'])('keeps the fetch failure reason %s without the request URL', async type => {
		const job = createDeliveryJob();
		const error = new FetchError(`Failure at ${job.data.to}`, type);
		process.mockRejectedValue(error);

		await expect(workers.get(QUEUE.DELIVER)!.process(job)).rejects.toBe(error);

		const [line] = output.mock.calls[0];
		expect(JSON.parse(line).error).toMatchObject({
			type: 'FetchError',
			message: `Request failed (${type})`,
			stack: expect.stringContaining(`FetchError: Request failed (${type})\n`),
		});
		expect(line).not.toContain('private-delivery-path');
		expect(line).not.toContain('private-delivery-query');
	});

	test('reports a prematurely closed response without the request URL', async () => {
		const job = createDeliveryJob();
		const message = `Premature close of server response while trying to fetch ${job.data.to}`;
		const error = Reflect.construct(FetchError, [message]) as FetchError;
		process.mockRejectedValue(error);

		await expect(workers.get(QUEUE.DELIVER)!.process(job)).rejects.toBe(error);

		const [line] = output.mock.calls[0];
		expect(JSON.parse(line).error.message).toBe('Request failed (premature-close)');
		expect(line).not.toContain('private-delivery-query');
	});

	test('shows the operation, job ID, and exception in pretty output', async () => {
		const output = vi.fn<(...args: unknown[]) => void>();
		manager.setBackend(new PrettyConsoleBackend({ output, withLogTime: () => false }));
		const error = new Error('Delivery failed');
		process.mockRejectedValue(error);

		await expect(workers.get(QUEUE.DELIVER)!.process(createDeliveryJob())).rejects.toBe(error);

		expect(output).toHaveBeenCalledExactlyOnceWith(expect.stringContaining('Queue job failed'), {
			eventName: 'queue.job.failed',
			attributes: {
				'job.id': 'job-1',
				'job.name': 'deliver',
				'job.attempt': 3,
				'job.maxAttempts': 5,
				'job.ageMs': expect.any(Number),
				'server.address': 'example.invalid',
			},
			error: { type: 'Error', message: '', stack: expect.stringMatching(/^Error\n\s+at /) },
		});
	});

	test('records the worker exception without job attributes', () => {
		const error = new Error('Worker failed');
		workers.get(QUEUE.DELIVER)!.onError!(error);

		const record = JSON.parse(output.mock.calls[0][0]);
		expect(record).toMatchObject({
			loggerName: 'queue.deliver',
			eventName: 'queue.worker.error',
			error: { type: 'Error', message: '', stack: expect.stringMatching(/^Error\n\s+at /) },
		});
		expect(record).not.toHaveProperty('attributes');
	});

	test('logs each failed lock renewal once and retains other worker errors', async () => {
		const worker = workers.get(QUEUE.DELIVER)!;
		worker.notifyLockRenewalFailed(['job-431', 'job-432']);
		worker.onError!(new Error('could not renew lock for job job-431'));
		worker.onError!(new Error('could not renew lock for job job-432'));
		worker.notifyLockRenewalFailed(['job-433']);
		worker.onError!(new Error('Worker failed for another reason'));
		await Promise.resolve();
		worker.onError!(new Error('could not renew lock for job job-433'));

		expect(output.mock.calls.map(([line]) => JSON.parse(line))).toMatchObject([
			{ loggerName: 'queue.deliver', eventName: 'queue.worker.lock_renewal_failed', attributes: { 'job.id': 'job-431' } },
			{ loggerName: 'queue.deliver', eventName: 'queue.worker.lock_renewal_failed', attributes: { 'job.id': 'job-432' } },
			{ loggerName: 'queue.deliver', eventName: 'queue.worker.lock_renewal_failed', attributes: { 'job.id': 'job-433' } },
			{ loggerName: 'queue.deliver', eventName: 'queue.worker.error' },
			{ loggerName: 'queue.deliver', eventName: 'queue.worker.error' },
		]);
	});

	test.each([
		[new DOMException('The operation was aborted', 'AbortError'), 'Operation aborted'],
		[new UnrecoverableError('Retries exhausted'), 'Job cannot be retried'],
	])('records a compact failure reason for %s', (error, message) => {
		workers.get(QUEUE.DELIVER)!.onError!(error);

		const record = JSON.parse(output.mock.calls[0][0]);
		expect(record.error).toEqual({ type: error.name, message });
	});
});
