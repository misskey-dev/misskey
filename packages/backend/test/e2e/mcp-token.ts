/*
 * SPDX-FileCopyrightText: Ebise Lutica and GitHub Contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 */

process.env.NODE_ENV = 'test';

import * as assert from 'assert';
import { createHash } from 'node:crypto';
import type { IncomingMessage } from 'node:http';
import { beforeAll, describe, test } from 'vitest';
import { api, connectStream, createAppToken, post, relativeFetch, signup, uploadFile } from '../utils.js';
import type * as misskey from 'misskey-js';

type Permissions = Parameters<typeof createAppToken>[1];

describe('MCP用トークンの利用先の限定', () => {
	let alice: misskey.entities.SignupResponse;
	let note: misskey.entities.Note;
	const rejectedTokens: Record<string, string> = {};
	let normalToken: string;

	/** app/create から始まる旧来の認証フローでトークンを発行します。 */
	async function createLegacyAppTokens(permission: string[]) {
		const app = (await api('app/create', { name: 'app', description: '', permission })).body;
		assert.ok(app.secret);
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
		alice = await signup({ username: 'alice' });
		note = await post(alice, { text: 'test' });

		normalToken = await createAppToken(alice, ['read:account']);
		rejectedTokens['mcp'] = await createAppToken(alice, ['mcp:notes:read'] as unknown as Permissions);
		rejectedTokens['mixed'] = await createAppToken(alice, ['read:account', 'write:drive', 'mcp:notes:read'] as unknown as Permissions);
		const appTokens = await createLegacyAppTokens(['read:account', 'write:drive', 'mcp:notes:read']);
		rejectedTokens['app (raw)'] = appTokens.raw;
		rejectedTokens['app (hashed)'] = appTokens.hashed;
	}, 1000 * 60 * 2);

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
		for (const token of [normalToken, appTokens.raw, appTokens.hashed]) {
			assert.strictEqual((await api('notes/show', { noteId: note.id }, { token })).status, 200);
			assert.strictEqual((await api('i', {}, { token })).status, 200);
			const ws = await connectStream({ token }, 'localTimeline', () => { });
			ws.close();
		}
	});
});
