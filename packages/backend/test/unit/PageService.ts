/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import { describe, expect, test } from 'vitest';
import { checkPageContent } from '@/core/PageService.js';
import { MAX_PAGE_BLOCK_DEPTH, MAX_PAGE_BLOCKS } from '@/const.js';

function nest(depth: number): Record<string, unknown>[] {
	let blocks: Record<string, unknown>[] = [{ type: 'text', text: 'a' }];
	for (let i = 1; i < depth; i++) {
		blocks = [{ type: 'section', title: 'a', children: blocks }];
	}
	return blocks;
}

describe('checkPageContent', () => {
	test('empty content', () => {
		expect(checkPageContent([])).toBe('ok');
	});

	test('blocks up to the limit', () => {
		expect(checkPageContent(Array.from({ length: MAX_PAGE_BLOCKS }, () => ({ type: 'image' })))).toBe('ok');
	});

	test('too many top-level blocks', () => {
		expect(checkPageContent(Array.from({ length: MAX_PAGE_BLOCKS + 1 }, () => ({ type: 'image' })))).toBe('tooManyBlocks');
	});

	test('nested blocks are counted', () => {
		const children = Array.from({ length: MAX_PAGE_BLOCKS }, () => ({ type: 'image' }));
		expect(checkPageContent([{ type: 'section', title: 'a', children }])).toBe('tooManyBlocks');
	});

	test('nesting up to the limit', () => {
		expect(checkPageContent(nest(MAX_PAGE_BLOCK_DEPTH))).toBe('ok');
	});

	test('nesting too deep', () => {
		expect(checkPageContent(nest(MAX_PAGE_BLOCK_DEPTH + 1))).toBe('tooManyBlocks');
	});

	test('section at the deepest level', () => {
		const blocks = nest(MAX_PAGE_BLOCK_DEPTH);
		let deepest = blocks;
		for (let i = 1; i < MAX_PAGE_BLOCK_DEPTH; i++) {
			deepest = deepest[0].children as Record<string, unknown>[];
		}
		deepest[0] = { type: 'section', title: 'a', children: [] };
		expect(checkPageContent(blocks)).toBe('tooManyBlocks');
	});

	test('null or missing children', () => {
		expect(checkPageContent([{ type: 'section', children: null }, { type: 'text' }])).toBe('ok');
	});

	test('non-array children', () => {
		expect(checkPageContent([{ type: 'section', children: 'x' }])).toBe('invalid');
		expect(checkPageContent([{ type: 'section', children: {} }])).toBe('invalid');
	});

	test('non-object blocks', () => {
		expect(checkPageContent([{ type: 'section', children: [null] }])).toBe('invalid');
		expect(checkPageContent([{ type: 'section', children: [1] }])).toBe('invalid');
		expect(checkPageContent([{ type: 'section', children: [[]] }])).toBe('invalid');
	});
});
