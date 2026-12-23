/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import { streamQueueBackendFactory } from '@features/mcp/backend/stream-queue-backend.js';
import { Inject, Module, OnApplicationShutdown } from '@nestjs/common';
import * as Bull from 'bullmq';
import { Redis } from 'ioredis';
import { DI } from '@/di-symbols.js';
import type { Config } from '@/config.js';
import { baseQueueOptions, QUEUE, queueRedisOptions } from '@features/runtime/backend/queue/const.js';
import { allSettled } from '@features/runtime/backend/async/promise-tracker.js';
import {
	DeliverJobData,
	EndedPollNotificationJobData,
	InboxJobData,
	RelationshipJobData,
	UserWebhookDeliverJobData,
	McpWebhookDeliverJobData,
	McpStreamDeliverJobData,
	SystemWebhookDeliverJobData,
	PostScheduledNoteJobData,
} from '@features/runtime/backend/queue/types.js';
import type { Provider } from '@nestjs/common';

export type SystemQueue = Bull.Queue<Record<string, unknown>>;
export type EndedPollNotificationQueue = Bull.Queue<EndedPollNotificationJobData>;
export type PostScheduledNoteQueue = Bull.Queue<PostScheduledNoteJobData>;
export type DeliverQueue = Bull.Queue<DeliverJobData>;
export type InboxQueue = Bull.Queue<InboxJobData>;
export type DbQueue = Bull.Queue;
export type RelationshipQueue = Bull.Queue<RelationshipJobData>;
export type ObjectStorageQueue = Bull.Queue;
export type McpStreamDeliverQueue = Bull.Queue<McpStreamDeliverJobData>;
export type McpAntennaDeliverQueue = Bull.Queue<McpWebhookDeliverJobData>;
export type UserWebhookDeliverQueue = Bull.Queue<UserWebhookDeliverJobData>;
export type SystemWebhookDeliverQueue = Bull.Queue<SystemWebhookDeliverJobData>;

const redisForQueueProducers: Provider = {
	provide: DI.redisForQueueProducers,
	useFactory: (config: Config) => {
		const { url, ...redisOptions } = queueRedisOptions(config);
		const options = {
			retryStrategy: (times: number) => Math.max(1000, Math.min(Math.exp(times), 20000)),
			...redisOptions,
		};
		return url ? new Redis(url, options) : new Redis(options);
	},
	inject: [DI.config],
};

const queueProviders: Provider[] = Object.values(QUEUE).map(queueName => {
	// Keep federation hot paths and the 9k-specific stream backend independent.
	const dedicated = queueName === QUEUE.DELIVER || queueName === QUEUE.INBOX || queueName === QUEUE.MCP_STREAM_DELIVER;
	return {
		provide: `queue:${queueName}`,
		useFactory: (config: Config, redis?: Redis) => {
			const options = baseQueueOptions(config, queueName, redis);
			return queueName === QUEUE.MCP_STREAM_DELIVER
				? new Bull.Queue<McpStreamDeliverJobData>(queueName, options, streamQueueBackendFactory)
				: new Bull.Queue(queueName, options);
		},
		inject: dedicated ? [DI.config] : [DI.config, DI.redisForQueueProducers],
	};
});

@Module({
	providers: [redisForQueueProducers, ...queueProviders],
	exports: queueProviders,
})
export class QueueModule implements OnApplicationShutdown {
	private disposing: Promise<void> | undefined;
	constructor(
		@Inject(DI.redisForQueueProducers) private readonly sharedConnection: Redis,
		@Inject('queue:system') public systemQueue: SystemQueue,
		@Inject('queue:endedPollNotification') public endedPollNotificationQueue: EndedPollNotificationQueue,
		@Inject('queue:postScheduledNote') public postScheduledNoteQueue: PostScheduledNoteQueue,
		@Inject('queue:deliver') public deliverQueue: DeliverQueue,
		@Inject('queue:inbox') public inboxQueue: InboxQueue,
		@Inject('queue:db') public dbQueue: DbQueue,
		@Inject('queue:relationship') public relationshipQueue: RelationshipQueue,
		@Inject('queue:objectStorage') public objectStorageQueue: ObjectStorageQueue,
		@Inject('queue:userWebhookDeliver') public userWebhookDeliverQueue: UserWebhookDeliverQueue,
		@Inject('queue:mcpStreamDeliver') public mcpStreamDeliverQueue: McpStreamDeliverQueue,
		@Inject('queue:mcpAntennaDeliver') public mcpAntennaDeliverQueue: McpAntennaDeliverQueue,
		@Inject('queue:systemWebhookDeliver') public systemWebhookDeliverQueue: SystemWebhookDeliverQueue,
	) {}

	public async dispose(): Promise<void> {
		return this.disposing ??= (async () => {
			// Wait for all potential queue jobs
			await allSettled();
			// And then close all queues
			const results = await Promise.allSettled([
				this.systemQueue.close(),
				this.endedPollNotificationQueue.close(),
				this.postScheduledNoteQueue.close(),
				this.deliverQueue.close(),
				this.inboxQueue.close(),
				this.dbQueue.close(),
				this.relationshipQueue.close(),
				this.objectStorageQueue.close(),
				this.userWebhookDeliverQueue.close(),
				this.mcpAntennaDeliverQueue.close(),
				this.mcpStreamDeliverQueue.close(),
				this.systemWebhookDeliverQueue.close(),
			]);
			// BullMQ doesn't close externally supplied connections.
			if (this.sharedConnection.status === 'ready') {
				await this.sharedConnection.quit();
			} else {
				this.sharedConnection.disconnect();
			}
			const failure = results.find(result => result.status === 'rejected');
			if (failure) throw failure.reason;
		})();
	}

	async onApplicationShutdown(signal: string): Promise<void> {
		await this.dispose();
	}
}
