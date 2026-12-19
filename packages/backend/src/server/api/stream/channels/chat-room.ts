/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import { Inject, Injectable, Scope } from '@nestjs/common';
import { DI } from '@/di-symbols.js';
import { bindThis } from '@/decorators.js';
import type { GlobalEvents } from '@/core/GlobalEventService.js';
import type { JsonObject } from '@/misc/json-value.js';
import { ChatService } from '@/core/ChatService.js';
import Channel, { type ChannelRequest } from '../channel.js';
import { REQUEST } from '@nestjs/core';
import type { ChatRoomsRepository, MiChatRoom } from '@/models/_.js';

// 接続後にモデレーター権限の剥奪などで閲覧できなくなった場合に備え、イベント受信時にこの間隔で閲覧権限を確認し直す
const PERMISSION_RECHECK_INTERVAL = 1000 * 30;

@Injectable({ scope: Scope.TRANSIENT })
export class ChatRoomChannel extends Channel {
	public readonly chName = 'chatRoom';
	public static shouldShare = false;
	public static requireCredential = true as const;
	public static kind = 'read:chat';
	private roomId: string;
	private room: MiChatRoom;
	private permissionCheckedAt = 0;
	private permissionCheck: Promise<boolean> | null = null;

	constructor(
		@Inject(REQUEST)
		request: ChannelRequest,

		@Inject(DI.chatRoomsRepository)
		private chatRoomsRepository: ChatRoomsRepository,

		private chatService: ChatService,
	) {
		super(request);
	}

	@bindThis
	public async init(params: JsonObject): Promise<boolean> {
		if (typeof params.roomId !== 'string') return false;
		if (!this.user) return false;

		this.roomId = params.roomId;

		const room = await this.chatRoomsRepository.findOneBy({
			id: this.roomId,
		});

		if (room == null) return false;
		if (!(await this.chatService.hasPermissionToViewRoomTimeline(this.user.id, room))) return false;

		this.room = room;
		this.permissionCheckedAt = Date.now();

		this.subscriber.on(`chatRoomStream:${this.roomId}`, this.onEvent);

		return true;
	}

	@bindThis
	private async onEvent(data: GlobalEvents['chatRoom']['payload']) {
		// 自分の所属が変わったときは、閲覧権限を確認し直す
		if (data.type === 'internalMembershipUpdated') {
			if (data.body.userId === this.user!.id && !(await this.checkPermission())) {
				this.connection.disconnectChannel(this.id);
			}
			return;
		}

		// クライアントに転送するのはメッセージ・リアクションのイベントのみ
		if (data.type === 'message' || data.type === 'deleted' || data.type === 'react' || data.type === 'unreact') {
			if (!(await this.hasPermission())) {
				this.connection.disconnectChannel(this.id);
				return;
			}

			this.send(data);
		}
	}

	@bindThis
	private hasPermission(): Promise<boolean> | boolean {
		if (this.permissionCheck != null) return this.permissionCheck;
		if (Date.now() - this.permissionCheckedAt < PERMISSION_RECHECK_INTERVAL) return true;

		this.permissionCheck = this.checkPermission().finally(() => {
			this.permissionCheck = null;
		});
		return this.permissionCheck;
	}

	@bindThis
	private async checkPermission(): Promise<boolean> {
		try {
			const permitted = await this.chatService.hasPermissionToViewRoomTimeline(this.user!.id, this.room);
			this.permissionCheckedAt = Date.now();
			return permitted;
		} catch {
			// 一時的なエラーで切断しないよう、次のイベント受信時に確認し直す
			return true;
		}
	}

	@bindThis
	public onMessage(type: string, body: any) {
		switch (type) {
			case 'read':
				if (this.roomId) {
					this.chatService.readRoomChatMessage(this.user!.id, this.roomId);
				}
				break;
		}
	}

	@bindThis
	public dispose() {
		this.subscriber.off(`chatRoomStream:${this.roomId}`, this.onEvent);
	}
}
