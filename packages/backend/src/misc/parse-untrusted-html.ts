/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import { Parser } from 'htmlparser2';
import { DomHandler } from 'domhandler';
import { findOne } from 'domutils';
import type { Document, Element } from 'domhandler';

/** パースを受け付ける HTML の最大長 (UTF-16 code unit 数) */
export const UNTRUSTED_HTML_MAX_LENGTH = 1024 * 1024;

/** パース結果として受け付ける要素の最大ネスト深さ */
export const UNTRUSTED_HTML_MAX_DEPTH = 512;

export class UntrustedHtmlLimitError extends Error {
	constructor(message: string) {
		super(message);
		this.name = 'UntrustedHtmlLimitError';
	}
}

export type UntrustedHtmlParseOptions = {
	maxLength?: number;
	maxDepth?: number;
};

/** 要素が閉じられた時点でパースを打ち切るための内部的な例外 */
class StopParsing extends Error {}

/**
 * ネストの深さをパース中に検査する DomHandler
 *
 * htmlparser2 の Parser は開いている要素のスタックを Array#unshift で積むため、
 * 閉じられない要素が並んだ入力では、パース後に深さを検査していては入力長の二乗の時間がかかる。
 * 制限を超えた時点で例外を投げ、スタックの長さを maxDepth までに抑える。
 */
class DepthLimitedDomHandler extends DomHandler {
	constructor(
		private readonly maxDepth: number,
		stopAfter?: (element: Element) => boolean,
	) {
		super(null, null, stopAfter == null ? undefined : element => {
			if (stopAfter(element)) throw new StopParsing();
		});
	}

	override onopentag(name: string, attribs: Record<string, string>): void {
		// tagStack[0] は Document なので、tagStack.length がこれから開く要素の深さになる
		if (this.tagStack.length > this.maxDepth) {
			throw new UntrustedHtmlLimitError(`HTML is nested too deeply: > ${this.maxDepth}`);
		}
		super.onopentag(name, attribs);
	}
}

/**
 * 外部 (リモートサーバー・第三者のWebページ等) から取得した信頼できない HTML をパースする
 *
 * 壊れた HTML も、ブラウザに近い規則で (閉じられていない要素は入力の終わりで閉じる等) 受け付ける。
 */
export function parseUntrustedHtml(
	html: string,
	options: UntrustedHtmlParseOptions = {},
): Document {
	const maxLength = options.maxLength ?? UNTRUSTED_HTML_MAX_LENGTH;
	const maxDepth = options.maxDepth ?? UNTRUSTED_HTML_MAX_DEPTH;

	if (html.length > maxLength) {
		throw new UntrustedHtmlLimitError(`HTML is too large: ${html.length} > ${maxLength}`);
	}

	const handler = new DepthLimitedDomHandler(maxDepth);
	new Parser(handler).end(html);
	return handler.root;
}

/**
 * 信頼できない HTML を、チャンクの列 (HTTP レスポンスのボディ等) から読みながらパースする
 *
 * バイト列は UTF-8 として解釈する。
 * `stopAfter` が true を返した要素が閉じられた時点で読み込みをやめ、それまでに得られた DOM を返す。
 * 読み込みをやめると source のイテレーターは閉じられる (Node.js の Readable なら destroy される)。
 * `maxLength` は読み込んだ分の長さに対する上限で、打ち切る前に超えた場合はエラーになる。
 */
export async function parseUntrustedHtmlStream(
	source: AsyncIterable<Uint8Array | string> | Iterable<Uint8Array | string>,
	options: UntrustedHtmlParseOptions & {
		stopAfter?: (element: Element) => boolean;
	} = {},
): Promise<Document> {
	const maxLength = options.maxLength ?? UNTRUSTED_HTML_MAX_LENGTH;
	const maxDepth = options.maxDepth ?? UNTRUSTED_HTML_MAX_DEPTH;

	const handler = new DepthLimitedDomHandler(maxDepth, options.stopAfter);
	const parser = new Parser(handler);
	const decoder = new TextDecoder();
	let length = 0;

	const write = (chunk: string) => {
		const remaining = maxLength - length;
		if (chunk.length > remaining) {
			// 上限までは読み、その中で打ち切れるならエラーにしない
			parser.write(chunk.slice(0, remaining));
			throw new UntrustedHtmlLimitError(`HTML is too large: > ${maxLength}`);
		}
		length += chunk.length;
		parser.write(chunk);
	};

	try {
		for await (const chunk of source) {
			if (typeof chunk === 'string') {
				write(decoder.decode());
				write(chunk);
			} else {
				write(decoder.decode(chunk, { stream: true }));
			}
		}
		write(decoder.decode());
		parser.end();
	} catch (err) {
		if (err instanceof StopParsing) return handler.root;
		throw err;
	}

	return handler.root;
}

/**
 * 要素の class 属性に、指定したクラス名が含まれるか
 */
export function hasClass(element: Element, className: string): boolean {
	const classes = element.attribs.class;
	if (classes == null) return false;
	return classes.split(/[\t\n\f\r ]+/).includes(className);
}

/**
 * `<meta {key}="{value}" content="...">` を探し、最初に見つかった要素の content 属性の値を返す
 */
export function findMetaContent(doc: Document, key: 'name' | 'property', value: string): string | undefined {
	return findOne(el => el.name === 'meta' && el.attribs[key] === value, doc)?.attribs.content;
}
