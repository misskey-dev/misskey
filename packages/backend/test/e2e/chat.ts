/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import { expect, test, vi } from 'vitest';
import { signup, successfulApiCall } from '../utils.js';

test('chat room notifications include the invitation until the guest joins', async () => {
	const owner = await signup();
	const guest = await signup();
	const room = await successfulApiCall({ endpoint: 'chat/rooms/create', parameters: { name: 'chat' }, user: owner });
	const invitation = await successfulApiCall({
		endpoint: 'chat/rooms/invitations/create',
		parameters: { roomId: room.id, userId: guest.id },
		user: owner,
	});
	const notifications = () => successfulApiCall({
		endpoint: 'i/notifications',
		parameters: { includeTypes: ['chatRoomInvitationReceived'] },
		user: guest,
	});

	await vi.waitFor(async () => {
		expect(await notifications()).toMatchObject([{
			type: 'chatRoomInvitationReceived',
			invitation: { id: invitation.id, room: { id: room.id }, userId: guest.id },
		}]);
	});
	await successfulApiCall({ endpoint: 'chat/rooms/join', parameters: { roomId: room.id }, user: guest });
	expect(await notifications()).toEqual([]);
});

test('the current user reflects unread and read chat messages', async () => {
	const sender = await signup();
	const recipient = await signup();
	await successfulApiCall({ endpoint: 'i/update', parameters: { chatScope: 'everyone' }, user: recipient });
	await successfulApiCall({
		endpoint: 'chat/messages/create-to-user',
		parameters: { toUserId: recipient.id, text: 'hello' },
		user: sender,
	});
	const me = () => successfulApiCall({ endpoint: 'i', parameters: {}, user: recipient });
	await vi.waitFor(async () => {
		expect((await me()).hasUnreadChatMessages).toBe(true);
	});
	await successfulApiCall({ endpoint: 'chat/read-all', parameters: {}, user: recipient });
	expect((await me()).hasUnreadChatMessages).toBe(false);
});
