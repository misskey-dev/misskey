/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import { Injectable } from '@nestjs/common';
import { Endpoint } from '@/server/api/endpoint-base.js';
import { GalleryService } from '@/core/gallery/GalleryService.js';
import { ApiError } from '../../../error.js';

export const meta = {
	tags: ['gallery'],

	requireCredential: true,

	prohibitMoved: true,

	kind: 'write:gallery-likes',

	errors: {
		noSuchPost: {
			message: 'No such post.',
			code: 'NO_SUCH_POST',
			id: '56c06af3-1287-442f-9701-c93f7c4a62ff',
		},

		yourPost: {
			message: 'You cannot like your post.',
			code: 'YOUR_POST',
			id: 'f78f1511-5ebc-4478-a888-1198d752da68',
		},

		alreadyLiked: {
			message: 'The post has already been liked.',
			code: 'ALREADY_LIKED',
			id: '40e9ed56-a59c-473a-bf3f-f289c54fb5a7',
		},
	},
} as const;

export const paramDef = {
	type: 'object',
	properties: {
		postId: { type: 'string', format: 'misskey:id' },
	},
	required: ['postId'],
} as const;

@Injectable()
export default class extends Endpoint<typeof meta, typeof paramDef> { // eslint-disable-line import/no-default-export
	constructor(
		private galleryService: GalleryService,
	) {
		super(meta, paramDef, async (ps, me) => {
			try {
				await this.galleryService.like(me, ps.postId);
			} catch (err) {
				if (err instanceof GalleryService.NoSuchPostError) throw new ApiError(meta.errors.noSuchPost);
				if (err instanceof GalleryService.OwnPostError) throw new ApiError(meta.errors.yourPost);
				if (err instanceof GalleryService.AlreadyLikedError) throw new ApiError(meta.errors.alreadyLiked);
				throw err;
			}
		});
	}
}
