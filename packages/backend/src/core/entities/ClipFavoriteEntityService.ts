/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import { Inject, Injectable } from '@nestjs/common';
import { DI } from '@/di-symbols.js';
import type { ClipFavoritesRepository } from '@/models/_.js';
import type { MiUser } from '@/models/User.js';
import type { MiClipFavorite } from '@/models/ClipFavorite.js';
import type { Packed } from '@/misc/json-schema.js';
import { bindThis } from '@/decorators.js';
import { IdService } from '@/core/IdService.js';
import { ClipEntityService } from './ClipEntityService.js';

@Injectable()
export class ClipFavoriteEntityService {
	constructor(
		@Inject(DI.clipFavoritesRepository)
		private clipFavoritesRepository: ClipFavoritesRepository,

		private clipEntityService: ClipEntityService,
		private idService: IdService,
	) {
	}

	@bindThis
	public async pack(
		src: MiClipFavorite['id'] | MiClipFavorite,
		me?: { id: MiUser['id'] } | null | undefined,
	): Promise<Packed<'ClipFavorite'>> {
		const favorite = typeof src === 'object' ? src : await this.clipFavoritesRepository.findOneByOrFail({ id: src });

		return {
			id: favorite.id,
			createdAt: this.idService.parse(favorite.id).date.toISOString(),
			clipId: favorite.clipId,
			clip: await this.clipEntityService.pack(favorite.clip ?? favorite.clipId, me),
		};
	}

	@bindThis
	public async packMany(
		favorites: MiClipFavorite[],
		me?: { id: MiUser['id'] } | null | undefined,
	): Promise<Packed<'ClipFavorite'>[]> {
		const clips = await this.clipEntityService.packMany(favorites.map(x => x.clip!), me);

		return favorites.map((favorite, i) => ({
			id: favorite.id,
			createdAt: this.idService.parse(favorite.id).date.toISOString(),
			clipId: favorite.clipId,
			clip: clips[i],
		}));
	}
}
