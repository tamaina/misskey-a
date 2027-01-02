/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import { createApp, h, nextTick } from 'vue';
import { EventEmitter } from 'eventemitter3';
import { afterEach, beforeAll, beforeEach, expect, test, vi } from 'vitest';
import { createInternationalization } from 'virtual:vite-vue-internationalization';
import { globalEvents } from '@features/runtime/frontend/events.js';
import MkStreamingNotificationsTimeline from '../../frontend/components/MkStreamingNotificationsTimeline.vue';

const CREATED_AT = '2026-01-01T00:00:00.000Z';

const mocks = vi.hoisted(() => ({
	api: vi.fn(),
	scrollToTop: vi.fn(),
	getScrollContainer: vi.fn(),
	prefs: {
		useGroupedNotifications: true,
		animation: false,
		enablePullToRefresh: false,
		enableInfiniteScroll: false,
		pollingInterval: 3,
	},
	store: { realtimeMode: true },
	stream: null as EventEmitter | null,
	connection: null as { on: (event: string, handler: (...args: any[]) => void) => void; dispose: () => void; handlers: Map<string, (...args: any[]) => void>; } | null,
}));

vi.mock('@features/api/frontend/utility/misskey-api.js', () => ({ misskeyApi: mocks.api }));
vi.mock('@features/preferences/frontend/preferences.js', () => ({ prefer: { get s() { return mocks.prefs; } } }));
vi.mock('@features/preferences/frontend/store.js', () => ({ store: { get s() { return mocks.store; } } }));
vi.mock('@features/api/frontend/stream.js', () => ({ useStream: () => mocks.stream }));
vi.mock('@features/ui/frontend/shared/use-interval.js', () => ({ useInterval: vi.fn() }));
vi.mock('@features/ui/frontend/shared/scroll.js', () => ({
	getScrollContainer: mocks.getScrollContainer,
	scrollToTop: mocks.scrollToTop,
}));
vi.mock('@features/ui/frontend/components/MkPullToRefresh.vue', async () => {
	const { defineComponent, h } = await import('vue');
	return { default: defineComponent({ setup: (_props, { slots }) => () => h('div', slots.default?.()) }) };
});
vi.mock('@features/notifications/frontend/components/MkNotification.vue', async () => {
	const { defineComponent, h } = await import('vue');
	return {
		default: defineComponent({
			props: ['notification'],
			setup(props) {
				return () => h('div', { class: 'notification' }, `${(props.notification as any).id}:${(props.notification as any).type}:${(props.notification as any).reactions?.length ?? ''}`);
			},
		}),
	};
});
vi.mock('@features/notes/frontend/components/MkNote.vue', async () => {
	const { defineComponent, h } = await import('vue');
	return { default: defineComponent({ setup: () => () => h('div', 'note') }) };
});
vi.mock('@features/timelines/frontend/utility/timeline-date-separate.js', () => ({
	isSeparatorNeeded: () => false,
	getSeparatorInfo: () => undefined,
}));

const internationalization = createInternationalization({ initialLocale: 'en-US' });
beforeAll(async () => { await internationalization.ready; await internationalization.loadLocale('en-US'); });

function followNotification(id: string) {
	return { id, createdAt: CREATED_AT, type: 'follow', user: { id: `user-${id}` }, userId: `user-${id}` };
}

function reactionGroupedNotification(id: string, noteId: string, reactions: [string, string][]) {
	return {
		id,
		createdAt: CREATED_AT,
		type: 'reaction:grouped',
		note: { id: noteId, renoteId: null },
		reactions: reactions.map(([userId, reaction]) => ({ user: { id: userId }, reaction })),
	};
}

function followIds(from: number, to: number) {
	const items: any[] = [];
	for (let i = from; i <= to; i++) items.push(followNotification(String(i).padStart(4, '0')));
	return items;
}

const fakeContainer = {
	scrollTop: 0,
	offsetTop: 0,
	addEventListener: vi.fn(),
	removeEventListener: vi.fn(),
};

const unmounts: (() => void)[] = [];
beforeEach(() => {
	mocks.api.mockReset();
	mocks.scrollToTop.mockReset();
	mocks.getScrollContainer.mockReset();
	mocks.prefs.useGroupedNotifications = true;
	mocks.store.realtimeMode = true;
	mocks.stream = new EventEmitter();
	const handlers = new Map<string, (...args: any[]) => void>();
	mocks.connection = {
		handlers,
		on: (event, handler) => { handlers.set(event, handler); },
		dispose: vi.fn(),
	};
	(mocks.stream as any).send = vi.fn();
	(mocks.stream as any).useChannel = vi.fn(() => mocks.connection);
	fakeContainer.scrollTop = 0;
	mocks.getScrollContainer.mockReturnValue(fakeContainer);
	mocks.scrollToTop.mockImplementation(() => { fakeContainer.scrollTop = 0; });
});

afterEach(() => {
	for (const unmount of unmounts.splice(0)) unmount();
});

async function mountTimeline(): Promise<HTMLElement> {
	const element = window.document.createElement('div');
	const app = createApp({ render: () => h(MkStreamingNotificationsTimeline) });
	app.component('MkLoading', { render: () => null });
	app.component('MkError', { render: () => null });
	app.component('MkResult', { render: () => null });
	app.directive('appear', {});
	app.use(internationalization);
	app.mount(element);
	unmounts.push(() => app.unmount());
	await nextTick();
	return element;
}

test('shows the retry warning even when the notification list is empty', async () => {
	mocks.prefs.useGroupedNotifications = false;
	mocks.api.mockResolvedValueOnce([]);
	const element = await mountTimeline();
	await vi.waitFor(() => expect(mocks.api).toHaveBeenCalledTimes(1));

	mocks.api.mockRejectedValueOnce(new Error('offline'));
	globalEvents.emit('softReload', { reason: 'manual', generation: 1 });
	await vi.waitFor(() => expect(element.textContent).toContain('Failed to fetch new notifications'));
	expect(element.textContent).toContain('Retry');
});

test('overflow reload keeps markAsRead false', async () => {
	mocks.prefs.useGroupedNotifications = false;
	mocks.api.mockResolvedValueOnce([followNotification('0001')]);
	const element = await mountTimeline();
	await vi.waitFor(() => expect(element.querySelectorAll('.notification')).toHaveLength(1));

	let reloadCall: Record<string, unknown> | null = null;
	mocks.api.mockImplementation((_endpoint: string, data: Record<string, unknown>) => {
		if (data.limit === 20 && data.allowPartial === true) {
			if (reloadCall == null) {
				reloadCall = data;
				return Promise.resolve([followNotification('0102')]);
			}
			return Promise.resolve([followNotification('0102')]);
		}
		if (data.sinceId === '0001') return Promise.resolve(followIds(2, 31));
		if (data.sinceId === '0031') return Promise.resolve(followIds(32, 61));
		if (data.sinceId === '0061') return Promise.resolve(followIds(62, 91));
		if (data.sinceId === '0091') return Promise.resolve(followIds(92, 102));
		return Promise.resolve([]);
	});
	globalEvents.emit('softReload', { reason: 'manual', generation: 1 });
	await vi.waitFor(() => expect(reloadCall).not.toBeNull());
	expect(reloadCall).toEqual(expect.objectContaining({ limit: 20, allowPartial: true, markAsRead: false }));
	expect(reloadCall).not.toHaveProperty('sinceId');
});

test('new notification button refreshes a group whose representative id is unchanged', async () => {
	mocks.prefs.useGroupedNotifications = true;
	mocks.api.mockResolvedValueOnce([
		reactionGroupedNotification('0005', 'n1', [['u1', '👍'], ['u2', '👍']]),
		followNotification('0004'),
	]);
	const element = await mountTimeline();
	await vi.waitFor(() => expect(element.textContent).toContain('0005:reaction:grouped:2'));

	fakeContainer.scrollTop = 100;
	const updated = [
		reactionGroupedNotification('0005', 'n1', [['u1', '👍'], ['u2', '👍'], ['u3', '👍']]),
		followNotification('0004'),
	];
	mocks.api.mockImplementation((_endpoint: string, data: Record<string, unknown>) => {
		if (data.untilId != null) return Promise.resolve([]);
		return Promise.resolve(updated);
	});
	globalEvents.emit('softReload', { reason: 'manual', generation: 1 });
	await vi.waitFor(() => expect(element.textContent).toContain('New Notification'));
	expect(element.textContent).toContain('0005:reaction:grouped:2');

	const button = Array.from(element.querySelectorAll('button')).find(node => node.textContent?.includes('New Notification'));
	expect(button).toBeDefined();
	button!.click();
	await vi.waitFor(() => expect(element.textContent).toContain('0005:reaction:grouped:3'));
	expect(element.textContent).not.toContain('New Notification');
	expect(mocks.scrollToTop).toHaveBeenCalled();
});

test('marks notifications as read only when they are shown immediately', async () => {
	mocks.prefs.useGroupedNotifications = false;
	mocks.api.mockResolvedValueOnce([followNotification('0001')]);
	const element = await mountTimeline();
	await vi.waitFor(() => expect(element.querySelectorAll('.notification')).toHaveLength(1));
	const send = (mocks.stream as any).send as ReturnType<typeof vi.fn>;
	send.mockClear();

	mocks.connection!.handlers.get('notification')!(followNotification('0002'));
	await nextTick();
	expect(send).toHaveBeenCalledWith('readNotification');

	send.mockClear();
	fakeContainer.scrollTop = 100;
	mocks.connection!.handlers.get('notification')!(followNotification('0003'));
	await nextTick();
	expect(send).not.toHaveBeenCalled();
	expect(element.textContent).toContain('New Notification');
});

test('notificationFlushed reload keeps streaming notifications received before the old fetch finishes', async () => {
	mocks.prefs.useGroupedNotifications = false;
	mocks.api.mockResolvedValueOnce([followNotification('0001')]);
	const element = await mountTimeline();
	await vi.waitFor(() => expect(element.textContent).toContain('0001:follow'));

	let resolveOld!: (value: any[]) => void;
	mocks.api.mockReturnValueOnce(new Promise(resolve => { resolveOld = resolve; }));
	globalEvents.emit('softReload', { reason: 'manual', generation: 1 });

	let resolveReload!: (value: any[]) => void;
	mocks.api.mockReturnValueOnce(new Promise(resolve => { resolveReload = resolve; }));
	mocks.connection!.handlers.get('notificationFlushed')!();
	resolveReload([followNotification('0005')]);
	await vi.waitFor(() => expect(element.textContent).toContain('0005:follow'));

	mocks.connection!.handlers.get('notification')!(followNotification('0006'));
	await nextTick();
	expect(element.textContent).toContain('0006:follow');

	resolveOld([followNotification('0002')]);
	await Promise.resolve();
	await nextTick();
	expect(element.textContent).toContain('0006:follow');
	expect(element.textContent).toContain('0005:follow');
	expect(element.textContent).not.toContain('0002:follow');
});
