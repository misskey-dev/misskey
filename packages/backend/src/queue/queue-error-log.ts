/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import { UnrecoverableError } from 'bullmq';
import { ReplyError } from 'ioredis';
import { isCredentialUrlError } from '@/core/HttpRequestService.js';
import { httpFailureReason, summarizeServiceError } from '@/logging/log-error-reasons.js';
import { projectLogError } from '@/logging/project-log-error.js';
import { StatusError } from '@/misc/status-error.js';

const jobFailureReasons = new WeakMap<Error, string>();

/** ジョブの例外とリトライ挙動を保ったまま、ログ用の理由を個別に登録します。 */
export function withJobFailureReason(error: Error, reason: string): Error {
	jobFailureReasons.set(error, reason);
	return error;
}

export function httpJobError(error: StatusError): Error {
	const message = `${error.statusCode} ${error.statusMessage}`;
	return withJobFailureReason(
		error.isRetryable ? new Error(message) : new UnrecoverableError(message),
		httpFailureReason(error.statusCode),
	);
}

export function queueLogError(value: unknown): unknown {
	return projectLogError(value, error => {
		if ('name' in error && error.name === 'AbortError') {
			return { type: 'AbortError', message: 'Operation aborted', compact: true };
		}
		const reason = error instanceof Error ? jobFailureReasons.get(error) : undefined;
		if (error instanceof UnrecoverableError) {
			return { message: reason ?? 'Job cannot be retried', compact: true };
		}
		if (reason) return { message: reason };
		if (error instanceof TypeError && isCredentialUrlError(error)) {
			return { message: 'Request URL contains embedded credentials' };
		}
		if (error instanceof Error && error instanceof ReplyError) {
			const code = /^(READONLY|NOAUTH|WRONGPASS|OOM|MISCONF)(?: |$)/.exec(error.message)?.[1];
			if (code) return { message: `Redis request failed (${code})` };
		}
		return summarizeServiceError(error);
	});
}
