/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */

process.env.NODE_ENV = 'test';

import * as assert from 'assert';
import { readFile } from 'node:fs/promises';
import Fastify from 'fastify';
import { describe, beforeAll, test } from 'vitest';
import { MiDriveFile } from '@/models/DriveFile.js';
import { genAidx } from '@/misc/id/aidx.js';
import { api, castAsError, connectStream, initTestDb, post, signup, uploadFile } from '../utils.js';
import type * as misskey from 'misskey-js';

describe('Drive', () => {
	let alice: misskey.entities.SignupResponse;
	let bob: misskey.entities.SignupResponse;

	beforeAll(async () => {
		alice = await signup({ username: 'alice' });
		bob = await signup({ username: 'bob' });
	}, 1000 * 60 * 2);

	test('ファイルURLからアップロードできる', async ({ onTestFinished }) => {
		const image = await readFile(new URL('../resources/192.jpg', import.meta.url));
		const server = Fastify();
		server.get('/192.jpg', (_req, reply) => reply.type('image/jpeg').send(image));
		const baseUrl = await server.listen({ host: '127.0.0.1', port: 0 });
		onTestFinished(() => server.close());

		// ローカルではダウンロードがすぐに終わるので、購読完了後にアップロードを開始する
		const marker = Math.random().toString();
		const uploaded = Promise.withResolvers<misskey.entities.DriveFile>();
		const ws = await connectStream(alice, 'main', msg => {
			if (msg.type === 'urlUploadFinished' && msg.body.marker === marker) {
				uploaded.resolve(msg.body.file);
			}
		});
		onTestFinished(() => ws.close());

		const res = await api('drive/files/upload-from-url', {
			url: `${baseUrl}/192.jpg`,
			marker,
			force: true,
		}, alice);
		assert.strictEqual(res.status, 204);

		const file = await uploaded.promise;
		assert.strictEqual(file.name, '192.jpg');
		assert.strictEqual(file.type, 'image/jpeg');
	}, 10 * 1000);

	test('ローカルからアップロードできる', async () => {
		// APIレスポンスを直接使用するので utils.js uploadFile が通過することで成功とする

		const res = await uploadFile(alice, { path: '192.jpg', name: 'テスト画像' });

		assert.strictEqual(res.body?.name, 'テスト画像.jpg');
		assert.strictEqual(res.body.type, 'image/jpeg');
		assert.match(res.body.md5!, /^[a-f0-9]{32}$/);
	});

	test('容量超過で未取得のリンクは管理画面とドライブの両方で md5 が null になる', async ({ onTestFinished }) => {
		const db = await initTestDb(true);
		onTestFinished(() => db.destroy());
		const fileId = genAidx(Date.now());
		const uri = 'https://remote.test/large.mp4';
		await db.getRepository(MiDriveFile).insert({
			id: fileId, userHost: 'remote.test', name: 'large.mp4', type: 'video/mp4',
			url: uri, uri, md5: null, size: 0, isLink: true, storedInternal: false,
		});
		for (const endpoint of ['admin/drive/show-file', 'drive/files/show'] as const) {
			const res = await api(endpoint, { fileId }, alice);
			assert.strictEqual(res.status, 200);
			assert.strictEqual(res.body.md5, null);
		}
	});

	test('存在しないフォルダを指定するとエラーになる', async () => {
		const existing = await uploadFile(alice);
		assert.strictEqual(existing.status, 200);

		for (const force of [true, false]) {
			const res = await uploadFile(alice, { folderId: '0000000000000000', force });

			assert.strictEqual(res.status, 400);
			assert.strictEqual(castAsError(res.body as any).error.id, 'b9adda75-abe9-4c6d-bf12-b5575833960d');
		}
	});

	test('添付ノート一覧を取得できる', async () => {
		const ids = (await Promise.all([uploadFile(alice), uploadFile(alice), uploadFile(alice)])).map(elm => elm.body!.id);

		const note0 = await post(alice, { fileIds: [ids[0]] });
		const note1 = await post(alice, { fileIds: [ids[0], ids[1]] });

		const attached0 = await api('drive/files/attached-notes', { fileId: ids[0] }, alice);
		assert.strictEqual(attached0.body.length, 2);
		assert.strictEqual(attached0.body[0].id, note1.id);
		assert.strictEqual(attached0.body[1].id, note0.id);

		const attached1 = await api('drive/files/attached-notes', { fileId: ids[1] }, alice);
		assert.strictEqual(attached1.body.length, 1);
		assert.strictEqual(attached1.body[0].id, note1.id);

		const attached2 = await api('drive/files/attached-notes', { fileId: ids[2] }, alice);
		assert.strictEqual(attached2.body.length, 0);
	});

	test('添付ノート一覧は他の人から見えない', async () => {
		const file = await uploadFile(alice);

		await post(alice, { fileIds: [file.body!.id] });

		const res = await api('drive/files/attached-notes', { fileId: file.body!.id }, bob);
		assert.strictEqual(res.status, 400);
		assert.strictEqual('error' in res.body, true);
	});
});
