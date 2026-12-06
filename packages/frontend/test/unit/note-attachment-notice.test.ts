/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import { cleanup, render, screen } from '@testing-library/vue';
import { afterEach, describe, expect, test } from 'vitest';
import { note } from 'misskey-js';
import type { entities } from 'misskey-js';
import NoteAttachmentNotice from '@@/components/NoteAttachmentNotice.vue';
import MkMediaList from '@/components/MkMediaList.vue';
import MkSubNoteContent from '@/components/MkSubNoteContent.vue';
import { i18n } from '@/i18n.js';

describe('Oversized attachment notice', () => {
	const props = {
		message: 'An attachment exceeds this server’s size limit.',
		linkLabel: 'Show on remote',
	};

	afterEach(cleanup);

	test('links to the original post', () => {
		const originalNoteUrl = 'https://remote.example/post';
		render(NoteAttachmentNotice, { props: { ...props, originalNoteUrl } });
		expect(screen.getByText(props.message)).toBeDefined();
		const link = screen.getByRole('link', { name: props.linkLabel });
		expect(link.getAttribute('href')).toBe(originalNoteUrl);
		expect(link.getAttribute('target')).toBe('_blank');
		expect(link.getAttribute('rel')).toContain('noopener');
	});

	test('displays a notice without a link when the post URL is unavailable', () => {
		render(NoteAttachmentNotice, { props });
		expect(screen.getByText(props.message)).toBeDefined();
		expect(screen.queryByRole('link')).toBeNull();
	});

	const file = (id: string, unavailableReason?: 'tooLarge') => ({
		id, name: id, type: 'image/png', properties: {}, unavailableReason,
	}) as entities.DriveFile;
	const stubs = {
		XImage: { props: ['image'], template: '<span>{{ image.name }}</span>' },
	};

	test('shows one notice below the available media in their original order', () => {
		render(MkMediaList, {
			props: {
				mediaList: [
					file('first'),
					file('oversized-1', 'tooLarge'),
					file('last'),
					file('oversized-2', 'tooLarge'),
				],
				originalNoteUrl: 'https://remote.example/post',
			},
			global: { stubs },
		});
		const first = screen.getByText('first');
		const last = screen.getByText('last');
		const notice = screen.getByText(i18n.ts.oversizedNoteAttachment);
		expect(first.compareDocumentPosition(last) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
		expect(last.compareDocumentPosition(notice) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
		expect(screen.queryByText(/^oversized-/)).toBeNull();
		expect(screen.getByRole('link').getAttribute('href')).toBe('https://remote.example/post');
	});

	test('shows only the notice when every attachment was too large', () => {
		const { container } = render(MkMediaList, {
			props: { mediaList: [file('oversized', 'tooLarge')] },
			global: { stubs },
		});
		const notice = screen.getByText(i18n.ts.oversizedNoteAttachment);
		expect(container.firstElementChild?.children).toHaveLength(1);
		expect(container.firstElementChild?.firstElementChild?.contains(notice)).toBe(true);
	});

	test('shows the notice even if the oversized attachment is beyond the display limit', () => {
		render(MkMediaList, {
			props: {
				mediaList: [file('visible'), file('hidden'), file('oversized', 'tooLarge')],
				limit: 1,
			},
			global: { stubs },
		});
		expect(screen.getByText('visible')).toBeDefined();
		expect(screen.queryByText('hidden')).toBeNull();
		expect(screen.getByText(i18n.ts.oversizedNoteAttachment)).toBeDefined();
	});

	test('shows the notice in a compact quote without asking to expand missing attachments', () => {
		const { container } = render(MkSubNoteContent, {
			props: {
				note: {
					files: Array.from({ length: 5 }, (_, index) => file(`oversized-${index}`, 'tooLarge')),
					uri: 'https://remote.example/post',
				} as entities.Note,
			},
		});
		expect(container.querySelector('details')).toBeNull();
		expect(screen.queryByRole('button')).toBeNull();
		expect(screen.getByText(i18n.ts.oversizedNoteAttachment)).toBeDefined();
		expect(screen.getByRole('link').getAttribute('href')).toBe('https://remote.example/post');
	});

	test('keeps a quote whose sole attachment exceeded the limit', () => {
		const quote = { renoteId: 'quoted', text: null, fileIds: ['oversized'] } as unknown as entities.Note;
		expect(note.isPureRenote(quote)).toBe(false);
	});
});
