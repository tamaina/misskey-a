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
