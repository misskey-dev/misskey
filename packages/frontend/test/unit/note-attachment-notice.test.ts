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

	test('shows the notice between the surrounding media', () => {
		const file = (id: string, unavailableReason?: 'tooLarge') => ({
			id, name: id, type: 'image/png', properties: {}, unavailableReason,
		}) as entities.DriveFile;
		const { container } = render(MkMediaList, {
			props: {
				mediaList: [file('first'), file('oversized', 'tooLarge'), file('last')],
				originalNoteUrl: 'https://remote.example/post',
			},
			global: {
				stubs: {
					XImage: { props: ['image'], template: '<span>{{ image.name }}</span>' },
				},
			},
		});
		const text = container.textContent ?? '';
		const notice = screen.getByText(i18n.ts.oversizedNoteAttachment);
		expect(text).toContain('first');
		expect(text).toContain('last');
		expect(text.indexOf('first')).toBeLessThan(text.indexOf(notice.textContent ?? ''));
		expect(text.indexOf(notice.textContent ?? '')).toBeLessThan(text.indexOf('last'));
		expect(text).not.toContain('oversized');
	});

	test('keeps a quote whose sole attachment exceeded the limit', () => {
		const quote = { renoteId: 'quoted', text: null, fileIds: ['oversized'] } as unknown as entities.Note;
		expect(note.isPureRenote(quote)).toBe(false);
	});
});
