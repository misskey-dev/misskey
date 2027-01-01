/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */

/** 公開する Linux イメージ。両方の起動試験を通過してからタグを更新する。 */
export type PlatformDigests = {
	amd64: string;
	arm64: string;
};

/** Buildx の検査結果のうち、配布対象の照合に使う項目。 */
export type ImageIndex = {
	manifest: {
		manifests: {
			platform?: { os: string; architecture: string };
			digest: string;
		}[];
	};
	images: Record<string, {
		config: {
			Labels: Record<string, string>;
			Env: string[];
		};
	}>;
};

export type Registry = {
	resolve(tag: string): string | null;
	inspect(digest: string): ImageIndex;
	create(tag: string, digests: string[]): void;
};

export type ReleaseInput = {
	tag: string;
	sha: string;
	nodeVersion: string;
	rebuild: boolean;
};

/** 準備時に記録した配布状況。タグを更新する直前に再照合する。 */
export type ReleasePlan = ReleaseInput & {
	/** Misskey のバージョンタグが指すイメージ。初回公開時は null。 */
	current: { digest: string; nodeVersion: string } | null;
	/** 更新先の固定イメージ。存在する場合は再ビルドせず、同じ内容で起動試験をやり直す。 */
	target: { digest: string; parts: PlatformDigests } | null;
};
