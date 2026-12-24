import { defineConfig, mergeConfig } from 'vitest/config';
import { baseConfig } from './vitest.config.js';

const shared = {
	globalSetup: './test/setup.unit.ts',
	environment: './test/environment.unit.ts',
};

// unit: PostgreSQL / Redis などの外部サービスに接続しないテスト。どの環境でも単体で実行できる
// integration: 実際の PostgreSQL / Redis に接続するテスト。テスト用 DB の内容を書き換える
// `--project unit` / `--project integration` で片方だけ実行できる
export default mergeConfig(
	baseConfig,
	defineConfig({
		test: {
			projects: [
				{
					extends: true,
					test: {
						...shared,
						name: 'unit',
						include: ['test/unit/**/*.ts', 'src/**/*.test.ts'],
						env: {
							// 設定ファイルを読もうとした時点で失敗させ、誤って実サービスへ接続するテストが紛れ込むのを防ぐ
							MISSKEY_CONFIG_YML: 'unit-tests-must-not-load-config.yml',
						},
						sequence: { groupOrder: 0 },
					},
				},
				{
					extends: true,
					test: {
						...shared,
						name: 'integration',
						include: ['test/integration/**/*.ts'],
						env: {
							MISSKEY_CONFIG_YML: 'test.yml',
						},
						sequence: { groupOrder: 1 },
					},
				},
			],
		},
	}),
);
