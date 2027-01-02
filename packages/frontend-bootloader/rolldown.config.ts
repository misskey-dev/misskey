import { join } from 'node:path';
import { defineConfig } from 'rolldown';
import { bootloaderAssetsPlugin } from './lib/bootloader-assets.ts';

// 成果物はバックエンドがHTMLに直接埋め込んで配信する (HtmlTemplateService)。
// フロントエンドのビルドは開始時に自身の出力先を削除するため、出力先は独立させておく
const outputRoot = join(import.meta.dirname, '../../built/_frontend_bootloader_');

export default defineConfig((args) => {
	const isWatchMode = args.watch != null && args.watch !== 'false';

	return ['frontend', 'embed'].map(name => ({
		input: { boot: join(import.meta.dirname, 'src', name, 'boot.ts') },
		platform: 'browser',
		// 開発時にViteの開発サーバーから読み込むエントリ
		external: ['/vite/src/_boot_.ts', '/embed_vite/src/boot.ts'],
		plugins: [
			bootloaderAssetsPlugin({
				style: join(import.meta.dirname, 'src', name, 'style.css'),
				minify: !isWatchMode,
			}),
		],
		transform: {
			// 本体が動かない古いブラウザでもエラー画面は出せるよう、本体のtargetより低くしておく
			target: 'es2020',
		},
		output: {
			dir: join(outputRoot, name),
			entryFileNames: '[name].js',
			// classic scriptとして埋め込むため、変数がグローバルスコープに漏れないようiifeにする
			format: 'iife',
			strict: true,
			minify: !isWatchMode,
		},
		watch: {
			clearScreen: false,
		},
	}));
});
