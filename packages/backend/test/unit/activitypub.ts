/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */

process.env.NODE_ENV = 'test';

import * as assert from 'assert';
import * as fs from 'node:fs';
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
import { DriveFilesRepository, MiMeta, MiNote, UserProfilesRepository } from '@/models/_.js';
import type { Config } from '@/config.js';
import { DriveFileEntityService } from '@/core/entities/DriveFileEntityService.js';
import { NoteEntityService } from '@/core/entities/NoteEntityService.js';
import { isQuote, isRenote } from '@/misc/is-renote.js';
import { DI } from '@/di-symbols.js';
import { secureRndstr } from '@/misc/secure-rndstr.js';
import { DownloadService, DownloadSizeExceededError } from '@/core/DownloadService.js';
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
	let files: DriveFilesRepository;
	let downloader: DownloadService;
	let fileEntity: DriveFileEntityService;
	let noteEntity: NoteEntityService;
	let config: Config;
	let imageService: ApImageService;
	let noteService: ApNoteService;
	let personService: ApPersonService;
	let rendererService: ApRendererService;
	let jsonLdService: JsonLdService;
	let resolver: MockResolver;

	const metaInitial = {
		cacheRemoteFiles: true,
		cacheRemoteSensitiveFiles: true,
		proxyRemoteFiles: true,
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
					if (url.endsWith('/large')) throw new DownloadSizeExceededError('large.mp4', 'Video/MP4; codecs=avc1');
					if (url.endsWith('/no-type')) throw new DownloadSizeExceededError('large');
					if (url.endsWith('/interrupted')) throw new Error('Premature close');
					if (url.endsWith('/last.jpg')) fs.copyFileSync(_dirname + '/../resources/192.jpg', path);
					if (url.endsWith('.png')) {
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
		files = app.get(DI.driveFilesRepository);
		downloader = app.get(DownloadService);
		fileEntity = app.get(DriveFileEntityService);
		noteEntity = app.get(NoteEntityService);
		config = app.get(DI.config);

		noteService = app.get<ApNoteService>(ApNoteService);
		personService = app.get<ApPersonService>(ApPersonService);
		rendererService = app.get<ApRendererService>(ApRendererService);
		imageService = app.get<ApImageService>(ApImageService);
		jsonLdService = app.get<JsonLdService>(JsonLdService);
		resolver = new MockResolver(await app.resolve<LoggerService>(LoggerService));

		// Prevent ApPersonService from fetching instance, as it causes Jest import-after-test error
		const federatedInstanceService = app.get<FederatedInstanceService>(FederatedInstanceService);
		vi.spyOn(federatedInstanceService, 'fetch').mockImplementation(() => new Promise(() => { }));

		return () => app.close();
	});

	beforeEach(() => {
		updateMeta(metaInitial);
		resolver.clear();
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

		test('Ignore featured notes from IActor pointing to another remote server', async () => {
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

			// actor2Note is from a different server and must not be fetched
			assert.deepStrictEqual(
				resolver.remoteGetTrials(),
				[actor1.id, actor1.featured],
			);

			const note = await noteService.fetchNote(actor2Note.id);
			assert.strictEqual(note, null);
		});

		test('Ignore featured collection on another remote server', async () => {
			const actor = createRandomActor();
			actor.featured = 'https://host2.test/collections/featured';

			const featured = createRandomFeaturedCollection(actor, 5);

			resolver.register(actor.id, actor);
			resolver.register(actor.featured, featured);

			await personService.createPerson(actor.id, resolver);

			assert.deepStrictEqual(resolver.remoteGetTrials(), [actor.id]);
		});

		test('Limit the number of featured items to resolve', async () => {
			const actor = createRandomActor();
			actor.featured = `${actor.id}/collections/featured`;

			const notes = createRandomNotes(actor, 300);
			const featured: ICollection = {
				'@context': 'https://www.w3.org/ns/activitystreams',
				type: 'Collection',
				id: actor.featured,
				totalItems: notes.length,
				items: notes.map(note => note.id),
			};

			resolver.register(actor.id, actor);
			resolver.register(actor.featured, featured);
			for (const note of notes) {
				resolver.register(note.id, note);
			}

			await personService.createPerson(actor.id, resolver);

			// Only the first 5 notes are fetched
			assert.deepStrictEqual(
				resolver.remoteGetTrials(),
				[actor.id, actor.featured, ...notes.slice(0, 5).map(note => note.id)],
			);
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

	describe('Quote', () => {
		test('Resolve the quoted note with the same resolver', async () => {
			const actor = createRandomActor();
			const quoted = createRandomNote(actor);
			const note: NonTransientIPost = {
				...createRandomNote(actor),
				_misskey_quote: quoted.id,
			};

			resolver.register(actor.id, actor);
			resolver.register(quoted.id, quoted);
			resolver.register(note.id, note);

			const created = await noteService.createNote(note.id, undefined, resolver, true);
			assert.ok(created);
			assert.ok(created.renoteId);

			// The quoted note is fetched through the given resolver,
			// so that the recursion limit applies to the whole quote chain
			assert.ok(resolver.remoteGetTrials().includes(quoted.id));

			const quotedNote = await noteService.fetchNote(quoted.id);
			assert.strictEqual(created.renoteId, quotedNote?.id);
		});
	});

	describe('Oversized attachments', () => {
		const large: IApDocument = { type: 'Document', url: host + '/large', name: 'ALT' };
		const publicTo = ['https://www.w3.org/ns/activitystreams#Public'];

		test.each([true, false])('keeps order and metadata with cacheRemoteFiles=%s', async cacheRemoteFiles => {
			meta.cacheRemoteFiles = cacheRemoteFiles;
			const actor = createRandomActor();
			resolver.register(actor.id, actor);
			const post = createRandomNote(actor);
			post.to = publicTo;
			post.attachment = [{ type: 'Image', url: host + '/first.png' }, { ...large }, { type: 'Image', url: host + '/last.jpg' }];
			const note = await noteService.createNote(post, undefined, resolver, true);
			assert.ok(note);
			assert.strictEqual(note.text, post.content);
			const saved = await Promise.all(note.fileIds.map(id => files.findOneByOrFail({ id })));
			assert.deepStrictEqual(saved.map(f => f.uri), [host + '/first.png', large.url, host + '/last.jpg']);
			const link = saved[1];
			assert.strictEqual(link.md5, null);
			assert.strictEqual(link.isLink, true);
			assert.strictEqual(link.storedInternal, false);
			assert.strictEqual(link.type, 'video/mp4');
			assert.strictEqual(link.name, 'large.mp4');
			assert.strictEqual(link.comment, 'ALT');
			const packed = await noteEntity.pack(note);
			assert.deepStrictEqual(packed.files?.map(f => f.id), note.fileIds);
			const dummy = await fileEntity.pack(link);
			assert.strictEqual(dummy.url, config.url + '/client-assets/dummy.png');
			assert.strictEqual(dummy.thumbnailUrl, dummy.url);
			assert.strictEqual(dummy.type, 'image/png');
			assert.strictEqual(packed.files?.[1].url, dummy.url);
			assert.strictEqual((await rendererService.renderNote(note)).attachment?.length, 2);
		});

		test('keeps attachment-only quotes and hides files on restricted notes', async () => {
			const actor = createRandomActor();
			resolver.register(actor.id, actor);
			const original = await noteService.createNote({ ...createRandomNote(actor), to: publicTo }, undefined, resolver, true);
			assert.ok(original);
			const post = createRandomNote(actor);
			delete post.content;
			post.quoteUrl = original.uri!;
			post.to = [actor.id + '/followers'];
			post.sensitive = true;
			post.attachment = [{ ...large }];
			const note = await noteService.createNote(post, undefined, resolver, true);
			assert.ok(note && isRenote(note) && isQuote(note));
			assert.strictEqual(note.renoteId, original.id);
			assert.strictEqual(note.fileIds.length, 1);
			assert.ok((await files.findOneByOrFail({ id: note.fileIds[0] })).isSensitive);
			assert.deepStrictEqual((await noteEntity.pack(note)).files, []);
		});

		test('keeps ALT separate across notes with the same attachment URL', async () => {
			const actor = createRandomActor();
			resolver.register(actor.id, actor);
			const create = async (to: string[], name: string | null) => {
				const post = { ...createRandomNote(actor), to, attachment: [{ ...large, name }] };
				const note = await noteService.createNote(post, undefined, resolver, true);
				assert.ok(note);
				return note;
			};
			const restricted = await create([actor.id + '/followers'], 'private ALT');
			const published = await create(publicTo, null);
			assert.strictEqual((await noteEntity.pack(published)).files?.[0].comment, null);
			assert.strictEqual((await fileEntity.pack(restricted.fileIds[0])).comment, 'private ALT');
			assert.deepStrictEqual((await create(publicTo, null)).fileIds, published.fileIds);
		});

		test('reuses oversized links only for the same owner and matching metadata', async () => {
			const user = await createRandomRemoteUser(resolver, personService);
			const resolve = () => imageService.resolveImage(user, large, { allowOversizedLink: true });
			const first = await resolve();
			assert.ok(first && !first.isSensitive);
			assert.strictEqual((await resolve())?.id, first.id);
			assert.strictEqual(await files.countBy({ userId: user.id, uri: host + '/large' }), 1);
			const other = await createRandomRemoteUser(resolver, personService);
			const separate = await imageService.resolveImage(other, large, { allowOversizedLink: true });
			assert.ok(separate && separate.id !== first.id);
			vi.spyOn(downloader, 'downloadUrl').mockRejectedValueOnce(new DownloadSizeExceededError('renamed.mp4', 'video/mp4'));
			assert.strictEqual((await resolve())?.name, 'renamed.mp4');
			meta.mediaSilencedHosts = [user.host];
			const sensitive = await resolve();
			assert.ok(sensitive?.isSensitive && sensitive.id !== first.id);
			meta.mediaSilencedHosts = [];
			assert.strictEqual((await resolve())?.id, first.id);
			assert.strictEqual((await fileEntity.pack(first.id)).isSensitive, false);
			meta.sensitiveMediaDetection = 'remote';
			assert.strictEqual((await resolve())?.id, sensitive.id);
		});

		test('keeps an attachment-only note and allows a later successful download of the same URL', async () => {
			const actor = createRandomActor();
			resolver.register(actor.id, actor);
			const user = await personService.createPerson(actor.id, resolver);
			const post = createRandomNote(actor);
			delete post.content;
			post.to = publicTo;
			post.attachment = [{ ...large }];
			const note = await noteService.createNote(post, undefined, resolver, true);
			assert.ok(note);
			assert.strictEqual(note.text, null);
			assert.strictEqual(note.fileIds.length, 1);
			assert.deepStrictEqual((await noteService.resolveNote(post.id))?.fileIds, note.fileIds);
			vi.spyOn(downloader, 'downloadUrl').mockImplementationOnce(async (_, path) => {
				fs.copyFileSync(_dirname + '/../resources/hw.png', path);
				return { filename: 'normal.png' };
			});
			const downloaded = await imageService.resolveImage(user, large);
			assert.ok(downloaded?.md5);
			assert.notStrictEqual(downloaded.id, note.fileIds[0]);
			const duplicate = await imageService.resolveImage(user, { ...large, url: host + '/normal.png' });
			assert.strictEqual(duplicate?.id, downloaded.id);
		});

		test('uses current delivery settings and rejects conflicting or unsupported types', async ({ onTestFinished }) => {
			const user = await createRandomRemoteUser(resolver, personService);
			const resolve = async (path: string, mediaType?: string) => {
				const file = await imageService.resolveImage(user, { type: 'Document', url: host + path, mediaType }, { allowOversizedLink: true });
				assert.ok(file);
				return file;
			};
			const image = await resolve('/no-type', 'image/jpeg');
			const video = await resolve('/large');
			meta.proxyRemoteFiles = false;
			assert.strictEqual((await fileEntity.pack(image)).url, image.uri);
			const original = { externalMediaProxyEnabled: config.externalMediaProxyEnabled, mediaProxy: config.mediaProxy };
			onTestFinished(() => { Object.assign(config, original); });
			Object.assign(config, { externalMediaProxyEnabled: true, mediaProxy: 'https://proxy.test' });
			meta.proxyRemoteFiles = true;
			const packed = await fileEntity.pack(image);
			assert.strictEqual(packed.type, 'image/jpeg');
			assert.strictEqual(new URL(packed.url).origin, config.mediaProxy);
			assert.strictEqual(new URL(packed.thumbnailUrl!).searchParams.get('url'), image.uri);
			assert.strictEqual(new URL((await fileEntity.pack(video)).url).searchParams.get('url'), video.uri);
			for (const [path, mediaType] of [['/large', 'image/png'], ['/no-type', 'text/html'], ['/no-type', undefined]] as const) {
				const unsupported = await resolve(path, mediaType);
				assert.strictEqual(unsupported.type, 'application/octet-stream');
				assert.strictEqual((await fileEntity.pack(unsupported)).name, 'dummy.png');
			}
		});

		test('propagates other failures and does not opt in profile images', async () => {
			const user = await createRandomRemoteUser(resolver, personService);
			await assert.rejects(imageService.resolveImage(user, large), DownloadSizeExceededError);
			await assert.rejects(imageService.resolveImage(user, { ...large, url: host + '/interrupted' }, { allowOversizedLink: true }), /Premature close/);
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
