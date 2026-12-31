/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import { Inject, Injectable } from '@nestjs/common';
import type { OnApplicationBootstrap, OnApplicationShutdown } from '@nestjs/common';
import { MoreThan } from 'typeorm';
import { DI } from '@/di-symbols.js';
import type { WebhooksRepository } from '@features/persistence/backend/repositories/models.js';
import { IdService } from '@features/runtime/backend/services/IdService.js';
import { QueueService } from '@features/runtime/backend/services/QueueService.js';
import { GlobalEventSubscribeService, type GlobalEvent } from '@features/runtime/backend/services/GlobalEventSubscribeService.js';

function isObject(value: unknown): value is Record<string, unknown> {
	return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** Stateless restoration: every live event reads persisted, unexpired subscriptions. */
@Injectable()
export class AntennaEventSubscriptionService implements OnApplicationBootstrap, OnApplicationShutdown {
	private stopping = false;
	private listening = false;
	private unsubscribe: (() => void) | null = null;
	private subscribing: Promise<void> | null = null;
	private readonly pending = new Set<Promise<void>>();
	constructor(
		@Inject(DI.webhooksRepository) private readonly webhooks: WebhooksRepository,
		private readonly queue: QueueService,
		private readonly ids: IdService,
		private readonly globalEventSubscriber: GlobalEventSubscribeService,
	) { }

	private readonly onEvent = (event: GlobalEvent) => {
		if (this.stopping) return;
		const task = this.receiveEvent(event);
		this.pending.add(task);
		void task.then(() => this.pending.delete(task), () => {
			this.pending.delete(task);
			// No callback URLs, grant IDs, signing material or note bodies in logs.
			console.error('Antenna event enqueue failed');
		});
	};

	async onApplicationBootstrap(): Promise<void> {
		if (this.stopping || this.listening) return;
		this.listening = true;
		const subscribing = this.globalEventSubscriber.subscribe(this.onEvent, channel => channel.startsWith('antennaStream:')).then(unsubscribe => {
			if (this.stopping) unsubscribe();
			else this.unsubscribe = unsubscribe;
		});
		this.subscribing = subscribing.catch(() => {});
		try {
			await subscribing;
		} catch (err) {
			// 購読に失敗した場合は起動を失敗させる（listening のまま復旧不能にしない）
			this.listening = false;
			this.subscribing = null;
			throw err;
		}
	}

	async receive(data: string): Promise<void> {
		if (this.stopping) return;
		let parsed: unknown;
		try { parsed = JSON.parse(data); } catch { return; }
		if (!isObject(parsed) || typeof parsed.channel !== 'string' || !isObject(parsed.message)) return;
		await this.receiveEvent({ channel: parsed.channel, message: parsed.message } as GlobalEvent);
	}

	private async receiveEvent(event: GlobalEvent): Promise<void> {
		if (this.stopping) return;
		const message = event.message as unknown;
		if (typeof event.channel !== 'string' || !event.channel.startsWith('antennaStream:')
			|| !isObject(message) || message.type !== 'note' || !isObject(message.body)
			|| typeof message.body.id !== 'string') return;
		const antennaId = event.channel.slice('antennaStream:'.length);
		const noteId = message.body.id;
		if (!antennaId || antennaId.length > 32 || !noteId || noteId.length > 32) return;
		const createdAt = this.ids.parse(noteId).date.getTime();
		if (!Number.isFinite(createdAt)) return;
		const subscriptions = await this.webhooks.find({ where: { mode: 'mcp', active: true, mcpAntennaId: antennaId, mcpExpiresAt: MoreThan(new Date()) },
			select: { id: true, userId: true, mode: true, active: true, mcpAntennaId: true, mcpGeneration: true, mcpExpiresAt: true } });
		for (const subscription of subscriptions) {
			if (this.stopping) return;
			await this.queue.antennaWebhookDeliver(subscription, antennaId, noteId, createdAt);
		}
	}

	async onApplicationShutdown() {
		this.stopping = true;
		await this.subscribing;
		this.unsubscribe?.();
		this.unsubscribe = null;
		await Promise.allSettled([...this.pending]);
	}
}
