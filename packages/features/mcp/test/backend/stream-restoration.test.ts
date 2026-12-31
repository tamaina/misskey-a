/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */
import 'reflect-metadata';
import { expect, it, vi } from 'vitest';
import { mockDeep } from 'vitest-mock-extended';
import { McpStreamSubscriptionService } from '../../backend/McpStreamSubscriptionService.js';
import type { WebhooksRepository, MiWebhook } from '@features/persistence/backend/repositories/models.js';
import type { McpStreamAccessService } from '../../backend/McpStreamAccessService.js';
import type { QueueService } from '@features/runtime/backend/services/QueueService.js';
import type { GlobalEvent, GlobalEventSubscribeService } from '@features/runtime/backend/services/GlobalEventSubscribeService.js';
vi.mock('@features/runtime/backend/services/QueueService.js', () => ({ QueueService: class {} }));

const publicationPayload = (id = 'occurrence') => ({ occurrenceId: id, createdAt: Date.now(), channel: 'mainStream:owner', message: { type: 'signin', body: { id: 'signin', headers: { authorization: 'PRIVATE_SYNTHETIC' }, ip: 'PRIVATE_SYNTHETIC', success: true } } });
const publication = (id = 'occurrence') => JSON.stringify(publicationPayload(id));
const publicationEvent = (id = 'occurrence') => publicationPayload(id) as unknown as GlobalEvent;

function fixture() {
	const listeners = new Set<(event: GlobalEvent) => void>();
	const subscriber = {
		subscribe: vi.fn(async (listener: (event: GlobalEvent) => void) => { listeners.add(listener); return () => { listeners.delete(listener); }; }),
	} as unknown as GlobalEventSubscribeService;
	const emit = (event: GlobalEvent) => { for (const listener of listeners) listener(event); };
	const rows = mockDeep<WebhooksRepository>(); const access = mockDeep<McpStreamAccessService>(); const queue = mockDeep<QueueService>();
	const row = { id: 'subscription', userId: 'owner', mode: 'mcp', active: true, mcpGeneration: 'generation', mcpStream: { channel: 'main', params: {} } } as MiWebhook;
	rows.find.mockResolvedValue([row]); access.authorize.mockResolvedValue({ webhook: row, frames: [] }); queue.streamWebhookDeliver.mockResolvedValue('queued');
	const create = () => new McpStreamSubscriptionService(rows, access, queue, subscriber);
	return { subscriber, emit, listeners, rows, access, queue, row, create };
}

it('restores future observation from persisted rows after shutdown/recreation, and shares source occurrence across producers', async () => {
	const f = fixture(); const first = f.create(); first.onApplicationBootstrap(); first.onApplicationBootstrap();
	await vi.waitFor(() => expect(f.listeners.size).toBe(1));
	f.emit(publicationEvent()); await first.onApplicationShutdown();
	// Shutdown suppresses buffered work; fresh bootstrap observes persisted subscriptions.
	f.queue.streamWebhookDeliver.mockClear(); const restored = f.create(); const second = f.create(); restored.onApplicationBootstrap(); second.onApplicationBootstrap();
	await vi.waitFor(() => expect(f.listeners.size).toBe(2));
	f.emit(publicationEvent('after-restart'));
	await vi.waitFor(() => expect(f.queue.streamWebhookDeliver).toHaveBeenCalledTimes(2));
	const sources = f.queue.streamWebhookDeliver.mock.calls.map(([, source]) => source);
	expect(sources[0]).toEqual(sources[1]); expect(sources[0].id).toBe('after-restart'); expect(JSON.stringify(sources)).not.toContain('PRIVATE_SYNTHETIC');
	await Promise.all([restored.onApplicationShutdown(), second.onApplicationShutdown()]); expect(f.listeners.size).toBe(0);
});
it('isolates a failing subscription, filters non-native/legacy publishers and bounds ingress', async () => {
	const f = fixture(); const service = f.create(); const other = { ...f.row, id: 'other' };
	f.rows.find.mockResolvedValue([f.row, other]); f.access.authorize.mockRejectedValueOnce(new Error('Synthetic missing note')).mockResolvedValue({ webhook: other, frames: [] });
	const log = vi.spyOn(console, 'error').mockImplementation(() => {});
	try {
		await service.receive(publication()); expect(f.queue.streamWebhookDeliver).toHaveBeenCalledOnce();
		f.rows.find.mockClear();
		for (const raw of ['invalid', '{}', JSON.stringify({ channel: 'mainStream:owner', message: { type: 'signin', body: { id: 'id' } } }), JSON.stringify({ occurrenceId: 'source', createdAt: Date.now(), channel: 'internal', message: { type: 'token', body: {} } })]) await service.receive(raw);
		expect(f.rows.find).not.toHaveBeenCalled();
		let release!: () => void; const delayed = new Promise<void>(resolve => { release = resolve; });
		f.rows.find.mockImplementation(async () => { await delayed; return []; }); service.onApplicationBootstrap();
		await vi.waitFor(() => expect(f.listeners.size).toBe(1));
		for (let i = 0; i < 40; i++) f.emit(publicationEvent(`bounded-${i}`));
		expect(service.dropped).toBe(9); const shutdown = service.onApplicationShutdown(); release(); await shutdown;
		expect(f.listeners.size).toBe(0);
	} finally { log.mockRestore(); await service.onApplicationShutdown(); }
});

it('drains pending native authorization without enqueueing after shutdown', async () => {
	const f = fixture(); const service = f.create(); let entered!: () => void; let release!: () => void;
	const reached = new Promise<void>(resolve => { entered = resolve; }); const delayed = new Promise<void>(resolve => { release = resolve; });
	f.access.authorize.mockImplementation(async () => { entered(); await delayed; return { webhook: f.row, frames: [] }; });
	service.onApplicationBootstrap(); await vi.waitFor(() => expect(f.listeners.size).toBe(1)); f.emit(publicationEvent());
	await reached; const shutdown = service.onApplicationShutdown(); release(); await shutdown;
	expect(f.queue.streamWebhookDeliver).not.toHaveBeenCalled(); expect(f.listeners.size).toBe(0);
});

it('reduces antenna publications to ids before the ingress size limit so large packed notes are not dropped', async () => {
	const f = fixture(); const service = f.create(); f.row.mcpStream = { channel: 'antenna', params: { antennaId: 'antenna' } };
	const body = { id: 'note', userId: 'author', visibility: 'specified', visibleUserIds: ['PRIVATE_SYNTHETIC'], text: 'PRIVATE_SYNTHETIC'.repeat(20000) };
	const event = { occurrenceId: 'large', createdAt: Date.now(), channel: 'antennaStream:antenna', message: { type: 'note', body } } as unknown as GlobalEvent;
	const raw = JSON.stringify(event);
	expect(Buffer.byteLength(raw)).toBeGreaterThan(256 * 1024);
	service.onApplicationBootstrap();
	try {
		await vi.waitFor(() => expect(f.listeners.size).toBe(1));
		f.emit(event);
		await vi.waitFor(() => expect(f.access.authorize).toHaveBeenCalledOnce());
		const [,,, source] = f.access.authorize.mock.calls[0];
		expect(source).toMatchObject({ id: 'large', channel: 'antennaStream:antenna', message: { type: 'note', body: { id: 'note' } } });
		expect(JSON.stringify(source)).not.toContain('PRIVATE_SYNTHETIC'); expect(service.dropped).toBe(0);
		await vi.waitFor(() => expect(f.queue.streamWebhookDeliver).toHaveBeenCalledOnce());
		expect(JSON.stringify(f.queue.streamWebhookDeliver.mock.calls)).not.toContain('PRIVATE_SYNTHETIC');
	} finally { await service.onApplicationShutdown(); }
});
