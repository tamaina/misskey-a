/*
 * SPDX-FileCopyrightText: misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import { fireEvent, render, waitFor } from '@testing-library/vue';
import { h, KeepAlive, nextTick, ref } from 'vue';
import { beforeEach, expect, test, vi } from 'vitest';
import { createInternationalization } from 'virtual:vite-vue-internationalization';
import { Nirax } from '@features/navigation/frontend/lib/nirax.js';
import { ROUTE_DEF } from '@features/navigation/frontend/router.definition.js';
import Page from '../../frontend/pages/index.vue';

const mocks = vi.hoisted(() => ({ api: vi.fn(), selectUser: vi.fn(), confirm: vi.fn() }));
vi.mock('@features/auth/frontend/i.js', () => ({ $i: { id: 'alice', policies: { chatAvailability: 'unavailable' } }, iAmModerator: false }));
vi.mock('@features/api/frontend/utility/misskey-api.js', () => ({ misskeyApi: mocks.api }));
vi.mock('@features/ui/frontend/os.js', () => ({ selectUser: mocks.selectUser, confirm: mocks.confirm, pageFolderTeleportCount: { value: 0 }, popup: vi.fn() }));
vi.mock('@features/ui/frontend/components/MkFolderPage.vue', () => ({ default: { template: '<div />' } }));
vi.mock('@features/preferences/frontend/theme.js', () => ({ themeManager: { currentCompiledTheme: null } }));
vi.mock('@features/navigation/frontend/router.js', () => ({ useRouter: () => router }));
vi.mock('@features/navigation/frontend/page.js', () => ({ definePage: vi.fn() }));
vi.mock('@features/index/frontend', () => ({ loadNotFoundPage: vi.fn() }));
vi.mock('@features/web/frontend/pages/_loading_.vue', () => ({ default: { template: '<p>Loading</p>' } }));
vi.mock('@features/web/frontend/pages/_error_.vue', () => ({ default: { template: '<p>Error</p>' } }));
vi.mock('@features/timelines/frontend/pages/timeline.vue', () => ({ default: { template: '<p>Timeline</p>' } }));
vi.mock('@features/navigation/frontend/components/global/MkA.vue', () => ({ default: { template: '<a><slot /></a>' } }));
const folderStubs = {
	MkStickyContainer: { template: '<div><slot name="header" /><slot /></div>' },
	MkCondensedLine: { template: '<div><slot /></div>' },
};
const router = new Nirax(ROUTE_DEF, '/mahjong', true, { template: '<p>Not found</p>' });
beforeEach(() => { mocks.api.mockReset(); mocks.selectUser.mockReset(); mocks.confirm.mockReset(); });

test('creating an invitation navigates through the real router to the returned room', async () => {
	const roomId = '5824be9f-8b3c-45d0-af07-d7099dcb478c';
	mocks.api.mockImplementation(async endpoint => endpoint === 'mahjong/create' ? { id: roomId } : []);
	for (const id of ['bob', 'carol', 'dave']) mocks.selectUser.mockResolvedValueOnce({ id, username: id });
	const intl = createInternationalization({ initialLocale: 'ja-JP' });
	await intl.ready;
	const pushed = vi.fn();
	router.init();
	router.on('push', pushed);
	const wrapper = render(Page, { global: { plugins: [intl], stubs: { ...folderStubs, PageWithHeader: { template: '<main><slot /></main>' }, MkA: { template: '<a><slot /></a>' } } } });
	try {
		for (const button of wrapper.getAllByRole('button', { name: '参加者を選ぶ' })) await fireEvent.click(button);
		const timing = wrapper.getByRole('combobox', { name: '持ち時間' }) as HTMLSelectElement;
		expect(timing.value).toBe('standard');
		await fireEvent.update(timing, 'unlimited');
		await fireEvent.click(wrapper.getByRole('button', { name: '部屋を作る' }));
		await waitFor(() => expect(pushed).toHaveBeenCalledWith(expect.objectContaining({ fullPath: `/mahjong/${roomId}` })));
		expect(mocks.api).toHaveBeenCalledWith('mahjong/create', { invitees: ['bob', 'carol', 'dave'], timeControl: 'unlimited', requestId: expect.any(String) }, undefined, expect.any(AbortSignal));
	} finally {
		router.off('push', pushed);
		wrapper.unmount();
	}
});

test('aborting play requires confirmation and replaces all controls with the terminal notice', async () => {
	const roomId = '5824be9f-8b3c-45d0-af07-d7099dcb478c';
	let cancelled = false;
	mocks.api.mockImplementation(async endpoint => {
		if (endpoint === 'users/show') return { username: 'fixture' };
		if (endpoint === 'mahjong/cancel') cancelled = true;
		return { id: roomId, users: ['alice', 'bob', 'carol', 'dave'], status: cancelled ? 'cancelled' : 'playing',
											revision: cancelled ? 2 : 1, serverTime: Date.now(), phase: null, snapshot: null, outcome: null };
	});
	mocks.confirm.mockResolvedValueOnce({ canceled: true }).mockResolvedValueOnce({ canceled: false });
	const intl = createInternationalization({ initialLocale: 'ja-JP' });
	await intl.ready;
	const wrapper = render(Page, { props: { roomId }, global: { plugins: [intl], stubs: { ...folderStubs, Table: { template: '<p>Playing table</p>' }, PageWithHeader: { template: '<main><slot /></main>' }, MkA: { template: '<a><slot /></a>' } } } });
	try {
		const button = await wrapper.findByRole('button', { name: '対局を中断する' });
		await fireEvent.click(button);
		await waitFor(() => expect((button as HTMLButtonElement).disabled).toBe(false));
		expect(mocks.confirm).toHaveBeenCalledWith(expect.objectContaining({ type: 'warning', text: expect.stringContaining('他の3人も含めて') }));
		expect(mocks.api.mock.calls.some(([endpoint]) => endpoint === 'mahjong/cancel')).toBe(false);
		await fireEvent.click(button);
		await wrapper.findByText('この部屋は参加者により取り消し・中断されました。再開はできません。新しい部屋で対局してください。');
		expect(mocks.api).toHaveBeenCalledWith('mahjong/cancel', { roomId, expectedStatus: 'playing' }, undefined, expect.any(AbortSignal));
		expect(wrapper.queryByText('Playing table')).toBeNull();
		expect(wrapper.queryByRole('button', { name: '対局を中断する' })).toBeNull();
	} finally { wrapper.unmount(); }
});

test('a confirmation opened in a previous room cannot abort the newly navigated room', async () => {
	let answer: (value: { canceled: boolean }) => void = () => {};
	mocks.confirm.mockImplementation(() => new Promise(resolve => { answer = resolve; }));
	mocks.api.mockImplementation(async (endpoint, input) => endpoint === 'users/show' ? { username: 'fixture' }
		: { id: input.roomId, users: ['alice', 'bob', 'carol', 'dave'], status: 'playing', revision: 1, serverTime: Date.now(), phase: null, snapshot: null, outcome: null });
	const intl = createInternationalization({ initialLocale: 'ja-JP' });
	await intl.ready;
	const wrapper = render(Page, { props: { roomId: 'old-room' }, global: { plugins: [intl], stubs: { ...folderStubs, Table: true, PageWithHeader: { template: '<main><slot /></main>' }, MkA: true } } });
	try {
		await fireEvent.click(await wrapper.findByRole('button', { name: '対局を中断する' }));
		await wrapper.rerender({ roomId: 'new-room' });
		answer({ canceled: false });
		await waitFor(() => expect(mocks.api).toHaveBeenCalledWith('mahjong/show', { roomId: 'new-room' }, undefined, expect.any(AbortSignal)));
		expect(mocks.api.mock.calls.some(([endpoint]) => endpoint === 'mahjong/cancel')).toBe(false);
	} finally { wrapper.unmount(); }
});

test.each(['manual reconnect', 'polling'])('a stalled room refresh recovers through %s', async retry => {
	const roomId = 'retry-room';
	const intl = createInternationalization({ initialLocale: 'ja-JP' });
	await intl.ready;
	vi.useFakeTimers();
	let request: AbortSignal | undefined;
	let calls = 0;
	mocks.api.mockImplementation((endpoint, _input, _token, signal?: AbortSignal) => {
		if (endpoint !== 'mahjong/show') return Promise.resolve({ username: 'fixture' });
		request = signal;
		if (++calls === 1) return new Promise((_resolve, reject) => signal?.addEventListener('abort', () => reject(signal.reason), { once: true }));
		return Promise.resolve({ id: roomId, users: ['alice', 'bob', 'carol', 'dave'], status: 'cancelled', revision: 1, serverTime: Date.now(), phase: null });
	});
	const wrapper = render(Page, { props: { roomId }, global: { plugins: [intl], stubs: { ...folderStubs, PageWithHeader: { template: '<main><slot /></main>' }, MkA: true } } });
	try {
		await vi.advanceTimersByTimeAsync(4000);
		expect(calls).toBe(1);
		expect(request?.aborted).toBe(false);
		await vi.advanceTimersByTimeAsync(1000);
		expect(request?.aborted).toBe(true);
		const reconnect = wrapper.getByRole('button', { name: '再接続' });
		if (retry === 'manual reconnect') await fireEvent.click(reconnect);
		else await vi.advanceTimersByTimeAsync(1000);
		await nextTick();
		expect(calls).toBe(2);
		expect(wrapper.queryByRole('alert')).toBeNull();
		expect(wrapper.getByText('この部屋は参加者により取り消し・中断されました。再開はできません。新しい部屋で対局してください。')).toBeTruthy();
	} finally {
		wrapper.unmount();
		vi.useRealTimers();
	}
});

test.each(['unmount', 'room change', 'deactivation'])('late create does not navigate after %s', async navigation => {
	const roomId = 'created-room';
	let complete: (value: { id: string }) => void = () => {};
	mocks.api.mockImplementation((endpoint, input) => {
		if (endpoint === 'mahjong/create') return new Promise(resolve => { complete = resolve; });
		if (endpoint === 'mahjong/show') return Promise.resolve({ id: input.roomId, users: [], status: 'cancelled', revision: 1 });
		return Promise.resolve([]);
	});
	for (const id of ['bob', 'carol', 'dave']) mocks.selectUser.mockResolvedValueOnce({ id, username: id });
	const intl = createInternationalization({ initialLocale: 'ja-JP' });
	await intl.ready;
	const push = vi.spyOn(router, 'push');
	const active = ref(true);
	const currentRoom = ref<string>();
	const otherPage = { template: '<main>Another page</main>' };
	const wrapper = render({
		setup: () => () => h(KeepAlive, { max: 3 }, () => active.value ? h(Page, { roomId: currentRoom.value }) : h(otherPage)),
	}, { global: { plugins: [intl], stubs: { ...folderStubs, PageWithHeader: { template: '<main><slot /></main>' }, MkA: true } } });
	let unmounted = false;
	try {
		for (const button of wrapper.getAllByRole('button', { name: '参加者を選ぶ' })) await fireEvent.click(button);
		await fireEvent.click(wrapper.getByRole('button', { name: '部屋を作る' }));
		expect(mocks.api).toHaveBeenCalledWith('mahjong/create', expect.any(Object), undefined, expect.any(AbortSignal));
		if (navigation === 'unmount') {
			wrapper.unmount();
			unmounted = true;
		} else if (navigation === 'room change') {
			currentRoom.value = 'other-room';
			await nextTick();
		} else {
			active.value = false;
			await nextTick();
			expect(wrapper.getByText('Another page')).toBeTruthy();
		}
		complete({ id: roomId });
		await nextTick();
		await nextTick();
		expect(push).not.toHaveBeenCalled();
		if (navigation === 'deactivation') {
			active.value = true;
			await nextTick();
			expect(mocks.api.mock.calls.filter(([name]) => name === 'mahjong/rooms')).toHaveLength(2);
			expect((wrapper.getByRole('button', { name: '部屋を作る' }) as HTMLButtonElement).disabled).toBe(false);
		}
	} finally {
		if (!unmounted) wrapper.unmount();
		push.mockRestore();
	}
});

test('rules expand inline and follow the selected time control', async () => {
	mocks.api.mockResolvedValue([]);
	const intl = createInternationalization({ initialLocale: 'ja-JP' });
	await intl.ready;
	const wrapper = render(Page, { global: { plugins: [intl], stubs: { ...folderStubs, PageWithHeader: { template: '<main><slot /></main>' }, MkA: true } } });
	try {
		const toggle = wrapper.getByRole('button', { name: /対局ルールを確認/ });
		const folder = wrapper.getByRole('group');
		expect(folder.getAttribute('aria-expanded')).toBe('false');
		await fireEvent.click(toggle);
		await nextTick();
		expect(folder.getAttribute('aria-expanded')).toBe('true');
		expect(wrapper.getByText(/時間切れはツモ切り/)).toBeTruthy();
		await fireEvent.update(wrapper.getByRole('combobox', { name: '持ち時間' }), 'unlimited');
		expect(wrapper.queryByText(/時間切れはツモ切り/)).toBeNull();
		await fireEvent.click(toggle);
		await nextTick();
		expect(folder.getAttribute('aria-expanded')).toBe('false');
	} finally { wrapper.unmount(); }
});

test('pop-out only navigates the detached window to the active room, and keeps normal link fallback', async () => {
	const roomId = '5824be9f-8b3c-45d0-af07-d7099dcb478c';
	mocks.api.mockImplementation(async (_endpoint, input) => ({ id: input.roomId, users: [], status: 'playing', revision: 1, serverTime: Date.now() }));
	const intl = createInternationalization({ initialLocale: 'ja-JP' });
	await intl.ready;
	const wrapper = render(Page, { props: { roomId }, global: { plugins: [intl], stubs: { ...folderStubs, Table: true, PageWithHeader: { template: '<main><slot /></main>' }, MkA: true } } });
	const popup = { opener: window, 'location': { replace: vi.fn() } };
	const openWindow = vi.spyOn(window, 'open').mockReturnValueOnce(popup as unknown as Window).mockReturnValue(null);
	try {
		const link = await wrapper.findByRole('link', { name: '別ウィンドウで開く' });
		expect(link.getAttribute('href')).toBe('/mahjong/' + roomId + '?zen');
		expect(link.getAttribute('rel')).toContain('noopener');
		expect(link.getAttribute('target')).toBe('_blank');
		await fireEvent.click(link);
		expect(openWindow).toHaveBeenCalledWith('about:blank', '_blank', expect.stringContaining('popup'));
		expect(popup.opener).toBeNull();
		expect(popup.location.replace).toHaveBeenCalledWith('/mahjong/' + roomId + '?zen');
		const fallback = vi.fn((event: Event) => { expect(event.defaultPrevented).toBe(false); event.preventDefault(); });
		link.addEventListener('click', fallback);
		await fireEvent.click(link, { ctrlKey: true });
		expect(openWindow).toHaveBeenCalledTimes(1);
		await fireEvent.click(link);
		expect(openWindow).toHaveBeenCalledTimes(2);
		expect(fallback).toHaveBeenCalledTimes(2);
	} finally {
		openWindow.mockRestore();
		wrapper.unmount();
	}
});

test('a zen room links back to the standard game page without nesting pop-outs', async () => {
	const original = window.location.href;
	window.history.replaceState(null, '', '/mahjong/game?zen&unused=1');
	mocks.api.mockResolvedValue({ id: 'game', users: [], status: 'playing', revision: 1, serverTime: Date.now() });
	const intl = createInternationalization({ initialLocale: 'ja-JP' });
	await intl.ready;
	const wrapper = render(Page, { props: { roomId: 'game' }, global: { plugins: [intl], stubs: { ...folderStubs, Table: true, PageWithHeader: { template: '<main><slot /></main>' }, MkA: true } } });
	try {
		expect(wrapper.getByRole('link', { name: '通常表示に戻る' }).getAttribute('href')).toBe('/mahjong/game');
		expect(wrapper.queryByRole('link', { name: '別ウィンドウで開く' })).toBeNull();
	} finally {
		wrapper.unmount();
		window.history.replaceState(null, '', original);
	}
});

test('a stalled mutation is not replayed, and polling recovers the server result', async () => {
	const roomId = 'waiting-room';
	const intl = createInternationalization({ initialLocale: 'ja-JP' });
	await intl.ready;
	vi.useFakeTimers();
	let submitted = 0;
	let signal: AbortSignal | undefined;
	mocks.api.mockImplementation((endpoint, _input, _token, request?: AbortSignal) => {
		if (endpoint === 'mahjong/ready') {
			signal = request;
			submitted++;
			return new Promise((_resolve, reject) => request?.addEventListener('abort', () => reject(request.reason), { once: true }));
		}
		if (endpoint === 'mahjong/show') return Promise.resolve({
			id: roomId, users: ['alice', 'bob', 'carol', 'dave'], status: 'waiting',
			ready: [submitted > 0, false, false, false], timeControl: 'standard', revision: submitted,
		});
		return Promise.resolve({ username: 'fixture' });
	});
	const wrapper = render(Page, { props: { roomId }, global: { plugins: [intl], stubs: { ...folderStubs, PageWithHeader: { template: '<main><slot /></main>' }, MkA: true } } });
	try {
		await vi.advanceTimersByTimeAsync(0);
		await fireEvent.click(wrapper.getByRole('button', { name: '確認して準備完了' }));
		await vi.advanceTimersByTimeAsync(4900);
		expect(signal?.aborted).toBe(false);
		expect(mocks.api.mock.calls.filter(([name]) => name === 'mahjong/show')).toHaveLength(1);
		await vi.advanceTimersByTimeAsync(100);
		expect(signal?.aborted).toBe(true);
		expect(submitted).toBe(1);
		expect(mocks.api.mock.calls.filter(([name]) => name === 'mahjong/show')).toHaveLength(2);
		expect(wrapper.getByText('@fixture · 準備完了')).toBeTruthy();
		expect((wrapper.getByRole('button', { name: '辞退して部屋を閉じる' }) as HTMLButtonElement).disabled).toBe(false);
	} finally {
		wrapper.unmount();
		vi.useRealTimers();
	}
});

test('declining a waiting invitation sends only waiting intent', async () => {
	const roomId = 'waiting-room';
	mocks.api.mockImplementation(async endpoint => {
		if (endpoint === 'users/show') return { username: 'fixture' };
		return { id: roomId, users: ['alice', 'bob', 'carol', 'dave'], status: 'waiting',
			ready: [false, false, false, false], timeControl: 'standard', revision: 1 };
	});
	const intl = createInternationalization({ initialLocale: 'ja-JP' });
	await intl.ready;
	const wrapper = render(Page, { props: { roomId }, global: { plugins: [intl], stubs: { ...folderStubs, PageWithHeader: { template: '<main><slot /></main>' }, MkA: true } } });
	try {
		await fireEvent.click(await wrapper.findByRole('button', { name: '辞退して部屋を閉じる' }));
		expect(mocks.api).toHaveBeenCalledWith('mahjong/cancel', { roomId, expectedStatus: 'waiting' }, undefined, expect.any(AbortSignal));
		expect(mocks.confirm).not.toHaveBeenCalled();
	} finally { wrapper.unmount(); }
});

test('more rooms reveals older invitations without dropping or duplicating listed rooms', async () => {
	const first = Array.from({ length: 30 }, (_, i) => ({ id: String(i), users: ['bob'], status: 'waiting' }));
	mocks.api.mockImplementation(async (endpoint, input) => endpoint === 'mahjong/rooms'
		? (input?.offset ? [first[29], { id: 'older', users: ['carol'], status: 'waiting' }] : first)
		: { username: input.userId });
	const intl = createInternationalization({ initialLocale: 'ja-JP' });
	await intl.ready;
	const wrapper = render(Page, { global: { plugins: [intl], stubs: { ...folderStubs, PageWithHeader: { template: '<main><slot /></main>' }, MkA: { template: '<a><slot /></a>' } } } });
	try {
		await fireEvent.click(await wrapper.findByRole('button', { name: 'さらに表示' }));
		await wrapper.findByText('準備中 · @carol');
		expect(mocks.api).toHaveBeenCalledWith('mahjong/rooms', { offset: 30 }, undefined, expect.any(AbortSignal));
		expect(wrapper.getAllByText('準備中 · @bob')).toHaveLength(30);
		expect(wrapper.queryByRole('button', { name: 'さらに表示' })).toBeNull();
	} finally { wrapper.unmount(); }
});

test('the room limit stays visible after a successful list refresh until dismissed', async () => {
	mocks.api.mockImplementation(endpoint => endpoint === 'mahjong/create' ? Promise.reject({ code: 'ROOM_LIMIT' }) : Promise.resolve([]));
	for (const id of ['bob', 'carol', 'dave']) mocks.selectUser.mockResolvedValueOnce({ id, username: id });
	const intl = createInternationalization({ initialLocale: 'ja-JP' });
	await intl.ready;
	const wrapper = render(Page, { global: { plugins: [intl], stubs: { ...folderStubs, PageWithHeader: { template: '<main><slot /></main>' }, MkA: true } } });
	try {
		for (const button of wrapper.getAllByRole('button', { name: '参加者を選ぶ' })) await fireEvent.click(button);
		await fireEvent.click(wrapper.getByRole('button', { name: '部屋を作る' }));
		await nextTick();
		await nextTick();
		expect(mocks.api.mock.calls.map(([name]) => name)).toEqual(['mahjong/rooms', 'mahjong/create', 'mahjong/rooms']);
		expect(wrapper.getByRole('alert').textContent).toContain('3部屋まで');
		expect(wrapper.getByRole('alert').textContent).toContain('既存の部屋を閉じて');
		await fireEvent.click(wrapper.getByRole('button', { name: '閉じる' }));
		expect(wrapper.queryByRole('alert')).toBeNull();
	} finally { wrapper.unmount(); }
});

test('expanded room lists keep polling for new invitations and status changes without losing history', async () => {
	const first = Array.from({ length: 30 }, (_, i) => ({ id: String(i), users: ['bob'], status: 'waiting' }));
	mocks.api.mockImplementation(async (endpoint, input) => endpoint === 'mahjong/rooms'
		? (input?.offset ? [{ id: 'older', users: ['carol'], status: 'waiting' }] : first.slice(0, 30))
		: { username: input.userId });
	const intl = createInternationalization({ initialLocale: 'ja-JP' });
	await intl.ready;
	vi.useFakeTimers();
	const wrapper = render(Page, { global: { plugins: [intl], stubs: { ...folderStubs, PageWithHeader: { template: '<main><slot /></main>' }, MkA: { template: '<a><slot /></a>' } } } });
	try {
		await vi.advanceTimersByTimeAsync(0);
		await fireEvent.click(wrapper.getByRole('button', { name: 'さらに表示' }));
		await vi.advanceTimersByTimeAsync(0);
		expect(wrapper.getByText('準備中 · @carol')).toBeTruthy();
		first[0] = { ...first[0], status: 'playing' };
		first.unshift({ id: 'new', users: ['dave'], status: 'waiting' });
		await vi.advanceTimersByTimeAsync(4000);
		expect(wrapper.getByText('準備中 · @dave')).toBeTruthy();
		expect(wrapper.getByText('対局中 · @bob')).toBeTruthy();
		expect(wrapper.getAllByText('準備中 · @bob')).toHaveLength(29);
		expect(wrapper.getByText('準備中 · @carol')).toBeTruthy();
		expect(mocks.api.mock.calls.filter(([name, input]) => name === 'mahjong/rooms' && input?.offset)).toHaveLength(1);
		await fireEvent.click(wrapper.getByRole('button', { name: 'さらに表示' }));
		await vi.advanceTimersByTimeAsync(0);
		expect(wrapper.getByText('準備中 · @carol')).toBeTruthy();
		expect(wrapper.queryByRole('button', { name: 'さらに表示' })).toBeNull();
	} finally {
		wrapper.unmount();
		vi.useRealTimers();
	}
});

test.each([{ count: 61, moved: 0 }, { count: 91, moved: 0 }, { count: 61, moved: 30 }, { count: 91, moved: 60 }])('paging through $count rooms after cancelling room $moved reaches invitations shifted before the old offset', async ({ count, moved }) => {
	const rooms = Array.from({ length: count }, (_, i) => ({ id: `room-${i}`, users: [`player-${i}`], status: 'waiting' }));
	const roomOffsets: number[] = [];
	mocks.api.mockImplementation(async (endpoint, input) => {
		if (endpoint !== 'mahjong/rooms') return { username: input.userId };
		const offset = input?.offset ?? 0;
		roomOffsets.push(offset);
		return rooms.slice(offset, offset + 30);
	});
	const intl = createInternationalization({ initialLocale: 'ja-JP' });
	await intl.ready;
	vi.useFakeTimers();
	const wrapper = render(Page, { global: { plugins: [intl], stubs: { ...folderStubs, PageWithHeader: { template: '<main><slot /></main>' }, MkA: { props: ['to'], template: '<a :href="to"><slot /></a>' } } } });
	try {
		await vi.advanceTimersByTimeAsync(0);
		await fireEvent.change(wrapper.getByRole('combobox'), { target: { value: 'relaxed' } });
		const loadedOffsets = count === 61 ? [30] : [30, 60];
		for (const offset of loadedOffsets) {
			await fireEvent.click(wrapper.getByRole('button', { name: 'さらに表示' }));
			await vi.advanceTimersByTimeAsync(0);
			expect(roomOffsets.at(-1)).toBe(offset);
		}
		const lastLoaded = `準備中 · @player-${count - 2}`;
		const unseen = `準備中 · @player-${count - 1}`;
		expect(wrapper.getByText(lastLoaded)).toBeTruthy();
		expect(wrapper.queryByText(unseen)).toBeNull();

		// Cancelled rooms move behind pending invitations in the real API order.
		const [cancelled] = rooms.splice(moved, 1);
		rooms.push({ ...cancelled, status: 'cancelled' });
		await vi.advanceTimersByTimeAsync(2000);
		const initialCalls = roomOffsets.slice(0, -1);
		expect(roomOffsets.at(-1)).toBe(0);
		expect(wrapper.getByText(lastLoaded)).toBeTruthy();
		expect(wrapper.queryByText(unseen)).toBeNull();
		expect((wrapper.getByRole('combobox') as HTMLSelectElement).value).toBe('relaxed');

		await fireEvent.click(wrapper.getByRole('button', { name: 'さらに表示' }));
		await vi.advanceTimersByTimeAsync(0);
		expect(wrapper.getByText(unseen)).toBeTruthy();
		expect(wrapper.getByText(lastLoaded)).toBeTruthy();
		expect(roomOffsets).toEqual([...initialCalls, 0, ...loadedOffsets]);
		if (wrapper.queryByRole('button', { name: 'さらに表示' })) {
			await fireEvent.click(wrapper.getByRole('button', { name: 'さらに表示' }));
			await vi.advanceTimersByTimeAsync(0);
		}
		expect(wrapper.getByText(`取り消し・中断 · @player-${moved}`)).toBeTruthy();
		const hrefs = wrapper.getAllByRole('link').map(link => link.getAttribute('href'));
		expect(hrefs).toHaveLength(count);
		expect(new Set(hrefs).size).toBe(count);
		expect(wrapper.queryByRole('button', { name: 'さらに表示' })).toBeNull();
	} finally {
		wrapper.unmount();
		vi.useRealTimers();
	}
});

test('each page gets its own deadline when adding invitations', async () => {
	const rooms = Array.from({ length: 61 }, (_, i) => ({ id: `room-${i}`, users: [`player-${i}`], status: 'waiting' }));
	let delay = 0;
	mocks.api.mockImplementation(async (endpoint, input, _token, signal?: AbortSignal) => {
		if (endpoint !== 'mahjong/rooms') return { username: input.userId };
		if (delay) await new Promise<void>((resolve, reject) => {
			const timer = window.setTimeout(resolve, delay);
			signal?.addEventListener('abort', () => { window.clearTimeout(timer); reject(signal.reason); }, { once: true });
		});
		const offset = input?.offset ?? 0;
		return rooms.slice(offset, offset + 30);
	});
	const intl = createInternationalization({ initialLocale: 'ja-JP' });
	await intl.ready;
	vi.useFakeTimers();
	const wrapper = render(Page, { global: { plugins: [intl], stubs: { ...folderStubs, PageWithHeader: { template: '<main><slot /></main>' }, MkA: { props: ['to'], template: '<a :href="to"><slot /></a>' } } } });
	try {
		await vi.advanceTimersByTimeAsync(0);
		await fireEvent.click(wrapper.getByRole('button', { name: 'さらに表示' }));
		await vi.advanceTimersByTimeAsync(0);
		expect(wrapper.getByText('準備中 · @player-59')).toBeTruthy();
		delay = 2600;
		await fireEvent.click(wrapper.getByRole('button', { name: 'さらに表示' }));
		await vi.advanceTimersByTimeAsync(5200);
		expect(wrapper.getByText('準備中 · @player-60')).toBeTruthy();
	} finally {
		wrapper.unmount();
		vi.useRealTimers();
	}
});

test('creation keeps its key after a timeout and replaces it for edited inputs or after confirmed success', async () => {
	const attempts: string[] = [];
	for (const id of ['bob', 'carol', 'dave']) mocks.selectUser.mockResolvedValueOnce({ id, username: id });
	mocks.api.mockImplementation((endpoint, input, _token, signal?: AbortSignal) => {
		if (endpoint !== 'mahjong/create') return Promise.resolve([]);
		attempts.push(input.requestId);
		if (attempts.length === 1) return new Promise((_resolve, reject) => signal?.addEventListener('abort', () => reject(signal.reason), { once: true }));
		if (attempts.length === 2) return Promise.reject(new Error('connection lost'));
		return Promise.resolve({ id: 'new-room' });
	});
	const intl = createInternationalization({ initialLocale: 'ja-JP' });
	await intl.ready;
	vi.useFakeTimers();
	const push = vi.spyOn(router, 'push').mockImplementation(() => {});
	const wrapper = render(Page, { global: { plugins: [intl], stubs: { ...folderStubs, PageWithHeader: { template: '<main><slot /></main>' }, MkA: true } } });
	try {
		for (const button of wrapper.getAllByRole('button', { name: '参加者を選ぶ' })) await fireEvent.click(button);
		const create = wrapper.getByRole('button', { name: '部屋を作る' });
		await fireEvent.click(create);
		await vi.advanceTimersByTimeAsync(5000);
		await fireEvent.click(create);
		await vi.advanceTimersByTimeAsync(0);
		expect(attempts).toEqual([expect.any(String), attempts[0]]);
		await fireEvent.update(wrapper.getByRole('combobox', { name: '持ち時間' }), 'unlimited');
		await fireEvent.click(create);
		await vi.advanceTimersByTimeAsync(0);
		expect(attempts[2]).not.toBe(attempts[1]);
		expect(push).toHaveBeenCalledTimes(1);
		await fireEvent.click(create);
		await vi.advanceTimersByTimeAsync(0);
		expect(attempts[3]).not.toBe(attempts[2]);
		expect(push).toHaveBeenCalledTimes(2);
	} finally {
		wrapper.unmount();
		push.mockRestore();
		vi.useRealTimers();
	}
});
