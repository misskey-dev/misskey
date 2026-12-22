/*
 * SPDX-FileCopyrightText: Ebise Lutica and GitHub Contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 */

process.env.NODE_ENV = 'test';

import * as assert from 'assert';
import { createHash, randomBytes } from 'node:crypto';
import type { IncomingMessage } from 'node:http';
import { afterAll, beforeAll, describe, test } from 'vitest';
import { MiAccessToken, MiApp } from '@/models/_.js';
import { api, castAsError, connectStream, createAppToken, initTestDb, post, relativeFetch, signup, uploadFile } from '../utils.js';
import type { DataSource } from 'typeorm';
import type * as misskey from 'misskey-js';

describe('MCP用トークンの利用先の限定', () => {
	let db: DataSource;
	let alice: misskey.entities.SignupResponse;
	let note: misskey.entities.Note;
	const rejectedTokens: Record<string, string> = {};
	let normalToken: string;

	/** 発行APIはMCPスコープを拒否するため、アクセストークンをDBへ直接作成します。 */
	async function insertToken(permission: string[]) {
		const token = randomBytes(16).toString('hex');
		await db.getRepository(MiAccessToken).insert({
			id: randomBytes(8).toString('hex'),
			userId: alice.id,
			token,
			hash: token,
			permission,
		});
		return token;
	}

	/** app/create から始まる旧来の認証フローでトークンを発行します。extraPermission は発行APIを通さずDB上でappに追加します。 */
	async function createLegacyAppTokens(permission: string[], extraPermission: string[] = []) {
		const app = (await api('app/create', { name: 'app', description: '', permission })).body;
		assert.ok(app.secret);
		await db.getRepository(MiApp).update(app.id, { permission: [...permission, ...extraPermission] });
		const session = (await api('auth/session/generate', { appSecret: app.secret })).body;
		const accepted = await api('auth/accept', { token: session.token }, alice);
		assert.strictEqual(accepted.status, 204);
		const { accessToken } = (await api('auth/session/userkey', { appSecret: app.secret, token: session.token })).body;
		return {
			raw: accessToken,
			hashed: createHash('sha256').update(accessToken + app.secret).digest('hex'),
		};
	}

	beforeAll(async () => {
		db = await initTestDb(true);
		alice = await signup({ username: 'alice' });
		note = await post(alice, { text: 'test' });

		normalToken = await createAppToken(alice, ['read:account']);
		rejectedTokens['mcp'] = await insertToken(['mcp:notes:read']);
		rejectedTokens['mixed'] = await insertToken(['read:account', 'write:drive', 'mcp:notes:read']);
		const appTokens = await createLegacyAppTokens(['read:account', 'write:drive'], ['mcp:notes:read']);
		rejectedTokens['app (raw)'] = appTokens.raw;
		rejectedTokens['app (hashed)'] = appTokens.hashed;
	}, 1000 * 60 * 2);

	afterAll(async () => {
		await db.destroy();
	});

	describe.each([
		['MCPスコープのみ', ['mcp:notes:read']],
		['通常スコープとの混在', ['read:account', 'mcp:notes:read']],
		['未知のMCPスコープ', ['mcp:unknown']],
	])('発行APIがMCPスコープを拒否する: %s', (_, permission) => {
		test('miauth/gen-token', async () => {
			const before = await db.getRepository(MiAccessToken).count();
			const res = await api('miauth/gen-token', { session: null, permission }, alice);
			assert.strictEqual(res.status, 400);
			assert.strictEqual(castAsError(res.body as any).error.code, 'MCP_SCOPE_NOT_ALLOWED');
			assert.strictEqual(await db.getRepository(MiAccessToken).count(), before);
		});

		test('app/create', async () => {
			const before = await db.getRepository(MiApp).count();
			const res = await api('app/create', { name: 'app', description: '', permission });
			assert.strictEqual(res.status, 400);
			assert.strictEqual(castAsError(res.body as any).error.code, 'MCP_SCOPE_NOT_ALLOWED');
			assert.strictEqual(await db.getRepository(MiApp).count(), before);
		});
	});

	describe.each(['mcp', 'mixed', 'app (raw)', 'app (hashed)'])('%s トークン', (kind) => {
		test.each([true, false])('認証任意・認証必須のAPIがどちらも拒否される (bearer: %s)', async (bearer) => {
			const me = { token: rejectedTokens[kind], bearer };
			const results = [
				await api('notes/show', { noteId: note.id }, me),
				await api('users/notes', { userId: alice.id }, me),
				await api('i', {}, me),
			];
			for (const res of results) {
				assert.strictEqual(res.status, 401);
				assert.strictEqual((res.body as any).error.code, 'AUTHENTICATION_FAILED');
			}
		});

		test('GETのAPIが拒否される', async () => {
			const res = await relativeFetch(`api/users/featured-notes?userId=${alice.id}&i=${rejectedTokens[kind]}`);
			assert.strictEqual(res.status, 401);
		});

		test('multipartのAPIが拒否される', async () => {
			const res = await uploadFile({ token: rejectedTokens[kind], bearer: true });
			assert.strictEqual(res.status, 401);
		});

		test.each([true, false])('ストリーミングが拒否される (bearer: %s)', async (bearer) => {
			await assert.rejects(
				connectStream({ token: rejectedTokens[kind], bearer }, 'localTimeline', () => { }),
				(err: IncomingMessage) => {
					assert.strictEqual(err.statusCode, 401);
					return true;
				},
			);
		});
	});

	test('通常のトークンは従来どおり使える', async () => {
		const appTokens = await createLegacyAppTokens(['read:account']);
		// 直接作成したトークン自体が有効であることを示す対照
		const insertedToken = await insertToken(['read:account']);
		for (const token of [normalToken, insertedToken, appTokens.raw, appTokens.hashed]) {
			assert.strictEqual((await api('notes/show', { noteId: note.id }, { token })).status, 200);
			assert.strictEqual((await api('i', {}, { token })).status, 200);
			const ws = await connectStream({ token }, 'localTimeline', () => { });
			ws.close();
		}
	});
});
