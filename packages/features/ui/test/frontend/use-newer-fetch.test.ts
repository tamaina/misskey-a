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
import {
	getNotificationGroupKey,
	hasNotificationGroupChanged,
	isDuplicateNotificationInGroup,
	isSameNotificationGroup,
} from '@features/notifications/frontend/utility/notification-group.js';

const api = vi.hoisted(() => vi.fn());
vi.mock('@features/api/frontend/utility/misskey-api.js', () => ({ misskeyApi: api }));

const CREATED_AT = '2026-01-01T00:00:00.000Z';

function note(id: string) {
	return { id, createdAt: CREATED_AT };
}

function followNotification(id: string, userId = 'u1') {
	return {
		id,
		createdAt: CREATED_AT,
		type: 'follow',
		user: { id: userId },
		userId,
	};
}

function reactionNotification(id: string, noteId: string, userId = 'u1', reaction = '👍') {
	return {
		id,
		createdAt: CREATED_AT,
		type: 'reaction',
		user: { id: userId },
		userId,
		note: { id: noteId, renoteId: null },
		reaction,
	};
}

function reactionGroupedNotification(id: string, noteId: string, reactions: [userId: string, reaction: string][]) {
	return {
		id,
		createdAt: CREATED_AT,
		type: 'reaction:grouped',
		note: { id: noteId, renoteId: null },
		reactions: reactions.map(([userId, reaction]) => ({ user: { id: userId }, reaction })),
	};
}

function renoteNotification(id: string, targetNoteId: string, userId = 'u1') {
	return {
		id,
		createdAt: CREATED_AT,
		type: 'renote',
		user: { id: userId },
		userId,
		note: { id: `renote-${id}`, renoteId: targetNoteId },
	};
}

function renoteGroupedNotification(id: string, targetNoteId: string, userIds: string[]) {
	return {
		id,
		createdAt: CREATED_AT,
		type: 'renote:grouped',
		note: { id: `renote-${id}`, renoteId: targetNoteId },
		users: userIds.map(userId => ({ id: userId })),
	};
}

function followIds(from: number, to: number) {
	const items: any[] = [];
	for (let i = from; i <= to; i++) items.push(followNotification(String(i).padStart(4, '0')));
	return items;
}

const groupedRefresh = {
	isSameGroup: isSameNotificationGroup,
	hasChanged: hasNotificationGroupChanged,
	isDuplicate: isDuplicateNotificationInGroup,
};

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
	groupedRefresh?: typeof groupedRefresh;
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
				groupedRefresh: options.groupedRefresh as any,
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

	test('failed softReload keeps the original baseline across another disconnect and recovers missed items', async () => {
		api.mockResolvedValueOnce([note('0001')]);
		const paginator = new Paginator('notes/timeline', {});
		await paginator.init();
		const stream = new EventEmitter();
		const result = mountFetch({ paginator, canShowImmediately: () => true, stream });

		stream.emit('_disconnected_');
		let rejectApi!: (error: Error) => void;
		api.mockReturnValueOnce(new Promise((_, reject) => { rejectApi = reject; }));
		globalEvents.emit('softReload', { reason: 'streamReconnected', generation: 1 });
		result.handleStreamItem(note('0004') as any);
		rejectApi(new Error('offline'));
		await vi.waitFor(() => expect(result.refreshError.value).toBe(true));
		expect(paginator.items.value.map(x => x.id)).toEqual(['0004', '0001']);

		stream.emit('_disconnected_');
		api.mockResolvedValueOnce([note('0002'), note('0003')]);
		globalEvents.emit('softReload', { reason: 'streamReconnected', generation: 2 });
		await vi.waitFor(() => expect(result.refreshError.value).toBe(false));
		expect(api).toHaveBeenLastCalledWith('notes/timeline', expect.objectContaining({ sinceId: '0001' }));
		expect(paginator.items.value.map(x => x.id)).toEqual(['0004', '0003', '0002', '0001']);
	});

	test('failed softReload preserves a null baseline instead of replacing it with a streamed item', async () => {
		api.mockResolvedValueOnce([]);
		const paginator = new Paginator('notes/timeline', {});
		await paginator.init();
		const stream = new EventEmitter();
		const result = mountFetch({ paginator, canShowImmediately: () => true, stream });

		stream.emit('_disconnected_');
		let rejectApi!: (error: Error) => void;
		api.mockReturnValueOnce(new Promise((_, reject) => { rejectApi = reject; }));
		globalEvents.emit('softReload', { reason: 'streamReconnected', generation: 1 });
		result.handleStreamItem(note('0004') as any);
		rejectApi(new Error('offline'));
		await vi.waitFor(() => expect(result.refreshError.value).toBe(true));
		expect(paginator.items.value.map(x => x.id)).toEqual(['0004']);

		stream.emit('_disconnected_');
		api.mockResolvedValueOnce([note('0005')]);
		globalEvents.emit('softReload', { reason: 'streamReconnected', generation: 2 });
		await vi.waitFor(() => expect(result.refreshError.value).toBe(false));
		const lastCall = api.mock.calls.at(-1)!;
		expect(lastCall[1]).not.toHaveProperty('sinceId');
		expect(paginator.items.value.map(x => x.id)).toEqual(['0005', '0004']);
	});

	test('API and streaming copies of the same item are not duplicated', async () => {
		api.mockResolvedValueOnce([note('0001')]);
		const paginator = new Paginator('notes/timeline', {});
		await paginator.init();
		const stream = new EventEmitter();
		const result = mountFetch({ paginator, canShowImmediately: () => true, stream });

		stream.emit('_disconnected_');
		let resolveApi!: (value: ReturnType<typeof note>[]) => void;
		api.mockReturnValueOnce(new Promise(resolve => { resolveApi = resolve; }));
		globalEvents.emit('softReload', { reason: 'streamReconnected', generation: 1 });
		result.handleStreamItem(note('0002') as any);
		resolveApi([note('0002')]);
		await vi.waitFor(() => expect(paginator.items.value.map(x => x.id)).toEqual(['0002', '0001']));
	});

	test('reset detaches the old fetch so new items and a new fetch are not lost', async () => {
		api.mockResolvedValueOnce([note('0001')]);
		const paginator = new Paginator('notes/timeline', {});
		await paginator.init();
		const stream = new EventEmitter();
		const result = mountFetch({ paginator, canShowImmediately: () => true, stream });

		let resolveOld!: (value: ReturnType<typeof note>[]) => void;
		api.mockReturnValueOnce(new Promise(resolve => { resolveOld = resolve; }));
		globalEvents.emit('softReload', { reason: 'manual', generation: 1 });
		result.handleStreamItem(note('0002') as any);

		result.reset();
		api.mockResolvedValueOnce([note('0005')]);
		await paginator.reload();
		result.handleStreamItem(note('0006') as any);
		expect(paginator.items.value.map(x => x.id)).toEqual(['0006', '0005']);

		let resolveNew!: (value: ReturnType<typeof note>[]) => void;
		api.mockReturnValueOnce(new Promise(resolve => { resolveNew = resolve; }));
		globalEvents.emit('softReload', { reason: 'manual', generation: 2 });
		result.handleStreamItem(note('0007') as any);

		resolveOld([note('0003'), note('0004')]);
		await Promise.resolve();
		await Promise.resolve();
		result.handleStreamItem(note('0008') as any);
		resolveNew([note('0009')]);
		await vi.waitFor(() => expect(paginator.items.value.map(x => x.id)).toEqual(['0009', '0008', '0007', '0006', '0005']));
	});

	test('notification group keys use real DTO fields', () => {
		expect(getNotificationGroupKey(reactionNotification('0001', 'n1') as any)).toBe('reaction:n1');
		expect(getNotificationGroupKey(reactionGroupedNotification('0002', 'n1', [['u1', '👍']]) as any)).toBe('reaction:n1');
		expect(getNotificationGroupKey(renoteNotification('0003', 'target1') as any)).toBe('renote:target1');
		expect(getNotificationGroupKey(renoteGroupedNotification('0004', 'target1', ['u1']) as any)).toBe('renote:target1');
		expect(getNotificationGroupKey(followNotification('0005') as any)).toBeNull();
	});

	test('grouped notifications refresh the top page and replace matching groups', async () => {
		api.mockResolvedValueOnce([
			reactionGroupedNotification('0005', 'n1', [['u1', '👍']]),
			followNotification('0004'),
			reactionGroupedNotification('0002', 'n1', [['u2', '👍']]),
		]);
		const paginator = new Paginator('i/notifications-grouped', { limit: 20 });
		await paginator.init();
		const result = mountFetch({
			paginator,
			canShowImmediately: () => true,
			getRequestParams: () => ({ markAsRead: false }),
			groupedRefresh,
		});

		api.mockResolvedValueOnce([
			reactionGroupedNotification('0006', 'n1', [['u1', '👍'], ['u3', '👍']]),
			followNotification('0004'),
		]);
		globalEvents.emit('softReload', { reason: 'manual', generation: 1 });
		await vi.waitFor(() => expect(paginator.items.value.map(x => x.id)).toEqual(['0006', '0004', '0002']));
		const lastCall = api.mock.calls.at(-1)!;
		expect(lastCall[1]).toEqual(expect.objectContaining({ limit: 20, markAsRead: false }));
		expect(lastCall[1]).not.toHaveProperty('sinceId');
		expect(result.pendingGroupedRefresh.value).toBe(false);
	});

	test('grouped renote notifications match by note.renoteId and keep past separate groups', async () => {
		api.mockResolvedValueOnce([
			renoteGroupedNotification('0005', 'target1', ['u1']),
			followNotification('0004'),
			renoteGroupedNotification('0002', 'target1', ['u2']),
			renoteGroupedNotification('0001', 'target2', ['u3']),
		]);
		const paginator = new Paginator('i/notifications-grouped', { limit: 20 });
		await paginator.init();
		mountFetch({
			paginator,
			canShowImmediately: () => true,
			getRequestParams: () => ({ markAsRead: false }),
			groupedRefresh,
		});

		api.mockResolvedValueOnce([
			renoteGroupedNotification('0006', 'target1', ['u1', 'u4']),
			followNotification('0004'),
		]);
		globalEvents.emit('softReload', { reason: 'manual', generation: 1 });
		await vi.waitFor(() => expect(paginator.items.value.map(x => x.id)).toEqual(['0006', '0004', '0002', '0001']));
	});

	test('grouped notifications deduplicate streaming notifications already included in the API group', async () => {
		api.mockResolvedValueOnce([
			reactionGroupedNotification('0005', 'n1', [['u1', '👍'], ['u2', '👍']]),
			followNotification('0004'),
		]);
		const paginator = new Paginator('i/notifications-grouped', { limit: 20 });
		await paginator.init();
		const stream = new EventEmitter();
		const result = mountFetch({
			paginator,
			canShowImmediately: () => true,
			stream,
			getRequestParams: () => ({ markAsRead: false }),
			groupedRefresh,
		});

		stream.emit('_disconnected_');
		let resolveApi!: (value: any[]) => void;
		api.mockReturnValueOnce(new Promise(resolve => { resolveApi = resolve; }));
		globalEvents.emit('softReload', { reason: 'streamReconnected', generation: 1 });
		result.handleStreamItem(reactionNotification('0006', 'n1', 'u1', '👍') as any);
		resolveApi([
			reactionGroupedNotification('0005', 'n1', [['u1', '👍'], ['u2', '👍']]),
			followNotification('0004'),
		]);
		await vi.waitFor(() => expect(result.refreshError.value).toBe(false));
		expect(paginator.items.value.map(x => x.id)).toEqual(['0005', '0004']);
	});

	test('grouped notifications fetch older pages until reaching the existing list', async () => {
		api.mockResolvedValueOnce([followNotification('0001')]);
		const paginator = new Paginator('i/notifications-grouped', { limit: 20 });
		await paginator.init();
		mountFetch({
			paginator,
			canShowImmediately: () => true,
			getRequestParams: () => ({ markAsRead: false }),
			groupedRefresh,
		});

		api.mockImplementation((_endpoint: string, data: { untilId?: string; }) => {
			if (data.untilId == null) return Promise.resolve(followIds(3, 22).toReversed());
			if (data.untilId === '0003') return Promise.resolve([followNotification('0002'), followNotification('0001')]);
			return Promise.resolve([]);
		});
		globalEvents.emit('softReload', { reason: 'manual', generation: 1 });
		await vi.waitFor(() => expect(paginator.items.value).toHaveLength(22));
		expect(paginator.items.value.map(x => x.id)).toEqual([...followIds(1, 22).toReversed().map(x => x.id)]);
		expect(api).toHaveBeenCalledWith('i/notifications-grouped', expect.objectContaining({ untilId: '0003', markAsRead: false }));
		expect(paginator.hasNewerOverflow.value).toBe(false);
	});

	test('grouped notifications mark overflow when the existing list is not reached within the limit', async () => {
		api.mockResolvedValueOnce([followNotification('0001')]);
		const paginator = new Paginator('i/notifications-grouped', { limit: 20 });
		await paginator.init();
		mountFetch({
			paginator,
			canShowImmediately: () => true,
			getRequestParams: () => ({ markAsRead: false }),
			groupedRefresh,
		});

		api.mockImplementation((_endpoint: string, data: { untilId?: string; }) => {
			if (data.untilId == null) return Promise.resolve(followIds(83, 102).toReversed());
			if (data.untilId === '0083') return Promise.resolve(followIds(63, 82).toReversed());
			if (data.untilId === '0063') return Promise.resolve(followIds(43, 62).toReversed());
			if (data.untilId === '0043') return Promise.resolve(followIds(23, 42).toReversed());
			if (data.untilId === '0023') return Promise.resolve(followIds(3, 22).toReversed());
			if (data.untilId === '0003') return Promise.resolve([followNotification('0002'), followNotification('0001')]);
			return Promise.resolve([]);
		});
		globalEvents.emit('softReload', { reason: 'manual', generation: 1 });
		await vi.waitFor(() => expect(paginator.hasNewerOverflow.value).toBe(true));
		expect(paginator.items.value.map(x => x.id)).toEqual(['0001']);
	});

	test('grouped notifications detect content changes even when the representative id is unchanged', async () => {
		api.mockResolvedValueOnce([
			reactionGroupedNotification('0005', 'n1', [['u1', '👍'], ['u2', '👍']]),
			followNotification('0004'),
		]);
		const paginator = new Paginator('i/notifications-grouped', { limit: 20 });
		await paginator.init();
		let canShow = false;
		const result = mountFetch({
			paginator,
			canShowImmediately: () => canShow,
			getRequestParams: () => ({ markAsRead: false }),
			groupedRefresh,
		});

		api.mockResolvedValueOnce([
			reactionGroupedNotification('0005', 'n1', [['u1', '👍'], ['u2', '👍'], ['u3', '👍']]),
			followNotification('0004'),
		]);
		globalEvents.emit('softReload', { reason: 'manual', generation: 1 });
		await vi.waitFor(() => expect(result.pendingGroupedRefresh.value).toBe(true));
		expect(paginator.items.value.map(x => x.id)).toEqual(['0005', '0004']);

		canShow = true;
		api.mockResolvedValueOnce([
			reactionGroupedNotification('0005', 'n1', [['u1', '👍'], ['u2', '👍'], ['u3', '👍']]),
			followNotification('0004'),
		]);
		await result.onQueueFlushed();
		expect(result.pendingGroupedRefresh.value).toBe(false);
		const updated = paginator.items.value.find(x => x.id === '0005') as any;
		expect(updated.reactions).toHaveLength(3);
	});

	test('grouped notifications defer applying while scrolled until flushed', async () => {
		api.mockResolvedValueOnce([
			reactionGroupedNotification('0005', 'n1', [['u1', '👍']]),
			followNotification('0002'),
		]);
		const paginator = new Paginator('i/notifications-grouped', { limit: 20 });
		await paginator.init();
		let canShow = false;
		const result = mountFetch({
			paginator,
			canShowImmediately: () => canShow,
			getRequestParams: () => ({ markAsRead: false }),
			groupedRefresh,
		});

		api.mockResolvedValueOnce([
			reactionGroupedNotification('0006', 'n1', [['u1', '👍'], ['u2', '👍']]),
			followNotification('0003'),
		]);
		globalEvents.emit('softReload', { reason: 'manual', generation: 1 });
		await vi.waitFor(() => expect(result.pendingGroupedRefresh.value).toBe(true));
		expect(paginator.items.value.map(x => x.id)).toEqual(['0005', '0002']);

		canShow = true;
		api.mockResolvedValueOnce([
			reactionGroupedNotification('0006', 'n1', [['u1', '👍'], ['u2', '👍']]),
			followNotification('0003'),
		]);
		await result.onQueueFlushed();
		expect(paginator.items.value.map(x => x.id)).toEqual(['0006', '0003', '0002']);
		expect(result.pendingGroupedRefresh.value).toBe(false);
	});
});
