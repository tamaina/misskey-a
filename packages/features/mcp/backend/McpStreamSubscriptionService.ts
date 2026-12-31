/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */
import { Inject, Injectable } from '@nestjs/common';
import type { OnApplicationBootstrap, OnApplicationShutdown } from '@nestjs/common';
import { MoreThan, Not, IsNull } from 'typeorm';
import { DI } from '@/di-symbols.js';
import { QueueService } from '@features/runtime/backend/services/QueueService.js';
import { GlobalEventSubscribeService, type GlobalEvent } from '@features/runtime/backend/services/GlobalEventSubscribeService.js';
import { McpStreamAccessService } from './McpStreamAccessService.js';
import { acceptsSource, isMappedSourceChannel, reduceOccurrence } from './stream-catalog.js';
import { isJsonObject } from '@features/runtime/backend/formatting/json-value.js';
import type { WebhooksRepository } from '@features/persistence/backend/repositories/models.js';
import type { StreamOccurrence } from './stream-types.js';
import type { JsonValue } from '@features/runtime/backend/formatting/json-value.js';

/** Stateless restoration: startup listens, every future occurrence reads persisted rows. */
@Injectable()
export class McpStreamSubscriptionService implements OnApplicationBootstrap, OnApplicationShutdown {
	private stopping = false;
	private listening = false;
	private tail: Promise<void> = Promise.resolve();
	private pending = 0;
	private unsubscribe: (() => void) | null = null;
	private subscribing: Promise<void> | null = null;
	public dropped = 0;
	constructor(
		@Inject(DI.webhooksRepository) private readonly webhooks: WebhooksRepository,
		private readonly access: McpStreamAccessService, private readonly queue: QueueService,
		private readonly globalEventSubscriber: GlobalEventSubscribeService,
	) { }
	private readonly onEvent = (event: GlobalEvent) => {
		if (this.stopping) return;
		if (event.channel === 'internal') return;
		const { occurrenceId, createdAt } = event;
		if (typeof occurrenceId !== 'string' || typeof createdAt !== 'number') return;
		// Reduce to references before admission: the bounded FIFO and the size limit apply to the
		// reduced occurrence, so large packed publications (e.g. antenna notes) are never dropped for size.
		let source: StreamOccurrence | null;
		try {
			source = this.admitOccurrence({ id: occurrenceId, createdAt, channel: event.channel, message: event.message as JsonValue });
		} catch { this.dropped++; return; }
		if (source) this.enqueue(source);
	};
	private enqueue(source: StreamOccurrence) {
		// Bounded FIFO ingress. Overflow is best-effort loss, never unbounded memory.
		if (this.pending >= 32) { this.dropped++; return; }
		this.pending++;
		this.tail = this.tail.then(() => this.deliver(source)).catch(() => { this.dropped++; console.error('MCP stream enqueue failed'); }).finally(() => { this.pending--; });
	}
	async onApplicationBootstrap(): Promise<void> {
		if (this.stopping || this.listening) return;
		this.listening = true;
		const subscribing = this.globalEventSubscriber.subscribe(this.onEvent, isMappedSourceChannel).then(unsubscribe => {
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
	/** Parses one publication and strips it to native routing/hydration references (no packed content is retained). */
	admit(data: string): StreamOccurrence | null {
		if (this.stopping) return null;
		let parsed: JsonValue; try { parsed = JSON.parse(data); } catch { return null; }
		if (!isJsonObject(parsed) || typeof parsed.channel !== 'string' || typeof parsed.occurrenceId !== 'string' || typeof parsed.createdAt !== 'number' || parsed.message === undefined) return null;
		return this.admitOccurrence({ id: parsed.occurrenceId, createdAt: parsed.createdAt, channel: parsed.channel, message: parsed.message });
	}
	private admitOccurrence(occurrence: StreamOccurrence): StreamOccurrence | null {
		const source = reduceOccurrence(occurrence);
		if (!source) return null;
		if (Buffer.byteLength(JSON.stringify(source)) > 262144) { this.dropped++; return null; }
		return source;
	}
	async receive(data: string) {
		const source = this.admit(data);
		if (source) await this.deliver(source);
	}
	private async deliver(source: StreamOccurrence) {
		if (this.stopping) return;
		if (source.createdAt > Date.now() + 5000 || source.createdAt < Date.now() - 900000) return;
		// Page bounded reads; no process-local subscription registry or grants to restore.
		for (let skip = 0; !this.stopping; skip += 128) {
			const rows = await this.webhooks.find({ where: { mode: 'mcp', active: true, mcpStream: Not(IsNull()), mcpExpiresAt: MoreThan(new Date()) },
				order: { id: 'ASC' }, skip, take: 128 });
			for (const row of rows) {
				if (this.stopping) return;
				if (!row.mcpStream || !row.mcpGeneration || !acceptsSource(row.mcpStream, source.channel)) continue;
				try {
					const authorized = await this.access.authorize(row.id, row.userId, row.mcpGeneration, source);
					if (this.stopping) return;
					if (!authorized) continue;
					const result = await this.queue.streamWebhookDeliver(authorized.webhook, source);
					if (result === 'full') this.dropped++;
				} catch { this.dropped++; console.error('MCP stream subscription enqueue failed'); }
			}
			if (rows.length < 128) break;
		}
	}
	async onApplicationShutdown() {
		this.stopping = true;
		await this.subscribing;
		this.unsubscribe?.();
		this.unsubscribe = null;
		await this.tail;
	}
}
