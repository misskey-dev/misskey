/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import { shallowRef, ref, watch } from 'vue';
import { popup, popupAsyncWithDialog } from '@/os.js';
import { prefer } from '@/preferences.js';
import { mkEmojiPickerDialogLoader } from '@/utility/component-loaders/MkEmojiPickerDialog.js';

/**
 * 絵文字ピッカーを表示する。
 * 類似の機能として{@link ReactionPicker}が存在しているが、この機能とは動きが異なる。
 * 投稿フォームなどで絵文字を選択する時など、絵文字ピックアップ後でもダイアログが消えずに残り、
 * 一度表示したダイアログを連続で使用できることが望ましいシーンでの利用が想定される。
 */
class EmojiPicker {
	private emojisRef = ref<string[]>([]);
	private isLoading = false;

	constructor() {
		// nop
	}

	public init() {
		watch([prefer.r.emojiPaletteForMain, prefer.r.emojiPalettes], ([newId, newPalettes]) => {
			this.emojisRef.value = newId == null ? newPalettes[0].emojis : newPalettes.find(palette => palette.id === newId)?.emojis ?? [];
		}, {
			immediate: true,
		});
	}

	public show(
		anchorElement: HTMLElement,
		onChosen?: (emoji: string) => void,
		onClosed?: () => void,
	) {
		// 読み込み待ちの間に連打されると、複数のピッカーが開いてしまうため
		if (this.isLoading) return;

		const anchorRef = shallowRef(anchorElement);

		const props = {
			anchorElement: anchorRef,
			pinnedEmojis: this.emojisRef,
			asReactionPicker: false,
			choseAndClose: false,
		};
		let dispose = () => {};
		const events = {
			done: (emoji: string) => {
				if (onChosen) onChosen(emoji);
			},
			closed: () => {
				if (onClosed) onClosed();
				dispose();
			},
		};

		// 読み込みを待つとiOS等でユーザーアクティベーションが失われてfocusが効かなくなるため、先読み済みなら同期的に開く
		const loaded = mkEmojiPickerDialogLoader.loaded.value;
		if (loaded != null) {
			dispose = popup(loaded, props, events).dispose;
			return;
		}

		this.isLoading = true;
		popupAsyncWithDialog(mkEmojiPickerDialogLoader.load(), props, events).then(result => {
			dispose = result.dispose;
		}, err => {
			// エラーダイアログはpopupAsyncWithDialogが表示する。呼び出し元の後始末が行われるように、閉じた場合と同じ扱いにする
			console.error('Failed to load emoji picker:', err);
			onClosed?.();
		}).finally(() => {
			this.isLoading = false;
		});
	}
}

export const emojiPicker = new EmojiPicker();
