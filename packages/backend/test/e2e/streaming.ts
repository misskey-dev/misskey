/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */

process.env.NODE_ENV = 'test';

import * as assert from 'assert';
import { describe, beforeAll, afterAll, test } from 'vitest';
import { WebSocket } from 'ws';
import { api, connectStream, createAppToken, initTestDb, port, post, signup, waitFire } from '../utils.js';
import type * as misskey from 'misskey-js';
import { MiFollowing } from '@/models/Following.js';

describe('Streaming', () => {
	let Followings: any;

	const follow = async (follower: any, followee: any) => {
		await Followings.save({
			id: 'a',
			followerId: follower.id,
			followeeId: followee.id,
			followerHost: follower.host,
			followerInbox: null,
			followerSharedInbox: null,
			followeeHost: followee.host,
			followeeInbox: null,
			followeeSharedInbox: null,
		});
	};

	describe('Streaming', () => {
		// Local users
		let ayano: misskey.entities.SignupResponse;
		let kyoko: misskey.entities.SignupResponse;
		let chitose: misskey.entities.SignupResponse;
		let kanako: misskey.entities.SignupResponse;
		let erin: misskey.entities.SignupResponse;

		// Remote users
		let akari: misskey.entities.SignupResponse;
		let chinatsu: misskey.entities.SignupResponse;
		let takumi: misskey.entities.SignupResponse;

		let kyokoNote: misskey.entities.Note;
		let kanakoNote: misskey.entities.Note;
		let takumiNote: misskey.entities.Note;
		let list: any;

		let connection: Awaited<ReturnType<typeof initTestDb>> | undefined;

		afterAll(async () => {
			await connection?.destroy();
		});

		beforeAll(async () => {
			connection = await initTestDb(true);
			Followings = connection.getRepository(MiFollowing);

			ayano = await signup({ username: 'ayano' });
			kyoko = await signup({ username: 'kyoko' });
			chitose = await signup({ username: 'chitose' });
			kanako = await signup({ username: 'kanako' });
			erin = await signup({ username: 'erin' }); // erin:  A generic fifth participant

			akari = await signup({ username: 'akari', host: 'example.com' });
			chinatsu = await signup({ username: 'chinatsu', host: 'example.com' });
			takumi = await signup({ username: 'takumi', host: 'example.com' });

			kyokoNote = await post(kyoko, { text: 'foo' });
			kanakoNote = await post(kanako, { text: 'hoge' });
			takumiNote = await post(takumi, { text: 'piyo' });

			// Follow: ayano => kyoko
			await api('following/create', { userId: kyoko.id, withReplies: false }, ayano);

			// Follow: ayano => akari
			await follow(ayano, akari);

			// Follow: kyoko => chitose
			await api('following/create', { userId: chitose.id }, kyoko);

			// Follow: erin <=> ayano each other.
			// erin => ayano: withReplies: true
			await api('following/create', { userId: ayano.id, withReplies: true }, erin);
			// ayano => erin: withReplies: false
			await api('following/create', { userId: erin.id, withReplies: false }, ayano);

			// Mute: chitose => kanako
			await api('mute/create', { userId: kanako.id }, chitose);

			// List: chitose => ayano, kyoko
			list = await api('users/lists/create', {
				name: 'my list',
			}, chitose).then(x => x.body);

			await api('users/lists/push', {
				listId: list.id,
				userId: ayano.id,
			}, chitose);

			await api('users/lists/push', {
				listId: list.id,
				userId: kyoko.id,
			}, chitose);

			await api('users/lists/push', {
				listId: list.id,
				userId: takumi.id,
			}, chitose);
		}, 1000 * 60 * 2);

		describe('Events', () => {
			test('mention event', async () => {
				const fired = await waitFire(
					kyoko, 'main',	// kyoko:main
					() => post(ayano, { text: 'foo @kyoko bar' }),	// ayano mention => kyoko
					msg => msg.type === 'mention' && msg.body.userId === ayano.id,	// wait ayano
				);

				assert.strictEqual(fired, true);
			});

			test('renote event', async () => {
				const fired = await waitFire(
					kyoko, 'main',	// kyoko:main
					() => post(ayano, { renoteId: kyokoNote.id }),	// ayano renote
					msg => msg.type === 'renote' && msg.body.renoteId === kyokoNote.id,	// wait renote
				);

				assert.strictEqual(fired, true);
			});
		});

		describe('Home Timeline', () => {
			test('自分の投稿が流れる', async () => {
				const fired = await waitFire(
					ayano, 'homeTimeline',	// ayano:Home
					() => api('notes/create', { text: 'foo' }, ayano),	// ayano posts
					msg => msg.type === 'note' && msg.body.text === 'foo',
				);

				assert.strictEqual(fired, true);
			});

			test('自分の visibility: followers な投稿が流れる', async () => {
				const fired = await waitFire(
					ayano, 'homeTimeline',	// ayano:Home
					() => api('notes/create', { text: 'foo', visibility: 'followers' }, ayano),	// ayano posts
					msg => msg.type === 'note' && msg.body.text === 'foo',
				);

				assert.strictEqual(fired, true);
			});

			test('フォローしているユーザーの投稿が流れる', async () => {
				const fired = await waitFire(
					ayano, 'homeTimeline',	// ayano:home
					() => api('notes/create', { text: 'foo' }, kyoko),	// kyoko posts
					msg => msg.type === 'note' && msg.body.userId === kyoko.id,	// wait kyoko
				);

				assert.strictEqual(fired, true);
			});

			test('フォローしているユーザーの visibility: followers な投稿が流れる', async () => {
				const fired = await waitFire(
					ayano, 'homeTimeline',	// ayano:home
					() => api('notes/create', { text: 'foo', visibility: 'followers' }, kyoko),	// kyoko posts
					msg => msg.type === 'note' && msg.body.userId === kyoko.id,	// wait kyoko
				);

				assert.strictEqual(fired, true);
			});

			test('フォローしているユーザーの visibility: followers な投稿への返信が流れる', async () => {
				const note = await post(kyoko, { text: 'foo', visibility: 'followers' });

				const fired = await waitFire(
					ayano, 'homeTimeline',	// ayano:home
					() => api('notes/create', { text: 'bar', visibility: 'followers', replyId: note.id }, kyoko),	// kyoko posts
					msg => msg.type === 'note' && msg.body.userId === kyoko.id && msg.body.replyId === note.id,
				);

				assert.strictEqual(fired, true);
			});

			test('フォローしているユーザーのフォローしていないユーザーの visibility: followers な投稿への返信が流れない', async () => {
				const chitoseNote = await post(chitose, { text: 'followers-only post', visibility: 'followers' });

				const fired = await waitFire(
					ayano, 'homeTimeline',	// ayano:home
					() => api('notes/create', { text: 'reply to chitose\'s followers-only post', replyId: chitoseNote.id }, kyoko),	// kyoko's reply to chitose's followers-only post
					msg => msg.type === 'note' && msg.body.userId === kyoko.id,	// wait kyoko
				);

				assert.strictEqual(fired, false);
			});

			test('フォローしているユーザーのフォローしていないユーザーの visibility: followers な投稿への返信のリノートが流れない', async () => {
				const chitoseNote = await post(chitose, { text: 'followers-only post', visibility: 'followers' });
				const kyokoReply = await post(kyoko, { text: 'reply to followers-only post', replyId: chitoseNote.id });

				const fired = await waitFire(
					ayano, 'homeTimeline',	// ayano:home
					() => api('notes/create', { renoteId: kyokoReply.id }, kyoko),	// kyoko's renote of kyoko's reply to chitose's followers-only post
					msg => msg.type === 'note' && msg.body.userId === kyoko.id,	// wait kyoko
				);

				assert.strictEqual(fired, false);
			});

			test('フォローしていないユーザーの投稿は流れない', async () => {
				const fired = await waitFire(
					kyoko, 'homeTimeline',	// kyoko:home
					() => api('notes/create', { text: 'foo' }, ayano),	// ayano posts
					msg => msg.type === 'note' && msg.body.userId === ayano.id,	// wait ayano
				);

				assert.strictEqual(fired, false);
			});

			test('フォローしているユーザーのダイレクト投稿が流れる', async () => {
				const fired = await waitFire(
					ayano, 'homeTimeline',	// ayano:home
					() => api('notes/create', { text: 'foo', visibility: 'specified', visibleUserIds: [ayano.id] }, kyoko),	// kyoko dm => ayano
					msg => msg.type === 'note' && msg.body.userId === kyoko.id,	// wait kyoko
				);

				assert.strictEqual(fired, true);
			});

			test('フォローしているユーザーでも自分が指定されていないダイレクト投稿は流れない', async () => {
				const fired = await waitFire(
					ayano, 'homeTimeline',	// ayano:home
					() => api('notes/create', { text: 'foo', visibility: 'specified', visibleUserIds: [chitose.id] }, kyoko),	// kyoko dm => chitose
					msg => msg.type === 'note' && msg.body.userId === kyoko.id,	// wait kyoko
				);

				assert.strictEqual(fired, false);
			});

			/**
			 * TODO: 落ちる
			 * @see https://github.com/misskey-dev/misskey/issues/13474
			test('visibility: specified なノートで visibleUserIds に自分が含まれているときそのノートへのリプライが流れてくる', async () => {
				const chitoseToKyokoAndAyano = await post(chitose, { text: 'direct note from chitose to kyoko and ayano', visibility: 'specified', visibleUserIds: [kyoko.id, ayano.id] });

				const fired = await waitFire(
					ayano, 'homeTimeline',	// ayano:home
					() => api('notes/create', { text: 'direct reply from kyoko to chitose and ayano', replyId: chitoseToKyokoAndAyano.id, visibility: 'specified', visibleUserIds: [chitose.id, ayano.id] }, kyoko),
					msg => msg.type === 'note' && msg.body.userId === kyoko.id,
				);

				assert.strictEqual(fired, true);
			});
			 */

			test('visibility: specified な投稿に対するリプライで visibleUserIds が拡張されたとき、その拡張されたユーザーの HTL にはそのリプライが流れない', async () => {
				const chitoseToKyoko = await post(chitose, { text: 'direct note from chitose to kyoko', visibility: 'specified', visibleUserIds: [kyoko.id] });

				const fired = await waitFire(
					ayano, 'homeTimeline',	// ayano:home
					() => api('notes/create', { text: 'direct reply from kyoko to chitose and ayano', replyId: chitoseToKyoko.id, visibility: 'specified', visibleUserIds: [chitose.id, ayano.id] }, kyoko),
					msg => msg.type === 'note' && msg.body.userId === kyoko.id,
				);

				assert.strictEqual(fired, false);
			});

			test('visibility: specified な投稿に対するリプライで visibleUserIds が収縮されたとき、その収縮されたユーザーの HTL にはそのリプライが流れない', async () => {
				const chitoseToKyokoAndAyano = await post(chitose, { text: 'direct note from chitose to kyoko and ayano', visibility: 'specified', visibleUserIds: [kyoko.id, ayano.id] });

				const fired = await waitFire(
					ayano, 'homeTimeline',	// ayano:home
					() => api('notes/create', { text: 'direct reply from kyoko to chitose', replyId: chitoseToKyokoAndAyano.id, visibility: 'specified', visibleUserIds: [chitose.id] }, kyoko),
					msg => msg.type === 'note' && msg.body.userId === kyoko.id,
				);

				assert.strictEqual(fired, false);
			});

			test('withRenotes: false のときリノートが流れない', async () => {
				const fired = await waitFire(
					ayano, 'homeTimeline',	// ayano:home
					() => api('notes/create', { renoteId: kyokoNote.id }, kyoko),	// kyoko renote
					msg => msg.type === 'note' && msg.body.userId === kyoko.id,	// wait kyoko
					{ withRenotes: false },
				);

				assert.strictEqual(fired, false);
			});

			test('withRenotes: false のとき引用リノートが流れる', async () => {
				const fired = await waitFire(
					ayano, 'homeTimeline',	// ayano:home
					() => api('notes/create', { text: 'quote', renoteId: kyokoNote.id }, kyoko),	// kyoko quote
					msg => msg.type === 'note' && msg.body.userId === kyoko.id,	// wait kyoko
					{ withRenotes: false },
				);

				assert.strictEqual(fired, true);
			});

			test('withRenotes: false のとき投票のみのリノートが流れる', async () => {
				const fired = await waitFire(
					ayano, 'homeTimeline',	// ayano:home
					() => api('notes/create', { poll: { choices: ['kinoko', 'takenoko'] }, renoteId: kyokoNote.id }, kyoko),	// kyoko renote with poll
					msg => msg.type === 'note' && msg.body.userId === kyoko.id,	// wait kyoko
					{ withRenotes: false },
				);

				assert.strictEqual(fired, true);
			});

			test('withReplies: true のとき自分のfollowers投稿に対するリプライが流れる', async () => {
				const erinNote = await post(erin, { text: 'hi', visibility: 'followers' });
				const fired = await waitFire(
					erin, 'homeTimeline',	// erin:home
					() => api('notes/create', { text: 'hello', replyId: erinNote.id }, ayano),	// ayano reply to erin's followers post
					msg => msg.type === 'note' && msg.body.userId === ayano.id,	// wait ayano
				);

				assert.strictEqual(fired, true);
			});

			test('withReplies: false でも自分の投稿に対するリプライが流れる', async () => {
				const ayanoNote = await post(ayano, { text: 'hi', visibility: 'followers' });
				const fired = await waitFire(
					ayano, 'homeTimeline',	// ayano:home
					() => api('notes/create', { text: 'hello', replyId: ayanoNote.id }, erin),	// erin reply to ayano's followers post
					msg => msg.type === 'note' && msg.body.userId === erin.id,	// wait erin
				);

				assert.strictEqual(fired, true);
			});
		});	// Home

		describe('Local Timeline', () => {
			test('自分の投稿が流れる', async () => {
				const fired = await waitFire(
					ayano, 'localTimeline',	// ayano:Local
					() => api('notes/create', { text: 'foo' }, ayano),	// ayano posts
					msg => msg.type === 'note' && msg.body.text === 'foo',
				);

				assert.strictEqual(fired, true);
			});

			test('フォローしていないローカルユーザーの投稿が流れる', async () => {
				const fired = await waitFire(
					ayano, 'localTimeline',	// ayano:Local
					() => api('notes/create', { text: 'foo' }, chitose),	// chitose posts
					msg => msg.type === 'note' && msg.body.userId === chitose.id,	// wait chitose
				);

				assert.strictEqual(fired, true);
			});

			/* TODO
			test('リモートユーザーの投稿は流れない', async () => {
				const fired = await waitFire(
					ayano, 'localTimeline',	// ayano:Local
					() => api('notes/create', { text: 'foo' }, chinatsu),	// chinatsu posts
					msg => msg.type === 'note' && msg.body.userId === chinatsu.id,	// wait chinatsu
				);

				assert.strictEqual(fired, false);
			});

			test('フォローしてたとしてもリモートユーザーの投稿は流れない', async () => {
				const fired = await waitFire(
					ayano, 'localTimeline',	// ayano:Local
					() => api('notes/create', { text: 'foo' }, akari),	// akari posts
					msg => msg.type === 'note' && msg.body.userId === akari.id,	// wait akari
				);

				assert.strictEqual(fired, false);
			});
			*/

			test('ホーム指定の投稿は流れない', async () => {
				const fired = await waitFire(
					ayano, 'localTimeline',	// ayano:Local
					() => api('notes/create', { text: 'foo', visibility: 'home' }, kyoko),	// kyoko home posts
					msg => msg.type === 'note' && msg.body.userId === kyoko.id,	// wait kyoko
				);

				assert.strictEqual(fired, false);
			});

			test('フォローしているローカルユーザーのダイレクト投稿は流れない', async () => {
				const fired = await waitFire(
					ayano, 'localTimeline',	// ayano:Local
					() => api('notes/create', { text: 'foo', visibility: 'specified', visibleUserIds: [ayano.id] }, kyoko),	// kyoko DM => ayano
					msg => msg.type === 'note' && msg.body.userId === kyoko.id,	// wait kyoko
				);

				assert.strictEqual(fired, false);
			});

			test('フォローしていないローカルユーザーのフォロワー宛て投稿は流れない', async () => {
				const fired = await waitFire(
					ayano, 'localTimeline',	// ayano:Local
					() => api('notes/create', { text: 'foo', visibility: 'followers' }, chitose),
					msg => msg.type === 'note' && msg.body.userId === chitose.id,	// wait chitose
				);

				assert.strictEqual(fired, false);
			});

			test('withReplies: false のとき他人への返信が流れない', async () => {
				const fired = await waitFire(
					ayano, 'localTimeline',	// ayano:Local
					() => api('notes/create', { text: 'foo', replyId: kanakoNote.id }, chitose).then(res => {
						assert.strictEqual(res.status, 200);
						return res;
					}),
					msg => msg.type === 'note' && msg.body.userId === chitose.id && msg.body.replyId === kanakoNote.id,
					{ withReplies: false },
				);

				assert.strictEqual(fired, false);
			});

			test('withReplies: false のときフォローしているユーザーの他人への返信が流れない', async () => {
				// erin は ayano を withReplies: true でフォローしている
				const fired = await waitFire(
					erin, 'localTimeline',	// erin:Local
					() => api('notes/create', { text: 'foo', replyId: kanakoNote.id }, ayano).then(res => {
						assert.strictEqual(res.status, 200);
						return res;
					}),
					msg => msg.type === 'note' && msg.body.userId === ayano.id && msg.body.replyId === kanakoNote.id,
					{ withReplies: false },
				);

				assert.strictEqual(fired, false);
			});

			test('ログインしていないとき他人への返信が流れない', async () => {
				const received: string[] = [];
				const ws = await connectStream(null, 'localTimeline', msg => {
					if (msg.type === 'note') received.push(msg.body.id);
				}, { withReplies: false });

				try {
					const note = await post(chitose, { text: 'foo' });
					const reply = await post(chitose, { text: 'bar', replyId: kanakoNote.id });

					await new Promise(r => setTimeout(r, 1000));

					assert.strictEqual(received.includes(note.id), true);
					assert.strictEqual(received.includes(reply.id), false);
				} finally {
					ws.close();
				}
			});

			test('withReplies: true のとき他人への返信が流れる', async () => {
				const fired = await waitFire(
					ayano, 'localTimeline',	// ayano:Local
					() => api('notes/create', { text: 'foo', replyId: kanakoNote.id }, chitose),
					msg => msg.type === 'note' && msg.body.userId === chitose.id && msg.body.replyId === kanakoNote.id,
					{ withReplies: true },
				);

				assert.strictEqual(fired, true);
			});

			test('withReplies: false でも自分への返信が流れる', async () => {
				const ayanoNote = await post(ayano, { text: 'hi' });
				const fired = await waitFire(
					ayano, 'localTimeline',	// ayano:Local
					() => api('notes/create', { text: 'foo', replyId: ayanoNote.id }, chitose),
					msg => msg.type === 'note' && msg.body.userId === chitose.id && msg.body.replyId === ayanoNote.id,
					{ withReplies: false },
				);

				assert.strictEqual(fired, true);
			});
		});

		describe('Hybrid Timeline', () => {
			test('自分の投稿が流れる', async () => {
				const fired = await waitFire(
					ayano, 'hybridTimeline',	// ayano:Hybrid
					() => api('notes/create', { text: 'foo' }, ayano),	// ayano posts
					msg => msg.type === 'note' && msg.body.text === 'foo',
				);

				assert.strictEqual(fired, true);
			});

			test('自分の visibility: followers な投稿が流れる', async () => {
				const fired = await waitFire(
					ayano, 'hybridTimeline',
					() => api('notes/create', { text: 'foo', visibility: 'followers' }, ayano),	// ayano posts
					msg => msg.type === 'note' && msg.body.text === 'foo',
				);

				assert.strictEqual(fired, true);
			});

			test('フォローしていないローカルユーザーの投稿が流れる', async () => {
				const fired = await waitFire(
					ayano, 'hybridTimeline',	// ayano:Hybrid
					() => api('notes/create', { text: 'foo' }, chitose),	// chitose posts
					msg => msg.type === 'note' && msg.body.userId === chitose.id,	// wait chitose
				);

				assert.strictEqual(fired, true);
			});

			/* TODO
			test('フォローしているリモートユーザーの投稿が流れる', async () => {
				const fired = await waitFire(
					ayano, 'hybridTimeline',	// ayano:Hybrid
					() => api('notes/create', { text: 'foo' }, akari),	// akari posts
					msg => msg.type === 'note' && msg.body.userId === akari.id,	// wait akari
				);

				assert.strictEqual(fired, true);
			});

			test('フォローしていないリモートユーザーの投稿は流れない', async () => {
				const fired = await waitFire(
					ayano, 'hybridTimeline',	// ayano:Hybrid
					() => api('notes/create', { text: 'foo' }, chinatsu),	// chinatsu posts
					msg => msg.type === 'note' && msg.body.userId === chinatsu.id,	// wait chinatsu
				);

				assert.strictEqual(fired, false);
			});
			*/

			test('フォローしているユーザーのダイレクト投稿が流れる', async () => {
				const fired = await waitFire(
					ayano, 'hybridTimeline',	// ayano:Hybrid
					() => api('notes/create', { text: 'foo', visibility: 'specified', visibleUserIds: [ayano.id] }, kyoko),
					msg => msg.type === 'note' && msg.body.userId === kyoko.id,	// wait kyoko
				);

				assert.strictEqual(fired, true);
			});

			test('フォローしているユーザーのホーム投稿が流れる', async () => {
				const fired = await waitFire(
					ayano, 'hybridTimeline',	// ayano:Hybrid
					() => api('notes/create', { text: 'foo', visibility: 'home' }, kyoko),
					msg => msg.type === 'note' && msg.body.userId === kyoko.id,	// wait kyoko
				);

				assert.strictEqual(fired, true);
			});

			test('フォローしているユーザーの visibility: followers な投稿が流れる', async () => {
				const fired = await waitFire(
					ayano, 'hybridTimeline',	// ayano:Hybrid
					() => api('notes/create', { text: 'foo', visibility: 'followers' }, kyoko),
					msg => msg.type === 'note' && msg.body.userId === kyoko.id,	// wait kyoko
				);

				assert.strictEqual(fired, true);
			});

			test('フォローしていないローカルユーザーのホーム投稿は流れない', async () => {
				const fired = await waitFire(
					ayano, 'hybridTimeline',	// ayano:Hybrid
					() => api('notes/create', { text: 'foo', visibility: 'home' }, chitose),
					msg => msg.type === 'note' && msg.body.userId === chitose.id,
				);

				assert.strictEqual(fired, false);
			});

			test('フォローしていないローカルユーザーのフォロワー宛て投稿は流れない', async () => {
				const fired = await waitFire(
					ayano, 'hybridTimeline',	// ayano:Hybrid
					() => api('notes/create', { text: 'foo', visibility: 'followers' }, chitose),
					msg => msg.type === 'note' && msg.body.userId === chitose.id,
				);

				assert.strictEqual(fired, false);
			});

			test('withReplies: true のとき自分のfollowers投稿に対するリプライが流れる', async () => {
				const erinNote = await post(erin, { text: 'hi', visibility: 'followers' });
				const fired = await waitFire(
					erin, 'hybridTimeline',	// erin:Hybrid
					() => api('notes/create', { text: 'hello', replyId: erinNote.id }, ayano),	// ayano reply to erin's followers post
					msg => msg.type === 'note' && msg.body.userId === ayano.id,	// wait ayano
				);

				assert.strictEqual(fired, true);
			});

			test('withReplies: false でも自分の投稿に対するリプライが流れる', async () => {
				const ayanoNote = await post(ayano, { text: 'hi', visibility: 'followers' });
				const fired = await waitFire(
					ayano, 'hybridTimeline',	// ayano:Hybrid
					() => api('notes/create', { text: 'hello', replyId: ayanoNote.id }, erin),	// erin reply to ayano's followers post
					msg => msg.type === 'note' && msg.body.userId === erin.id,	// wait erin
				);

				assert.strictEqual(fired, true);
			});

			test('withReplies: true のフォローしていない人のfollowersノートに対するリプライが流れない', async () => {
				// ayano は kyoko をフォローしているため kyoko の followers 投稿にリプライできるが、
				// erin は kyoko をフォローしていないため、そのリプライは erin の Hybrid Timeline には流れないはず
				const kyokoFollowersNote = await post(kyoko, { text: 'hi', visibility: 'followers' });
				const fired = await waitFire(
					erin, 'hybridTimeline',	// erin:Hybrid
					() => api('notes/create', { text: 'hello', replyId: kyokoFollowersNote.id }, ayano),	// ayano reply to kyoko's followers post
					msg => msg.type === 'note' && msg.body.userId === ayano.id,	// wait ayano
				);

				assert.strictEqual(fired, false);
			});
		});

		describe('Global Timeline', () => {
			test('フォローしていないローカルユーザーの投稿が流れる', async () => {
				const fired = await waitFire(
					ayano, 'globalTimeline',	// ayano:Global
					() => api('notes/create', { text: 'foo' }, chitose),	// chitose posts
					msg => msg.type === 'note' && msg.body.userId === chitose.id,	// wait chitose
				);

				assert.strictEqual(fired, true);
			});

			/* TODO
			test('フォローしていないリモートユーザーの投稿が流れる', async () => {
				const fired = await waitFire(
					ayano, 'globalTimeline',	// ayano:Global
					() => api('notes/create', { text: 'foo' }, chinatsu),	// chinatsu posts
					msg => msg.type === 'note' && msg.body.userId === chinatsu.id,	// wait chinatsu
				);

				assert.strictEqual(fired, true);
			});
			*/

			test('ホーム投稿は流れない', async () => {
				const fired = await waitFire(
					ayano, 'globalTimeline',	// ayano:Global
					() => api('notes/create', { text: 'foo', visibility: 'home' }, kyoko),	// kyoko posts
					msg => msg.type === 'note' && msg.body.userId === kyoko.id,	// wait kyoko
				);

				assert.strictEqual(fired, false);
			});

			test('withReplies = falseでフォローしてる人によるリプライが流れてくる', async () => {
				const fired = await waitFire(
					ayano, 'globalTimeline',	// ayano:Global
					() => api('notes/create', { text: 'foo', replyId: kanakoNote.id }, kyoko),	// kyoko posts
					msg => msg.type === 'note' && msg.body.userId === kyoko.id,	// wait kyoko
				);

				assert.strictEqual(fired, true);
			});
		});

		describe('UserList Timeline', () => {
			test('リストに入れているユーザーの投稿が流れる', async () => {
				const fired = await waitFire(
					chitose, 'userList',
					() => api('notes/create', { text: 'foo' }, ayano),
					msg => msg.type === 'note' && msg.body.userId === ayano.id,
					{ listId: list.id },
				);

				assert.strictEqual(fired, true);
			});

			test('リストに入れていないユーザーの投稿は流れない', async () => {
				const fired = await waitFire(
					chitose, 'userList',
					() => api('notes/create', { text: 'foo' }, chinatsu),
					msg => msg.type === 'note' && msg.body.userId === chinatsu.id,
					{ listId: list.id },
				);

				assert.strictEqual(fired, false);
			});

			// #4471
			test('リストに入れているユーザーのダイレクト投稿が流れる', async () => {
				const fired = await waitFire(
					chitose, 'userList',
					() => api('notes/create', { text: 'foo', visibility: 'specified', visibleUserIds: [chitose.id] }, ayano),
					msg => msg.type === 'note' && msg.body.userId === ayano.id,
					{ listId: list.id },
				);

				assert.strictEqual(fired, true);
			});

			// #4335
			test('リストに入れているがフォローはしてないユーザーのフォロワー宛て投稿は流れない', async () => {
				const fired = await waitFire(
					chitose, 'userList',
					() => api('notes/create', { text: 'foo', visibility: 'followers' }, kyoko),
					msg => msg.type === 'note' && msg.body.userId === kyoko.id,
					{ listId: list.id },
				);

				assert.strictEqual(fired, false);
			});

			// #10443
			test('チャンネル投稿は流れない', async () => {
				const channel = await api('channels/create', { name: 'test' }, kyoko);
				assert.strictEqual(channel.status, 200);
				assert.ok(channel.body.id);
				const fired = await waitFire(
					chitose, 'userList',
					async () => {
						const res = await api('notes/create', { text: 'foo', channelId: channel.body.id }, kyoko);
						assert.strictEqual(res.status, 200);
						assert.strictEqual(res.body.createdNote.channelId, channel.body.id);
					},
					msg => msg.type === 'note' && msg.body.userId === kyoko.id,
					{ listId: list.id },
				);

				assert.strictEqual(fired, false);
			});

			// #10443
			test('ミュートしているユーザへのリプライがリストTLに流れない', async () => {
				// chitose が kanako をミュートしている状態で、リスインしている kyoko が kanako にリプライした時の動きを見たい
				const fired = await waitFire(
					chitose, 'userList',
					() => api('notes/create', { text: 'foo', replyId: kanakoNote.id }, kyoko),
					msg => msg.type === 'note' && msg.body.userId === kyoko.id,
					{ listId: list.id },
				);

				assert.strictEqual(fired, false);
			});

			// #10443
			test('ミュートしているユーザの投稿をリノートしたときリストTLに流れない', async () => {
				// chitose が kanako をミュートしている状態で、リスインしている kyoko が kanako のノートをリノートした時の動きを見たい
				const fired = await waitFire(
					chitose, 'userList',
					() => api('notes/create', { renoteId: kanakoNote.id }, kyoko),
					msg => msg.type === 'note' && msg.body.userId === kyoko.id,
					{ listId: list.id },
				);

				assert.strictEqual(fired, false);
			});

			// #10443
			test('ミュートしているサーバのノートがリストTLに流れない', async () => {
				await api('i/update', {
					mutedInstances: ['example.com'],
				}, chitose);

				// chitose が example.com をミュートしている状態で、リスインしている takumi が ノートした時の動きを見たい
				const fired = await waitFire(
					chitose, 'userList',
					() => api('notes/create', { text: 'foo' }, takumi),
					msg => msg.type === 'note' && msg.body.userId === takumi.id,
					{ listId: list.id },
				);

				assert.strictEqual(fired, false);
			});

			// #10443
			test('ミュートしているサーバのノートに対するリプライがリストTLに流れない', async () => {
				await api('i/update', {
					mutedInstances: ['example.com'],
				}, chitose);

				// chitose が example.com をミュートしている状態で、リスインしている kyoko が takumi のノートにリプライした時の動きを見たい
				const fired = await waitFire(
					chitose, 'userList',
					() => api('notes/create', { text: 'foo', replyId: takumiNote.id }, kyoko),
					msg => msg.type === 'note' && msg.body.userId === kyoko.id,
					{ listId: list.id },
				);

				assert.strictEqual(fired, false);
			});

			// #10443
			test('ミュートしているサーバのノートに対するリノートがリストTLに流れない', async () => {
				await api('i/update', {
					mutedInstances: ['example.com'],
				}, chitose);

				// chitose が example.com をミュートしている状態で、リスインしている kyoko が takumi のノートをリノートした時の動きを見たい
				const fired = await waitFire(
					chitose, 'userList',
					() => api('notes/create', { renoteId: takumiNote.id }, kyoko),
					msg => msg.type === 'note' && msg.body.userId === kyoko.id,
					{ listId: list.id },
				);

				assert.strictEqual(fired, false);
			});
		});

		describe('Antenna', () => {
			/**
			 * Oracle: an accepted vote belongs to its voter. HTTP and antenna deliveries
			 * of the same quoted poll must mark B for the voter and neither choice for
			 * a different user who receives the same quote.
			 */
			test('引用されたアンケートの投票済み状態を閲覧者ごとに返す', async () => {
				const poll = await post(kyoko, { poll: { choices: ['A', 'B'] } });
				const vote = await api('notes/polls/vote', { noteId: poll.id, choice: 1 }, ayano);
				assert.strictEqual(vote.status, 204);

				const sockets: WebSocket[] = [];
				const deliveries: Promise<misskey.entities.Note>[] = [];
				const timeouts: ReturnType<typeof setTimeout>[] = [];
				try {
					for (const viewer of [ayano, erin]) {
						const antenna = await api('antennas/create', {
							name: 'poll viewer state',
							src: 'all',
							keywords: [['pollcheck']],
							excludeKeywords: [],
							users: [],
							caseSensitive: false,
							withReplies: false,
							withFile: false,
						}, viewer);
						assert.strictEqual(antenna.status, 200);
						const delivered = Promise.withResolvers<misskey.entities.Note>();
						const socket = await connectStream(viewer, 'antenna', message => {
							if (message.type === 'note' && message.body.renoteId === poll.id) {
								delivered.resolve(message.body);
							}
						}, { antennaId: antenna.body.id });
						sockets.push(socket);
						deliveries.push(delivered.promise);
					}

					const quote = await post(chitose, { text: 'pollcheck', renoteId: poll.id });
					const httpVoter = await api('notes/show', { noteId: quote.id }, ayano);
					const httpOther = await api('notes/show', { noteId: quote.id }, erin);
					assert.strictEqual(httpVoter.status, 200);
					assert.strictEqual(httpOther.status, 200);
					assert.deepStrictEqual(httpVoter.body.renote?.poll?.choices.map(choice => choice.isVoted), [false, true]);
					assert.deepStrictEqual(httpOther.body.renote?.poll?.choices.map(choice => choice.isVoted), [false, false]);

					const [streamVoter, streamOther] = await Promise.all(deliveries.map(delivery => Promise.race([
						delivery,
						new Promise<never>((resolve, reject) => {
							timeouts.push(setTimeout(() => reject(new Error('Antenna quote was not delivered')), 5000));
						}),
					])));
					assert.strictEqual(streamVoter.id, quote.id);
					assert.strictEqual(streamOther.id, quote.id);
					assert.deepStrictEqual(streamOther.renote?.poll?.choices.map(choice => choice.isVoted), [false, false]);
					assert.deepStrictEqual(streamVoter.renote?.poll?.choices.map(choice => choice.isVoted), [false, true]);
				} finally {
					for (const timeout of timeouts) clearTimeout(timeout);
					for (const socket of sockets) socket.close();
				}
			});
		});

		test('Authentication', async () => {
			const application = await createAppToken(ayano, []);
			const application2 = await createAppToken(ayano, ['read:account']);
			const socket = new WebSocket(`ws://127.0.0.1:${port}/streaming?i=${application}`);
			const established = await new Promise<boolean>((resolve, reject) => {
				socket.on('error', () => resolve(false));
				socket.on('unexpected-response', () => resolve(false));
				setTimeout(() => resolve(true), 3000);
			});

			socket.close();
			assert.strictEqual(established, false);

			const fired = await waitFire(
				{ token: application2 }, 'hybridTimeline',
				() => api('notes/create', { text: 'Hello, world!' }, ayano),
				msg => msg.type === 'note' && msg.body.userId === ayano.id,
			);

			assert.strictEqual(fired, true);
		});

		describe('凍結・削除・トークン失効による切断', () => {
			/** 接続が閉じられたらそのクローズコードを、指定時間内に閉じられなければ null を返す */
			const waitForClose = (ws: WebSocket, timeout = 3000) => new Promise<number | null>(resolve => {
				const timer = setTimeout(() => resolve(null), timeout);
				ws.once('close', (code: number) => {
					clearTimeout(timer);
					resolve(code);
				});
			});

			test('凍結されると既存の接続が切断される', async () => {
				const user = await signup();
				const ws = await connectStream(user, 'homeTimeline', () => {});

				const closed = waitForClose(ws);
				// ayano は最初に登録されたユーザーなので root (管理者)
				await api('admin/suspend-user', { userId: user.id }, ayano);

				assert.strictEqual(await closed, 1008);
			});

			test('アカウントを削除すると既存の接続が切断される', async () => {
				const user = await signup();
				const ws = await connectStream(user, 'homeTimeline', () => {});

				const closed = waitForClose(ws);
				await api('i/delete-account', { password: 'test' }, user);

				assert.strictEqual(await closed, 1008);
			});

			test('トークンを再発行すると旧トークンによる接続のみ切断される', async () => {
				const user = await signup();
				const application = await createAppToken(user, ['read:account']);
				const nativeWs = await connectStream(user, 'homeTimeline', () => {});
				const appWs = await connectStream({ token: application }, 'homeTimeline', () => {});

				const nativeClosed = waitForClose(nativeWs);
				const appClosed = waitForClose(appWs, 1000);
				await api('i/regenerate-token', { password: 'test' }, user);

				assert.strictEqual(await nativeClosed, 1008);
				assert.strictEqual(await appClosed, null);
				appWs.close();
			});

			test('アクセストークンを失効させるとそのトークンによる接続のみ切断される', async () => {
				const user = await signup();
				const application = await createAppToken(user, ['read:account']);
				const application2 = await createAppToken(user, ['read:account']);
				const nativeWs = await connectStream(user, 'homeTimeline', () => {});
				const appWs = await connectStream({ token: application }, 'homeTimeline', () => {});
				const appWs2 = await connectStream({ token: application2 }, 'homeTimeline', () => {});

				const appClosed = waitForClose(appWs);
				const nativeClosed = waitForClose(nativeWs, 1000);
				const appClosed2 = waitForClose(appWs2, 1000);
				await api('i/revoke-token', { token: application }, user);

				assert.strictEqual(await appClosed, 1008);
				assert.strictEqual(await nativeClosed, null);
				assert.strictEqual(await appClosed2, null);
				nativeWs.close();
				appWs2.close();
			});
		});

		describe('Hashtag Timeline', () => {
			test('指定したハッシュタグの投稿が流れる', async () => {
				const fired = await waitFire(
					chitose, 'hashtag',
					() => api('notes/create', { text: '#foo' }, chitose),
					msg => msg.type === 'note' && msg.body.text === '#foo',
					{ q: [['foo']] },
				);

				assert.strictEqual(fired, true);
			});

			test('指定したハッシュタグの投稿が流れる (AND)', async () => {
				const received: string[] = [];
				const ws = await connectStream(chitose, 'hashtag', (msg) => {
					if (msg.type === 'note') received.push(msg.body.text);
				}, { q: [['foo', 'bar']] });

				await Promise.all([
					await api('notes/create', { text: '#foo' }, chitose),
					await api('notes/create', { text: '#bar' }, chitose),
					await api('notes/create', { text: '#foo #bar' }, chitose),
				]);

				await new Promise(r => setTimeout(r, 1000));
				ws.close();

				assert.strictEqual(received.includes('#foo'), false);
				assert.strictEqual(received.includes('#bar'), false);
				assert.strictEqual(received.includes('#foo #bar'), true);
			});

			test('指定したハッシュタグの投稿が流れる (OR)', async () => {
				const received: string[] = [];
				const ws = await connectStream(chitose, 'hashtag', (msg) => {
					if (msg.type === 'note') received.push(msg.body.text);
				}, { q: [['foo'], ['bar']] });

				await Promise.all([
					await api('notes/create', { text: '#foo' }, chitose),
					await api('notes/create', { text: '#bar' }, chitose),
					await api('notes/create', { text: '#foo #bar' }, chitose),
					await api('notes/create', { text: '#piyo' }, chitose),
				]);

				await new Promise(r => setTimeout(r, 1000));
				ws.close();

				assert.strictEqual(received.includes('#foo'), true);
				assert.strictEqual(received.includes('#bar'), true);
				assert.strictEqual(received.includes('#foo #bar'), true);
				assert.strictEqual(received.includes('#piyo'), false);
			});

			test('指定したハッシュタグの投稿が流れる (AND + OR)', async () => {
				const received: string[] = [];
				const ws = await connectStream(chitose, 'hashtag', (msg) => {
					if (msg.type === 'note') received.push(msg.body.text);
				}, { q: [['foo', 'bar'], ['piyo']] });

				await Promise.all([
					api('notes/create', { text: '#foo' }, chitose),
					api('notes/create', { text: '#bar' }, chitose),
					api('notes/create', { text: '#foo #bar' }, chitose),
					api('notes/create', { text: '#piyo' }, chitose),
					api('notes/create', { text: '#waaa' }, chitose),
				]);

				await new Promise(r => setTimeout(r, 1000));
				ws.close();

				assert.strictEqual(received.includes('#foo'), false);
				assert.strictEqual(received.includes('#bar'), false);
				assert.strictEqual(received.includes('#foo #bar'), true);
				assert.strictEqual(received.includes('#piyo'), true);
				assert.strictEqual(received.includes('#waaa'), false);
			});
		});
	});
});
