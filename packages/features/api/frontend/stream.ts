/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import * as Misskey from 'misskey-js';
import { markRaw } from 'vue';
import { $i } from '@features/auth/frontend/i.js';
import { wsOrigin } from '@features/boot/frontend/shared/config.js';
import { globalEvents } from '@features/runtime/frontend/events.js';
import { prefer } from '@features/preferences/frontend/preferences.js';
import { store } from '@features/preferences/frontend/store.js';

// heart beat interval in ms
const HEART_BEAT_INTERVAL = 1000 * 60;

let stream: Misskey.IStream | null = null;
let timeoutHeartBeat: number | null = null;
let lastHeartbeatCall = 0;
let isDisconnected = false;
let softReloadGeneration = 0;

export function useStream(): Misskey.IStream {
	if (stream) return stream;

	stream = markRaw(new Misskey.Stream(wsOrigin, $i ? {
		token: $i.token,
	} : null));

	stream.on('_disconnected_', () => {
		isDisconnected = true;
		// A close can also mean offline: only /i's precise rejection authorizes cleanup.
		if ($i) void import('@features/auth/frontend/accounts.js').then(({ refreshCurrentAccount }) => refreshCurrentAccount()).catch(() => {});
	});

	// チャンネルへの再接続要求が送信された後に発火する
	stream.on('_reconnected_', () => {
		if (!isDisconnected) return;
		isDisconnected = false;
		if (!store.s.realtimeMode || prefer.s.serverDisconnectedBehavior !== 'softReload') return;
		softReloadGeneration++;
		globalEvents.emit('softReload', { reason: 'streamReconnected', generation: softReloadGeneration });
	});

	if (timeoutHeartBeat) window.clearTimeout(timeoutHeartBeat);
	timeoutHeartBeat = window.setTimeout(heartbeat, HEART_BEAT_INTERVAL);

	// send heartbeat right now when last send time is over HEART_BEAT_INTERVAL
	window.document.addEventListener('visibilitychange', () => {
		if (
			!stream
			|| window.document.visibilityState !== 'visible'
			|| Date.now() - lastHeartbeatCall < HEART_BEAT_INTERVAL
		) return;
		heartbeat();
	});

	return stream;
}

/** Keep the singleton Stream instance, but reopen it with the live credential. */
export function reconnectStream(): void {
	if (!stream) return;
	stream.reconnect($i ? { token: $i.token } : null);
}

/** 手動でソフトリロードを発行する */
export function requestSoftReload(): void {
	softReloadGeneration++;
	globalEvents.emit('softReload', { reason: 'manual', generation: softReloadGeneration });
}

function heartbeat(): void {
	if (stream != null && window.document.visibilityState === 'visible') {
		stream.heartbeat();
	}
	lastHeartbeatCall = Date.now();
	if (timeoutHeartBeat) window.clearTimeout(timeoutHeartBeat);
	timeoutHeartBeat = window.setTimeout(heartbeat, HEART_BEAT_INTERVAL);
}
