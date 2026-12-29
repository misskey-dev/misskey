/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import Fastify from 'fastify';
import { FetchError, Response } from 'node-fetch';
import pg from 'pg';
import { QueryFailedError } from 'typeorm';
import { expect, it, vi } from 'vitest';
import { mockDeep } from 'vitest-mock-extended';
import type { Config } from '@/config.js';
import type { IObject } from '@/core/activitypub/type.js';
import type { ApLoggerService } from '@/core/activitypub/ApLoggerService.js';
import type { Resolver } from '@/core/activitypub/ApResolverService.js';
import type { HttpRequestService } from '@/core/HttpRequestService.js';
import type { NotesRepository } from '@/models/_.js';
import type { ClientLoggerService } from '@/server/web/ClientLoggerService.js';
import { ApNoteService } from '@/core/activitypub/models/ApNoteService.js';
import { LoggerService } from '@/core/LoggerService.js';
import { JsonConsoleBackend } from '@/logging/JsonConsoleBackend.js';
import { LogManager } from '@/logging/LogManager.js';
import { logManager } from '@/logging/logging-runtime.js';
import Logger from '@/logger.js';
import { OAuth2ProviderService } from '@/server/oauth/OAuth2ProviderService.js';
import { ClientServerService } from '@/server/web/ClientServerService.js';

function captureFailureLogs() {
	const output = vi.fn<(line: string) => void>();
	const manager = new LogManager(new JsonConsoleBackend({ output }), { isQuiet: () => false });
	manager.configure({ level: 'error' });
	vi.spyOn(logManager, 'write').mockImplementation(input => manager.write(input));
	return output;
}

const clientId = 'https://client.example:8443/private-path?key=private-query';

it.each([
	{
		metadata: { client_id: 'private-other-client' },
		description: 'client_id in the document does not match the client_id URL',
		reason: 'Client ID does not match the metadata URL',
	},
	...['https://private-other.example/', undefined].map(clientUri => ({
		metadata: { client_id: clientId, client_uri: clientUri },
		description: 'client_uri is not a prefix of client_id',
		reason: 'Client URI is not a prefix of the client ID',
	})),
	{
		metadata: null,
		description: 'Failed to parse client information',
		reason: 'Request failed (ENOTFOUND)',
	},
])('logs the OAuth client host and safe failure reason ($reason, case %#)', async ({ metadata, description, reason }) => {
	const output = captureFailureLogs();
	const http = mockDeep<HttpRequestService>();
	if (metadata) {
		http.send.mockResolvedValue(new Response(JSON.stringify(metadata), { headers: { 'content-type': 'application/json' } }));
	} else {
		http.send.mockRejectedValue(new FetchError(`request to ${clientId} failed`, 'system', { code: 'ENOTFOUND' }));
	}
	const service = new OAuth2ProviderService(
		{} as Config, mockDeep(), mockDeep(), mockDeep(), http,
		mockDeep(), mockDeep(), mockDeep(), mockDeep(), new LoggerService(),
	);
	const server = Fastify();
	try {
		server.register(service.createServer);
		const response = await server.inject({ url: '/authorize', query: { response_type: 'code', client_id: clientId } });
		expect(response.statusCode).toBe(metadata ? 400 : 500);
		expect(response.json()).toMatchObject({
			error: metadata ? 'invalid_request' : 'server_error',
			error_description: description,
		});
		expect(output).toHaveBeenCalledTimes(1);
		const line = output.mock.calls[0][0];
		expect(JSON.parse(line)).toMatchObject({
			eventName: 'oauth.client_metadata.discovery.failed',
			attributes: { 'server.address': 'client.example' },
			error: { type: metadata ? 'ClientMetadataValidationError' : 'FetchError', message: reason },
		});
		expect(line).not.toMatch(/private-|:8443/);
	} finally {
		service.dispose();
		await server.close();
	}
});

it.each(['40P01', '57014'])('correlates a Web 500 log and retains Postgres SQLSTATE %s without logging input', async sqlstate => {
	const output = captureFailureLogs();
	const driverError = new pg.DatabaseError('SQL lookup failed for private-note-param', 42, 'error');
	driverError.code = sqlstate;
	const error = new QueryFailedError('SELECT private-sql-statement', ['private-sql-parameter'], driverError);
	const fastifyError = new Fastify.errorCodes.FST_ERR_CTP_INVALID_MEDIA_TYPE('private-media-type');
	fastifyError.cause = new FetchError('Failure at https://remote.example/private-cause?key=cause-secret', 'system', { code: 'ENOTFOUND' });
	error.cause = fastifyError;
	const notes = mockDeep<NotesRepository>();
	notes.findOne.mockRejectedValue(error);
	const clientLoggerService: ClientLoggerService = mockDeep();
	clientLoggerService.logger = new Logger('client');
	const service = new ClientServerService(
		{ url: 'https://example.test', rootDir: process.cwd() } as Config,
		mockDeep(), mockDeep(), mockDeep(), notes,
		mockDeep(), mockDeep(), mockDeep(), mockDeep(), mockDeep(),
		mockDeep(), mockDeep(), mockDeep(), mockDeep(), mockDeep(),
		mockDeep(), mockDeep(), mockDeep(), mockDeep(), mockDeep(),
		mockDeep(), mockDeep(), mockDeep(), mockDeep(),
		clientLoggerService,
	);
	const server = Fastify();
	try {
		server.register(service.createServer);
		const response = await server.inject('/notes/private-note-param?preview=private-query-value');
		expect(response.statusCode).toBe(500);
		const errorId = response.body.match(/ERROR ID: ([\da-f-]+)/)?.[1];
		expect(errorId).toMatch(/^[\da-f-]{36}$/);
		expect(output).toHaveBeenCalledTimes(1);
		const line = output.mock.calls[0][0];
		expect(JSON.parse(line)).toMatchObject({
			eventName: 'web.request.failed',
			attributes: { 'http.route': '/notes/:note', 'error.id': errorId },
			error: {
				type: 'QueryFailedError',
				message: `Database error (${sqlstate})`,
				stack: expect.stringMatching(/^QueryFailedError: Database error \([0-9A-Z]{5}\)\n\s+at /),
				cause: {
					message: 'Fastify error (FST_ERR_CTP_INVALID_MEDIA_TYPE)',
					cause: { type: 'FetchError', message: 'Request failed (ENOTFOUND)' },
				},
			},
		});
		expect(line).not.toContain('private-note-param');
		expect(line).not.toContain('private-query-value');
		expect(line).not.toMatch(/private-cause|cause-secret|private-sql-|private-media-type/);
	} finally {
		await server.close();
	}
});

it('logs a note validation error and the remote hostname without the note or resolver history', async () => {
	const output = captureFailureLogs();
	const apLoggerService: ApLoggerService = mockDeep();
	apLoggerService.logger = new Logger('activitypub');
	const service = new ApNoteService(
		mockDeep(), mockDeep(), mockDeep(), mockDeep(), mockDeep(),
		mockDeep(), mockDeep(), mockDeep(), mockDeep(), mockDeep(),
		mockDeep(), mockDeep(), mockDeep(), mockDeep(), mockDeep(),
		mockDeep(), mockDeep(), mockDeep(),
		apLoggerService,
	);
	const input: IObject = { id: 'https://remote.example:8443/notes/private-note-path', type: 'Note', content: 'private-original-body' };
	const validateNote = service.validateNote.bind(service);
	vi.spyOn(service, 'validateNote').mockImplementation((...args) => {
		const error = validateNote(...args);
		if (error) error.cause = { detail: 'private-validation-detail', cause: 'private-validation-cause' };
		return error;
	});
	const resolver = mockDeep<Resolver>();
	resolver.resolve.mockResolvedValue({ type: 'private-remote-type', content: 'private-resolved-body' });
	resolver.getHistory.mockReturnValue(['https://remote.example/private-resolver-history']);
	await expect(service.createNote(input, undefined, resolver)).rejects.toThrow('invalid Note: invalid object type private-remote-type');
	expect(output).toHaveBeenCalledTimes(1);
	const line = output.mock.calls[0][0];
	expect(JSON.parse(line)).toMatchObject({
		eventName: 'activitypub.note.validation.failed',
		attributes: { 'server.address': 'remote.example' },
		error: {
			message: 'Invalid ActivityPub object type',
			stack: expect.stringContaining('ApNoteService.validateNote'),
			cause: { message: '', cause: { type: 'string', message: '' } },
		},
	});
	expect(line).not.toContain('private-note-path');
	expect(line).not.toContain('private-original-body');
	expect(line).not.toContain('private-resolved-body');
	expect(line).not.toContain('private-resolver-history');
	expect(line).not.toMatch(/private-validation|private-remote-type/);
});
