/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import httpSignature from '@peertube/http-signature';
import { UnrecoverableError, type Job } from 'bullmq';
import jsonld, { type Options } from 'jsonld';
import { beforeAll, beforeEach, describe, expect, test, vi } from 'vitest';
import type { HttpRequestService } from '@/core/HttpRequestService.js';
import { JsonLdService } from '@/core/activitypub/JsonLdService.js';
import type { IActivity } from '@/core/activitypub/type.js';
import { genRsaKeyPair } from '@/misc/gen-key-pair.js';
import type { InboxJobData } from '@/queue/types.js';
import { InboxProcessorService } from '@/queue/processors/InboxProcessorService.js';

describe('Inbox LD signature verification', () => {
	const actor = 'https://actor.example/users/alice';
	const relay = 'https://relay.example/users/relay';
	const send = vi.fn();
	const jsonLdService = new JsonLdService({ send } as unknown as HttpRequestService);
	let signedActivity: IActivity;
	let publicKey: string;

	beforeAll(async () => {
		const keyPair = await genRsaKeyPair();
		publicKey = keyPair.publicKey;
		signedActivity = await jsonLdService.use().signRsaSignature2017({
			'@context': 'https://www.w3.org/ns/activitystreams',
			type: 'Announce',
			id: 'https://actor.example/activities/1',
			actor,
			object: 'https://actor.example/notes/1',
		}, keyPair.privateKey, `${actor}#main-key`);
	});

	beforeEach(() => {
		send.mockReset().mockRejectedValue(new Error('Unexpected remote context'));
	});

	function createInbox() {
		vi.spyOn(httpSignature, 'verifySignature').mockReturnValue(true);
		const performActivity = vi.fn();
		const inbox = new InboxProcessorService(...[
			{ enableStatsForFederatedInstances: false },
			{
				toPuny: (host: string) => host,
				isFederationAllowedHost: () => true,
				extractDbHost: (uri: string) => new URL(uri).hostname,
			},
			{ performActivity },
			{ fetch: vi.fn().mockResolvedValue(null) },
			{},
			jsonLdService,
			{ resolvePerson: vi.fn().mockResolvedValue(null) },
			{
				getAuthUserFromKeyId: async (keyId: string) => {
					const uri = keyId.split('#')[0];
					return { user: { uri, host: new URL(uri).hostname }, key: { keyPem: publicKey } };
				},
			},
			{},
			{ inbox: vi.fn() },
			{ inbox: vi.fn() },
			{ logger: { createSubLogger: () => ({ debug: vi.fn(), isLevelEnabled: () => false }) } },
		] as unknown as ConstructorParameters<typeof InboxProcessorService>);
		return { inbox, performActivity };
	}

	function createJob(): Job<InboxJobData> {
		return {
			data: {
				activity: structuredClone(signedActivity),
				signature: { keyId: `${relay}#main-key` },
			},
		} as Job<InboxJobData>;
	}

	test.each([2, 3])('fails without retry when the shared deadline expires after the second of %i remote contexts', async count => {
		const { inbox, performActivity } = createInbox();
		const job = createJob();
		job.data.activity['@context'] = [
			'https://www.w3.org/ns/activitystreams',
			...['https://contexts.example/first', 'https://contexts.example/second', 'https://contexts.example/third'].slice(0, count),
		];
		let now = 0;
		vi.spyOn(performance, 'now').mockImplementation(() => now);
		for (const elapsed of [3000, 5000]) {
			send.mockResolvedValueOnce({
				ok: true,
				json: async () => {
					now = elapsed;
					return { '@context': {} };
				},
			});
		}

		await expect(inbox.process(job)).rejects.toThrow(UnrecoverableError);
		expect(send).toHaveBeenCalledTimes(2);
		expect(send.mock.calls[1][1].timeout).toBe(2000);
		expect(performActivity).not.toHaveBeenCalled();
	});

	test('accepts a relayed activity with a remote context resolved within the deadline', async () => {
		const { inbox, performActivity } = createInbox();
		const job = createJob();
		job.data.activity['@context'] = 'https://contexts.example/activitystreams';
		send.mockResolvedValueOnce({
			ok: true,
			json: async () => ({ '@context': 'https://www.w3.org/ns/activitystreams' }),
		});

		await expect(inbox.process(job)).resolves.toBe('ok');
		expect(send).toHaveBeenCalledTimes(1);
		expect(performActivity).toHaveBeenCalledTimes(1);
	});

	test.each([
		['signature options', 1],
		['activity document', 2],
	] as const)('fails without retry when canonicalizing %s exceeds the deadline', async (_stage, expectedCalls) => {
		const { inbox, performActivity } = createInbox();
		const deadline = new AbortController();
		const timeout = vi.spyOn(AbortSignal, 'timeout').mockReturnValue(deadline.signal);
		const normalize = vi.spyOn(jsonld, 'normalize');
		if (expectedCalls === 2) normalize.mockResolvedValueOnce('');
		normalize.mockImplementationOnce(async (_data, options?: Options.Normalize & { canonizeOptions?: { signal?: AbortSignal } }) => {
			if (options?.canonizeOptions?.signal !== deadline.signal) {
				throw new Error('Canonicalization did not receive the verification deadline');
			}
			deadline.abort(new DOMException('Verification deadline expired', 'TimeoutError'));
			throw new Error('Canonicalization aborted');
		});

		await expect(inbox.process(createJob())).rejects.toThrow(UnrecoverableError);
		expect(deadline.signal.aborted).toBe(true);
		expect(performActivity).not.toHaveBeenCalled();
		expect(timeout).toHaveBeenCalledExactlyOnceWith(5000);
		expect(normalize).toHaveBeenCalledTimes(expectedCalls);
		for (const [, options] of normalize.mock.calls) {
			expect(options).toMatchObject({ canonizeOptions: { signal: deadline.signal } });
		}

		timeout.mockRestore();
		normalize.mockRestore();
		await expect(inbox.process(createJob())).resolves.toBe('ok');
		expect(performActivity).toHaveBeenCalledTimes(1);
	});
});
