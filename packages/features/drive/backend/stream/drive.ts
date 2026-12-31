/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import { Inject, Injectable, Scope } from '@nestjs/common';
import type { JsonObject } from '@features/runtime/backend/formatting/json-value.js';
import type { EventTypesToEventPayload, DriveEventTypes } from '@features/runtime/backend/services/GlobalEventPublishService.js';
import Channel, { type ChannelRequest } from '@features/api/backend/transport/stream/channel.js';
import { REQUEST } from '@nestjs/core';

@Injectable({ scope: Scope.TRANSIENT })
export class DriveChannel extends Channel {
	public readonly chName = 'drive';
	public static shouldShare = true;
	public static requireCredential = true as const;
	public static kind = 'read:account';

	constructor(
		@Inject(REQUEST)
		request: ChannelRequest,
	) {
		super(request);
	}

	public async init(params: JsonObject) {
		// Subscribe drive stream
		this.subscriber.on(`driveStream:${this.user!.id}`, this.onData);
	}

	private readonly onData = async (data: EventTypesToEventPayload<DriveEventTypes>) => {
		this.send(data);
	};

	public dispose() {
		this.subscriber.off(`driveStream:${this.user?.id}`, this.onData);
	}
}
