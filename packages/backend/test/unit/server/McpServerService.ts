/*
 * SPDX-FileCopyrightText: Ebise Lutica and GitHub Contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import { beforeEach, describe, expect, test, vi } from 'vitest';
import { inspect } from 'node:util';
import Fastify from 'fastify';
import { QueryFailedError } from 'typeorm';
import Logger from '@/logger.js';
import { envOption } from '@/env.js';
import { logManager } from '@/logging/logging-runtime.js';
import { PrettyConsoleBackend } from '@/logging/PrettyConsoleBackend.js';
import { ApiError } from '@/server/api/error.js';
import { defineMcpTool } from '@/server/mcp/define-tool.js';
import { McpServerService } from '@/server/mcp/McpServerService.js';

describe('McpServerService', () => {
	const user = { id: 'alice', isSuspended: false };
	const call = vi.fn();
	const exec = vi.fn();

	/** 認証済みの状態で `get_my_profile` を呼び、結果のテキストを返します。 */
	async function callGetMyProfile(authenticateMcp: () => Promise<unknown> = async () => [user, { id: 'token', permission: ['mcp:profile:read'] }]) {
		const service = new McpServerService(
			{ url: 'http://misskey.local', version: '0.0.0' } as never,
			{ name: null } as never,
			{ get: () => ({ exec }) } as never,
			{ authenticateMcp } as never,
			{ call, logIp: vi.fn() } as never,
			{ getUserPolicies: async () => ({ canUseMcp: true }) } as never,
			{ getLogger: () => new Logger('mcp') } as never,
		);
		const fastify = Fastify();
		await fastify.register(service.createServer, { prefix: '/mcp' });
		const res = await fastify.inject({
			method: 'POST',
			url: '/mcp',
			headers: {
				'authorization': 'Bearer token',
				'accept': 'application/json, text/event-stream',
			},
			payload: { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'get_my_profile', arguments: {} } },
		});
		await fastify.close();
		return res.body;
	}

	beforeEach(() => {
		call.mockReset();
	});

	// 応答は列挙したフィールドしか含まないので、トークンを渡し忘れてもE2Eテストでは検出できない
	test('必要な権限だけを持つ内部用トークンでAPIを呼ぶ', async () => {
		call.mockResolvedValue({ username: 'alice', fields: [] });

		expect(await callGetMyProfile()).toContain('alice');

		expect(call).toHaveBeenCalledOnce();
		const [endpoint, caller, token, params, file] = call.mock.calls[0];
		expect(endpoint).toMatchObject({ name: 'i', exec });
		expect(caller).toBe(user);
		expect(token).toEqual({ id: 'token', permission: ['read:account'] });
		expect(params).toEqual({});
		expect(file).toBeNull();
	});

	test('内部エラーの詳細を返さない', async () => {
		call.mockRejectedValue(new ApiError(null, { e: { message: 'secret detail' } }));
		const apiError = await callGetMyProfile();
		expect(apiError).toContain('INTERNAL_ERROR');
		expect(apiError).not.toContain('secret detail');

		call.mockRejectedValue(new Error('secret detail'));
		const unknownError = await callGetMyProfile();
		expect(unknownError).toContain('INTERNAL_ERROR');
		expect(unknownError).not.toContain('secret detail');
	});

	test('DBのエラーに含まれるトークンをログにも応答にも出さない', async () => {
		const output = vi.fn();
		const previousQuiet = envOption.quiet;
		envOption.quiet = false;
		logManager.setBackend(new PrettyConsoleBackend({ output }));
		try {
			const error = new QueryFailedError('SELECT $1', ['secret-token'], new Error('db is down'));
			const authError = await callGetMyProfile(async () => { throw error; });
			call.mockRejectedValue(error);
			const toolError = await callGetMyProfile();

			expect(output).toHaveBeenCalledTimes(2);
			const logs = inspect(output.mock.calls, { depth: null });
			expect(logs).toContain('db is down');
			expect(logs + authError + toolError).not.toContain('secret-token');
		} finally {
			envOption.quiet = previousQuiet;
			logManager.setBackend(new PrettyConsoleBackend({ output: () => undefined }));
		}
	});
});

describe('defineMcpTool', () => {
	const { inputSchema } = defineMcpTool({
		name: 'test',
		title: 'test',
		description: 'test',
		scope: 'mcp:notes:read',
		apiPermissions: [],
		paramDef: {
			type: 'object',
			properties: {
				limit: { type: 'integer', default: 10 },
				sinceId: { type: 'string', format: 'misskey:id' },
			},
			additionalProperties: false,
		},
		handler: async () => ({}),
	});

	test('APIと同じくdefaultを補完し、IDの形式を検証する', async () => {
		expect(await inputSchema['~standard'].validate({})).toEqual({ value: { limit: 10 } });
		expect(await inputSchema['~standard'].validate({ sinceId: '!!' })).toHaveProperty('issues');
	});

	test('違反が多くてもエラーが膨れ上がらない', async () => {
		const params = Object.fromEntries(Array.from({ length: 1000 }, (_, i) => [`key${i}`, i]));
		const result = await inputSchema['~standard'].validate(params);
		expect(JSON.stringify(result).length).toBeLessThan(300);
	});
});
