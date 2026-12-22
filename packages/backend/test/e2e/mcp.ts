/*
 * SPDX-FileCopyrightText: Ebise Lutica and GitHub Contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 */

process.env.NODE_ENV = 'test';

import * as assert from 'assert';
import { setTimeout } from 'node:timers/promises';
import { randomBytes } from 'node:crypto';
import { afterAll, beforeAll, describe, test } from 'vitest';
import { MiAccessToken } from '@/models/_.js';
import { api, createAppToken, initTestDb, post, relativeFetch, role, signup } from '../utils.js';
import type { DataSource } from 'typeorm';
import type * as misskey from 'misskey-js';

const MODERN_VERSION = '2026-07-28';

describe('/mcp', () => {
	let db: DataSource;
	let root: misskey.entities.SignupResponse;
	let dave: misskey.entities.SignupResponse;
	let alice: misskey.entities.SignupResponse;
	let bob: misskey.entities.SignupResponse;
	let carol: misskey.entities.SignupResponse;
	let mcpRole: misskey.entities.Role;
	let aliceToken: string;

	/** 発行APIはMCPスコープを拒否するため、アクセストークンをDBへ直接作成します。 */
	async function insertToken(user: { id: string }, permission: string[]) {
		const token = randomBytes(16).toString('hex');
		await db.getRepository(MiAccessToken).insert({
			id: randomBytes(8).toString('hex'),
			userId: user.id,
			token,
			hash: token,
			permission,
		});
		return token;
	}

	async function setMcpRole(user: { id: string }, assigned: boolean) {
		const res = await api(assigned ? 'admin/roles/assign' : 'admin/roles/unassign', { roleId: mcpRole.id, userId: user.id }, root);
		assert.strictEqual(res.status, 204);
		await setTimeout(500); // キャッシュの更新はRedisのイベント経由で届く
	}

	function send(token: string | null, body: unknown, headers: Record<string, string> = {}) {
		return relativeFetch('mcp', {
			method: 'POST',
			headers: {
				'Content-Type': 'application/json',
				'Accept': 'application/json, text/event-stream',
				...(token != null ? { Authorization: `Bearer ${token}` } : {}),
				...headers,
			},
			body: typeof body === 'string' ? body : JSON.stringify(body),
		});
	}

	/** 2025年版までのプロトコルでリクエストします。 */
	function legacyRequest(token: string | null, method: string, params: Record<string, unknown> = {}, headers: Record<string, string> = {}) {
		return send(token, { jsonrpc: '2.0', id: 1, method, params }, { 'MCP-Protocol-Version': '2025-11-25', ...headers });
	}

	/** 2026-07-28版のプロトコルでリクエストします。 */
	function modernRequest(token: string | null, method: string, params: Record<string, unknown> = {}, headers: Record<string, string> = {}) {
		return send(token, {
			jsonrpc: '2.0',
			id: 1,
			method,
			params: {
				...params,
				_meta: {
					'io.modelcontextprotocol/protocolVersion': MODERN_VERSION,
					'io.modelcontextprotocol/clientInfo': { name: 'test', version: '1.0.0' },
					'io.modelcontextprotocol/clientCapabilities': {},
				},
			},
		}, {
			'MCP-Protocol-Version': MODERN_VERSION,
			'Mcp-Method': method,
			...(typeof params.name === 'string' ? { 'Mcp-Name': params.name } : {}),
			...headers,
		});
	}

	/** JSONかSSEで返るJSON-RPCの応答を取り出します。 */
	async function readResult(res: Awaited<ReturnType<typeof relativeFetch>>): Promise<any> {
		const text = await res.text();
		if (!res.headers.get('content-type')?.startsWith('text/event-stream')) return JSON.parse(text);
		const data = text.split('\n').filter(line => line.startsWith('data: ')).map(line => line.slice(6)).filter(line => line !== '');
		assert.strictEqual(data.length, 1);
		return JSON.parse(data[0]);
	}

	const eras = [
		['2025-11-25', legacyRequest],
		[MODERN_VERSION, modernRequest],
	] as const;

	async function getProfile(token: string | null) {
		return await legacyRequest(token, 'tools/call', { name: 'get_my_profile', arguments: {} });
	}

	beforeAll(async () => {
		db = await initTestDb(true);
		root = await signup({ username: 'root' });
		dave = await signup({ username: 'dave' });
		alice = await signup({ username: 'alice' });
		bob = await signup({ username: 'bob' });
		carol = await signup({ username: 'carol' });

		const adminRole = await role(root, { isAdministrator: true });
		const assigned = await api('admin/roles/assign', { roleId: adminRole.id, userId: dave.id }, root);
		assert.strictEqual(assigned.status, 204);
		mcpRole = await role(root, {}, { canUseMcp: { useDefault: false, priority: 0, value: true } });
		await setMcpRole(alice, true);
		await setMcpRole(carol, true);

		await api('i/update', {
			name: 'Alice',
			description: 'hello',
			location: 'Tokyo',
			birthday: '2000-01-02',
			fields: [{ name: 'site', value: 'https://example.com' }],
		}, alice);
		// 他人のコンテンツを含むノートをピン留めしておく
		const bobNote = await post(bob, { text: 'secret of bob' });
		const quote = await post(alice, { text: 'quote', renoteId: bobNote.id });
		const pinned = await api('i/pin', { noteId: quote.id }, alice);
		assert.deepStrictEqual(pinned.body.pinnedNoteIds, [quote.id]);

		aliceToken = await insertToken(alice, ['mcp:profile:read']);
	}, 1000 * 60 * 2);

	afterAll(async () => {
		await db.destroy();
	});

	describe.each(eras)('プロトコル %s', (_, request) => {
		test('自分のプロフィールを、列挙したフィールドだけ取得できる', async () => {
			const res = await request(aliceToken, 'tools/call', { name: 'get_my_profile', arguments: {} });
			assert.strictEqual(res.status, 200);
			assert.strictEqual(res.headers.get('cache-control'), 'no-store');
			const { result } = await readResult(res);
			assert.ok(!result.isError);
			assert.strictEqual(result.content.length, 1);
			assert.strictEqual(result.structuredContent, undefined);

			const { avatarUrl, createdAt, ...profile } = JSON.parse(result.content[0].text);
			assert.strictEqual(typeof avatarUrl, 'string');
			assert.ok(!Number.isNaN(Date.parse(createdAt)));
			assert.deepStrictEqual(profile, {
				username: 'alice',
				name: 'Alice',
				description: 'hello',
				location: 'Tokyo',
				birthday: '2000-01-02',
				fields: [{ name: 'site', value: 'https://example.com' }],
				bannerUrl: null,
				notesCount: 1,
				followersCount: 0,
				followingCount: 0,
			});
		});

		test('ツールの一覧を取得できる', async () => {
			const res = await request(aliceToken, 'tools/list');
			assert.strictEqual(res.status, 200);
			const { result } = await readResult(res);
			assert.deepStrictEqual(result.tools.map((tool: any) => tool.name), ['get_my_profile']);
			assert.strictEqual(result.tools[0].annotations.readOnlyHint, true);
		});

		test('スコープが足りないと403でinsufficient_scopeを返す', async () => {
			const token = await insertToken(alice, ['mcp:notes:read']);
			const res = await request(token, 'tools/call', { name: 'get_my_profile', arguments: {} });
			assert.strictEqual(res.status, 403);
			const challenge = res.headers.get('www-authenticate');
			assert.match(challenge ?? '', /error="insufficient_scope"/);
			assert.match(challenge ?? '', /scope="mcp:profile:read mcp:notes:read"/);
			assert.ok(!(await res.text()).includes('Alice'));
		});

		test('余分な引数を拒否する', async () => {
			const res = await request(aliceToken, 'tools/call', { name: 'get_my_profile', arguments: { userId: bob.id } });
			const { result } = await readResult(res);
			assert.strictEqual(result.isError, true);
			assert.match(result.content[0].text, /Input validation error/);
		});
	});

	test('initializeでセッションを発行しない', async () => {
		const res = await send(aliceToken, {
			jsonrpc: '2.0',
			id: 1,
			method: 'initialize',
			params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'test', version: '1.0.0' } },
		});
		assert.strictEqual(res.status, 200);
		assert.strictEqual(res.headers.get('mcp-session-id'), null);
		const { result } = await readResult(res);
		assert.strictEqual(result.protocolVersion, '2025-06-18');
		assert.deepStrictEqual(Object.keys(result.capabilities), ['tools']);
	});

	test('接続を占有する購読を受け付けない', async () => {
		const res = await modernRequest(aliceToken, 'subscriptions/listen', { notifications: { toolsListChanged: true } });
		assert.strictEqual((await readResult(res)).error.message, 'Subscription limit reached');
	});

	describe('認証', () => {
		test('トークンなしは401', async () => {
			const res = await getProfile(null);
			assert.strictEqual(res.status, 401);
			assert.strictEqual(res.headers.get('www-authenticate'), 'Bearer realm="Misskey"');
		});

		test('MCP用以外のトークンは401', async () => {
			const tokens = {
				native: alice.token,
				normal: await createAppToken(alice, ['read:account']),
				mixed: await insertToken(alice, ['read:account', 'mcp:profile:read']),
				unknown: 'x'.repeat(32),
			};
			for (const [kind, token] of Object.entries(tokens)) {
				const res = await getProfile(token);
				assert.strictEqual(res.status, 401, kind);
				assert.match(res.headers.get('www-authenticate') ?? '', /error="invalid_token"/, kind);
			}
		});

		test('Authorizationヘッダー以外のトークンは受け付けない', async () => {
			const body = { jsonrpc: '2.0', id: 1, method: 'tools/list', params: {}, i: aliceToken };
			assert.strictEqual((await send(null, body)).status, 401);
			const res = await relativeFetch(`mcp?i=${aliceToken}&access_token=${aliceToken}`, {
				method: 'POST',
				headers: { 'Content-Type': 'application/json' },
				body: JSON.stringify(body),
			});
			assert.strictEqual(res.status, 401);
		});
	});

	describe('利用の可否', () => {
		test.each([
			['一般ユーザー', () => bob],
			['管理者', () => dave],
			['root', () => root],
		])('canUseMcpがなければ拒否される: %s', async (_, getUser) => {
			const res = await getProfile(await insertToken(getUser(), ['mcp:profile:read']));
			assert.strictEqual(res.status, 403);
			assert.strictEqual(res.headers.get('www-authenticate'), null);
		});

		test('ロールを外すと、発行済みのトークンでも拒否される', async () => {
			const token = await insertToken(bob, ['mcp:profile:read']);
			await setMcpRole(bob, true);
			assert.strictEqual((await getProfile(token)).status, 200);
			await setMcpRole(bob, false);
			assert.strictEqual((await getProfile(token)).status, 403);
		});

		test('凍結中は拒否され、解除すると使える', async () => {
			const token = await insertToken(carol, ['mcp:profile:read']);
			assert.strictEqual((await getProfile(token)).status, 200);
			await api('admin/suspend-user', { userId: carol.id }, root);
			await setTimeout(500);
			assert.strictEqual((await getProfile(token)).status, 403);
			await api('admin/unsuspend-user', { userId: carol.id }, root);
			await setTimeout(500);
			assert.strictEqual((await getProfile(token)).status, 200);
		});
	});

	describe('HTTP', () => {
		test('自サーバー以外のOriginを拒否する', async () => {
			for (const origin of ['https://evil.example', 'http://misskey.local.evil.example', 'https://misskey.local', 'null']) {
				assert.strictEqual((await legacyRequest(aliceToken, 'tools/list', {}, { Origin: origin })).status, 403, origin);
			}
			assert.strictEqual((await legacyRequest(aliceToken, 'tools/list', {}, { Origin: 'http://misskey.local' })).status, 200);
		});

		test.each(['GET', 'HEAD', 'DELETE', 'OPTIONS', 'PATCH', 'PUT'])('%s は認証後に405', async (method) => {
			assert.strictEqual((await relativeFetch('mcp', { method })).status, 401);
			assert.strictEqual((await relativeFetch('mcp/', { method })).status, 401);
			const res = await relativeFetch('mcp', { method, headers: { Authorization: `Bearer ${aliceToken}` } });
			assert.strictEqual(res.status, 405);
			assert.strictEqual(res.headers.get('allow'), 'POST');
		});

		test('64KiBを超えるボディを拒否する', async () => {
			const res = await legacyRequest(aliceToken, 'tools/list', { padding: 'x'.repeat(64 * 1024) });
			assert.strictEqual(res.status, 413);
		});

		test('壊れたJSONはJSON-RPCのエラーになる', async () => {
			const res = await send(aliceToken, '{');
			assert.strictEqual(res.status, 400);
			assert.strictEqual((await res.json() as any).error.code, -32700);
		});

		test('JSON以外のContent-Typeを拒否する', async () => {
			assert.strictEqual((await send(aliceToken, '{}', { 'Content-Type': 'text/plain' })).status, 415);
		});

		test('バッチを拒否する', async () => {
			const res = await send(aliceToken, [{ jsonrpc: '2.0', id: 1, method: 'tools/list', params: {} }]);
			assert.strictEqual(res.status, 400);
		});
	});
});
