import assert from 'node:assert/strict';
import { portToPid } from 'pid-port';
import fkill from 'fkill';
import Fastify from 'fastify';
import { ModuleRef, NestFactory } from '@nestjs/core';
import { INestApplicationContext } from '@nestjs/common';
import { MainModule } from '@/MainModule.js';
import { ServerModule } from '@/server/ServerModule.js';
import { ServerService } from '@/server/ServerService.js';
import { endpointRegistry } from '@/server/api/endpoint-registry.js';
import { loadConfig } from '@/config.js';
import { NestLogger } from '@/NestLogger.js';
import type { FastifyInstance } from 'fastify';

assert.equal(process.env.NODE_ENV, 'test');
const config = loadConfig();
const originEnv = JSON.stringify(process.env);

let app: INestApplicationContext;
let serverService: ServerService;
let controller: FastifyInstance | undefined;

// 本番では初回実行まで生成されないハンドラーも、E2Eの初回起動時に同じDIスコープで検証
async function assertEndpointHandlers(app: INestApplicationContext) {
	const moduleRef = app.select(ServerModule).get(ModuleRef, { strict: true });
	assert.ok(endpointRegistry.length > 0, 'API endpoint registry is empty');
	for (const { name, handler } of endpointRegistry) {
		try {
			const instance = await moduleRef.create(handler);
			assert.equal(typeof instance.exec, 'function');
		} catch (cause) {
			throw new Error(`Failed to create API handler for "${name}"`, { cause });
		}
	}
	console.log(`Verified ${endpointRegistry.length} API endpoint handlers.`);
}

/**
 * テスト用のサーバインスタンスを起動する
 */
export async function setup() {
	await killTestServer();

	console.log('starting application...');

	app = await NestFactory.createApplicationContext(MainModule, {
		logger: new NestLogger(),
	});
	serverService = app.get(ServerService);
	await serverService.launch();

	try {
		await assertEndpointHandlers(app);
	} catch (err) {
		await app.close();
		throw err;
	}

	await startControllerEndpoints();

	// ジョブキューは必要な時にテストコード側で起動する
	// ジョブキューが動くとテスト結果の確認に支障が出ることがあるので意図的に動かさないでいる

	console.log('application initialized.');
}

/**
 * テスト用のサーバインスタンスを停止する
 */
export async function teardown() {
	// 停止処理中に/env-resetを受け付けてアプリが再生成されないよう、先に閉じる
	await controller?.close();
	controller = undefined;

	await serverService.dispose();
	await app.close();
	await killTestServer();
}

/**
 * 既に重複したポートで待ち受けしているサーバがある場合はkillする
 */
async function killTestServer() {
	//
	try {
		const pid = await portToPid(config.port);
		if (pid) {
			await fkill(pid, { force: true });
		}
	} catch {
		// NOP;
	}
}

/**
 * 別プロセスに切り離してしまったが故に出来なくなった環境変数の書き換え等を実現するためのエンドポイントを作る
 * @param port
 */
async function startControllerEndpoints(port = config.port + 1000) {
	const fastify = Fastify();
	controller = fastify;

	fastify.post<{ Body: { key?: string, value?: string } }>('/env', async (req, res) => {
		console.log(req.body);
		const key = req.body['key'];
		if (!key) {
			res.code(400).send({ success: false });
			return;
		}

		process.env[key] = req.body['value'];

		res.code(200).send({ success: true });
	});

	fastify.post<{ Body: { key?: string, value?: string } }>('/env-reset', async (req, res) => {
		process.env = JSON.parse(originEnv);

		await serverService.dispose();
		await app.close();

		await killTestServer();

		console.log('starting application...');

		assert.equal(process.env.NODE_ENV, 'test');
		app = await NestFactory.createApplicationContext(MainModule, {
			logger: new NestLogger(),
		});
		serverService = app.get(ServerService);
		await serverService.launch();

		res.code(200).send({ success: true });
	});

	await fastify.listen({ port: port, host: 'localhost' });
}
