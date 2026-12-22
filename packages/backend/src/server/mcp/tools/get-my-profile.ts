/*
 * SPDX-FileCopyrightText: Ebise Lutica and GitHub Contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import { defineMcpTool } from '../define-tool.js';

export const getMyProfile = defineMcpTool({
	name: 'get_my_profile',
	title: 'Get my profile',
	description: 'Get the Misskey profile of the authenticated user: names, bio, location, birthday, custom fields, image URLs, counts and the account creation date.',
	scope: 'mcp:profile:read',
	apiPermissions: ['read:account'],
	paramDef: {
		type: 'object',
		properties: {},
		additionalProperties: false,
	},
	handler: async (_, { callApi }) => {
		const me = await callApi('i', {});

		return {
			username: me.username,
			name: me.name,
			description: me.description,
			location: me.location,
			birthday: me.birthday,
			fields: me.fields.map(field => ({ name: field.name, value: field.value })),
			avatarUrl: me.avatarUrl,
			bannerUrl: me.bannerUrl,
			notesCount: me.notesCount,
			followersCount: me.followersCount,
			followingCount: me.followingCount,
			createdAt: me.createdAt,
		};
	},
});
