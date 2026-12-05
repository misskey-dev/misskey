/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */

type ErrorSummary = { message?: string; type?: string; compact?: boolean };
// 丸括弧を含むパスへの対応は、フレームの位置情報を囲む括弧とパス中の括弧を確実に区別できるまで保留します。
const stackFrame = /^ {4}at (?:async )?(?:[\p{ID_Continue}.$#<>\[\] ]+ \()?(?:(?:file:\/\/\/|\/|[A-Za-z]:\\|node:)[^()\r\n?#]+:\d+:\d+|<anonymous>|index \d+)\)?$/u;

function readField(value: object, key: string): unknown {
	try {
		return Reflect.get(value, key);
	} catch {
		return undefined;
	}
}

function stackWithSummary(error: Error, type: string, summary: string): string | undefined {
	const stack = readField(error, 'stack');
	const name = readField(error, 'name');
	const message = readField(error, 'message');
	if (typeof stack !== 'string' || typeof name !== 'string' || typeof message !== 'string') return undefined;

	// メッセージ全体を除いてからフレームを読む。メッセージ自体にも改行やフレームに似た文字列が入り得る。
	let header = `${message ? `${name}: ${message}` : name}\n`;
	if (!stack.startsWith(header)) {
		// Node.js の一部の例外は見出しのエラー名にコードを付ける。
		const code = readField(error, 'code');
		if (typeof code !== 'string' || !/^[A-Z][A-Z0-9_]*$/.test(code)) return undefined;
		header = `${name} [${code}]: ${message}\n`;
		if (!stack.startsWith(header)) return undefined;
	}
	const frames = [];
	for (const line of stack.slice(header.length).split('\n')) {
		if (!stackFrame.test(line)) break;
		frames.push(line);
	}
	return frames.length > 0 ? [summary ? `${type}: ${summary}` : type, ...frames].join('\n') : undefined;
}

/** 呼び出し元が選んだ理由とスタックフレームだけを出力し、cause にも同じ方針を適用します。 */
export function projectLogError(value: unknown, summarize?: (error: object) => ErrorSummary | undefined): unknown {
	const views = new WeakMap<object, object>();

	function project(error: unknown): unknown {
		if (error === undefined) return undefined;
		if (typeof error !== 'object' || error === null) {
			return { name: error === null ? 'null' : typeof error, message: '' };
		}

		const existing = views.get(error);
		if (existing) return existing;

		let nativeError: Error | undefined;
		let summary: ErrorSummary | undefined;
		let className: unknown;
		try {
			if (error instanceof Error) {
				nativeError = error;
				className = Object.getPrototypeOf(error)?.constructor?.name;
			}
			summary = summarize?.(error);
		} catch {
			// 例外の読み出しに失敗しても、ログに元の値を渡さない。
		}
		const type = summary?.type ?? (typeof className === 'string' && /^[A-Za-z_$][\w$]*$/.test(className) ? className : 'Error');
		const message = summary?.message ?? '';
		const view = {
			name: type,
			message,
			get stack() {
				return nativeError && !summary?.compact ? stackWithSummary(nativeError, type, message) : undefined;
			},
			get cause() { return project(readField(error, 'cause')); },
		};
		views.set(error, view);
		return view;
	}

	return value == null ? undefined : project(value);
}
