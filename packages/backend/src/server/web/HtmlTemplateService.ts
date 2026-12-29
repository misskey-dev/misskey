/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import { resolve } from 'node:path';
import { promises as fsp } from 'node:fs';
import { languages } from 'i18n/const';
import { Injectable, Inject } from '@nestjs/common';
import { DI } from '@/di-symbols.js';
import { bindThis } from '@/decorators.js';
import { htmlSafeJsonStringify } from '@/misc/json-stringify-html-safe.js';
import { MetaEntityService } from '@/core/entities/MetaEntityService.js';
import type { OnModuleInit } from '@nestjs/common';
import type { Config } from '@/config.js';
import type { MiMeta } from '@/models/Meta.js';
import type { FastifyReply } from 'fastify';
import type { Manifest, ManifestChunk } from 'vite';
import type { CommonData, ViteFiles } from './views/_.js';

type Bootloaders = Pick<CommonData, 'frontendBootloaderJs' | 'frontendBootloaderCss' | 'frontendEmbedBootloaderJs' | 'frontendEmbedBootloaderCss'>;

@Injectable()
export class HtmlTemplateService implements OnModuleInit {
	private frontendAssetsReady?: Promise<void>;
	private readonly frontendViteBuilt: string;
	private readonly frontendEmbedViteBuilt: string;
	private readonly frontendBootloaderBuilt: string;
	private bootloaders: Bootloaders | null = null;
	public frontendViteFiles: ViteFiles | null = null;
	public frontendEmbedViteFiles: ViteFiles | null = null;

	constructor(
		@Inject(DI.config)
		private config: Config,

		@Inject(DI.meta)
		private meta: MiMeta,

		private metaEntityService: MetaEntityService,
	) {
		this.frontendViteBuilt = resolve(this.config.rootDir, 'built/_frontend_vite_');
		this.frontendEmbedViteBuilt = resolve(this.config.rootDir, 'built/_frontend_embed_vite_');
		this.frontendBootloaderBuilt = resolve(this.config.rootDir, 'built/_frontend_bootloader_');
	}

	@bindThis
	public async onModuleInit() {
		// ブートローダーが無いとクライアントが一切起動しないため、本番では起動時に読み込んで欠落を検知する
		if (process.env.NODE_ENV === 'production') {
			this.bootloaders = await this.loadBootloaders();
		}
	}

	@bindThis
	private async readBootloaderFile(path: string): Promise<string | null> {
		try {
			return await fsp.readFile(resolve(this.frontendBootloaderBuilt, path), 'utf-8');
		} catch (error) {
			// バックエンドのみビルドしてテストする場合がある
			if (process.env.NODE_ENV === 'test') return null;
			throw new Error(`Failed to load the frontend bootloader (${path}). Did you build the frontend-bootloader package?`, { cause: error });
		}
	}

	@bindThis
	private async loadBootloaders(): Promise<Bootloaders> {
		const [
			frontendBootloaderJs,
			frontendBootloaderCss,
			frontendEmbedBootloaderJs,
			frontendEmbedBootloaderCss,
		] = await Promise.all([
			this.readBootloaderFile('frontend/boot.js'),
			this.readBootloaderFile('frontend/style.css'),
			this.readBootloaderFile('embed/boot.js'),
			this.readBootloaderFile('embed/style.css'),
		]);

		return {
			frontendBootloaderJs,
			frontendBootloaderCss,
			frontendEmbedBootloaderJs,
			frontendEmbedBootloaderCss,
		};
	}

	// 初期ロードで読み込むべきファイルのパスを収集する。
	// See https://ja.vite.dev/guide/backend-integration
	@bindThis
	private collectViteAssetFiles(manifest: Manifest): ViteFiles {
		const entryFile = Object.values(manifest).find(chunk => chunk.isEntry && chunk.name === 'entry');
		if (!entryFile) return {
			entryJs: null,
			css: [],
			modulePreloads: [],
		};

		const cssFiles = new Set(entryFile.css);
		const modulePreloads = new Set<string>();

		function collectImports(chunk: ManifestChunk) {
			for (const importId of chunk.imports ?? []) {
				const imported = manifest[importId];
				if (!imported || imported === entryFile || modulePreloads.has(imported.file)) continue;
				// Vite の manifest 生成後に LocaleInliner が翻訳を埋め込むため、辞書全体は先読みしない
				if (imported.name === 'i18n') continue;

				modulePreloads.add(imported.file);
				for (const css of imported.css ?? []) cssFiles.add(css);
				collectImports(imported);
			}
		}

		collectImports(entryFile);

		return {
			entryJs: entryFile.file,
			css: Array.from(cssFiles),
			modulePreloads: Array.from(modulePreloads),
		};
	}

	@bindThis
	private async prepareFrontendAssets() {
		let feViteManifest: Manifest | null = null;
		let embedFeViteManifest: Manifest | null = null;

		if (this.config.frontendManifestExists) {
			const manifestContent = await fsp.readFile(resolve(this.frontendViteBuilt, 'manifest.json'), 'utf-8').catch(() => null);
			feViteManifest = manifestContent ? JSON.parse(manifestContent) : null;
		}

		if (this.config.frontendEmbedManifestExists) {
			const manifestContent = await fsp.readFile(resolve(this.frontendEmbedViteBuilt, 'manifest.json'), 'utf-8').catch(() => null);
			embedFeViteManifest = manifestContent ? JSON.parse(manifestContent) : null;
		}

		if (feViteManifest != null) {
			this.frontendViteFiles = this.collectViteAssetFiles(feViteManifest);
		}

		if (embedFeViteManifest != null) {
			this.frontendEmbedViteFiles = this.collectViteAssetFiles(embedFeViteManifest);
		}
	}

	@bindThis
	public async getCommonData(): Promise<CommonData> {
		await (this.frontendAssetsReady ??= this.prepareFrontendAssets().catch(error => {
			this.frontendAssetsReady = undefined;
			throw error;
		}));

		return {
			version: this.config.version,
			config: this.config,
			langs: [...languages],
			instanceName: this.meta.name ?? 'Misskey',
			icon: this.meta.iconUrl,
			appleTouchIcon: this.meta.app512IconUrl,
			themeColor: this.meta.themeColor,
			serverErrorImageUrl: this.meta.serverErrorImageUrl ?? 'https://xn--931a.moe/assets/error.jpg',
			infoImageUrl: this.meta.infoImageUrl ?? 'https://xn--931a.moe/assets/info.jpg',
			notFoundImageUrl: this.meta.notFoundImageUrl ?? 'https://xn--931a.moe/assets/not-found.jpg',
			instanceUrl: this.config.url,
			metaJson: htmlSafeJsonStringify(await this.metaEntityService.packDetailed(this.meta)),
			now: Date.now(),
			federationEnabled: this.meta.federation !== 'none',
			frontendViteFiles: this.frontendViteFiles,
			frontendEmbedViteFiles: this.frontendEmbedViteFiles,
			// 本番以外ではwatchによる再ビルドを反映するため毎回読み直す
			...(this.bootloaders ?? await this.loadBootloaders()),
		};
	}

	public static async replyHtml(reply: FastifyReply, html: string | Promise<string>) {
		reply.header('Content-Type', 'text/html; charset=utf-8');
		const _html = await html;
		return reply.send(_html);
	}
}
