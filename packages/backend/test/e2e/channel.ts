/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */

process.env.NODE_ENV = 'test';

import * as assert from 'assert';
import { describe, beforeAll, test } from 'vitest';
import { api, castAsError, post, signup } from '../utils.js';
import type * as misskey from 'misskey-js';

describe('Channel', () => {
	let alice: misskey.entities.SignupResponse;
	beforeAll(async () => {
		alice = await signup({ username: 'alice' });
	});

	describe('Pinned notes', () => {
		let channelId: string;

		beforeAll(async () => {
			const created = await api('channels/create', { name: 'pinned-notes-test-channel' }, alice);
			assert.strictEqual(created.status, 200);
			channelId = created.body.id;
		});

		test('shows pinned notes in the order saved by the owner', async () => {
			const first = await post(alice, { channelId, text: 'First note' });
			const second = await post(alice, { channelId, text: 'Second note' });
			const pinnedNoteIds = [second.id, first.id];
			const updated = await api('channels/update', { channelId, pinnedNoteIds }, alice);
			assert.strictEqual(updated.status, 200);

			const shown = await api('channels/show', { channelId });
			assert.strictEqual(shown.status, 200);
			assert.deepStrictEqual(shown.body.pinnedNoteIds, pinnedNoteIds);
			assert.deepStrictEqual(shown.body.pinnedNotes?.map(note => note.id), pinnedNoteIds);
		});

		test('rejects pin changes from other users', async () => {
			const bob = await signup({ username: 'bob' });
			const updated = await api('channels/update', { channelId, pinnedNoteIds: [] }, bob);

			assert.strictEqual(updated.status, 400);
			assert.strictEqual(castAsError(updated.body).error.code, 'ACCESS_DENIED');
		});
	});

	describe('Follow', () => {
		let channel: misskey.entities.ChannelsCreateResponse;

		beforeAll(async () => {
			const res = await api('channels/create', { name: 'follow-test-channel' }, alice);
			channel = res.body;
		});

		test('フォローしているチャンネルを再度フォローするとALREADY_FOLLOWINGエラーになる', async () => {
			const res1 = await api('channels/follow', { channelId: channel.id }, alice);
			assert.strictEqual(res1.status, 204);

			const res2 = await api('channels/follow', { channelId: channel.id }, alice);
			assert.strictEqual(res2.status, 400);
			assert.strictEqual(castAsError(res2.body as any).error.code, 'ALREADY_FOLLOWING');
		});
	});
});
