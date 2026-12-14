/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import chalk from 'chalk';
import { default as convertColor } from 'color-convert';
import { format as dateFormat } from 'date-fns';
import { envOption } from '@/env.js';
import type { LogBackend } from './LogBackend.js';
import type { AccessLogRecord, LogAttributeValue, LogRecord } from './types.js';

/** 見やすい形式の出力処理が外部から受け取る依存関係です。 */
export type PrettyConsoleBackendDependencies = {
	readonly output: (...args: unknown[]) => void;
	readonly withLogTime: () => boolean;
};

const defaultDependencies: PrettyConsoleBackendDependencies = {
	output: (...args) => console.log(...args),
	withLogTime: () => envOption.withLogTime,
};

/** Pretty形式でだけnull prototypeを通常のオブジェクトへ変換し、正規化済みの値自体は変更しません。 */
function toPrettyLogValue(value: LogAttributeValue): LogAttributeValue {
	if (Array.isArray(value)) return value.map(item => toPrettyLogValue(item));
	if (value !== null && typeof value === 'object') {
		return Object.fromEntries(Object.entries(value).map(([key, child]) => [key, toPrettyLogValue(child)]));
	}
	return value;
}

/** タブ以外の制御文字をエスケープします。 */
function escapeControlCharacters(message: string): string {
	// eslint-disable-next-line no-control-regex
	return message.replace(/[\x00-\x08\x0a-\x1f\x7f-\x9f\u2028\u2029]/g, char => {
		switch (char) {
			case '\n': return '\\n';
			case '\r': return '\\r';
			default: return `\\u${char.charCodeAt(0).toString(16).padStart(4, '0')}`;
		}
	});
}

/**
 * 人が読みやすい従来形式へ整形し、コンソールへ出力します。
 * 色、ラベル、時刻などの見た目だけを担当し、出力可否はLogManagerへ任せます。
 */
export class PrettyConsoleBackend implements LogBackend {
	private readonly dependencies: PrettyConsoleBackendDependencies;

	/**
	 * 出力処理と時刻表示の判定処理を受け取ります。
	 * 省略時は従来どおり、標準のコンソールと環境設定を使用します。
	 */
	constructor(dependencies: Partial<PrettyConsoleBackendDependencies> = {}) {
		this.dependencies = {
			...defaultDependencies,
			...dependencies,
		};
	}

	/**
	 * 共通のログを従来形式へ整形して一件出力します。
	 */
	public write(record: LogRecord): void {
		const legacyLevel = record.compatibility?.legacyLevel;
		// `fatal`は重大なエラーとして扱い、従来の`important`と同じ強調表示にします。
		const important = record.level === 'fatal' || (record.compatibility?.important ?? false);
		const presentationLevel = record.level === 'fatal' ? 'error' : (legacyLevel ?? record.level);
		const label =
			presentationLevel === 'error' ? important ? chalk.bgRed.white('ERR ') : chalk.red('ERR ') :
			presentationLevel === 'warn' ? chalk.yellow('WARN') :
			presentationLevel === 'success' ? important ? chalk.bgGreen.white('DONE') : chalk.green('DONE') :
			presentationLevel === 'debug' ? chalk.gray('VERB') :
			presentationLevel === 'info' ? chalk.blue('INFO') :
			null;
		const contexts = record.context.map(context => context.color
			? chalk.rgb(...convertColor.keyword.rgb(context.color))(context.name)
			: chalk.white(context.name));
		const escapedMessage = escapeControlCharacters(record.message);
		const message =
			presentationLevel === 'error' ? chalk.red(escapedMessage) :
			presentationLevel === 'warn' ? chalk.yellow(escapedMessage) :
			presentationLevel === 'success' ? chalk.green(escapedMessage) :
			presentationLevel === 'debug' ? chalk.gray(escapedMessage) :
			presentationLevel === 'info' ? escapedMessage :
			null;
		// 主プロセスは「*」で示し、子プロセスはワーカー番号で識別します。
		const worker = record.isPrimary ? '*' : record.workerId;

		let log = `${label} ${worker}\t[${contexts.join(' ')}]\t${message}`;
		if (this.dependencies.withLogTime()) {
			log = chalk.gray(dateFormat(new Date(record.timestamp), 'HH:mm:ss')) + ' ' + log;
		}

		// `data`は文字列へ埋め込まず、第2引数として渡す従来の挙動を維持します。
		const args: unknown[] = [important ? chalk.bold(log) : log];
		if (record.compatibility?.data != null) {
			// 旧形式の値はそのまま第2引数へ渡し、既存の表示と調査方法を保ちます。
			args.push(record.compatibility.data);
		} else if (record.eventName != null || record.attributes != null || record.error != null) {
			// 構造化ログは、専用の出力先がなくても調査情報を確認できるようにします。
			args.push({
				...(record.eventName != null ? { eventName: record.eventName } : {}),
				...(record.attributes != null ? { attributes: record.attributes } : {}),
				...(record.error != null ? { error: record.error } : {}),
			});
		}
		this.dependencies.output(...args);
	}

	/** Access logを人が読みやすい1行へ整形し、本文は追加情報として表示します。 */
	public writeAccess(record: AccessLogRecord): void {
		const statusLevel = record.statusCode >= 500 ? 'error' : record.statusCode >= 400 ? 'warn' : 'info';
		const label =
			statusLevel === 'error' ? chalk.red('ERR ') :
			statusLevel === 'warn' ? chalk.yellow('WARN') :
			chalk.blue('INFO');
		const worker = record.isPrimary ? '*' : record.workerId;
		const route = record.route ?? '-';
		const size = record.responseSizeBytes == null ? '-' : `${record.responseSizeBytes}B`;
		const message = `${record.method} ${route} ${record.statusCode} ${record.durationMs.toFixed(2)}ms ${size}`;
		let log = `${label} ${worker}\t[access]\t${message}`;
		if (this.dependencies.withLogTime()) {
			log = chalk.gray(dateFormat(new Date(record.timestamp), 'HH:mm:ss')) + ' ' + log;
		}

		const details = {
			...(record.errorType != null ? { errorType: record.errorType } : {}),
			...(record.requestBody !== undefined ? { requestBody: toPrettyLogValue(record.requestBody) } : {}),
			...(record.responseBody !== undefined ? { responseBody: toPrettyLogValue(record.responseBody) } : {}),
		};
		const args: unknown[] = [log];
		if (Object.keys(details).length > 0) args.push(details);
		this.dependencies.output(...args);
	}
}
