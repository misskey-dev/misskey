/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import { describe, expect, test, vi } from 'vitest';
import { mock } from 'vitest-mock-extended';
import type { NoteEntityService } from '@/core/entities/NoteEntityService.js';
import type { Packed } from '@/misc/json-schema.js';
import type { MiUserListMembership, UserListMembershipsRepository, UserListsRepository } from '@/models/_.js';
import type Connection from '@/server/api/stream/Connection.js';
import type { NoteStreamingHidingService } from '@/server/api/stream/NoteStreamingHidingService.js';
import { UserListChannel } from '@/server/api/stream/channels/user-list.js';

type Note = Packed<'Note'>;

describe('UserListChannel #10443', () => {
	test.each([
		{ mute: 'user', relation: 'reply' },
		{ mute: 'user', relation: 'renote' },
		{ mute: 'instance', relation: 'reply' },
		{ mute: 'instance', relation: 'renote' },
	])('$mute mute filters a list member’s $relation', async ({ mute, relation }) => {
		const lists = mock<UserListsRepository>();
		lists.exists.mockResolvedValue(true);
		const memberships = mock<UserListMembershipsRepository>();
		memberships.find.mockResolvedValue([mock<MiUserListMembership>({ userId: 'member', withReplies: true })]);
		const notes = mock<NoteEntityService>();
		notes.withMyRenoteReaction.mockImplementation(async note => note);
		const hiding = mock<NoteStreamingHidingService>();
		hiding.filter.mockImplementation(async note => note);

		// EventEmitter.emit は非同期リスナーの完了を待たないため、登録された関数を直接 await する。
		let onNote!: (note: Note) => Promise<void>;
		const sendMessageToWs = vi.fn();
		const connection = {
			user: { id: 'viewer' },
			userMutedInstances: new Set<string>(),
			userIdsWhoMeMuting: new Set<string>(),
			userIdsWhoBlockingMe: new Set<string>(),
			userIdsWhoMeMutingRenotes: new Set<string>(),
			mutingChannels: new Set<string>(),
			subscriber: {
				on(event: string, listener: typeof onNote) {
					if (event === 'notesStream') onNote = listener;
				},
			},
			sendMessageToWs,
		};
		const channel = new UserListChannel(lists, memberships, {
			id: 'channel', connection: connection as unknown as Connection,
		}, notes, hiding);
		expect(await channel.init({ listId: 'list' })).toBe(true);

		const original = {
			id: 'original', visibility: 'public', userId: 'author',
			user: { id: 'author', host: 'example.com' },
		};
		const note = {
			id: 'note', visibility: 'public', userId: 'member',
			user: { id: 'member', host: null },
			...(relation === 'reply'
				? { replyId: original.id, reply: original, text: 'reply' }
				: { renoteId: original.id, renote: original, text: null }),
		} as Note;

		await onNote(note);
		expect(sendMessageToWs).toHaveBeenCalledWith('channel', { id: 'channel', type: 'note', body: note });
		sendMessageToWs.mockClear();

		if (mute === 'user') connection.userIdsWhoMeMuting.add(original.userId);
		else connection.userMutedInstances.add(original.user.host);

		await onNote(note);
		expect(sendMessageToWs).not.toHaveBeenCalled();
	});
});
