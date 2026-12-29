/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import { bindThis } from '@/decorators.js';
import { logManager } from './logging/logging-runtime.js';
import type { LogEntryInput, LogLevel, LoggerContext, LogWriteInput } from './logging/types.js';
import type { LogColor } from './logging/colors.js';

// 旧APIのdataは表示用の任意値を受け取り、Errorや配列も既存呼び出しで使用されています。
type LegacyData = Record<string, any> | null;

/**
 * ロガー名の階層と従来の公開APIを提供する薄い窓口です。
 * 出力条件の判断や整形はLogManagerとLogBackendへ委譲します。
 */
// eslint-disable-next-line import/no-default-export
export default class Logger {
	private context: readonly LoggerContext[];

	/** 指定した名前を起点とするLoggerを作成します。 */
	constructor(context: string, color?: LogColor) {
		this.context = [{
			name: context,
			color,
		}];
	}

	/**
	 * 現在のロガーを親として、下位の名前を持つLoggerを作成します。
	 */
	@bindThis
	public createSubLogger(context: string, color?: LogColor): Logger {
		const logger = new Logger(context, color);
		logger.context = [...this.context, ...logger.context];
		return logger;
	}

	/** メッセージの組み立て前にログの出力条件を確認します。 */
	public isLevelEnabled(level: LogLevel): boolean {
		return logManager.isLevelEnabled(level, this.context);
	}

	/**
	 * 従来APIの引数を共通形式へ変換し、LogManagerへ渡します。
	 */
	@bindThis
	private log(level: LogLevel, message: string, data?: unknown, important = false, legacyLevel?: 'success', error?: unknown): void {
		logManager.write({
			level,
			message,
			context: this.context,
			...(typeof error !== 'undefined' ? { error } : {}),
			compatibility: {
				legacyLevel,
				important,
				data,
			},
		});
	}

	/** level別メソッドの構造化入力にlevelとLoggerのcontextを付けて渡します。 */
	@bindThis
	private logStructured(level: LogLevel, input: LogEntryInput): void {
		this.write({
			...input,
			level,
		});
	}

	/** 構造化ログをLoggerのcontext付きでLogManagerへ渡します。 */
	@bindThis
	public write(input: LogWriteInput): void {
		logManager.write({
			...input,
			context: this.context,
		});
	}

	// 強調表示の互換オーバーロードは、第2引数が空で、第3引数が true になり得る呼び出しに使われます。

	/** 処理を継続できない状況を記録します。 */
	public error(input: LogEntryInput): void;
	/**
	 * @deprecated 構造化形式の `error({ message, error })` を使用してください。外部入力を含み得る例外は `projectLogError` で出力内容を選んでから渡してください。
	 */
	public error(error: Error, data?: LegacyData, important?: false): void;
	/** @deprecated 構造化形式の `error({ message, attributes })` を使用してください。 */
	public error(message: string, data?: LegacyData, important?: false): void;
	/**
	 * @deprecated 構造化形式の `error({ message, error, attributes })` を使用してください。外部入力を含み得る例外は `projectLogError` で出力内容を選んでから渡してください。
	 */
	public error(errorOrMessage: string | Error, data?: LegacyData, important?: false): void;
	/** Pretty 形式で強調表示が必要な場合に使用します。 */
	public error(errorOrMessage: string | Error, data: null | undefined, important: boolean | undefined): void;
	/**
	 * @deprecated 第2引数のデータは Pretty 形式専用です。ログ属性には `error({ message, error, attributes })` を使用してください。外部入力を含み得る例外は `projectLogError` で出力内容を選んでから渡してください。
	 */
	public error(errorOrMessage: string | Error, data?: LegacyData, important?: boolean): void;
	@bindThis
	public error(x: LogEntryInput | string | Error, data?: LegacyData, important = false): void {
		if (x instanceof Error) {
			// エラー本体も第2引数へ残し、従来どおりスタックなどを確認できるようにします。
			data = data ?? {};
			data.e = x;
			this.log('error', x.toString(), data, important, undefined, x);
		} else if (typeof x === 'string') {
			this.log('error', x, data, important);
		} else {
			this.logStructured('error', x);
		}
	}

	/** 処理は継続できるものの、改善が必要な状況を記録します。 */
	public warn(input: LogEntryInput): void;
	/** @deprecated 構造化形式の `warn({ message })` を使用してください。 */
	public warn(message: string): void;
	/** @deprecated 構造化形式の `warn({ message, attributes })` を使用してください。 */
	public warn(message: string, data?: LegacyData, important?: false): void;
	/** Pretty 形式で強調表示が必要な場合に使用します。 */
	public warn(message: string, data: null | undefined, important: boolean | undefined): void;
	/** @deprecated 第2引数のデータは Pretty 形式専用です。ログ属性には `warn({ message, attributes })` を使用してください。 */
	public warn(message: string, data?: LegacyData, important?: boolean): void;
	@bindThis
	public warn(inputOrMessage: LogEntryInput | string, data?: LegacyData, important = false): void {
		if (typeof inputOrMessage === 'string') {
			this.log('warn', inputOrMessage, data, important);
		} else {
			this.logStructured('warn', inputOrMessage);
		}
	}

	/**
	 * 処理の成功を記録します。Pretty 形式では DONE と表示されます。
	 * @param data Pretty 形式専用の追加データです。JSON に属性を出す場合は構造化形式の `info({ message, attributes })` を使用してください。
	 */
	@bindThis
	public succ(message: string, data?: Record<string, any> | null, important = false): void {
		this.log('info', message, data, important, 'success');
	}

	/** 開発者向けの調査情報を記録します。 */
	public debug(input: LogEntryInput): void;
	/** @deprecated 構造化形式の `debug({ message })` を使用してください。 */
	public debug(message: string): void;
	/** @deprecated 構造化形式の `debug({ message, attributes })` を使用してください。 */
	public debug(message: string, data?: LegacyData, important?: false): void;
	/** Pretty 形式で強調表示が必要な場合に使用します。 */
	public debug(message: string, data: null | undefined, important: boolean | undefined): void;
	/** @deprecated 第2引数のデータは Pretty 形式専用です。ログ属性には `debug({ message, attributes })` を使用してください。 */
	public debug(message: string, data?: LegacyData, important?: boolean): void;
	@bindThis
	public debug(inputOrMessage: LogEntryInput | string, data?: LegacyData, important = false): void {
		if (typeof inputOrMessage === 'string') {
			this.log('debug', inputOrMessage, data, important);
		} else {
			this.logStructured('debug', inputOrMessage);
		}
	}

	/** 通常の動作状況を記録します。 */
	public info(input: LogEntryInput): void;
	/** @deprecated 構造化形式の `info({ message })` を使用してください。 */
	public info(message: string): void;
	/** @deprecated 構造化形式の `info({ message, attributes })` を使用してください。 */
	public info(message: string, data?: LegacyData, important?: false): void;
	/** Pretty 形式で強調表示が必要な場合に使用します。 */
	public info(message: string, data: null | undefined, important: boolean | undefined): void;
	/** @deprecated 第2引数のデータは Pretty 形式専用です。ログ属性には `info({ message, attributes })` を使用してください。 */
	public info(message: string, data?: LegacyData, important?: boolean): void;
	@bindThis
	public info(inputOrMessage: LogEntryInput | string, data?: LegacyData, important = false): void {
		if (typeof inputOrMessage === 'string') {
			this.log('info', inputOrMessage, data, important);
		} else {
			this.logStructured('info', inputOrMessage);
		}
	}

	/** 致命的な状況を構造化ログとして記録します。 */
	public fatal(input: LogEntryInput): void;
	/** @deprecated 構造化形式の `fatal({ message })` を使用してください。 */
	public fatal(message: string): void;
	@bindThis
	public fatal(inputOrMessage: LogEntryInput | string): void {
		if (typeof inputOrMessage === 'string') {
			this.logStructured('fatal', { message: inputOrMessage });
		} else {
			this.logStructured('fatal', inputOrMessage);
		}
	}
}
