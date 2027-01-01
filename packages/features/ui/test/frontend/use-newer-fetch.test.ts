/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import { createApp, defineComponent, h } from 'vue';
import { EventEmitter } from 'eventemitter3';
import { afterEach, describe, expect, test, vi } from 'vitest';
import { globalEvents } from '@features/runtime/frontend/events.js';
import { Paginator } from '@features/ui/frontend/utility/paginator.js';
import { useNewerFetch } from '@features/ui/frontend/composables/use-newer-fetch.js';

const api = vi.hoisted(() => vi.fn());
vi.mock('@features/api/frontend/utility/misskey-api.js', () => ({ misskeyApi: api }));

function note(id: string) {
	return { id, createdAt: '2026-01-01T00:00:00.000Z' };
}

function notification(id: string, type: string, noteId?: string) {
	return {
		id,
		createdAt: '2026-01-01T00:00:00.000Z',
		type,
		...(noteId == null ? {} : { noteId }),
	};
}

const cleanups: (() => void)[] = [];

afterEach(() => {
	for (const cleanup of cleanups.splice(0)) cleanup();
	api.mockReset();
});

function mountFetch<T extends { id: string; createdAt: string }>(options: {
	paginator: Paginator<any, any, any>;
	canShowImmediately: () => boolean;
	stream?: EventEmitter;
	getRequestParams?: () => Record<string, unknown>;
	groupedRefresh?: { isSameGroup: (a: T, b: T) => boolean };
}) {
	let result!: ReturnType<typeof useNewerFetch<T>>;
	const app = createApp(defineComponent({
		setup() {
			result = useNewerFetch<T>({
				paginator: options.paginator as any,
				canShowImmediately: options.canShowImmediately,
				flushQueue: () => {
					if (options.canShowImmediately()) options.paginator.releaseQueue();
				},
				stream: options.stream as any ?? null,
				getRequestParams: options.getRequestParams,
				groupedRefresh: options.groupedRefresh,
			});
			return () => h('div');
		},
	}));
	const el = window.document.createElement('div');
	app.mount(el);
	cleanups.push(() => app.unmount());
	return result;
}

describe('useNewerFetch', () => {
	test('softReload uses the pre-disconnect id and merges streaming items received during fetch', async () => {
		api.mockResolvedValueOnce([note('0001')]);
		const paginator = new Paginator('notes/timeline', {});
		await paginator.init();
		const stream = new EventEmitter();
		const result = mountFetch({
			paginator,
			canShowImmediately: () => true,
			stream,
			getRequestParams: () => ({ markAsRead: false }),
		});

		stream.emit('_disconnected_');
		let resolveApi!: (value: ReturnType<typeof note>[]) => void;
		api.mockReturnValueOnce(new Promise(resolve => { resolveApi = resolve; }));
		globalEvents.emit('softReload', { reason: 'streamReconnected', generation: 1 });
		expect(api).toHaveBeenLastCalledWith('notes/timeline', expect.objectContaining({ sinceId: '0001', markAsRead: false }));

		result.handleStreamItem(note('0004') as any);
		resolveApi([note('0002'), note('0003')]);
		await vi.waitFor(() => expect(paginator.items.value.map(x => x.id)).toEqual(['0004', '0003', '0002', '0001']));
	});

	test('softReload queues new items while scrolled instead of inserting them', async () => {
		api.mockResolvedValueOnce([note('0001')]);
		const paginator = new Paginator('notes/timeline', {});
		await paginator.init();
		const stream = new EventEmitter();
		const result = mountFetch({ paginator, canShowImmediately: () => false, stream });

		stream.emit('_disconnected_');
		let resolveApi!: (value: ReturnType<typeof note>[]) => void;
		api.mockReturnValueOnce(new Promise(resolve => { resolveApi = resolve; }));
		globalEvents.emit('softReload', { reason: 'streamReconnected', generation: 1 });
		result.handleStreamItem(note('0004') as any);
		resolveApi([note('0002'), note('0003')]);
		await vi.waitFor(() => expect(paginator.queuedAheadItemsCount.value).toBe(3));
		expect(paginator.items.value.map(x => x.id)).toEqual(['0001']);
		paginator.releaseQueue();
		expect(paginator.items.value.map(x => x.id)).toEqual(['0004', '0003', '0002', '0001']);
	});

	test('softReload failure keeps buffered streaming items and exposes a retry state', async () => {
		api.mockResolvedValueOnce([note('0001')]);
		const paginator = new Paginator('notes/timeline', {});
		await paginator.init();
		const stream = new EventEmitter();
		const result = mountFetch({ paginator, canShowImmediately: () => true, stream });

		stream.emit('_disconnected_');
		let rejectApi!: (error: Error) => void;
		api.mockReturnValueOnce(new Promise((_, reject) => { rejectApi = reject; }));
		globalEvents.emit('softReload', { reason: 'streamReconnected', generation: 1 });
		result.handleStreamItem(note('0002') as any);
		rejectApi(new Error('offline'));
		await vi.waitFor(() => expect(result.refreshError.value).toBe(true));
		expect(paginator.items.value.map(x => x.id)).toEqual(['0002', '0001']);
	});

	test('grouped notifications refresh the top page and replace matching groups', async () => {
		api.mockResolvedValueOnce([notification('0005', 'reaction:grouped', 'n1'), notification('0002', 'follow')]);
		const paginator = new Paginator('i/notifications-grouped', { limit: 20 });
		await paginator.init();
		const result = mountFetch({
			paginator,
			canShowImmediately: () => true,
			getRequestParams: () => ({ markAsRead: false }),
			groupedRefresh: {
				isSameGroup: (a: any, b: any) => a.noteId != null && a.noteId === b.noteId && a.type.startsWith('reaction') && b.type.startsWith('reaction'),
			},
		});

		api.mockResolvedValueOnce([notification('0006', 'reaction:grouped', 'n1'), notification('0003', 'follow')]);
		globalEvents.emit('softReload', { reason: 'manual', generation: 1 });
		await vi.waitFor(() => expect(paginator.items.value.map(x => x.id)).toEqual(['0006', '0003', '0002']));
		const lastCall = api.mock.calls.at(-1)!;
		expect(lastCall[1]).toEqual(expect.objectContaining({ limit: 20, markAsRead: false }));
		expect(lastCall[1]).not.toHaveProperty('sinceId');
		expect(result.pendingGroupedRefresh.value).toBe(false);
	});

	test('grouped notifications defer applying while scrolled until flushed', async () => {
		api.mockResolvedValueOnce([notification('0005', 'reaction:grouped', 'n1'), notification('0002', 'follow')]);
		const paginator = new Paginator('i/notifications-grouped', { limit: 20 });
		await paginator.init();
		let canShow = false;
		const result = mountFetch({
			paginator,
			canShowImmediately: () => canShow,
			getRequestParams: () => ({ markAsRead: false }),
			groupedRefresh: {
				isSameGroup: (a: any, b: any) => a.noteId != null && a.noteId === b.noteId && a.type.startsWith('reaction') && b.type.startsWith('reaction'),
			},
		});

		api.mockResolvedValueOnce([notification('0006', 'reaction:grouped', 'n1'), notification('0003', 'follow')]);
		globalEvents.emit('softReload', { reason: 'manual', generation: 1 });
		await vi.waitFor(() => expect(result.pendingGroupedRefresh.value).toBe(true));
		expect(paginator.items.value.map(x => x.id)).toEqual(['0005', '0002']);

		canShow = true;
		api.mockResolvedValueOnce([notification('0006', 'reaction:grouped', 'n1'), notification('0003', 'follow')]);
		await result.onQueueFlushed();
		expect(paginator.items.value.map(x => x.id)).toEqual(['0006', '0003', '0002']);
		expect(result.pendingGroupedRefresh.value).toBe(false);
	});
});
