import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { defineConfig } from 'rolldown';
import { version as summalyVersion } from '@misskey-dev/summaly';
import type { ExternalOption, Plugin } from 'rolldown';
import { awsSdkEsmPlugin } from './lib/aws-sdk-esm.ts';
import { backendDevServerPlugin } from './lib/backend-dev-server.ts';
import { bullmqEsmPlugin } from './lib/bullmq-esm.ts';
import { endpointRegistryPlugin } from './lib/endpoint-registry.ts';
import { esmShimPlugin } from './lib/esm-shim.ts';
import { thirdPartyNoticesPlugin } from './lib/third-party-notices.ts';
import { typeormPostgresPlugin } from './lib/typeorm-postgres.ts';
import { webAuthnEsmPlugin } from './lib/webauthn-esm.ts';

const openApiEntry = './src/server/api/openapi/gen-spec.ts';

function prebuildOpenApiPlugin(): Plugin {
	return {
		name: 'prebuild-openapi',
		async writeBundle({ dir }) {
			if (!dir) this.error('Missing output directory for OpenAPI definitions');
			const entry = pathToFileURL(join(dir, 'gen-spec.js'));
			const { genOpenapiDefinitions } = await import(entry.href);
			// misskey-js 用の api.json とは selfRef の扱いが異なる
			await writeFile(join(dir, 'openapi-definitions.json'), JSON.stringify(genOpenapiDefinitions()));
		},
	};
}

export default defineConfig((args) => {
	const isWatchMode = args.watch != null && args.watch !== 'false';
	const isE2E = args.e2e != null && args.e2e !== 'false';

	// 外部モジュールの判定に使う正規表現。`@/` で始まるものは内部モジュールとみなす
	const allExternalModulesRegex = /^(?!@\/|\0)[^.\/](?!:[\/\\])/;

	// 通常のビルド時にexternalとするモジュール
	const externalModules: ExternalOption = [
		/^slacc-.*/,
		// CJSのreflect-metadataをバンドルすると、ESMの@nestjs/commonが行う`import 'reflect-metadata'`の評価が
		// デコレーター適用より後ろへずれ、`Reflect.getOwnMetadata is not a function`で落ちる経路がある（cli.jsなど）
		// externalにしてNode本来のESM評価順で読み込ませる
		'reflect-metadata',
		'class-transformer',
		'class-validator',
		/^@sentry\/.*/,
		/^@sentry-internal\/.*/,
		// @nestjs/coreはmicroservices / websocketsをoptional peerとして動的importするが、
		// Misskeyはどちらも使わないためインストールしていない
		/^@nestjs\/(?:microservices|websockets)(?:\/.*)?$/,
		'mock-aws-s3',
		'aws-sdk',
		'nock',
		'sharp',
		'jsdom',
		're2',
		'ipaddr.js',
		'file-type',
		// バンドルするとSentryの自動計装が正しく行われなくなるため外しておく
		'pg',
	];

	const define: Record<string, string> = {
		'_PREBUILT_OPENAPI_': JSON.stringify(!isWatchMode),
		// Summalyのバージョンを埋め込む
		'_SUMMALY_VERSION_': JSON.stringify(summalyVersion),
	};

	if (isE2E) {
		return {
			input: ['./test-server/entry.ts', openApiEntry],
			platform: 'node',
			tsconfig: './test-server/tsconfig.json',
			plugins: [
				endpointRegistryPlugin(),
				prebuildOpenApiPlugin(),
				esmShimPlugin(),
			],
			transform: {
				define,
			},
			output: {
				keepNames: true,
				sourcemap: true,
				// メモリ使用量削減に貢献するが、関数や正規表現のソース文字列がエスケープ表記になる
				// それらに依存する処理が入った場合はここを疑うと良い
				// https://rolldown.rs/reference/Interface.OutputOptions#charset
				charset: 'ascii',
				dir: './built-test',
				cleanDir: true,
				format: 'esm',
			},
			experimental: {
				nativeMagicString: true,
			},
			// node_modulesまでバンドルしてしまうとカバレッジの収集に時間がかかるので全部外す
			external: allExternalModulesRegex,
		};
	} else {
		return {
			input: [
				'./src/boot/entry.ts',
				'./src/boot/cli.ts',
				'./src/config.ts',
				'./src/postgres.ts',
				openApiEntry,
			],
			platform: 'node',
			tsconfig: true,
			plugins: [
				endpointRegistryPlugin(),
				(isWatchMode ? undefined : prebuildOpenApiPlugin()),
				esmShimPlugin(),
				(isWatchMode ? backendDevServerPlugin() : undefined),
				(isWatchMode ? undefined : awsSdkEsmPlugin()),
				(isWatchMode ? undefined : bullmqEsmPlugin()),
				(isWatchMode ? undefined : typeormPostgresPlugin()),
				(isWatchMode ? undefined : webAuthnEsmPlugin()),
				(isWatchMode ? undefined : thirdPartyNoticesPlugin()),
			],
			transform: {
				define,
			},
			output: {
				keepNames: true,
				minify: !isWatchMode,
				// ライセンス表記は別ファイルに集約し、コメント中の非ASCII文字も取り除く
				comments: isWatchMode,
				sourcemap: isWatchMode,
				// メモリ使用量削減に貢献するが、関数や正規表現のソース文字列がエスケープ表記になる
				// それらに依存する処理が入った場合はここを疑うと良い
				// https://rolldown.rs/reference/Interface.OutputOptions#charset
				charset: isWatchMode ? 'utf8' : 'ascii',
				dir: './built',
				cleanDir: !isWatchMode,
				format: 'esm',
			},
			watch: {
				include: ['src/**/*.{ts,js,mjs,cjs,tsx,json}'],
				clearScreen: false,
			},
			experimental: {
				nativeMagicString: true,
			},
			// ビルドの高速化のために、watchモードのときは外部モジュールは全てバンドルしないようにする
			external: isWatchMode ? allExternalModulesRegex : externalModules,
		};
	}
});
