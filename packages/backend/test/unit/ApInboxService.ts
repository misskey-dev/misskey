/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import { setImmediate } from 'node:timers/promises';
import { expect, test, vi } from 'vitest';
import { ApInboxService } from '@/core/activitypub/ApInboxService.js';
import type { IUpdate } from '@/core/activitypub/type.js';
import type { MiRemoteUser } from '@/models/User.js';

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
