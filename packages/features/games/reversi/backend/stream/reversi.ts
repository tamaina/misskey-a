/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import { Inject, Injectable, Scope } from '@nestjs/common';
import type { JsonObject } from '@features/runtime/backend/formatting/json-value.js';
import Channel, { type ChannelRequest } from '@features/api/backend/transport/stream/channel.js';
import { REQUEST } from '@nestjs/core';

@Injectable({ scope: Scope.TRANSIENT })
export class ReversiChannel extends Channel {
	private readonly onEvent = this.send.bind(this);

	public readonly chName = 'reversi';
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
		this.subscriber.on(`reversiStream:${this.user!.id}`, this.onEvent);
	}

	public dispose() {
		// Unsubscribe events
		this.subscriber.off(`reversiStream:${this.user!.id}`, this.onEvent);
	}
}
