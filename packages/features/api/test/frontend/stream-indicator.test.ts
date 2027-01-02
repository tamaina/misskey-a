/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import { createApp, h, nextTick } from 'vue';
import { EventEmitter } from 'eventemitter3';
import { afterEach, beforeAll, beforeEach, expect, test, vi } from 'vitest';
import { createInternationalization } from 'virtual:vite-vue-internationalization';
import StreamIndicator from '../../frontend/ui/_common_/stream-indicator.vue';

const mocks = vi.hoisted(() => ({
	stream: null as EventEmitter | null,
	state: {
		serverDisconnectedBehavior: 'softReload' as 'softReload' | 'quiet' | 'reload' | 'dialog',
		realtimeMode: true,
	},
}));

vi.mock('@features/api/frontend/stream.js', () => ({ useStream: () => mocks.stream }));
vi.mock('@features/ui/frontend/os.js', () => ({ claimZIndex: () => 100 }));
vi.mock('@features/ui/frontend/components/MkButton.vue', async () => {
	const { defineComponent, h } = await import('vue');
	return { default: defineComponent({ setup: (_props, { slots, attrs }) => () => h('button', attrs, slots.default?.()) }) };
});
vi.mock('@features/preferences/frontend/preferences.js', () => ({
	prefer: { get s() { return { serverDisconnectedBehavior: mocks.state.serverDisconnectedBehavior }; } },
}));
vi.mock('@features/preferences/frontend/store.js', () => ({
	store: { get s() { return { realtimeMode: mocks.state.realtimeMode }; } },
}));

const internationalization = createInternationalization({ initialLocale: 'en-US' });
beforeAll(async () => { await internationalization.ready; await internationalization.loadLocale('en-US'); });

const unmounts: (() => void)[] = [];
beforeEach(() => {
	vi.useFakeTimers();
	mocks.stream = new EventEmitter();
	mocks.state.serverDisconnectedBehavior = 'softReload';
	mocks.state.realtimeMode = true;
});
afterEach(() => {
	for (const unmount of unmounts.splice(0)) unmount();
	vi.useRealTimers();
});

async function mountIndicator(): Promise<{ element: HTMLElement; stream: EventEmitter; unmount: () => void; }> {
	const element = window.document.createElement('div');
	const app = createApp({ render: () => h(StreamIndicator) });
	app.use(internationalization);
	app.mount(element);
	const unmount = () => app.unmount();
	unmounts.push(unmount);
	await nextTick();
	return { element, stream: mocks.stream!, unmount };
}

function warningShown(element: HTMLElement): boolean {
	return element.textContent?.includes('Connection to server has been lost') ?? false;
}

test('softReload shows the warning only after 15 seconds of disconnection', async () => {
	const { element, stream } = await mountIndicator();
	stream.emit('_disconnected_');
	await nextTick();
	expect(warningShown(element)).toBe(false);
	vi.advanceTimersByTime(14_999);
	await nextTick();
	expect(warningShown(element)).toBe(false);
	vi.advanceTimersByTime(1);
	await nextTick();
	expect(warningShown(element)).toBe(true);
});

test('softReload clears the warning and timer when reconnected before 15 seconds', async () => {
	const { element, stream } = await mountIndicator();
	stream.emit('_disconnected_');
	vi.advanceTimersByTime(1_000);
	stream.emit('_reconnected_');
	vi.advanceTimersByTime(20_000);
	await nextTick();
	expect(warningShown(element)).toBe(false);
});

test('softReload hides the warning on reconnection after 15 seconds', async () => {
	const { element, stream } = await mountIndicator();
	stream.emit('_disconnected_');
	vi.advanceTimersByTime(15_000);
	await nextTick();
	expect(warningShown(element)).toBe(true);
	stream.emit('_reconnected_');
	await nextTick();
	expect(warningShown(element)).toBe(false);
});

test('quiet keeps the warning after reconnection until the user closes it', async () => {
	mocks.state.serverDisconnectedBehavior = 'quiet';
	const { element, stream } = await mountIndicator();
	stream.emit('_disconnected_');
	await nextTick();
	expect(warningShown(element)).toBe(true);
	stream.emit('_reconnected_');
	await nextTick();
	expect(warningShown(element)).toBe(true);
	(element.firstElementChild as HTMLElement).click();
	await nextTick();
	expect(warningShown(element)).toBe(false);
});

test('clears the warning timer on unmount', async () => {
	const { stream, unmount } = await mountIndicator();
	stream.emit('_disconnected_');
	unmount();
	unmounts.splice(0);
	vi.advanceTimersByTime(20_000);
});
