/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import * as Misskey from 'misskey-js';
import { computed, shallowRef, ref, watch } from 'vue';
import MkEmojiPickerDialog from '@/components/MkEmojiPickerDialog.vue';
import { popup } from '@/os.js';
import { prefer } from '@/preferences.js';

type ReactionPickerSession = {
	anchorElement: HTMLElement | null;
	targetNote: Misskey.entities.Note | null;
	onChosen?: (reaction: string) => void;
	onClosed?: () => void;
};

class ReactionPicker {
	private readonly reactionsRef = ref<string[]>([]);
	private readonly session = shallowRef<ReactionPickerSession | null>(null);
	private readonly showing = ref(false);
	private mounted = false;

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
		const previousSession = this.session.value;
		this.session.value = { anchorElement, targetNote, onChosen, onClosed };
		this.showing.value = true;

		if (!this.mounted) this.mount();

		// 閉じるアニメーション中に開き直した場合、前回の closed は発火しない
		previousSession?.onClosed?.();
	}

	private mount() {
		// defineAsyncComponentはiOS等でユーザーアクティベーションが失われてfocusが効かなくなるため使用不可
		popup(MkEmojiPickerDialog, {
			anchorElement: computed(() => this.session.value?.anchorElement ?? null),
			pinnedEmojis: this.reactionsRef,
			asReactionPicker: true,
			targetNote: computed(() => this.session.value?.targetNote ?? null),
			manualShowing: this.showing,
			choseAndClose: false,
		}, {
			done: (reaction: string) => {
				if (!this.showing.value) return;
				this.showing.value = false;
				this.session.value?.onChosen?.(reaction);
			},
			close: () => {
				this.showing.value = false;
			},
			closed: () => {
				if (this.showing.value) return;
				const session = this.session.value;
				this.session.value = null;
				session?.onClosed?.();
			},
		});
		this.mounted = true;
	}
}

export const reactionPicker = new ReactionPicker();
