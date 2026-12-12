/*
 * SPDX-FileCopyrightText: misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import { fireEvent, render, within } from '@testing-library/vue';
import { afterEach, beforeEach, expect, test } from 'vitest';
import { createInternationalization } from 'virtual:vite-vue-internationalization';
import Table from '../../frontend/components/Table.vue';
import type { MahjongView } from '../../shared/view.schema.js';

const layoutKey = 'mahjong-table-layout';
beforeEach(() => localStorage.removeItem(layoutKey));
afterEach(() => localStorage.removeItem(layoutKey));

const view: MahjongView = {
	id: 'room', version: '9k-invite-v1', timeControl: 'standard', users: ['alice', 'bob', 'carol', 'dave'], ready: [true, true, true, true],
	status: 'playing', revision: 1, serverTime: 1000, outcome: null,
	snapshot: {
		roundWind: 0, handNumber: 0, honba: 0, riichiSticks: 0, turnSeat: 0, remainingTiles: 69, doraIndicators: ['z7'],
		seats: ['alice', 'bob', 'carol', 'dave'].map((userId, index) => ({ userId, score: 25000, concealedHand: index === 0 ? 'm123456789p123s1s1' : null, concealedCount: index === 0 ? 14 : 13, melds: [], discards: [] })),
	},
	phase: { id: 'phase', kind: 'zimo', deadline: 31000, submitted: false, actions: [{ id: 'discard:s1_', kind: 'discard', tiles: 's1_' }] },
};

test('renders only the supplied private hand, emits the offered action, and disables expired or submitted input', async () => {
	const intl = createInternationalization({ initialLocale: 'ja-JP' });
	await intl.ready;
	const wrapper = render(Table, { global: { plugins: [intl] }, props: { view, userId: 'alice', names: {}, busy: false, seconds: 30 } });
	try {
		expect(wrapper.getAllByRole('img', { name: '🀫' })).toHaveLength(39);
		const button = wrapper.getByRole('button', { name: '打牌（ツモ切り） s1' }) as HTMLButtonElement;
		await fireEvent.click(button);
		expect(wrapper.emitted().action).toEqual([['discard:s1_']]);
		await wrapper.rerender({ seconds: 0 });
		expect(button.disabled).toBe(true);
		await wrapper.rerender({ seconds: 30, view: { ...view, phase: { ...view.phase!, submitted: true, actions: [] } } });
		expect(wrapper.queryAllByRole('button')).toHaveLength(0);
	} finally {
		wrapper.unmount();
	}
});

test('unlimited play shows no countdown and keeps a legal discard enabled', async () => {
	const intl = createInternationalization({ initialLocale: 'ja-JP' });
	await intl.ready;
	const unlimited = { ...view, timeControl: 'unlimited' as const, phase: { ...view.phase!, deadline: null } };
	const wrapper = render(Table, { global: { plugins: [intl] }, props: { view: unlimited, userId: 'alice', names: {}, busy: false, seconds: null } });
	try {
		expect(wrapper.queryByText(/\d+秒/)).toBeNull();
		const button = wrapper.getByRole('button', { name: '打牌（ツモ切り） s1' }) as HTMLButtonElement;
		expect(button.disabled).toBe(false);
		await fireEvent.click(button);
		expect(wrapper.emitted().action).toEqual([['discard:s1_']]);
	} finally {
		wrapper.unmount();
	}
});

test.each([
	['discard', '打牌'],
	['riichi', 'リーチ'],
] as const)('distinguishes hand and draw variants of the same %s tile without changing action IDs', async (kind, label) => {
	const intl = createInternationalization({ initialLocale: 'ja-JP' });
	await intl.ready;
	const phase = {
		...view.phase!,
		actions: [
			{ id: `${kind}:s1`, kind, tiles: 's1' },
			{ id: `${kind}:s1_`, kind, tiles: 's1_' },
		],
	};
	const wrapper = render(Table, { global: { plugins: [intl] }, props: { view: { ...view, phase }, userId: 'alice', names: {}, busy: false, seconds: 30 } });
	try {
		await fireEvent.update(wrapper.getByRole('combobox', { name: '表示' }), 'list');
		await fireEvent.click(wrapper.getByRole('button', { name: `${label}（手出し） s1` }));
		await fireEvent.click(wrapper.getByRole('button', { name: `${label}（ツモ切り） s1` }));
		expect(wrapper.emitted().action).toEqual([[`${kind}:s1`], [`${kind}:s1_`]]);
	} finally {
		wrapper.unmount();
	}
});

test.each([
	['hule', 'win', [8000, -8000, 0, 0]],
	['pingju', 'draw', [1500, -1500, 1500, -1500]],
] as const)('shows each seat’s %s delta without changing its score before the next phase', async (kind, result, deltas) => {
	const intl = createInternationalization({ initialLocale: 'ja-JP' });
	await intl.ready;
	const rotated = [2, 0, 3, 1].map((index, seat) => ({
		...view.snapshot!.seats[index],
		score: [33000, 17000, 27000, 23000][seat],
	}));
	const formatter = new Intl.NumberFormat(undefined, { signDisplay: 'exceptZero' });
	const resultView: MahjongView = {
		...view,
		snapshot: { ...view.snapshot!, seats: rotated },
		phase: { ...view.phase!, kind, actions: [{ id: 'continue:', kind: 'continue', tiles: '' }] },
		outcome: { kind: result, winner: result === 'win' ? 2 : null, name: '', points: result === 'win' ? 8000 : 0, yaku: [], deltas: [...deltas] },
	};
	const wrapper = render(Table, { global: { plugins: [intl] }, props: { view: resultView, userId: 'alice', names: {}, busy: false, seconds: 10 } });
	try {
		const assertResult = () => {
			for (const [index, seat] of rotated.entries()) {
				const queries = within(wrapper.getByText(new RegExp(seat.userId + '$')).closest('section')!);
				expect(queries.getByText(seat.score.toLocaleString())).toBeTruthy();
				expect(queries.getByText('点数増減')).toBeTruthy();
				expect(queries.getByText(formatter.format(deltas[index]))).toBeTruthy();
			}
		};
		assertResult();
		await wrapper.rerender({ view: { ...resultView, phase: { ...resultView.phase!, submitted: true, actions: [] } } });
		assertResult();
		await wrapper.rerender({ view: { ...resultView, phase: view.phase, outcome: null } });
		expect(wrapper.queryAllByText('点数増減')).toHaveLength(0);
	} finally {
		wrapper.unmount();
	}
});

test('distinguishes calls and concealed kan in a resumed table using the core seat order', async () => {
	const intl = createInternationalization({ initialLocale: 'ja-JP' });
	await intl.ready;
	const resumed: MahjongView = {
		...view,
		snapshot: {
			...view.snapshot!,
			seats: [2, 0, 1, 3].map(index => {
				const seat = view.snapshot!.seats[index];
				return {
					...seat,
					melds: index === 0 ? ['p40-6', 's505=', 'z5555+', 'm444-4'] : index === 1 ? ['z6666'] : [],
				};
			}),
		},
	};
	const wrapper = render(Table, { global: { plugins: [intl] }, props: { view: resumed, userId: 'alice', names: { carol: '@carol' }, busy: false, seconds: 30 } });
	try {
		const chi = within(wrapper.getByRole('group', { name: 'チー · 鳴き元: 東 @carol' }));
		expect(chi.getAllByRole('img', { name: /^p[046]$/ }).map(tile => tile.getAttribute('aria-label'))).toEqual(['p4', 'p0', 'p6']);
		expect(chi.getByRole('img', { name: 'p0' }).getAttribute('data-sideways')).toBe('true');
		expect(chi.getByRole('img', { name: 'p4' }).hasAttribute('data-sideways')).toBe(false);
		expect(wrapper.getByRole('group', { name: '暗槓' }).querySelector('[data-sideways]')).toBeNull();
		expect(wrapper.getByText('ポン · 鳴き元: 北 dave')).toBeTruthy();
		expect(wrapper.getByRole('group', { name: '大明槓 · 鳴き元: 西 bob' })).toBeTruthy();
		expect(wrapper.getByRole('group', { name: '加槓 · 鳴き元: 東 @carol' })).toBeTruthy();
		expect(wrapper.getByRole('group', { name: '暗槓' })).toBeTruthy();
	} finally {
		wrapper.unmount();
	}
});

test('shows the ordered final scores only for a completed match', async () => {
	const intl = createInternationalization({ initialLocale: 'ja-JP' });
	await intl.ready;
	const wrapper = render(Table, { global: { plugins: [intl] }, props: { view, userId: 'bob', names: { dave: '@dave' }, busy: false, seconds: 0 } });
	try {
		expect(wrapper.queryByRole('list', { name: '最終順位' })).toBeNull();
		const standings = ['dave', 'alice', 'bob', 'carol'].map(userId => ({ userId, score: 25000 }));
		await wrapper.rerender({ view: { ...view, status: 'ended', phase: null, standings } });
		expect(wrapper.getByRole('list', { name: '最終順位' })).toBeTruthy();
		expect(wrapper.getAllByRole('listitem').map(row => row.textContent)).toEqual(['@dave', 'alice', 'bob', 'carol'].map(name => name + (25000).toLocaleString()));
		expect(wrapper.queryAllByRole('button')).toHaveLength(0);
	} finally {
		wrapper.unmount();
	}
});

test('uses the table by default, rotates seats relative to the viewer, and remembers list mode', async () => {
	const intl = createInternationalization({ initialLocale: 'ja-JP' });
	await intl.ready;
	const options = { global: { plugins: [intl] }, props: { view, userId: 'carol', names: {}, busy: false, seconds: 30 } };
	const wrapper = render(Table, options);
	try {
		const picker = wrapper.getByRole('combobox', { name: '表示' }) as HTMLSelectElement;
		expect(picker.value).toBe('table');
		for (const [id, position] of Object.entries({ carol: 'self', dave: 'right', alice: 'opposite', bob: 'left' })) {
			expect(wrapper.getByText(new RegExp(id + '$')).closest('section')?.dataset.position).toBe(position);
		}
		await fireEvent.update(picker, 'list');
		expect(localStorage.getItem(layoutKey)).toBe('list');
	} finally {
		wrapper.unmount();
	}
	const nextRoom = render(Table, options);
	try {
		expect((nextRoom.getByRole('combobox', { name: '表示' }) as HTMLSelectElement).value).toBe('list');
	} finally {
		nextRoom.unmount();
	}
});

test('direct discard targets distinguish hand/draw copies and keep non-discard actions separate', async () => {
	const intl = createInternationalization({ initialLocale: 'ja-JP' });
	await intl.ready;
	const phase = {
		...view.phase!,
		actions: [
			{ id: 'd-hand', kind: 'discard', tiles: 's1' },
			{ id: 'd-drawn', kind: 'discard', tiles: 's1_' },
			{ id: 'r', kind: 'riichi', tiles: 's1_' },
		] satisfies NonNullable<MahjongView['phase']>['actions'],
	};
	const wrapper = render(Table, { global: { plugins: [intl] }, props: { view: { ...view, phase }, userId: 'alice', names: {}, busy: false, seconds: 30 } });
	try {
		const hand = within(wrapper.getAllByLabelText('手牌').at(-1)!);
		await fireEvent.click(hand.getByRole('button', { name: '打牌（手出し） s1' }));
		await fireEvent.click(hand.getByRole('button', { name: '打牌（ツモ切り） s1' }));
		await fireEvent.click(wrapper.getByRole('button', { name: 'リーチ s1' }));
		expect(wrapper.emitted().action).toEqual([['d-hand'], ['d-drawn'], ['r']]);
		await wrapper.rerender({ busy: true });
		expect(hand.getAllByRole('button').every(button => (button as HTMLButtonElement).disabled)).toBe(true);
	} finally {
		wrapper.unmount();
	}
});

test('keeps a short reaction actionable beside a full four-row river and expires both options', async () => {
	const intl = createInternationalization({ initialLocale: 'ja-JP' });
	await intl.ready;
	const reaction: MahjongView = {
		...view,
		snapshot: {
			...view.snapshot!,
			turnSeat: 3,
			seats: view.snapshot!.seats.map(seat => ({ ...seat, discards: [...Array<string>(23).fill('s1'), 's1*'] })),
		},
		phase: {
			...view.phase!,
			kind: 'dapai',
			actions: [{ id: 'call', kind: 'pon', tiles: 's111-' }, { id: 'skip', kind: 'pass', tiles: '' }],
		},
	};
	const wrapper = render(Table, { global: { plugins: [intl] }, props: { view: reaction, userId: 'alice', names: {}, busy: false, seconds: 5 } });
	try {
		expect(wrapper.getByRole('timer').textContent).toBe('5秒');
		for (const river of wrapper.getAllByLabelText('捨て牌')) {
			expect(within(river).getAllByRole('img', { name: 's1' })).toHaveLength(24);
			expect(river.querySelectorAll('[data-sideways]')).toHaveLength(1);
			expect(within(river).getAllByRole('img', { name: 's1' }).at(-1)?.getAttribute('data-sideways')).toBe('true');
		}
		const pon = wrapper.getByRole('button', { name: /^ポン/ }) as HTMLButtonElement;
		const pass = wrapper.getByRole('button', { name: '見送る' }) as HTMLButtonElement;
		await fireEvent.click(pon);
		await fireEvent.click(pass);
		expect(wrapper.emitted().action).toEqual([['call'], ['skip']]);
		await wrapper.rerender({ seconds: 0 });
		expect(pon.disabled && pass.disabled).toBe(true);
	} finally {
		wrapper.unmount();
	}
});
