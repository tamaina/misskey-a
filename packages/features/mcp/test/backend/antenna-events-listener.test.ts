/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import 'reflect-metadata';
import { expect, it, vi } from 'vitest';
import { mockDeep } from 'vitest-mock-extended';
import { AntennaEventSubscriptionService } from '@features/timelines/backend/services/AntennaEventSubscriptionService.js';
import type { WebhooksRepository } from '@features/persistence/backend/repositories/models.js';
import type { QueueService } from '@features/runtime/backend/services/QueueService.js';
import type { IdService } from '@features/runtime/backend/services/IdService.js';
import type { MiWebhook } from '@features/integrations/backend/models/Webhook.js';
import type { GlobalEvent, GlobalEventSubscribeService } from '@features/runtime/backend/services/GlobalEventSubscribeService.js';
vi.mock('@features/runtime/backend/services/QueueService.js', () => ({ QueueService: class {} }));
const event = { channel: 'antennaStream:antenna', message: { type: 'note', body: { id: 'note', text: 'PRIVATE_SYNTHETIC' } }, occurrenceId: 'occurrence', createdAt: Date.now() } as unknown as GlobalEvent;
it('attaches once, ignores other channels, drains pending shutdown and suppresses late enqueue', async () => {
	const listeners = new Set<(event: GlobalEvent) => void>();
	const subscriber = {
		subscribe: async (listener: (event: GlobalEvent) => void) => { listeners.add(listener); return () => { listeners.delete(listener); }; },
	} as unknown as GlobalEventSubscribeService;
	const emit = (value: GlobalEvent) => { for (const listener of listeners) listener(value); };
	const rows = mockDeep<WebhooksRepository>(); const queue = mockDeep<QueueService>(); const ids = mockDeep<IdService>();
	ids.parse.mockReturnValue({ date: new Date(1000) });
	const service = new AntennaEventSubscriptionService(rows, queue, ids, subscriber);
	service.onApplicationBootstrap(); service.onApplicationBootstrap();
	await vi.waitFor(() => expect(listeners.size).toBe(1));
	for (const data of ['invalid', '{}', JSON.stringify({ channel: 'homeTimeline', message: { type: 'note', body: { id: 'note' } } }), JSON.stringify({ channel: 'antennaStream:antenna', message: { type: 'unread', body: {} } })]) await service.receive(data);
	expect(rows.find).not.toHaveBeenCalled();
	let release!: (rows: MiWebhook[]) => void;
	rows.find.mockImplementationOnce(() => new Promise(resolve => { release = resolve; }));
	emit(event);
	const shutdown = service.onApplicationShutdown();
	release([{ id: 'synthetic-sub' } as MiWebhook]); await shutdown;
	expect(listeners.size).toBe(0);
	expect(queue.antennaWebhookDeliver).not.toHaveBeenCalled();
	service.onApplicationBootstrap(); expect(listeners.size).toBe(0);
	await service.receive(JSON.stringify(event)); expect(rows.find).toHaveBeenCalledOnce();
});
