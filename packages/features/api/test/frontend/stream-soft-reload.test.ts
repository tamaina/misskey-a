/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import { afterEach, beforeEach, expect, test, vi } from 'vitest';

const fake = vi.hoisted(() => ({ streams: [] as any[] }));

vi.mock('misskey-js', async () => {
	const { EventEmitter } = await import('eventemitter3');
	class FakeStream extends EventEmitter {
		constructor() {
			super();
			fake.streams.push(this);
		}

		heartbeat() {}
		reconnect() {}
		send() {}
	}
	return { Stream: FakeStream };
});
vi.mock('@features/auth/frontend/i.js', () => ({ $i: null }));
vi.mock('@features/boot/frontend/shared/config.js', () => ({ wsOrigin: 'wss://example.test' }));

beforeEach(() => {
	vi.useFakeTimers();
	fake.streams.length = 0;
});

afterEach(() => {
	vi.useRealTimers();
});

test('softReload is emitted once per disconnect after reconnection', async () => {
	vi.resetModules();
	const { globalEvents } = await import('@features/runtime/frontend/events.js');
	const { useStream, requestSoftReload } = await import('@features/api/frontend/stream.js');
	const events: { reason: string; generation: number }[] = [];
	globalEvents.on('softReload', event => events.push(event));

	useStream();
	const stream = fake.streams[0];
	expect(stream).toBeDefined();

	// 初回接続では発行しない
	stream.emit('_reconnected_');
	expect(events).toHaveLength(0);

	// 同じ切断で複数回 _disconnected_ が来ても、再接続時に1回だけ発行する
	stream.emit('_disconnected_');
	stream.emit('_disconnected_');
	expect(events).toHaveLength(0);
	stream.emit('_reconnected_');
	expect(events).toEqual([{ reason: 'streamReconnected', generation: 1 }]);

	// 切断していない再接続では発行しない
	stream.emit('_reconnected_');
	expect(events).toHaveLength(1);

	stream.emit('_disconnected_');
	stream.emit('_reconnected_');
	expect(events).toHaveLength(2);
	expect(events[1]).toEqual({ reason: 'streamReconnected', generation: 2 });

	requestSoftReload();
	expect(events).toHaveLength(3);
	expect(events[2]).toEqual({ reason: 'manual', generation: 3 });
});
