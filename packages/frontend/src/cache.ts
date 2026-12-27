/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import * as Misskey from 'misskey-js';
import { Cache } from '@/utility/cache.js';
import { misskeyApi } from '@/utility/misskey-api.js';

export const clipsCache = new Cache<Misskey.entities.Clip[]>(1000 * 60 * 30, () => misskeyApi('clips/list', { limit: 30 }));
export const rolesCache = new Cache(1000 * 60 * 30, () => misskeyApi('admin/roles/list', { limit: 30 }));
export const userListsCache = new Cache<Misskey.entities.UserList[]>(1000 * 60 * 30, () => misskeyApi('users/lists/list'));
export const antennasCache = new Cache<Misskey.entities.Antenna[]>(1000 * 60 * 30, () => misskeyApi('antennas/list', { limit: 30 }));
export const favoritedChannelsCache = new Cache<Misskey.entities.Channel[]>(1000 * 60 * 30, () => misskeyApi('channels/my-favorites', { limit: 100 }));
export const favoritedClipsCache = new Cache<Misskey.entities.Clip[]>(1000 * 60 * 30, async () => {
	const clips: Misskey.entities.Clip[] = [];
	const limit = 100;
	let untilId: string | undefined;

	// お気に入りが101件以上あってもすべて取得できるよう、ページの最後の ClipFavorite.id を untilId にして全ページを取得する
	while (true) {
		const parameters: Misskey.entities.V2ClipsMyFavoritesRequest = { limit };
		if (untilId != null) parameters.untilId = untilId;

		const page = await misskeyApi('v2/clips/my-favorites', parameters);
		if (page.length === 0) break;

		const lastId = page[page.length - 1].id;
		// untilId が効かず同じページが返り続けた場合に無限ループしないようにする
		if (lastId === untilId) break;

		clips.push(...page.map(x => x.clip));
		if (page.length < limit) break;
		untilId = lastId;
	}

	return clips;
});
