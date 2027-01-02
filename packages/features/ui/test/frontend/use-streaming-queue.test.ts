/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import { KeepAlive, createApp, defineComponent, h, nextTick, ref } from 'vue';
import type { Ref } from 'vue';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { useStreamingQueue } from '@features/ui/frontend/composables/use-streaming-queue.js';
import { useNewerFetch } from '@features/ui/frontend/composables/use-newer-fetch.js';

function item(id: string) {
	return { id, createdAt: '2026-01-01T00:00:00.000Z' };
}

let visibility: DocumentVisibilityState = 'visible';
const originalVisibility = Object.getOwnPropertyDescriptor(window.document, 'visibilityState');

beforeEach(() => {
	vi.useFakeTimers();
	visibility = 'visible';
	Object.defineProperty(window.document, 'visibilityState', {
		configurable: true,
		get: () => visibility,
	});
});

const cleanups: (() => void)[] = [];
afterEach(() => {
	for (const cleanup of cleanups.splice(0)) cleanup();
	vi.useRealTimers();
	if (originalVisibility != null) {
		Object.defineProperty(window.document, 'visibilityState', originalVisibility);
	}
});

function setVisibility(next: DocumentVisibilityState): void {
	visibility = next;
	window.document.dispatchEvent(new Event('visibilitychange'));
}

function mountQueue() {
	const items = ref([item('0001')]);
	const paginator = {
		items,
		releaseQueue: vi.fn(),
		prepend: vi.fn((value: any) => { items.value.unshift(value); }),
		enqueue: vi.fn(),
		getNewestId: vi.fn(() => '0001'),
	} as any;
	const stream = null;
	let queue!: ReturnType<typeof useStreamingQueue>;
	let newer!: ReturnType<typeof useNewerFetch<any>>;
	let rootEl!: Ref<HTMLElement | null>;

	const Child = defineComponent({
		setup() {
			rootEl = ref<HTMLElement | null>(null);
			queue = useStreamingQueue(rootEl, paginator);
			newer = useNewerFetch<any>({
				paginator,
				canShowImmediately: queue.canShowImmediately,
				flushQueue: queue.flushQueue,
				stream,
			});
			return () => h('div', { ref: rootEl, style: 'overflow-y: auto; height: 100px;' });
		},
	});
	const Other = defineComponent({ render: () => h('div', 'other') });
	const showChild = ref(true);
	const app = createApp({
		render: () => h(KeepAlive, null, {
			default: () => showChild.value ? h(Child) : h(Other),
		}),
	});
	const el = window.document.createElement('div');
	app.mount(el);
	cleanups.push(() => app.unmount());
	return { paginator, items, queue, newer, rootEl, showChild };
}

test('KeepAlive restoration suppresses immediate insertion until the timer finishes', async () => {
	const { paginator, queue, newer, showChild } = mountQueue();
	await nextTick();
	expect(queue.canShowImmediately()).toBe(true);

	showChild.value = false;
	await nextTick();
	expect(queue.canShowImmediately()).toBe(false);

	showChild.value = true;
	await nextTick();
	// 復元完了までは新着を直接挿入せずキューに積む
	expect(queue.canShowImmediately()).toBe(false);
	newer.handleStreamItem(item('0002') as any);
	expect(paginator.prepend).not.toHaveBeenCalled();
	expect(paginator.enqueue).toHaveBeenCalledOnce();
	vi.advanceTimersByTime(149);
	expect(paginator.releaseQueue).not.toHaveBeenCalled();
	vi.advanceTimersByTime(1);
	expect(paginator.releaseQueue).toHaveBeenCalledOnce();
	expect(queue.canShowImmediately()).toBe(true);
});

test('visibility return flushes without scrolling and manual release scrolls to top', async () => {
	const { paginator, queue } = mountQueue();
	await nextTick();
	const scroll = vi.spyOn(window, 'scroll').mockImplementation(() => {});

	setVisibility('hidden');
	await nextTick();
	expect(queue.canShowImmediately()).toBe(false);

	setVisibility('visible');
	await nextTick();
	expect(paginator.releaseQueue).toHaveBeenCalledOnce();
	expect(scroll).not.toHaveBeenCalled();

	paginator.releaseQueue.mockClear();
	queue.releaseQueue();
	expect(paginator.releaseQueue).toHaveBeenCalledOnce();
	expect(scroll).toHaveBeenCalledOnce();
});

test('KeepAlive deactivation suppresses immediate insertion', async () => {
	const { queue, showChild } = mountQueue();
	await nextTick();
	expect(queue.canShowImmediately()).toBe(true);
	showChild.value = false;
	await nextTick();
	expect(queue.canShowImmediately()).toBe(false);
	expect(queue.isVisible()).toBe(false);
});
