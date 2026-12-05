/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import { defineAsyncComponent, h } from 'vue';
import type { AsyncComponentLoader, Component, FunctionalComponent } from 'vue';
import MkLoading from '@/pages/_loading_.vue';
import MkError from '@/pages/_error_.vue';

const MkSectionError: FunctionalComponent<{ error?: Error }> = (props) => h(MkError, { error: props.error, asSection: true });
MkSectionError.props = ['error'];
// 読み込もうとしたコンポーネント向けの props/attrs がエラー表示に流れないようにする
MkSectionError.inheritAttrs = false;

/**
 * ルーティングされるページを非同期に読み込む。
 * 読み込みに失敗した場合 (クライアントの更新後に古いチャンクが取得できなくなった場合など) はエラーページを表示する
 */
export function defineAsyncPage(loader: AsyncComponentLoader) {
	return defineAsyncComponent({
		loader,
		loadingComponent: MkLoading,
		errorComponent: MkError,
	});
}

/**
 * ページ内のタブなど、ページの主要な領域を非同期に読み込む。
 * 読み込みに失敗した場合はその領域にエラーを表示する (ページのタイトル等は書き換えない)
 */
export function defineAsyncPageSection<T extends Component>(loader: AsyncComponentLoader<T>): T {
	return defineAsyncComponent({
		loader,
		loadingComponent: MkLoading,
		errorComponent: MkSectionError,
	});
}
