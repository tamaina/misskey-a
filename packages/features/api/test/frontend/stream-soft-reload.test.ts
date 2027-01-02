/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import { afterEach, beforeEach, expect, test, vi } from 'vitest';

const fake = vi.hoisted(() => ({ streams: [] as any[] }));
const settings = vi.hoisted(() => ({
	serverDisconnectedBehavior: 'softReload' as 'softReload' | 'quiet' | 'reload' | 'dialog',
	realtimeMode: true,
}));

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
vi.mock('@features/preferences/frontend/preferences.js', () => ({
	prefer: { get s() { return { serverDisconnectedBehavior: settings.serverDisconnectedBehavior }; } },
}));
vi.mock('@features/preferences/frontend/store.js', () => ({
	store: { get s() { return { realtimeMode: settings.realtimeMode }; } },
}));

beforeEach(() => {
	vi.useFakeTimers();
	fake.streams.length = 0;
	settings.serverDisconnectedBehavior = 'softReload';
	settings.realtimeMode = true;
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

test('reconnect softReload is emitted only when softReload and realtime mode are enabled', async () => {
	vi.resetModules();
	const { globalEvents } = await import('@features/runtime/frontend/events.js');
	const { useStream, requestSoftReload } = await import('@features/api/frontend/stream.js');
	const events: { reason: string; generation: number }[] = [];
	globalEvents.on('softReload', event => events.push(event));

	useStream();
	const stream = fake.streams[0];

	for (const behavior of ['quiet', 'reload', 'dialog'] as const) {
		settings.serverDisconnectedBehavior = behavior;
		stream.emit('_disconnected_');
		stream.emit('_reconnected_');
	}
	expect(events).toHaveLength(0);

	settings.serverDisconnectedBehavior = 'softReload';
	settings.realtimeMode = false;
	stream.emit('_disconnected_');
	stream.emit('_reconnected_');
	expect(events).toHaveLength(0);

	// 手動のソフトリロードは設定に関係なく発行する
	requestSoftReload();
	expect(events).toEqual([{ reason: 'manual', generation: 1 }]);

	settings.realtimeMode = true;
	stream.emit('_disconnected_');
	stream.emit('_reconnected_');
	expect(events).toEqual([
		{ reason: 'manual', generation: 1 },
		{ reason: 'streamReconnected', generation: 2 },
	]);
});
