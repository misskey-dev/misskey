/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import { setImmediate } from 'node:timers/promises';
import { describe, expect, test, vi } from 'vitest';
import { ApInboxService } from '@/core/activitypub/ApInboxService.js';
import type { IAnnounce, IUpdate } from '@/core/activitypub/type.js';
import type { MiRemoteUser } from '@/models/User.js';
import type { MiNote } from '@/models/Note.js';

const actorUri = 'https://remote.example/users/alice';

test('stale actor refreshes coalesce while pending and retry after either outcome', async () => {
	const refresh = Promise.withResolvers<void>();
	const refreshActor = vi.fn().mockReturnValueOnce(refresh.promise)
		.mockRejectedValueOnce(new Error('fetch failed')).mockResolvedValue(undefined);
	const updatePerson = vi.fn((uri: string, resolver?: object) => resolver ? Promise.resolve() : refreshActor(uri));
	const person = { type: 'Person', id: actorUri };
	const resolver = { resolve: vi.fn().mockResolvedValue(person) };
	const error = vi.fn();
	const service: ApInboxService = Object.assign(Object.create(ApInboxService.prototype), {
		staleActorRefreshes: new Set(),
		apResolverService: { createResolver: () => resolver },
		apPersonService: { updatePerson },
		logger: { error, debug: vi.fn() },
	});
	const actor = { uri: actorUri, lastFetchedAt: null } as MiRemoteUser;
	const deliver = () => service.performActivity(actor, { type: 'Unknown' });

	await Promise.all(Array.from({ length: 50 }, deliver));
	await setImmediate();
	expect(refreshActor.mock.calls).toEqual([[actorUri]]);
	const update: IUpdate = { type: 'Update', actor: actorUri, object: person };
	await expect(service.performActivity(actor, update)).resolves.toBe('ok: Person updated');
	expect(updatePerson).toHaveBeenLastCalledWith(actorUri, resolver, person);
	await deliver();
	await setImmediate();
	expect(refreshActor).toHaveBeenCalledTimes(1);

	refresh.resolve();
	await setImmediate();
	await deliver();
	await setImmediate();
	expect(refreshActor).toHaveBeenCalledTimes(2);
	expect(error).toHaveBeenCalledWith(new Error('fetch failed'));

	await deliver();
	await setImmediate();
	expect(refreshActor).toHaveBeenCalledTimes(3);
});

describe('Announce', () => {
	const noteUri = 'https://remote.example/notes/1';

	const createService = (renote: Partial<MiNote>) => {
		const create = vi.fn().mockResolvedValue(undefined);
		const service: ApInboxService = Object.assign(Object.create(ApInboxService.prototype), {
			staleActorRefreshes: new Set([actorUri]),
			logger: { info: vi.fn(), error: vi.fn(), debug: vi.fn() },
			apResolverService: { createResolver: () => ({ resolve: vi.fn().mockResolvedValue({ type: 'Note', id: noteUri }) }) },
			relayService: { isRelayActor: vi.fn().mockResolvedValue(false) },
			utilityService: { isFederationAllowedUri: () => true },
			redisClient: { set: vi.fn().mockResolvedValue('OK'), get: vi.fn().mockResolvedValue(null), del: vi.fn() },
			apNoteService: {
				fetchNote: vi.fn().mockResolvedValue(null),
				resolveNote: vi.fn().mockResolvedValue({
					id: 'renote',
					userHost: 'remote.example',
					localOnly: false,
					text: null,
					cw: null,
					replyId: null,
					hasPoll: false,
					fileIds: [],
					...renote,
				}),
			},
			noteEntityService: { isVisibleForMe: vi.fn().mockResolvedValue(true) },
			apAudienceService: { parseAudience: vi.fn().mockResolvedValue({ visibility: 'public', visibleUsers: [] }) },
			idService: { parse: () => ({ date: new Date(0) }) },
			noteCreateService: { create },
		});
		return { service, create };
	};

	const announce = (service: ApInboxService) => {
		const activity: IAnnounce = { type: 'Announce', id: 'https://remote.example/activities/1', actor: actorUri, object: noteUri };
		return service.performActivity({ uri: actorUri, lastFetchedAt: new Date(), isSuspended: false } as MiRemoteUser, activity);
	};

	test('通常のノートはリノートとして作成される', async () => {
		const { service, create } = createService({});
		await announce(service);
		expect(create).toHaveBeenCalledTimes(1);
	});

	test('引用はリノートとして作成される', async () => {
		const { service, create } = createService({ renoteId: 'quoted', text: 'quote' });
		await announce(service);
		expect(create).toHaveBeenCalledTimes(1);
	});

	test('引用でないリノートはリノートできない', async () => {
		const { service, create } = createService({ renoteId: 'renoted' });
		await expect(announce(service)).resolves.toBe('skip: cannot renote pure renote');
		expect(create).not.toHaveBeenCalled();
	});
});
