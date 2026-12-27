import { availableParallelism } from 'node:os';
import { defineConfig, mergeConfig } from 'vitest/config';
import { baseConfig } from './vitest.config.js';

// 共有DBなどに依存せず並列実行できるテストだけ、ファイル名で明示する。
const parallel = ['test/unit/**/*.parallel.test.ts', 'src/**/*.parallel.test.ts'];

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
