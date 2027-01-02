/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import { expect, test, vi } from 'vitest';
import { Paginator } from '@features/ui/frontend/utility/paginator.js';

const api = vi.hoisted(() => vi.fn());
vi.mock('@features/api/frontend/utility/misskey-api.js', () => ({ misskeyApi: api }));

function page(id: string) {
	return [{ id, createdAt: '2026-01-01T00:00:00.000Z' }];
}

function item(id: string): any {
	return { id, createdAt: '2026-01-01T00:00:00.000Z' };
}

function ids(from: number, to: number): any[] {
	const items: any[] = [];
	for (let i = from; i <= to; i++) items.push(item(String(i).padStart(4, '0')));
	return items;
}

function idsDesc(from: number, to: number): any[] {
	return ids(from, to).toReversed();
}

test('removeItem removes an item waiting in the queue', async () => {
	api.mockResolvedValueOnce(page('01'));
	const paginator = new Paginator('notes/timeline', {});
	await paginator.init();

	const [queued1] = page('02');
	const [queued2] = page('03');
	paginator.enqueue(queued1 as Parameters<typeof paginator.enqueue>[0]);
	paginator.enqueue(queued2 as Parameters<typeof paginator.enqueue>[0]);
	paginator.removeItem('02');
	expect(paginator.queuedAheadItemsCount.value).toBe(1);

	paginator.releaseQueue();
	expect(paginator.items.value.map(x => x.id)).toEqual(['03', '01']);
});

test('updateItem updates an item waiting in the queue', async () => {
	api.mockResolvedValueOnce(page('01'));
	const paginator = new Paginator('notes/timeline', {});
	await paginator.init();

	const [queued] = page('02');
	paginator.enqueue(queued as Parameters<typeof paginator.enqueue>[0]);
	paginator.updateItem('02', item => ({ ...item, createdAt: '2026-01-02T00:00:00.000Z' }));

	paginator.releaseQueue();
	expect(paginator.items.value.map(x => x.id)).toEqual(['02', '01']);
	expect(paginator.items.value[0].createdAt).toBe('2026-01-02T00:00:00.000Z');
});

test('fetchNewer accepts an explicit sinceId and keeps newest-first order', async () => {
	api.mockResolvedValueOnce([item('0001')]);
	const paginator = new Paginator('notes/timeline', {});
	await paginator.init();

	api.mockResolvedValueOnce([item('0002'), item('0003')]);
	const result = await paginator.fetchNewer({ sinceId: '0001' });
	expect(result).toMatchObject({ status: 'success', overflow: false });
	expect(api).toHaveBeenLastCalledWith('notes/timeline', expect.objectContaining({ sinceId: '0001' }));
	expect(paginator.items.value.map(x => x.id)).toEqual(['0003', '0002', '0001']);
});

test('fetchNewer prevents concurrent executions', async () => {
	api.mockResolvedValueOnce([item('0001')]);
	const paginator = new Paginator('notes/timeline', {});
	await paginator.init();
	const callsBefore = api.mock.calls.length;

	let resolveApi!: (value: ReturnType<typeof item>[]) => void;
	api.mockReturnValueOnce(new Promise(resolve => { resolveApi = resolve; }));
	const first = paginator.fetchNewer();
	const second = paginator.fetchNewer();
	expect(api.mock.calls.length).toBe(callsBefore + 1);

	resolveApi([item('0002')]);
	const [r1, r2] = await Promise.all([first, second]);
	expect(r1.status).toBe('success');
	expect(r2.status).toBe('success');
	expect(api.mock.calls.length).toBe(callsBefore + 1);
	expect(paginator.items.value.map(x => x.id)).toEqual(['0002', '0001']);
});

test('fetchNewer distinguishes API errors from zero new items', async () => {
	api.mockResolvedValueOnce([item('0001')]);
	const paginator = new Paginator('notes/timeline', {});
	await paginator.init();
	paginator.canFetchNewer.value = true;

	api.mockRejectedValueOnce(new Error('network error'));
	const errorResult = await paginator.fetchNewer();
	expect(errorResult.status).toBe('error');
	expect(paginator.canFetchNewer.value).toBe(true);

	api.mockResolvedValueOnce([]);
	const emptyResult = await paginator.fetchNewer();
	expect(emptyResult).toEqual({ status: 'success', items: [], overflow: false });
	expect(paginator.canFetchNewer.value).toBe(false);
});

test('fetchNewer without catchUp fetches only one page and does not discard it on overflow', async () => {
	api.mockResolvedValueOnce([item('0001')]);
	const paginator = new Paginator('notes/timeline', {});
	await paginator.init();

	api.mockResolvedValueOnce(ids(2, 31));
	const result = await paginator.fetchNewer();
	expect(result).toMatchObject({ status: 'success', overflow: false });
	expect(api).toHaveBeenCalledTimes(2);
	expect(paginator.hasNewerOverflow.value).toBe(false);
	expect(paginator.items.value.map(x => x.id)).toEqual([...idsDesc(2, 31).map(x => x.id), '0001']);
});

test('fetchNewer with catchUp fetches additional pages when one request is not enough', async () => {
	api.mockResolvedValueOnce([item('0001')]);
	const paginator = new Paginator('notes/timeline', {});
	await paginator.init();

	api.mockResolvedValueOnce(ids(2, 31));
	api.mockResolvedValueOnce(ids(32, 32));
	const result = await paginator.fetchNewer({ sinceId: '0001', catchUp: true });
	expect(result).toMatchObject({ status: 'success', overflow: false });
	expect(api).toHaveBeenNthCalledWith(2, 'notes/timeline', expect.objectContaining({ sinceId: '0001' }));
	expect(api).toHaveBeenNthCalledWith(3, 'notes/timeline', expect.objectContaining({ sinceId: '0031' }));
	expect(paginator.items.value.map(x => x.id)).toEqual([...Array.from({ length: 32 }, (_, i) => String(32 - i).padStart(4, '0'))]);
});

test('fetchNewer with catchUp accepts 100 new items and marks overflow at 101', async () => {
	api.mockResolvedValueOnce([item('0001')]);
	const paginator = new Paginator('notes/timeline', {});
	await paginator.init();

	api.mockResolvedValueOnce(ids(2, 31));
	api.mockResolvedValueOnce(ids(32, 61));
	api.mockResolvedValueOnce(ids(62, 91));
	api.mockResolvedValueOnce(ids(92, 101));
	const result100 = await paginator.fetchNewer({ sinceId: '0001', catchUp: true });
	expect(result100).toMatchObject({ status: 'success', overflow: false });
	expect(paginator.hasNewerOverflow.value).toBe(false);
	expect(paginator.items.value).toHaveLength(101);

	api.mockResolvedValueOnce([item('0001')]);
	await paginator.init();
	api.mockResolvedValueOnce(ids(2, 31));
	api.mockResolvedValueOnce(ids(32, 61));
	api.mockResolvedValueOnce(ids(62, 91));
	api.mockResolvedValueOnce(ids(92, 102));
	const result = await paginator.fetchNewer({ sinceId: '0001', catchUp: true });
	expect(result).toMatchObject({ status: 'success', overflow: true });
	expect(paginator.hasNewerOverflow.value).toBe(true);
	expect(paginator.items.value.map(x => x.id)).toEqual(['0001']);
});

test('fetchNewer with catchUp uses the maximum id as cursor for descending responses', async () => {
	api.mockResolvedValueOnce([item('0001')]);
	const paginator = new Paginator('roles/notes', {});
	await paginator.init();

	api.mockResolvedValueOnce(idsDesc(2, 31));
	api.mockResolvedValueOnce(idsDesc(32, 35));
	const result = await paginator.fetchNewer({ sinceId: '0001', catchUp: true });
	expect(result).toMatchObject({ status: 'success', overflow: false });
	expect(api).toHaveBeenNthCalledWith(2, 'roles/notes', expect.objectContaining({ sinceId: '0001' }));
	expect(api).toHaveBeenNthCalledWith(3, 'roles/notes', expect.objectContaining({ sinceId: '0031' }));
	expect(paginator.hasNewerOverflow.value).toBe(false);
	expect(paginator.items.value.map(x => x.id)).toEqual([...idsDesc(2, 35).map(x => x.id), '0001']);
});

test('fetchNewer with catchUp continues after a short filtered page', async () => {
	api.mockResolvedValueOnce([item('0001')]);
	const paginator = new Paginator('i/notifications', { limit: 20 });
	await paginator.init();

	api.mockResolvedValueOnce([item('0002'), item('0003')]);
	api.mockResolvedValueOnce([item('0004')]);
	api.mockResolvedValueOnce([]);
	const result = await paginator.fetchNewer({
		sinceId: '0001',
		catchUp: true,
		requestParams: { markAsRead: false, excludeTypes: ['follow'] },
	});
	expect(result).toMatchObject({ status: 'success', overflow: false });
	expect(api).toHaveBeenCalledTimes(4);
	expect(api).toHaveBeenNthCalledWith(3, 'i/notifications', expect.objectContaining({ sinceId: '0003', excludeTypes: ['follow'] }));
	expect(api).toHaveBeenNthCalledWith(4, 'i/notifications', expect.objectContaining({ sinceId: '0004', excludeTypes: ['follow'] }));
	expect(paginator.items.value.map(x => x.id)).toEqual(['0004', '0003', '0002', '0001']);
});

test('releaseQueue trims items after merging the queue', async () => {
	api.mockResolvedValueOnce(ids(1, 1000));
	const paginator = new Paginator('notes/timeline', {});
	await paginator.init();
	expect(paginator.items.value).toHaveLength(1000);

	paginator.enqueue(item('1001'));
	paginator.releaseQueue();
	expect(paginator.items.value).toHaveLength(30);
	expect(paginator.items.value[0].id).toBe('1001');
});

test('releaseQueue reloads overflow notifications with the previous request params', async () => {
	api.mockResolvedValueOnce([item('0001')]);
	const paginator = new Paginator('i/notifications', { limit: 20 });
	await paginator.init();

	api.mockResolvedValueOnce(ids(2, 31));
	api.mockResolvedValueOnce(ids(32, 61));
	api.mockResolvedValueOnce(ids(62, 91));
	api.mockResolvedValueOnce(ids(92, 102));
	const result = await paginator.fetchNewer({
		sinceId: '0001',
		catchUp: true,
		requestParams: { markAsRead: false },
	});
	expect(result).toMatchObject({ overflow: true });

	api.mockResolvedValueOnce([item('0102')]);
	paginator.releaseQueue();
	await vi.waitFor(() => expect(paginator.items.value.map(x => x.id)).toEqual(['0102']));
	expect(api).toHaveBeenLastCalledWith('i/notifications', expect.objectContaining({ limit: 20, markAsRead: false }));
});

test('items removed during init or fetchOlder are not revived and duplicates are not added', async () => {
	let resolveInit!: (value: any[]) => void;
	api.mockReturnValueOnce(new Promise(resolve => { resolveInit = resolve; }));
	const paginator = new Paginator('notes/timeline', {});
	const initPromise = paginator.init();
	paginator.prepend(item('0002'));
	paginator.removeItem('0001');
	resolveInit([item('0001'), item('0002')]);
	await initPromise;
	expect(paginator.items.value.map(x => x.id)).toEqual(['0002']);

	let resolveOlder!: (value: any[]) => void;
	api.mockReturnValueOnce(new Promise(resolve => { resolveOlder = resolve; }));
	const olderPromise = paginator.fetchOlder();
	paginator.prepend(item('0003'));
	paginator.removeItem('0003');
	resolveOlder([item('0003'), item('0002'), item('0001')]);
	await olderPromise;
	expect(paginator.items.value.map(x => x.id)).toEqual(['0002', '0001']);
});

test('removeItem allows explicitly re-adding the same item', async () => {
	api.mockResolvedValueOnce([item('0001'), item('0002')]);
	const paginator = new Paginator('notes/timeline', {});
	await paginator.init();

	paginator.removeItem('0002');
	expect(paginator.items.value.map(x => x.id)).toEqual(['0001']);
	paginator.prepend(item('0002'));
	expect(paginator.items.value.map(x => x.id)).toEqual(['0002', '0001']);
});

test('mergeNewerItems deduplicates against existing items and the queue', async () => {
	api.mockResolvedValueOnce([item('0001')]);
	const paginator = new Paginator('notes/timeline', {});
	await paginator.init();

	paginator.enqueue(item('0002'));
	paginator.enqueue(item('0002'));
	paginator.enqueue(item('0001'));
	expect(paginator.queuedAheadItemsCount.value).toBe(1);

	api.mockResolvedValueOnce([item('0002'), item('0003')]);
	const extra = [item('0004')];
	const result = await paginator.fetchNewer({ sinceId: '0001', extraItems: extra });
	expect(result).toMatchObject({ status: 'success' });
	expect(paginator.items.value.map(x => x.id)).toEqual(['0004', '0003', '0001']);
	paginator.releaseQueue();
	expect(paginator.items.value.map(x => x.id)).toEqual(['0004', '0003', '0002', '0001']);
});

test('fetchNewer evaluates toQueue when the response arrives', async () => {
	api.mockResolvedValueOnce([item('0001')]);
	const paginator = new Paginator('notes/timeline', {});
	await paginator.init();

	let toQueue = true;
	let resolveApi!: (value: ReturnType<typeof item>[]) => void;
	api.mockReturnValueOnce(new Promise(resolve => { resolveApi = resolve; }));
	const promise = paginator.fetchNewer({ toQueue: () => toQueue });
	toQueue = false;
	resolveApi([item('0002')]);
	await promise;
	expect(paginator.queuedAheadItemsCount.value).toBe(0);
	expect(paginator.items.value.map(x => x.id)).toEqual(['0002', '0001']);
});

test('items removed during a fetch are not revived by the response', async () => {
	api.mockResolvedValueOnce([item('0001'), item('0002'), item('0003')]);
	const paginator = new Paginator('notes/timeline', {});
	await paginator.init();

	let resolveApi!: (value: ReturnType<typeof item>[]) => void;
	api.mockReturnValueOnce(new Promise(resolve => { resolveApi = resolve; }));
	const promise = paginator.fetchNewer();
	paginator.removeItem('0002');
	resolveApi([item('0002'), item('0004')]);
	await promise;
	expect(paginator.items.value.map(x => x.id)).toEqual(['0004', '0003', '0001']);
});

test('notification fetchNewer sends markAsRead false and queues when scrolled', async () => {
	api.mockResolvedValueOnce([item('0001')]);
	const paginator = new Paginator('i/notifications', { limit: 20 });
	await paginator.init();

	api.mockResolvedValueOnce([item('0002'), item('0003')]);
	await paginator.fetchNewer({
		sinceId: '0001',
		toQueue: true,
		requestParams: { markAsRead: false },
	});
	expect(api).toHaveBeenLastCalledWith('i/notifications', expect.objectContaining({ markAsRead: false }));
	expect(paginator.items.value.map(x => x.id)).toEqual(['0001']);
	expect(paginator.queuedAheadItemsCount.value).toBe(2);
	paginator.releaseQueue();
	expect(paginator.items.value.map(x => x.id)).toEqual(['0003', '0002', '0001']);
});
