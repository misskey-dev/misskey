/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import { describe, expect, test } from 'vitest';
import { findAll, findOne, textContent } from 'domutils';
import {
	findMetaContent,
	hasClass,
	parseUntrustedHtml,
	parseUntrustedHtmlStream,
	UNTRUSTED_HTML_MAX_DEPTH,
	UNTRUSTED_HTML_MAX_LENGTH,
	UntrustedHtmlLimitError,
} from '@/misc/parse-untrusted-html.js';
import type { Document } from 'domhandler';

function findByName(doc: Document, name: string) {
	return findOne(el => el.name === name, doc);
}

describe(parseUntrustedHtml, () => {
	test('parses well-formed HTML', () => {
		const doc = parseUntrustedHtml('<html><head><link rel="redirect_uri" href="https://example.com/cb"></head><body><div class="h-app"><a class="p-name u-url" href="/">App</a></div></body></html>');
		expect(findAll(el => el.name === 'link' && el.attribs.rel === 'redirect_uri', doc).map(el => el.attribs.href)).toEqual(['https://example.com/cb']);
		const hApp = findOne(el => hasClass(el, 'h-app'), doc);
		expect(hApp).not.toBeNull();
		expect(textContent(findOne(el => hasClass(el, 'p-name'), hApp!.children)!)).toBe('App');
	});

	test('keeps unclosed elements instead of removing them', () => {
		const doc = parseUntrustedHtml('<body><div class="h-app"><a class="p-name" href="/">App</a></body>');
		const hApp = findOne(el => hasClass(el, 'h-app'), doc);
		expect(hApp).not.toBeNull();
		expect(textContent(findOne(el => hasClass(el, 'p-name'), hApp!.children)!)).toBe('App');
	});

	test('closes elements like browsers do', () => {
		// 一致する閉じタグは間の要素も閉じる
		expect(textContent(findByName(parseUntrustedHtml('<div><b>x</div>y'), 'b')!)).toBe('x');
		// p は div の開始タグで閉じられる
		const doc = parseUntrustedHtml('<p>a<div>b</div>c</p>');
		expect(textContent(findByName(doc, 'p')!)).toBe('a');
		// rp は rt を閉じる
		const rt = findByName(parseUntrustedHtml('<ruby>a<rt>b<rp>)</rp></ruby>'), 'rt')!;
		expect(textContent(rt)).toBe('b');
	});

	test('lowercases tag and attribute names, and keeps the first of duplicate attributes', () => {
		const a = findByName(parseUntrustedHtml('<A HREF="x" href="y">t</A>'), 'a');
		expect(a?.attribs).toEqual({ href: 'x' });
	});

	test('decodes entities as browsers do', () => {
		const a = findByName(parseUntrustedHtml('<a href="?a=1&not=2&amp;b">&notit; &amp &lt;</a>'), 'a')!;
		// 属性値では = や英数字が続くセミコロン無しの参照は展開しない
		expect(a.attribs.href).toBe('?a=1&not=2&b');
		expect(textContent(a)).toBe('¬it; & <');
	});

	test('rejects too large input', () => {
		expect(() => parseUntrustedHtml('a'.repeat(UNTRUSTED_HTML_MAX_LENGTH + 1))).toThrow(UntrustedHtmlLimitError);
	});

	test('accepts nesting up to the depth limit', () => {
		const html = '<div>'.repeat(UNTRUSTED_HTML_MAX_DEPTH) + 'x' + '</div>'.repeat(UNTRUSTED_HTML_MAX_DEPTH);
		expect(textContent(parseUntrustedHtml(html))).toBe('x');
	});

	test('rejects too deeply nested input', () => {
		const html = '<div>'.repeat(UNTRUSTED_HTML_MAX_DEPTH + 1) + 'x' + '</div>'.repeat(UNTRUSTED_HTML_MAX_DEPTH + 1);
		expect(() => parseUntrustedHtml(html)).toThrow(UntrustedHtmlLimitError);
	});

	test('handles many unclosed nested elements in linear time', () => {
		// htmlparser2 は開いている要素のスタックを Array#unshift で積むため、パース中に深さを制限しないと 1MB で 10 秒以上かかる
		const html = '<div>'.repeat(Math.floor(UNTRUSTED_HTML_MAX_LENGTH / 5));
		const start = performance.now();
		expect(() => parseUntrustedHtml(html)).toThrow(UntrustedHtmlLimitError);
		expect(performance.now() - start).toBeLessThan(5000);
	});

	test.each([
		['<!--', '-->'],
		['<![CDATA[', ']]>'],
	])('handles many unterminated %s in linear time', (opener, terminator) => {
		const html = terminator + opener.repeat(Math.floor((UNTRUSTED_HTML_MAX_LENGTH - terminator.length) / opener.length));
		const start = performance.now();
		parseUntrustedHtml(html);
		expect(performance.now() - start).toBeLessThan(5000);
	});

	test('treats comments and CDATA sections as comments', () => {
		// HTML 中の CDATA セクションはブラウザと同じくコメントとして扱う
		const doc = parseUntrustedHtml('<p>a<!-- comment -->b<!---->c<![CDATA[d]]>e</p>');
		expect(textContent(findByName(doc, 'p')!)).toBe('abce');
	});

	test('treats an unterminated comment as a comment to the end of input', () => {
		const doc = parseUntrustedHtml('<p>a<!-- b --> c <!-- d<a href="/x">e</a> f</p>');
		expect(textContent(findByName(doc, 'p')!)).toBe('a c ');
		expect(findByName(doc, 'a')).toBeNull();
	});

	test('closes a comment with a terminator that overlaps a later opener', () => {
		expect(textContent(parseUntrustedHtml('<!--a<!-->b'))).toBe('b');
	});

	test('handles many mismatched closing tags inside deeply nested elements with long names in linear time', () => {
		const name = 'a'.repeat(1000);
		const open = `<${name}>`.repeat(UNTRUSTED_HTML_MAX_DEPTH - 1);
		const close = `</${'a'.repeat(999)}b>`;
		const html = open + close.repeat(Math.floor((UNTRUSTED_HTML_MAX_LENGTH - open.length) / close.length));
		const start = performance.now();
		parseUntrustedHtml(html);
		expect(performance.now() - start).toBeLessThan(5000);
	});
});

describe(parseUntrustedHtmlStream, () => {
	const encoder = new TextEncoder();

	test('stops reading once stopAfter returns true', async () => {
		const bytes = encoder.encode('<html><head><meta name="theme-color" content="#fff"><title>あ</title></head><body>' + 'x'.repeat(UNTRUSTED_HTML_MAX_LENGTH * 2) + '</body></html>');
		let pulled = 0;
		let closed = false;

		async function* source() {
			try {
				for (let i = 0; i < bytes.length; i += 16) {
					pulled += 16;
					yield bytes.subarray(i, i + 16);
				}
			} finally {
				closed = true;
			}
		}

		const doc = await parseUntrustedHtmlStream(source(), { stopAfter: el => el.name === 'head' });
		expect(findMetaContent(doc, 'name', 'theme-color')).toBe('#fff');
		expect(textContent(findByName(doc, 'title')!)).toBe('あ');
		expect(findByName(doc, 'body')).toBeNull();
		expect(pulled).toBeLessThan(1024);
		expect(closed).toBe(true);
	});

	test('stops when an element is closed implicitly', async () => {
		const doc = await parseUntrustedHtmlStream(['<head><link rel="icon" href="a"><body><link rel="icon" href="b">'], { stopAfter: el => el.name === 'head' });
		expect(findAll(el => el.name === 'link', doc).map(el => el.attribs.href)).toEqual(['a']);
	});

	test('reads everything when stopAfter never returns true', async () => {
		const doc = await parseUntrustedHtmlStream(['<p>a', '</p><p>b</p>'], { stopAfter: el => el.name === 'head' });
		expect(textContent(doc)).toBe('ab');
	});

	test('decodes UTF-8 split across chunks and strips BOM', async () => {
		const bytes = encoder.encode('﻿<p>日本語</p>');
		const chunks = Array.from(bytes, (_, i) => bytes.subarray(i, i + 1));
		expect(textContent(await parseUntrustedHtmlStream(chunks))).toBe('日本語');
	});

	test('rejects too large input unless stopped within the limit', async () => {
		const html = '<head></head>' + 'x'.repeat(100);
		await expect(parseUntrustedHtmlStream([html], { maxLength: 50 })).rejects.toThrow(UntrustedHtmlLimitError);
		const doc = await parseUntrustedHtmlStream([html], { maxLength: '<head></head>'.length, stopAfter: el => el.name === 'head' });
		expect(findByName(doc, 'head')).not.toBeNull();
	});

	test('rejects too deeply nested input', async () => {
		await expect(parseUntrustedHtmlStream([encoder.encode('<div>'.repeat(UNTRUSTED_HTML_MAX_DEPTH + 1))])).rejects.toThrow(UntrustedHtmlLimitError);
	});
});

describe(hasClass, () => {
	test('matches a whitespace-separated class name', () => {
		expect(hasClass(findByName(parseUntrustedHtml('<i class="a\tb  h-app\n">'), 'i')!, 'h-app')).toBe(true);
		expect(hasClass(findByName(parseUntrustedHtml('<i class="h-apps">'), 'i')!, 'h-app')).toBe(false);
		expect(hasClass(findByName(parseUntrustedHtml('<i>'), 'i')!, 'h-app')).toBe(false);
	});
});

describe(findMetaContent, () => {
	test('returns the content of the first matching meta element', () => {
		const doc = parseUntrustedHtml('<meta property="og:title" content="a"><meta name="og:title" content="b"><meta property="og:title" content="c">');
		expect(findMetaContent(doc, 'property', 'og:title')).toBe('a');
		expect(findMetaContent(doc, 'name', 'og:title')).toBe('b');
		expect(findMetaContent(doc, 'name', 'description')).toBeUndefined();
	});
});
