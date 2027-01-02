/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import * as Misskey from 'misskey-js';
import { shallowRef, ref, watch } from 'vue';
import { popup, popupAsyncWithDialog } from '@/os.js';
import { prefer } from '@/preferences.js';
import { mkEmojiPickerDialogLoader } from '@/utility/component-loaders/MkEmojiPickerDialog.js';

class ReactionPicker {
	private reactionsRef = ref<string[]>([]);
	private anchorElement = shallowRef<HTMLElement | null>(null);
	private targetNote = shallowRef<Misskey.entities.Note | null>(null);
	private showing = ref(false);
	private registered = false;
	private onChosen?: (reaction: string) => void;
	private onClosed?: () => void;

	public init() {
		watch([prefer.r.emojiPaletteForReaction, prefer.r.emojiPalettes], ([newId, newPalettes]) => {
			this.reactionsRef.value = newId == null ? newPalettes[0].emojis : newPalettes.find(palette => palette.id === newId)?.emojis ?? [];
		}, {
			immediate: true,
		});
	}

	public show(
		anchorElement: HTMLElement | null,
		targetNote: Misskey.entities.Note | null,
		onChosen?: (reaction: string) => void,
		onClosed?: () => void,
	) {
		const onPreviousClosed = this.onClosed;
		this.anchorElement.value = anchorElement;
		this.targetNote.value = targetNote;
		this.onChosen = onChosen;
		this.onClosed = onClosed;
		this.showing.value = true;

		if (!this.registered) {
			this.registerPopup();
			this.registered = true;
		}

		// 閉じるアニメーション中に開き直すと、前回の closed が発火しないことがある
		onPreviousClosed?.();
	}

	private registerPopup() {
		const props = {
			anchorElement: this.anchorElement,
			pinnedEmojis: this.reactionsRef,
			asReactionPicker: true,
			targetNote: this.targetNote,
			manualShowing: this.showing,
		};
		const events = {
			done: (reaction: string) => {
				if (this.showing.value) this.onChosen?.(reaction);
			},
			close: () => {
				this.showing.value = false;
				this.onChosen = undefined;
			},
			closed: () => {
				if (this.showing.value) return;
				const callback = this.onClosed;
				this.onClosed = undefined;
				this.anchorElement.value = null;
				callback?.();
			},
		};

		// 読み込みを待つとiOS等でユーザーアクティベーションが失われてfocusが効かなくなるため、先読み済みなら同期的に開く
		const loaded = mkEmojiPickerDialogLoader.loaded.value;
		if (loaded != null) {
			popup(loaded, props, events);
			return;
		}

		popupAsyncWithDialog(mkEmojiPickerDialogLoader.load(), props, events).catch(err => {
			// エラーダイアログはpopupAsyncWithDialogが表示する。次に開くときに再試行できるように、開く前の状態に戻す
			console.error('Failed to load reaction picker:', err);
			this.registered = false;
			events.close();
			events.closed();
		});
	}
}

export const reactionPicker = new ReactionPicker();
