/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */

process.env.NODE_ENV = 'test';

import * as assert from 'assert';
import * as fs from 'node:fs';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { dirname } from 'node:path';
import { describe, beforeAll, beforeEach, test, vi } from 'vitest';
import { Test } from '@nestjs/testing';

import { MockResolver } from '../misc/mock-resolver.js';
import type { IActor, IApDocument, ICollection, IObject, IPost } from '@/core/activitypub/type.js';
import type { MiRemoteUser } from '@/models/User.js';
import type { MiDriveFile } from '@/models/DriveFile.js';
import { ApImageService } from '@/core/activitypub/models/ApImageService.js';
import { ApNoteService } from '@/core/activitypub/models/ApNoteService.js';
import { ApPersonService } from '@/core/activitypub/models/ApPersonService.js';
import { ApRendererService } from '@/core/activitypub/ApRendererService.js';
import { JsonLdService } from '@/core/activitypub/JsonLdService.js';
import { CONTEXT } from '@/core/activitypub/misc/contexts.js';
import { GlobalModule } from '@/GlobalModule.js';
import { CoreModule } from '@/core/CoreModule.js';
import { FederatedInstanceService } from '@/core/FederatedInstanceService.js';
import { LoggerService } from '@/core/LoggerService.js';
import { MiMeta, MiNote, UserProfilesRepository } from '@/models/_.js';
import type { DriveFilesRepository } from '@/models/_.js';
import { DI } from '@/di-symbols.js';
import { secureRndstr } from '@/misc/secure-rndstr.js';
import { DriveService } from '@/core/DriveService.js';
import { DownloadService, DownloadSizeExceededError } from '@/core/DownloadService.js';
import { NoteDeleteService } from '@/core/NoteDeleteService.js';
import { NoteEntityService } from '@/core/entities/NoteEntityService.js';
import { genAidx } from '@/misc/id/aidx.js';

const _filename = fileURLToPath(import.meta.url);
const _dirname = dirname(_filename);

const host = 'https://host1.test';

type NonTransientIActor = IActor & { id: string };
type NonTransientIPost = IPost & { id: string };

function createRandomActor({ actorHost = host } = {}): NonTransientIActor {
	const preferredUsername = secureRndstr(8);
	const actorId = `${actorHost}/users/${preferredUsername.toLowerCase()}`;

	return {
		'@context': 'https://www.w3.org/ns/activitystreams',
		id: actorId,
		type: 'Person',
		preferredUsername,
		inbox: `${actorId}/inbox`,
		outbox: `${actorId}/outbox`,
	};
}

function createRandomNote(actor: NonTransientIActor): NonTransientIPost {
	const id = secureRndstr(8);
	const noteId = `${new URL(actor.id).origin}/notes/${id}`;

	return {
		id: noteId,
		type: 'Note',
		attributedTo: actor.id,
		content: 'test test foo',
	};
}

function createRandomNotes(actor: NonTransientIActor, length: number): NonTransientIPost[] {
	return new Array(length).fill(null).map(() => createRandomNote(actor));
}

function createRandomFeaturedCollection(actor: NonTransientIActor, length: number): ICollection {
	const items = createRandomNotes(actor, length);

	return {
		'@context': 'https://www.w3.org/ns/activitystreams',
		type: 'Collection',
		id: actor.outbox as string,
		totalItems: items.length,
		items,
	};
}

async function createRandomRemoteUser(
	resolver: MockResolver,
	personService: ApPersonService,
): Promise<MiRemoteUser> {
	const actor = createRandomActor();
	resolver.register(actor.id, actor);

	return await personService.createPerson(actor.id, resolver);
}

describe('ActivityPub', () => {
	let userProfilesRepository: UserProfilesRepository;
	let imageService: ApImageService;
	let driveFilesRepository: DriveFilesRepository;
	let driveService: DriveService;
	let noteDeleteService: NoteDeleteService;
	let noteEntityService: NoteEntityService;
	let oversizedTempPath: string;
	let noteService: ApNoteService;
	let personService: ApPersonService;
	let rendererService: ApRendererService;
	let jsonLdService: JsonLdService;
	let resolver: MockResolver;

	const metaInitial = {
		cacheRemoteFiles: true,
		cacheRemoteSensitiveFiles: true,
		enableFanoutTimeline: true,
		enableFanoutTimelineDbFallback: true,
		perUserHomeTimelineCacheMax: 100,
		perLocalUserUserTimelineCacheMax: 100,
		perRemoteUserUserTimelineCacheMax: 100,
		blockedHosts: [] as string[],
		sensitiveWords: [] as string[],
		prohibitedWords: [] as string[],
	} as MiMeta;
	const meta = { ...metaInitial };

	function updateMeta(newMeta: Partial<MiMeta>): void {
		for (const key in meta) {
			delete (meta as any)[key];
		}
		Object.assign(meta, newMeta);
	}

	beforeAll(async () => {
		const app = await Test.createTestingModule({
			imports: [GlobalModule, CoreModule],
		})
			.overrideProvider(DownloadService).useValue({
				async downloadUrl(url: string, path: string): Promise<{ filename: string }> {
					if (url.endsWith('/oversized.png')) {
						oversizedTempPath = path;
						throw new DownloadSizeExceededError();
					}
					if (url.endsWith('/interrupted.png')) throw new Error('Download interrupted');
					if (url.endsWith('/last.jpg')) {
						fs.copyFileSync(_dirname + '/../resources/192.jpg', path);
					} else if (url.endsWith('.png')) {
						fs.copyFileSync(
							_dirname + '/../resources/hw.png',
							path,
						);
					}
					return {
						filename: 'dummy.tmp',
					};
				},
			})
			.overrideProvider(DI.meta).useFactory({ factory: () => meta })
			.compile();

		await app.init();
		app.enableShutdownHooks();

		userProfilesRepository = app.get(DI.userProfilesRepository);
		driveFilesRepository = app.get(DI.driveFilesRepository);
		driveService = app.get(DriveService);
		noteDeleteService = app.get(NoteDeleteService);
		noteEntityService = app.get(NoteEntityService);

		noteService = app.get<ApNoteService>(ApNoteService);
		personService = app.get<ApPersonService>(ApPersonService);
		rendererService = app.get<ApRendererService>(ApRendererService);
		imageService = app.get<ApImageService>(ApImageService);
		jsonLdService = app.get<JsonLdService>(JsonLdService);
		resolver = new MockResolver(await app.resolve<LoggerService>(LoggerService));

		// Prevent ApPersonService from fetching instance, as it causes Jest import-after-test error
		const federatedInstanceService = app.get<FederatedInstanceService>(FederatedInstanceService);
		vi.spyOn(federatedInstanceService, 'fetch').mockImplementation(() => new Promise(() => { }));
	});

	beforeEach(() => {
		resolver.clear();
		updateMeta(metaInitial);
	});

	describe('Parse minimum object', () => {
		const actor = createRandomActor();

		const post = {
			'@context': 'https://www.w3.org/ns/activitystreams',
			id: `${host}/users/${secureRndstr(8)}`,
			type: 'Note',
			attributedTo: actor.id,
			to: 'https://www.w3.org/ns/activitystreams#Public',
			content: 'あ',
		};

		test('Minimum Actor', async () => {
			resolver.register(actor.id, actor);

			const user = await personService.createPerson(actor.id, resolver);

			assert.deepStrictEqual(user.uri, actor.id);
			assert.deepStrictEqual(user.username, actor.preferredUsername);
			assert.deepStrictEqual(user.inbox, actor.inbox);
		});

		test('Minimum Note', async () => {
			resolver.register(actor.id, actor);
			resolver.register(post.id, post);

			const note = await noteService.createNote(post.id, undefined, resolver, true);

			assert.deepStrictEqual(note?.uri, post.id);
			assert.deepStrictEqual(note.visibility, 'public');
			assert.deepStrictEqual(note.text, post.content);
		});
	});

	describe('Name field', () => {
		test('Truncate long name', async () => {
			const actor = {
				...createRandomActor(),
				name: secureRndstr(129),
			};

			resolver.register(actor.id, actor);

			const user = await personService.createPerson(actor.id, resolver);

			assert.deepStrictEqual(user.name, actor.name.slice(0, 128));
		});

		test('Normalize empty name', async () => {
			const actor = {
				...createRandomActor(),
				name: '',
			};

			resolver.register(actor.id, actor);

			const user = await personService.createPerson(actor.id, resolver);

			assert.strictEqual(user.name, null);
		});
	});

	describe('alsoKnownAs field', () => {
		test('Handle alsoKnownAs as an array', async () => {
			const actor = {
				...createRandomActor(),
				alsoKnownAs: ['https://example.com/users/alice', 'https://example.com/users/alice2'],
			};

			resolver.register(actor.id, actor);

			const user = await personService.createPerson(actor.id, resolver);

			assert.deepStrictEqual(user.alsoKnownAs, actor.alsoKnownAs);
		});

		test('Handle alsoKnownAs as a string', async () => {
			const actor = {
				...createRandomActor(),
				alsoKnownAs: 'https://example.com/users/alice',
			};

			resolver.register(actor.id, actor);

			const user = await personService.createPerson(actor.id, resolver);

			assert.deepStrictEqual(user.alsoKnownAs, [actor.alsoKnownAs]);
		});

		test('Update person with alsoKnownAs as a string', async () => {
			const actor = createRandomActor();
			resolver.register(actor.id, actor);
			const user = await personService.createPerson(actor.id, resolver);

			const updatedActor = {
				...actor,
				alsoKnownAs: 'https://example.com/users/alice',
			};
			resolver.register(actor.id, updatedActor);

			await personService.updatePerson(actor.id, resolver, updatedActor);

			const updatedUser = await personService.fetchPerson(actor.id);
			assert.deepStrictEqual(updatedUser?.alsoKnownAs, [updatedActor.alsoKnownAs]);
		});
	});

	describe('Collection visibility', () => {
		test('Public following/followers', async () => {
			const actor = createRandomActor();
			actor.following = {
				id: `${actor.id}/following`,
				type: 'OrderedCollection',
				totalItems: 0,
				first: `${actor.id}/following?page=1`,
			};
			actor.followers = `${actor.id}/followers`;

			resolver.register(actor.id, actor);
			resolver.register(actor.followers, {
				id: actor.followers,
				type: 'OrderedCollection',
				totalItems: 0,
				first: `${actor.followers}?page=1`,
			});

			const user = await personService.createPerson(actor.id, resolver);
			const userProfile = await userProfilesRepository.findOneByOrFail({ userId: user.id });

			assert.deepStrictEqual(userProfile.followingVisibility, 'public');
			assert.deepStrictEqual(userProfile.followersVisibility, 'public');
		});

		test('Private following/followers', async () => {
			const actor = createRandomActor();
			actor.following = {
				id: `${actor.id}/following`,
				type: 'OrderedCollection',
				totalItems: 0,
				// first: …
			};
			actor.followers = `${actor.id}/followers`;

			resolver.register(actor.id, actor);
			//resolver.register(actor.followers, { … });

			const user = await personService.createPerson(actor.id, resolver);
			const userProfile = await userProfilesRepository.findOneByOrFail({ userId: user.id });

			assert.deepStrictEqual(userProfile.followingVisibility, 'private');
			assert.deepStrictEqual(userProfile.followersVisibility, 'private');
		});
	});

	describe('Renderer', () => {
		test('Render an announce with visibility: followers', () => {
			rendererService.renderAnnounce('https://example.com/notes/00example', {
				id: genAidx(Date.now()),
				visibility: 'followers',
			} as MiNote);
		});
	});

	describe('Featured', () => {
		test('Fetch featured notes from IActor', async () => {
			const actor = createRandomActor();
			actor.featured = `${actor.id}/collections/featured`;

			const featured = createRandomFeaturedCollection(actor, 5);

			resolver.register(actor.id, actor);
			resolver.register(actor.featured, featured);

			await personService.createPerson(actor.id, resolver);

			// All notes in `featured` are same-origin, no need to fetch notes again
			assert.deepStrictEqual(resolver.remoteGetTrials(), [actor.id, actor.featured]);

			// Created notes without resolving anything
			for (const item of featured.items as IPost[]) {
				const note = await noteService.fetchNote(item);
				assert.ok(note);
				assert.strictEqual(note.text, 'test test foo');
				assert.strictEqual(note.uri, item.id);
			}
		});

		test('Fetch featured notes from IActor pointing to another remote server', async () => {
			const actor1 = createRandomActor();
			actor1.featured = `${actor1.id}/collections/featured`;
			const actor2 = createRandomActor({ actorHost: 'https://host2.test' });

			const actor2Note = createRandomNote(actor2);
			const featured = createRandomFeaturedCollection(actor1, 0);
			(featured.items as IPost[]).push({
				...actor2Note,
				content: 'test test bar', // fraud!
			});

			resolver.register(actor1.id, actor1);
			resolver.register(actor1.featured, featured);
			resolver.register(actor2.id, actor2);
			resolver.register(actor2Note.id, actor2Note);

			await personService.createPerson(actor1.id, resolver);

			// actor2Note is from a different server and needs to be fetched again
			assert.deepStrictEqual(
				resolver.remoteGetTrials(),
				[actor1.id, actor1.featured, actor2Note.id, actor2.id],
			);

			const note = await noteService.fetchNote(actor2Note.id);
			assert.ok(note);

			// Reflects the original content instead of the fraud
			assert.strictEqual(note.text, 'test test foo');
			assert.strictEqual(note.uri, actor2Note.id);
		});

		test('Fetch a note that is a featured note of the attributed actor', async () => {
			const actor = createRandomActor();
			actor.featured = `${actor.id}/collections/featured`;

			const featured = createRandomFeaturedCollection(actor, 5);
			const firstNote = (featured.items as NonTransientIPost[])[0];

			resolver.register(actor.id, actor);
			resolver.register(actor.featured, featured);
			resolver.register(firstNote.id, firstNote);

			const note = await noteService.createNote(firstNote.id as string, undefined, resolver);
			assert.strictEqual(note?.uri, firstNote.id);
		});
	});

	describe('Oversized attachments', () => {
		const fallbackImage = new URL('../../../frontend/assets/dummy.png', import.meta.url);
		const attachment = (file: string): IApDocument => ({
			type: 'Document',
			mediaType: 'image/png',
			url: `${host}/files/${file}`,
		});

		test.each([true, false])('preserves valid attachments in order with cacheRemoteFiles=%s', async cacheRemoteFiles => {
			updateMeta({ ...metaInitial, cacheRemoteFiles });
			const actor = createRandomActor();
			resolver.register(actor.id, actor);
			const post = createRandomNote(actor);
			post.to = ['https://www.w3.org/ns/activitystreams#Public'];
			const first = attachment('first.png');
			const oversized = attachment('oversized.png');
			const last = attachment('last.jpg');
			post.attachment = [first, oversized, last];
			const note = await noteService.createNote(post, undefined, resolver, true);
			assert.ok(note);
			assert.strictEqual(note.text, post.content);
			assert.strictEqual(await driveFilesRepository.countBy({ uri: oversized.url as string, userId: note.userId }), 0);
			const packed = await noteEntityService.pack(note);
			assert.deepStrictEqual(packed.files?.map(file => file.unavailableReason), [undefined, 'tooLarge', undefined]);
			const files = await Promise.all(note.fileIds.map(id => driveFilesRepository.findOneByOrFail({ id })));
			assert.deepStrictEqual(files.map(file => file.uri), [first.url, null, last.url]);
			const placeholder = files[1];
			assert.ok(placeholder.url.endsWith('/client-assets/dummy.png'));
			assert.notStrictEqual(placeholder.url, oversized.url);
			assert.strictEqual(placeholder.type, 'image/png');
			const fallback = fs.readFileSync(fallbackImage);
			assert.strictEqual(placeholder.md5, createHash('md5').update(fallback).digest('hex'));
			assert.deepStrictEqual(placeholder.properties, { width: fallback.readUInt32BE(16), height: fallback.readUInt32BE(20) });
			assert.strictEqual(placeholder.isLink, true);
			assert.strictEqual(placeholder.storedInternal, false);
			assert.strictEqual(placeholder.src, null);
			assert.deepStrictEqual([placeholder.accessKey, placeholder.thumbnailAccessKey, placeholder.webpublicAccessKey], [null, null, null]);
			assert.strictEqual(packed.files?.[1].url, placeholder.url);
			assert.strictEqual(packed.files?.[1].thumbnailUrl, placeholder.url);
		});

		test('persists an attachment-only note and reuses it on lookup', async () => {
			const actor = createRandomActor();
			resolver.register(actor.id, actor);
			const post = createRandomNote(actor);
			delete post.content;
			post.to = ['https://www.w3.org/ns/activitystreams#Public'];
			post.attachment = [attachment('oversized.png')];
			// createTemp enables cleanup in production.
			vi.stubEnv('NODE_ENV', 'production');
			let note: MiNote | null;
			try {
				note = await noteService.createNote(post, undefined, resolver, true);
			} finally {
				vi.unstubAllEnvs();
			}
			assert.ok(note);
			assert.ok(!fs.existsSync(oversizedTempPath));
			assert.strictEqual(note.text, null);
			assert.strictEqual(note.fileIds.length, 1);
			const originalTempPath = oversizedTempPath;
			const fetched = await noteService.resolveNote(post.id);
			assert.strictEqual(fetched?.id, note.id);
			assert.deepStrictEqual(fetched?.fileIds, note.fileIds);
			assert.strictEqual(oversizedTempPath, originalTempPath);
		});

		test('persists a quote with only an oversized attachment', async () => {
			const actor = createRandomActor();
			resolver.register(actor.id, actor);
			const quoted = createRandomNote(actor);
			quoted.to = ['https://www.w3.org/ns/activitystreams#Public'];
			const original = await noteService.createNote(quoted, undefined, resolver, true);
			assert.ok(original);
			const post = { ...createRandomNote(actor), to: quoted.to, quoteUrl: quoted.id };
			delete post.content;
			post.attachment = [attachment('oversized.png')];
			const note = await noteService.createNote(post, undefined, resolver, true);
			assert.ok(note);
			assert.strictEqual(note.renoteId, original.id);
			const packed = await noteEntityService.pack(note);
			assert.strictEqual(packed.files?.[0].unavailableReason, 'tooLarge');
			assert.strictEqual(packed.renote?.id, original.id);
		});

		test('omits the attachment notice from hidden notes', async () => {
			const actor = createRandomActor();
			resolver.register(actor.id, actor);
			const post = createRandomNote(actor);
			post.to = [`${actor.id}/followers`];
			post.attachment = [attachment('oversized.png')];
			const note = await noteService.createNote(post, undefined, resolver, true);
			assert.strictEqual(note?.fileIds.length, 1);
			const packed = await noteEntityService.pack(note);
			assert.strictEqual(packed.isHidden, true);
			assert.deepStrictEqual(packed.files, []);
		});

		test('rolls back new placeholders when the note already exists', async () => {
			const actor = createRandomActor();
			resolver.register(actor.id, actor);
			const post = createRandomNote(actor);
			post.attachment = [attachment('oversized.png')];
			const original = await noteService.createNote(post, undefined, resolver, true);
			assert.ok(original);
			const duplicate = await noteService.createNote(post, undefined, resolver, true);
			assert.strictEqual(duplicate?.id, original.id);
			assert.strictEqual(await driveFilesRepository.countBy({ userId: original.userId, unavailableReason: 'tooLarge' }), 1);
		});

		test('removes expired placeholders without converting them to remote links', async () => {
			const actor = createRandomActor();
			resolver.register(actor.id, actor);
			const post = createRandomNote(actor);
			post.attachment = [attachment('oversized.png')];
			const note = await noteService.createNote(post, undefined, resolver, true);
			assert.ok(note);
			const placeholder = await driveFilesRepository.findOneByOrFail({ id: note.fileIds[0] });
			await driveService.deleteFileSync(placeholder, true);
			assert.strictEqual(await driveFilesRepository.existsBy({ id: placeholder.id }), false);
			assert.ok(fs.existsSync(fallbackImage));
		});

		test('deleting the note removes its placeholder and keeps the available attachment', async () => {
			const actor = createRandomActor();
			resolver.register(actor.id, actor);
			const user = await personService.createPerson(actor.id, resolver);
			const post = createRandomNote(actor);
			post.attachment = [attachment('first.png'), attachment('oversized.png')];
			const note = await noteService.createNote(post, user, resolver, true);
			assert.ok(note);
			await noteDeleteService.delete(user, note, true);
			assert.strictEqual(await driveFilesRepository.existsBy({ id: note.fileIds[0] }), true);
			assert.strictEqual(await driveFilesRepository.existsBy({ id: note.fileIds[1] }), false);
		});

		test('propagates an unrelated download failure', async () => {
			const actor = createRandomActor();
			resolver.register(actor.id, actor);
			const post = createRandomNote(actor);
			post.attachment = [attachment('interrupted.png')];
			await assert.rejects(noteService.createNote(post, undefined, resolver, true), /Download interrupted/);
		});
	});

	describe('Images', () => {
		test('Render image document with dimensions', () => {
			const rendered = rendererService.renderDocument({
				id: genAidx(Date.now()),
				type: 'image/png',
				webpublicType: null,
				url: 'https://example.test/files/image.png',
				webpublicUrl: null,
				comment: null,
				isSensitive: false,
				properties: { width: 3600, height: 1890 },
				uri: null,
				userHost: null,
				isLink: false,
				webpublicAccessKey: null,
			} as MiDriveFile);

			assert.strictEqual(rendered.type, 'Document');
			assert.strictEqual(rendered.mediaType, 'image/png');
			assert.strictEqual(rendered.width, 3600);
			assert.strictEqual(rendered.height, 1890);
		});

		test('Create images', async () => {
			const imageObject: IApDocument = {
				type: 'Document',
				mediaType: 'image/png',
				url: 'http://host1.test/foo.png',
				name: '',
			};
			const driveFile = await imageService.createImage(
				await createRandomRemoteUser(resolver, personService),
				imageObject,
			);
			assert.ok(driveFile && !driveFile.isLink);

			const sensitiveImageObject: IApDocument = {
				type: 'Document',
				mediaType: 'image/png',
				url: 'http://host1.test/bar.png',
				name: '',
				sensitive: true,
			};
			const sensitiveDriveFile = await imageService.createImage(
				await createRandomRemoteUser(resolver, personService),
				sensitiveImageObject,
			);
			assert.ok(sensitiveDriveFile && !sensitiveDriveFile.isLink);
		});

		test('cacheRemoteFiles=false disables caching', async () => {
			updateMeta({ ...metaInitial, cacheRemoteFiles: false });

			const imageObject: IApDocument = {
				type: 'Document',
				mediaType: 'image/png',
				url: 'http://host1.test/foo.png',
				name: '',
			};
			const driveFile = await imageService.createImage(
				await createRandomRemoteUser(resolver, personService),
				imageObject,
			);
			assert.ok(driveFile && driveFile.isLink);

			const sensitiveImageObject: IApDocument = {
				type: 'Document',
				mediaType: 'image/png',
				url: 'http://host1.test/bar.png',
				name: '',
				sensitive: true,
			};
			const sensitiveDriveFile = await imageService.createImage(
				await createRandomRemoteUser(resolver, personService),
				sensitiveImageObject,
			);
			assert.ok(sensitiveDriveFile && sensitiveDriveFile.isLink);
		});

		test('cacheRemoteSensitiveFiles=false only affects sensitive files', async () => {
			updateMeta({ ...metaInitial, cacheRemoteSensitiveFiles: false });

			const imageObject: IApDocument = {
				type: 'Document',
				mediaType: 'image/png',
				url: 'http://host1.test/foo.png',
				name: '',
			};
			const driveFile = await imageService.createImage(
				await createRandomRemoteUser(resolver, personService),
				imageObject,
			);
			assert.ok(driveFile && !driveFile.isLink);

			const sensitiveImageObject: IApDocument = {
				type: 'Document',
				mediaType: 'image/png',
				url: 'http://host1.test/bar.png',
				name: '',
				sensitive: true,
			};
			const sensitiveDriveFile = await imageService.createImage(
				await createRandomRemoteUser(resolver, personService),
				sensitiveImageObject,
			);
			assert.ok(sensitiveDriveFile && sensitiveDriveFile.isLink);
		});

		test('Link is not an attachment files', async () => {
			const linkObject: IObject = {
				type: 'Link',
				href: 'https://example.com/',
			};
			const driveFile = await imageService.createImage(
				await createRandomRemoteUser(resolver, personService),
				linkObject,
			);
			assert.strictEqual(driveFile, null);
		});
	});

	describe('JSON-LD', () => {
		test('Compaction', async () => {
			const jsonLd = jsonLdService.use();

			const object = {
				'@context': [
					'https://www.w3.org/ns/activitystreams',
					{
						_misskey_quote: 'https://misskey-hub.net/ns#_misskey_quote',
						unknown: 'https://example.org/ns#unknown',
						undefined: null,
					},
				],
				id: 'https://example.com/notes/42',
				type: 'Note',
				attributedTo: 'https://example.com/users/1',
				to: ['https://www.w3.org/ns/activitystreams#Public'],
				content: 'test test foo',
				_misskey_quote: 'https://example.com/notes/1',
				unknown: 'test test bar',
				undefined: 'test test baz',
			};
			const compacted = await jsonLd.compact(object);

			assert.deepStrictEqual(compacted, {
				'@context': CONTEXT,
				id: 'https://example.com/notes/42',
				type: 'Note',
				attributedTo: 'https://example.com/users/1',
				to: 'as:Public',
				content: 'test test foo',
				_misskey_quote: 'https://example.com/notes/1',
				'https://example.org/ns#unknown': 'test test bar',
				// undefined: 'test test baz',
			});
		});
	});
});
