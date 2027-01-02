import { defineConfig, configDefaults } from 'vitest/config';

export default defineConfig({
	test: {
		include: ['test/**/*.ts'],
		typecheck: {
			enabled: true,
			include: ['test-d/**/*.ts'],
			tsconfig: './test-d/tsconfig.json',
		},
		coverage: {
			exclude: [
				...configDefaults.coverage.exclude!,
				'src/autogen/**/*',
				'generator/**/*',
				'built/**/*',
				'test-d/**/*',
				'build.js',
			],
		},
	},
});
