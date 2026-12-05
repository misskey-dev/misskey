/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import { NODATA, FORMERR, SERVFAIL, NOTFOUND, NOTIMP, REFUSED, BADRESP, TIMEOUT } from 'node:dns';
import { getSystemErrorMap } from 'node:util';
import { S3ServiceException } from '@aws-sdk/client-s3';
import { FetchError } from 'node-fetch';
import pg from 'pg';
import { QueryFailedError } from 'typeorm';
import { IdentifiableError } from '@/misc/identifiable-error.js';
import { StatusError } from '@/misc/status-error.js';

const systemErrorCodes = new Set(Array.from(getSystemErrorMap().values(), ([code]) => code));
const networkErrorCodes = new Set([
	NODATA, FORMERR, SERVFAIL, NOTFOUND, NOTIMP, REFUSED, BADRESP, TIMEOUT,
	'MISSKEY_BLOCKED_ADDRESS',
	'ERR_SOCKET_CLOSED', 'ERR_STREAM_PREMATURE_CLOSE', 'ERR_HTTP_CONTENT_LENGTH_MISMATCH',
	'CERT_NOT_YET_VALID', 'CERT_HAS_EXPIRED', 'CERT_REVOKED', 'CERT_UNTRUSTED',
	'DEPTH_ZERO_SELF_SIGNED_CERT', 'SELF_SIGNED_CERT_IN_CHAIN', 'INVALID_CA',
	'UNABLE_TO_GET_ISSUER_CERT', 'UNABLE_TO_GET_ISSUER_CERT_LOCALLY', 'UNABLE_TO_VERIFY_LEAF_SIGNATURE',
	'ERR_TLS_CERT_ALTNAME_INVALID',
	'HPE_HEADER_OVERFLOW', 'HPE_CHUNK_EXTENSIONS_OVERFLOW', 'HPE_UNEXPECTED_CONTENT_LENGTH',
	'HPE_INVALID_HEADER_TOKEN', 'HPE_INVALID_CONSTANT', 'HPE_INVALID_STATUS', 'HPE_INVALID_CHUNK_SIZE',
]);
const fetchErrorTypes = new Set(['system', 'max-size', 'max-redirect', 'no-redirect', 'invalid-redirect', 'unsupported-redirect']);

const storageErrorNames = new Set([
	'AccessDenied', 'ExpiredToken', 'InvalidAccessKeyId', 'InvalidToken', 'SignatureDoesNotMatch',
	'NoSuchBucket', 'NoSuchKey', 'NotFound', 'RequestTimeout', 'SlowDown', 'ServiceUnavailable', 'InternalError',
]);

export function knownNetworkErrorCode(code: unknown): string | undefined {
	return typeof code === 'string' && (systemErrorCodes.has(code) || networkErrorCodes.has(code)) ? code : undefined;
}

export function httpFailureReason(statusCode: number): string {
	return Number.isInteger(statusCode) && statusCode >= 100 && statusCode <= 599
		? `HTTP request failed (${statusCode})`
		: 'HTTP request failed';
}

/** ライブラリが持つ診断用の識別子だけを例外の要約に使います。 */
export function summarizeServiceError(error: object): { message: string } | undefined {
	if (error instanceof StatusError) {
		return { message: httpFailureReason(error.statusCode) };
	}
	if (error instanceof FetchError) {
		const code = knownNetworkErrorCode(error.code);
		const type = error.type;
		// node-fetch はレスポンスの途中切断に type を付けない。
		const prematureClose = error.message.startsWith('Premature close of server response while trying to fetch ');
		const reason = code ?? (fetchErrorTypes.has(type) ? type : undefined) ?? (prematureClose ? 'premature-close' : undefined);
		return { message: reason ? `Request failed (${reason})` : 'Request failed' };
	}
	const driverError = error instanceof QueryFailedError ? error.driverError : error;
	if (driverError instanceof pg.DatabaseError) {
		const code = driverError.code;
		if (typeof code === 'string' && /^[A-Z0-9]{5}$/.test(code)) return { message: `Database error (${code})` };
	}
	if (error instanceof S3ServiceException) {
		const name = error.name;
		if (storageErrorNames.has(name)) return { message: `Object storage error (${name})` };
	}
	if (error instanceof IdentifiableError) {
		const id = error.id;
		if (typeof id === 'string' && /^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i.test(id)) return { message: `Error ID (${id})` };
	}
	const code = error instanceof Error && 'code' in error ? knownNetworkErrorCode(error.code) : undefined;
	if (code) {
		return { message: `System error (${code})` };
	}
	return undefined;
}
