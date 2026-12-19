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
	private permissionCheck: Promise<boolean | null> | null = null;
	private disposed = false;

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
			if (data.body.userId !== this.user!.id) return;

			const permitted = await this.recheckPermission();

			// 確認中に切断されていれば何もしない (同じ ID で接続し直したチャンネルを切断しないため)
			if (this.disposed) return;

			if (permitted === false) {
				this.connection.disconnectChannel(this.id);
			}
			return;
		}

		// クライアントに転送するのはメッセージ・リアクションのイベントのみ
		if (data.type === 'message' || data.type === 'deleted' || data.type === 'react' || data.type === 'unreact') {
			const permitted = await this.hasPermission();

			// 権限の確認中に切断されていれば送らない
			if (this.disposed) return;

			if (permitted === false) {
				this.connection.disconnectChannel(this.id);
				return;
			}

			// 権限を確認できなかった場合は、切断せずにこのイベントだけ送らない
			if (permitted === null) return;

			this.send(data);
		}
	}

	@bindThis
	private hasPermission(): Promise<boolean | null> | boolean {
		if (this.permissionCheck != null) return this.permissionCheck;
		if (Date.now() - this.permissionCheckedAt < PERMISSION_RECHECK_INTERVAL) return true;

		return this.recheckPermission();
	}

	/**
	 * 確認済みの結果を使わずに閲覧権限を確認し直す。確認が終わるまでは、届いたイベントもその結果を待つ
	 */
	@bindThis
	private recheckPermission(): Promise<boolean | null> {
		const check: Promise<boolean | null> = this.checkPermission().finally(() => {
			if (this.permissionCheck === check) this.permissionCheck = null;
		});
		this.permissionCheck = check;
		return check;
	}

	/**
	 * 閲覧権限を確認する。確認できなかった場合は null を返す
	 */
	@bindThis
	private async checkPermission(): Promise<boolean | null> {
		try {
			const permitted = await this.chatService.hasPermissionToViewRoomTimeline(this.user!.id, this.room);
			this.permissionCheckedAt = Date.now();
			return permitted;
		} catch {
			// 一時的なエラーで切断しないよう、次のイベント受信時に確認し直す
			this.permissionCheckedAt = 0;
			return null;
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
		this.disposed = true;
		this.subscriber.off(`chatRoomStream:${this.roomId}`, this.onEvent);
	}
}
