/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import { Inject, Injectable, Scope } from '@nestjs/common';
import type { JsonObject } from '@/misc/json-value.js';
import type { EventTypesToEventPayload, AdminEventTypes } from '@/core/GlobalEventPublishService.js';
import Channel, { type ChannelRequest } from '../channel.js';
import { REQUEST } from '@nestjs/core';

@Injectable({ scope: Scope.TRANSIENT })
export class AdminChannel extends Channel {
	public readonly chName = 'admin';
	public static shouldShare = true;
	public static requireCredential = true as const;
	public static requireModerator = true;
	public static kind = 'read:admin:stream';

	constructor(
		@Inject(REQUEST)
		request: ChannelRequest,
	) {
		super(request);
	}

	public async init(params: JsonObject) {
		// Subscribe admin stream
		this.subscriber.on(`adminStream:${this.user!.id}`, this.onData);
	}

	private readonly onData = async (data: EventTypesToEventPayload<AdminEventTypes>) => {
		this.send(data);
	};

	public dispose() {
		this.subscriber.off(`adminStream:${this.user?.id}`, this.onData);
	}
}
