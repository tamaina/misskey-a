/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import { createApp, defineComponent, h, nextTick, ref } from 'vue';
import { afterEach, expect, test, vi } from 'vitest';
import { useBulkRemovalDetector } from '@features/ui/frontend/composables/use-bulk-removal-detector.js';
import { Paginator } from '@features/ui/frontend/utility/paginator.js';

const api = vi.hoisted(() => vi.fn());
vi.mock('@features/api/frontend/utility/misskey-api.js', () => ({ misskeyApi: api }));

function item(id: string): any {
	return { id, createdAt: '2026-01-01T00:00:00.000Z' };
}

function items(from: number, to: number): any[] {
	const result: any[] = [];
	for (let i = from; i <= to; i++) result.push(item(String(i).padStart(4, '0')));
	return result;
}

const cleanups: (() => void)[] = [];
afterEach(() => {
	for (const cleanup of cleanups.splice(0)) cleanup();
	api.mockReset();
});

function mountDetector(initial: any[]) {
	const itemsRef = ref(initial);
	let isBulkRemoving!: ReturnType<typeof useBulkRemovalDetector>;
	const app = createApp(defineComponent({
		setup() {
			isBulkRemoving = useBulkRemovalDetector(itemsRef);
			return () => h('div');
		},
	}));
	const el = window.document.createElement('div');
	app.mount(el);
	cleanups.push(() => app.unmount());
	return { itemsRef, isBulkRemoving };
}

test('useBulkRemovalDetector ignores 10 removals and detects 11 removals', async () => {
	const { itemsRef, isBulkRemoving } = mountDetector(items(1, 20));
	itemsRef.value = items(1, 10);
	await nextTick();
	expect(isBulkRemoving.value).toBe(false);

	itemsRef.value = items(1, 20);
	await nextTick();
	itemsRef.value = items(1, 9);
	await nextTick();
	expect(isBulkRemoving.value).toBe(true);
	await nextTick();
	expect(isBulkRemoving.value).toBe(false);
});

test('useBulkRemovalDetector detects bulk removal when releasing a large streaming queue', async () => {
	api.mockResolvedValueOnce(items(1, 1000));
	const paginator = new Paginator('notes/timeline', {});
	await paginator.init();
	let isBulkRemoving!: ReturnType<typeof useBulkRemovalDetector>;
	const app = createApp(defineComponent({
		setup() {
			isBulkRemoving = useBulkRemovalDetector(paginator.items as any);
			return () => h('div');
		},
	}));
	const el = window.document.createElement('div');
	app.mount(el);
	cleanups.push(() => app.unmount());

	paginator.enqueue(item('1001'));
	paginator.releaseQueue();
	await nextTick();
	expect(paginator.items.value).toHaveLength(30);
	expect(isBulkRemoving.value).toBe(true);
	await nextTick();
	expect(isBulkRemoving.value).toBe(false);
});
