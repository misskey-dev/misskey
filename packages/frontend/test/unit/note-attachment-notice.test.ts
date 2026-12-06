/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import { cleanup, render, screen } from '@testing-library/vue';
import { afterEach, describe, expect, test } from 'vitest';
import { note } from 'misskey-js';
import NoteAttachmentNotice from '@@/components/NoteAttachmentNotice.vue';
import type { entities } from 'misskey-js';

describe('Oversized attachment notice', () => {
	const props = {
		message: 'An attachment exceeds this server’s size limit.',
		linkLabel: 'Show on remote',
	};

	afterEach(cleanup);

	test.each([
		{ url: 'https://remote.example/post', uri: 'https://remote.example/ap/post', expected: 'https://remote.example/post' },
		{ uri: 'https://remote.example/ap/post', expected: 'https://remote.example/ap/post' },
		{ url: '', uri: 'https://remote.example/ap/empty-url', expected: 'https://remote.example/ap/empty-url' },
	])('links to the original post at $expected', ({ expected, ...links }) => {
		render(NoteAttachmentNotice, { props: { ...props, note: { ...links, hasOversizedAttachments: true } } });
		expect(screen.getByText(props.message)).toBeDefined();
		const link = screen.getByRole('link', { name: props.linkLabel });
		expect(link.getAttribute('href')).toBe(expected);
		expect(link.getAttribute('target')).toBe('_blank');
		expect(link.getAttribute('rel')).toContain('noopener');
	});

	test.each([{}, { hasOversizedAttachments: true, isHidden: true }])('hides the notice for %j', state => {
		render(NoteAttachmentNotice, { props: { ...props, note: { uri: 'https://remote.example/post', ...state } } });
		expect(screen.queryByText(props.message)).toBeNull();
	});

	test('keeps a quote whose sole attachment exceeded the limit', () => {
		const quote = { renoteId: 'quoted', text: null, fileIds: [] } as unknown as entities.Note;
		expect(note.isPureRenote(quote)).toBe(true);
		expect(note.isPureRenote({ ...quote, hasOversizedAttachments: true })).toBe(false);
	});
});
