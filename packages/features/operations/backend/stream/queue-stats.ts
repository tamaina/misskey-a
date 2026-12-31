/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import Xev from 'xev';
import type { GlobalEvents } from '@features/runtime/backend/services/GlobalEventPublishService.js';
import { Inject, Injectable, Scope } from '@nestjs/common';
import { bindThis } from '@features/runtime/backend/decorators.js';
import { isJsonObject } from '@features/runtime/backend/formatting/json-value.js';
import type { JsonObject, JsonValue } from '@features/runtime/backend/formatting/json-value.js';
import Channel, { type ChannelRequest } from '@features/api/backend/transport/stream/channel.js';
import { REQUEST } from '@nestjs/core';

const ev = new Xev();

@Injectable({ scope: Scope.TRANSIENT })
export class QueueStatsChannel extends Channel {
	public readonly chName = 'queueStats';
	public static shouldShare = true;
	public static requireCredential = true as const;
	public static requireModerator = true;
	public static kind = 'read:admin:queue';
	private disposed = false;
	private readonly pendingLogs = new Map<(statsLog: JsonValue) => void, string>();

	constructor(
		@Inject(REQUEST)
		request: ChannelRequest,
	) {
		super(request);
		//this.onStats = this.onStats.bind(this);
		//this.onMessage = this.onMessage.bind(this);
	}

	@bindThis
	public async init(params: JsonObject) {
		if (this.connection.isNativeOutput) {
			this.subscriber.on('statisticsStream:queueStats', this.onNativeStats);
		} else {
			ev.addListener('queueStats', this.onStats);
		}
	}

	@bindThis
	private onNativeStats(message: GlobalEvents['statistics']['payload']) {
		this.onStats(message.body);
	}

	@bindThis
	private onStats(stats: JsonObject) {
		this.send('stats', stats);
	}

	@bindThis
	public onMessage(type: string, body: JsonValue) {
		if (this.disposed) return;
		switch (type) {
			case 'requestLog': {
				if (!isJsonObject(body)) return;
				if (typeof body.id !== 'string') return;
				if (typeof body.length !== 'number') return;
				const event = `queueStatsLog:${body.id}`;
				const onLog = (statsLog: JsonValue) => {
					this.pendingLogs.delete(onLog);
					if (!this.disposed) this.send('statsLog', statsLog);
				};
				this.pendingLogs.set(onLog, event);
				ev.once(event, onLog);
				ev.emit('requestQueueStatsLog', {
					id: body.id,
					length: body.length,
				});
				break;
			}
		}
	}

	@bindThis
	public dispose() {
		this.disposed = true;
		for (const [listener, event] of this.pendingLogs) ev.removeListener(event, listener);
		this.pendingLogs.clear();
		if (this.connection.isNativeOutput) {
			this.subscriber.off('statisticsStream:queueStats', this.onNativeStats);
		} else {
			ev.removeListener('queueStats', this.onStats);
		}
	}
}
