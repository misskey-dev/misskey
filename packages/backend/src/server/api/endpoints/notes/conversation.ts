/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import { Inject, Injectable } from '@nestjs/common';
import type { MiMeta, NotesRepository } from '@/models/_.js';
import { Endpoint } from '@/server/api/endpoint-base.js';
import { NoteEntityService } from '@/core/entities/NoteEntityService.js';
import { DI } from '@/di-symbols.js';
import { GetterService } from '@/server/api/GetterService.js';
import { ApiError } from '../../error.js';

export const meta = {
	tags: ['notes'],

	requireCredential: false,

	res: {
		type: 'array',
		optional: false, nullable: false,
		items: {
			type: 'object',
			optional: false, nullable: false,
			ref: 'Note',
		},
	},

	errors: {
		noSuchNote: {
			message: 'No such note.',
			code: 'NO_SUCH_NOTE',
			id: 'e1035875-9551-45ec-afa8-1ded1fcb53c8',
		},
	},
} as const;

export const paramDef = {
	type: 'object',
	properties: {
		noteId: { type: 'string', format: 'misskey:id' },
		limit: { type: 'integer', minimum: 1, maximum: 100, default: 10 },
		offset: { type: 'integer', default: 0 },
	},
	required: ['noteId'],
} as const;

@Injectable()
export default class extends Endpoint<typeof meta, typeof paramDef> { // eslint-disable-line import/no-default-export
	constructor(
		@Inject(DI.notesRepository)
		private notesRepository: NotesRepository,

		@Inject(DI.meta)
		private serverSettings: MiMeta,

		private noteEntityService: NoteEntityService,
		private getterService: GetterService,
	) {
		super(meta, paramDef, async (ps, me) => {
			if (me == null && this.serverSettings.ugcVisibilityForVisitor === 'none') return [];

			const note = await this.getterService.getNote(ps.noteId).catch(err => {
				if (err.id === '9725d0ce-ba28-4dde-95a7-2cbb2c15de24') throw new ApiError(meta.errors.noSuchNote);
				throw err;
			});

			if (note.replyId == null) return [];

			// 負の offset は 0 として扱う
			const offset = Math.max(ps.offset, 0);
			const maxDepth = offset + ps.limit;

			// これほど深い返信の連なりは存在しえないので、クエリのパラメーターとして安全に扱えない値なら空を返す
			if (!Number.isSafeInteger(maxDepth)) return [];

			// 返信元を1件ずつ問い合わせると往復が返信の深さだけ発生するため、再帰クエリでノート本体まで1回で取得する
			// たどる深さは offset + limit までに明示的に制限する
			// (読み取り用の QueryBuilder を使うので、レプリカ構成でも1つの接続・1つのスナップショットで完結する)
			const conversation = await this.notesRepository.createQueryBuilder('note')
				.addCommonTableExpression(`
					SELECT "id", "replyId", CAST(1 AS bigint) AS "depth" FROM "note" WHERE "id" = :replyId
					UNION ALL
					SELECT "parent"."id", "parent"."replyId", "ancestor"."depth" + 1
					FROM "note" "parent" INNER JOIN "ancestor" ON "parent"."id" = "ancestor"."replyId"
					WHERE "ancestor"."depth" < :maxDepth
				`, 'ancestor', { recursive: true, columnNames: ['id', 'replyId', 'depth'] })
				.innerJoin('ancestor', 'ancestor', '"ancestor"."id" = "note"."id"')
				.where('"ancestor"."depth" > :offset')
				.orderBy('"ancestor"."depth"', 'ASC')
				.setParameters({ replyId: note.replyId, maxDepth, offset })
				.getMany();

			return await this.noteEntityService.packMany(conversation, me);
		});
	}
}
