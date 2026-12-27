import { availableParallelism } from 'node:os';
import { defineConfig, mergeConfig } from 'vitest/config';
import { baseConfig } from './vitest.config.js';

// 共有DBを初期化しないテストだけを並列実行する。新しいテストは既定で直列実行。
const parallel = [
	'test/unit/{ApDbResolver,ApInbox,ApMfm,Clip,InboxProcessor,Mfm,Page,S3,SensitiveMediaDetection,UserFollowing,WebAuthn}Service.ts',
	'test/unit/{QueueModule,ap-request,extract-mentions,html-to-plain-text,http-response-body,insert-one,telemetry-registry,third-party-notices}.ts',
	'test/unit/boot/{process-error-handler,shutdown-handler}.ts',
	'test/unit/logging/{BootstrapConsoleBackend,JsonConsoleBackend,LogManager,LogNormalizer,Logger,NestLogger,PrettyConsoleBackend,logging-runtime}.ts',
	'test/unit/misc/{cache,check-word-mute,correct-filename,extract-custom-emojis-from-mfm,extract-urls-for-keyword-check,gen-identicon,hpagent-proxy}.ts',
	'test/unit/misc/{id,is-renote,loader,others,parse-untrusted-html,re2-cache,safe-decode-uri-component,should-hide-note-by-time}.ts',
	'test/unit/misc/{should-require-follow-approval-by-account-age,slice-code-points,ulid,zip}.ts',
	'test/unit/entities/{Channel,Page}EntityService.ts',
	'test/unit/core/telemetry/adapters/SentryTelemetryAdapter.ts',
	'test/unit/queue/queue-job-runner.ts',
	'test/unit/server/{ApiCallService,ApiServerService,http-access-log,negotiate-media-type}.ts',
	'test/unit/server/api/{ApiCallService,AuthenticateService,SigninApiService,endpoint-base}.ts',
	'test/unit/server/api/endpoints/{channels/update,fetch-rss}.ts',
	'test/unit/server/api/stream/{Connection,StreamingApiServerService,StreamingChannelFanout}.ts',
	'src/server/api/endpoints/{notes/create,users/show}.test.ts',
];

export default mergeConfig(
	baseConfig,
	defineConfig({
		test: {
			globalSetup: './test/setup.unit.ts',
			environment: './test/environment.unit.ts',
			maxWorkers: Math.min(4, availableParallelism()),
			projects: [
				{
					extends: true,
					test: { name: 'parallel', include: parallel },
				},
				{
					extends: true,
					test: {
						name: 'serial',
						include: ['test/unit/**/*.ts', 'src/**/*.test.ts'],
						exclude: parallel,
						fileParallelism: false,
					},
				},
			],
		},
	}),
);
