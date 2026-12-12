<!--
SPDX-FileCopyrightText: syuilo and misskey-project
SPDX-License-Identifier: AGPL-3.0-only
Seat/felt presentation adapted from upstream PR #13112; see ../../README.md.
-->
<template>
<div :class="[$style.table, { [$style.boardMode]: layout === 'table' }]">
	<div v-if="view.status === 'playing'" :class="$style.toolbar">
		<div v-if="layout === 'table'" :class="$style.clock">
			<span role="status">{{ phaseLabel }}</span>
			<strong v-if="seconds !== null" role="timer" :class="{ [$style.urgent]: seconds <= 5 }">{{ seconds }}{{ $locale.sfc.seconds }}</strong>
		</div>
		<label :class="$style.layoutPicker">
			{{ $locale.sfc.layout }}
			<select v-model="layout">
				<option value="table">{{ $locale.sfc.tableLayout }}</option>
				<option value="list">{{ $locale.sfc.listLayout }}</option>
			</select>
		</label>
	</div>
	<section v-if="view.status === 'ended'" :class="$style.results">
		<h2>{{ $locale.sfc.ended }}</h2>
		<ol v-if="view.standings" :aria-label="$locale.sfc.standings">
			<li v-for="row in view.standings" :key="row.userId"><span>{{ names[row.userId] ?? row.userId }}</span><strong>{{ row.score.toLocaleString() }}</strong></li>
		</ol>
	</section>
	<div :class="$style.seats" :data-layout="layout">
		<div v-if="view.snapshot && view.status !== 'ended'" :class="$style.summary">
			<svg v-if="layout === 'table'" :class="$style.compass" viewBox="0 0 100 100" aria-hidden="true">
				<path v-for="entry in seats" :key="entry.position" :transform="`rotate(${positions.indexOf(entry.position) * -90} 50 50)`" d="M35 97H65" :class="{ [$style.activeEdge]: entry.index === view.snapshot?.turnSeat }"/>
			</svg>
			<strong>{{ winds[view.snapshot.roundWind] }} {{ view.snapshot.handNumber + 1 }}{{ $locale.sfc.hand }} · {{ view.snapshot.honba }}{{ $locale.sfc.honba }}</strong>
			<span>{{ $locale.sfc.remaining }} {{ view.snapshot.remainingTiles }} · {{ $locale.sfc.riichiSticks }} {{ view.snapshot.riichiSticks }}</span>
			<div :class="$style.dora">{{ $locale.sfc.dora }} <span><Tile v-for="(tile, i) in view.snapshot.doraIndicators" :key="i" :tile="tile"/></span></div>
		</div>
		<section v-for="entry in seats" :key="entry.seat.userId" :data-position="entry.position" :class="[$style.seat, { [$style.turn]: entry.index === view.snapshot?.turnSeat, [$style.mine]: entry.seat.userId === userId }]">
			<header>
				<strong :title="names[entry.seat.userId] ?? entry.seat.userId"><span :class="$style.wind">{{ winds[entry.index] }}</span> {{ names[entry.seat.userId] ?? entry.seat.userId }}</strong>
				<b>{{ entry.seat.score.toLocaleString() }}</b>
				<div v-if="entry.delta !== undefined" :class="$style.delta">
					{{ $locale.sfc.scoreChange }} <strong>{{ deltaFormatter.format(entry.delta) }}</strong>
				</div>
			</header>
			<div :class="$style.rack" :style="{ '--rack-size': entry.rackSize }">
				<div :class="$style.tiles" :aria-label="$locale.sfc.handTiles">
					<template v-for="({ tile, discard }, i) in entry.tiles" :key="i">
						<button
							v-if="discard"
							type="button"
							:class="[$style.tileButton, { [$style.drawn]: discard.tiles.endsWith('_') }]"
							:aria-label="discardLabel(discard)"
							:disabled="busy || seconds === 0"
							@click="$emit('action', discard.id)"
						><Tile :tile="tile"/></button>
						<Tile v-else :tile="tile"/>
					</template>
				</div>
				<div v-for="(meld, i) in entry.melds" :key="`meld-${i}`" :class="$style.meld" role="group" :aria-label="meld.label" :title="meld.label">
					<div :class="$style.meldTiles">
						<Tile v-for="(tile, j) in meld.tiles" :key="j" :tile="tile" :class="{ [$style.meldCalledTile]: meld.calledTileIndex === j }"/>
					</div>
					<small v-if="meld.label" :class="$style.meldLabel" aria-hidden="true">{{ meld.label }}</small>
				</div>
			</div>
			<div :class="$style.river" :style="{ '--river-rows': Math.max(3, Math.ceil(entry.seat.discards.length / 6)) }" :aria-label="$locale.sfc.discards">
				<span v-for="(tile, i) in entry.seat.discards" :key="i" :class="{ [$style.riichi]: tile.includes('*'), [$style.called]: /[+=-]/.test(tile) }"><Tile :tile="tile.slice(0, 2)"/></span>
			</div>
		</section>
	</div>
	<div v-if="view.outcome" :class="$style.notice">{{ view.outcome.winner !== null ? names[view.users[view.outcome.winner]] : view.outcome.name }} {{ view.outcome.points || '' }} {{ view.outcome.yaku.join(' · ') }}</div>
	<div v-if="view.status !== 'ended' && layout === 'list'" :class="$style.notice" aria-live="polite">
		{{ phaseLabel }}<span v-if="seconds !== null"> · {{ seconds }}{{ $locale.sfc.seconds }}</span>
	</div>
	<div v-if="otherActions.length" :class="$style.actions">
		<button v-for="action in otherActions" :key="action.id" type="button" :disabled="busy || seconds === 0" :class="[$style.action, { [$style.pass]: action.kind === 'pass' }]" @click="$emit('action', action.id)">
			<span>
				{{ $locale.sfc[action.kind] }}<template v-if="hasSameTileAlternative(action)">（{{ action.tiles.endsWith('_') ? $locale.sfc.drawnDiscard : $locale.sfc.handDiscard }}）</template>
			</span>
			<span v-if="action.tiles"><Tile v-for="(tile, i) in handTiles(action.tiles)" :key="i" :tile="tile"/></span>
		</button>
	</div>
</div>
</template>
<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import { describeMeld, handTiles } from '../../shared/hand.js';
import Tile from './Tile.vue';
import type { MahjongView } from '../../shared/view.schema.js';
const props = defineProps<{ view: MahjongView; userId: string; names: Record<string, string>; busy: boolean; seconds: number | null }>();
defineEmits<{ action: [id: string] }>();

type Action = NonNullable<MahjongView['phase']>['actions'][number];
type Layout = 'table' | 'list';
const layoutKey = 'mahjong-table-layout';

function savedLayout(): Layout {
	try {
		return localStorage.getItem(layoutKey) === 'list' ? 'list' : 'table';
	} catch {
		return 'table';
	}
}

const layout = ref<Layout>(savedLayout());
watch(layout, value => {
	try {
		localStorage.setItem(layoutKey, value);
	} catch {
		// The selection still works for the current room if storage is unavailable.
	}
});

const availableActions = computed(() => {
	const { status, phase } = props.view;
	return status === 'playing' && phase && !phase.submitted ? phase.actions : [];
});
const phaseLabel = computed(() => {
	const labels = $locale.value.sfc;
	const phase = props.view.phase;
	if (phase?.kind === 'hule') return labels.win;
	if (phase?.kind === 'pingju') return labels.draw;
	return availableActions.value.length ? labels.choose : labels.waiting;
});

// The compact core hand appends a separate suit + digit for a drawn tile.
// Map only server-offered discards; in particular, a drawn red five and a
// concealed five are distinct, and after a call there is no drawn tile.
const directDiscards = computed(() => {
	const hand = props.view.snapshot?.seats.find(seat => seat.userId === props.userId)?.concealedHand;
	const byIndex = new Map<number, Action>();
	const placedIds = new Set<string>();
	if (layout.value !== 'table' || !hand) return { byIndex, placedIds };
	const tiles = handTiles(hand);
	const discardActions = availableActions.value.filter(action => action.kind === 'discard');
	const last = tiles.at(-1);
	const drawn = last !== undefined && hand.replace(/\*$/, '').endsWith(last)
		? discardActions.find(action => action.tiles === `${last}_`)
		: undefined;
	const handActions = new Map(discardActions.filter(action => !action.tiles.endsWith('_')).map(action => [action.tiles, action]));
	for (const [index, tile] of tiles.entries()) {
		const action = drawn && index === tiles.length - 1 ? drawn : handActions.get(tile);
		if (action) {
			byIndex.set(index, action);
			placedIds.add(action.id);
		}
	}
	return { byIndex, placedIds };
});
const otherActions = computed(() => availableActions.value.filter(action => !directDiscards.value.placedIds.has(action.id)));

function discardLabel(action: Action): string {
	const labels = $locale.value.sfc;
	const drawn = action.tiles.endsWith('_');
	const variant = drawn || hasSameTileAlternative(action) ? `（${drawn ? labels.drawnDiscard : labels.handDiscard}）` : '';
	return `${labels.discard}${variant} ${action.tiles.replace(/_$/, '')}`;
}

function hasSameTileAlternative(action: Action): boolean {
	if (action.kind !== 'discard' && action.kind !== 'riichi') return false;
	// The core marks a discard of the just-drawn tile with a trailing underscore.
	const alternate = action.tiles.endsWith('_') ? action.tiles.slice(0, -1) : `${action.tiles}_`;
	return props.view.phase?.actions.some(other => other.kind === action.kind && other.tiles === alternate) ?? false;
}

const winds = ['東', '南', '西', '北'] as const;
const positions = ['self', 'right', 'opposite', 'left'] as const;
const deltaFormatter = new Intl.NumberFormat(undefined, { signDisplay: 'exceptZero' });
const seats = computed(() => {
	const { phase, snapshot, outcome } = props.view;
	if (!snapshot) return [];
	// Result deltas are in core seat order, before this table moves the viewer's seat last.
	const deltas = phase?.kind === 'hule' || phase?.kind === 'pingju' ? outcome?.deltas : undefined;
	const ownIndex = snapshot.seats.findIndex(seat => seat.userId === props.userId);
	return snapshot.seats.map((seat, index) => ({
		seat, index, delta: deltas?.[index],
		position: positions[(index - ownIndex + positions.length) % positions.length],
		tiles: (seat.concealedHand ? handTiles(seat.concealedHand) : Array<string>(seat.concealedCount).fill('_')).map((tile, i) => ({
			tile,
			discard: index === ownIndex ? directDiscards.value.byIndex.get(i) : undefined,
		})),
		rackSize: Math.max(14, seat.concealedCount + seat.melds.reduce((sum, meld) => sum + handTiles(meld).length, 0)),
		melds: seat.melds.map(compact => {
			const meld = describeMeld(compact);
			if (!meld) return { tiles: handTiles(compact), calledTileIndex: null, label: undefined };
			const kind = $locale.value.sfc[meld.kind];
			if (meld.sourceOffset === null) return { ...meld, label: kind };
			const sourceIndex = (index + meld.sourceOffset) % winds.length;
			const sourceUserId = snapshot.seats[sourceIndex].userId;
			const sourceName = props.names[sourceUserId] ?? sourceUserId;
			return { ...meld, label: `${kind} · ${$locale.value.sfc.meldSource}: ${winds[sourceIndex]} ${sourceName}` };
		}),
	})).sort((a, b) => Number(a.seat.userId === props.userId) - Number(b.seat.userId === props.userId));
});
</script>
<locale locale="ja-JP" lang="json">
{"layout":"表示","tableLayout":"卓","listLayout":"一覧","hand":"局","honba":"本場","remaining":"残り","riichiSticks":"供託","dora":"ドラ表示牌","handTiles":"手牌","discards":"捨て牌","scoreChange":"点数増減","standings":"最終順位","ended":"対局終了 — 牌譜は公開されません","waiting":"他の参加者の操作を待っています","choose":"操作を選んでください","seconds":"秒","discard":"打牌","riichi":"リーチ","handDiscard":"手出し","drawnDiscard":"ツモ切り","chi":"チー","pon":"ポン","kan":"カン","closedKan":"暗槓","openKan":"大明槓","addedKan":"加槓","meldSource":"鳴き元","win":"和了","draw":"流局","pass":"見送る","continue":"次へ"}
</locale>
<style module>
.table { padding: 20px; border-radius: 16px; background: radial-gradient(ellipse at top, #286a61, #143e39); color: #fff; font-variant-numeric: tabular-nums; }
.summary { display: flex; align-items: center; justify-content: center; gap: 16px; flex-wrap: wrap; padding: 4px 0 20px; }
.summary > strong { font-size: 1.2em; }
.toolbar { display: flex; justify-content: space-between; align-items: center; gap: 6px; margin-bottom: 10px; }
.layoutPicker { margin-inline-start: auto; display: flex; justify-content: flex-end; align-items: center; gap: 8px; font-size: .85em; }
.layoutPicker select { font: inherit; color: inherit; background: #143e39; border: 1px solid #fff5; border-radius: 5px; padding: 4px 12px; }
.seats { display: grid; grid-template-columns: 1fr 1fr; gap: 12px; }
.summary { grid-column: 1 / -1; }
.seat { min-width: 0; padding: 12px; border: 2px solid transparent; border-radius: 10px; background: #0003; }
.seat > header { display: flex; flex-wrap: wrap; justify-content: space-between; gap: 8px; margin-bottom: 12px; font-size: .85em; overflow-wrap: anywhere; }
.delta { width: 100%; font-size: .85em; font-variant-numeric: tabular-nums; }
.turn { border-color: #f6d78c; }
.mine { background: #ffffff12; }
.tiles { display: flex; flex-wrap: wrap; gap: 1px; }
.meld { display: inline-flex; flex-direction: column; gap: 2px; max-width: 100%; margin: 8px 8px 0 0; vertical-align: top; }
.meldTiles { display: flex; }
.meldCalledTile { transform: rotate(90deg) scale(.7); }
.meldLabel { font-size: .75em; overflow-wrap: anywhere; }
.river { display: grid; grid-template-columns: repeat(6, 30px); gap: 2px; min-height: 48px; padding-top: 12px; }
.riichi { rotate: 90deg; }
.called { opacity: .4; }
.results { max-width: 28rem; margin: 0 auto 16px; }
.results h2 { font-size: 1.05em; text-align: center; }
.results ol { padding-inline-start: 2.5em; }
.results li { padding: 5px 0; overflow-wrap: anywhere; }
.results li strong { margin-inline-start: 12px; font-variant-numeric: tabular-nums; }
.notice { text-align: center; padding: 20px 0 12px; font-weight: bold; }
.actions { display: flex; justify-content: center; flex-wrap: wrap; gap: 8px; }
.action { display: flex; flex-direction: column; align-items: center; gap: 5px; padding: 8px 12px; border: 1px solid #fff5; border-radius: 8px; color: #fff; background: #0003; cursor: pointer; font: inherit; }
.action:hover:not(:disabled), .action:focus-visible { background: #ffffff25; outline: 2px solid #f6d78c; }
.action:disabled { opacity: .5; cursor: default; }
@media (max-width: 600px) { .table { padding: 10px; } .seats { grid-template-columns: 1fr; } .seat { padding: 10px; } .tiles { flex-wrap: nowrap; } .tiles > * { flex: 0 1 30px; min-width: 0; } .summary { gap: 8px; font-size: .85em; } }
.boardMode {
	container-type: inline-size;
	background: radial-gradient(ellipse at 50% 46%, #26785e, #104539);
}
.clock { display: flex; align-items: center; flex-wrap: wrap; gap: 6px; font-size: .9em; }
.clock strong { color: #ffe5a3; white-space: nowrap; }
.clock .urgent { padding: 1px 7px; border-radius: 4px; color: #4d1a0c; background: #ffbf91; }

/* The center, four rivers and racks share one coordinate system. Rotate
   whole groups (not individual images) so discard order follows the seat. */
.boardMode .seats {
	--face: min(4.25cqi, 24px);
	--center: min(35cqi, 196px);
	--space: min(1.5cqi, 10px);
	--depth: calc(var(--face) * 4.3 + 3px);
	grid-template-columns: minmax(0, 1fr) var(--center) minmax(0, 1fr);
	grid-template-rows: auto auto minmax(var(--depth), auto) minmax(var(--center), auto) minmax(var(--depth), auto) auto auto;
	gap: var(--space);
	align-items: center;
	justify-items: center;
	max-width: 760px;
	margin-inline: auto;
}
.boardMode .seat { display: contents; }
.boardMode .seat[data-position="opposite"] { --row: 3; --column: 2; --rotation: 180deg; }
.boardMode .seat[data-position="left"] { --row: 4; --column: 1; --rotation: 90deg; }
.boardMode .seat[data-position="right"] { --row: 4; --column: 3; --rotation: -90deg; }
.boardMode .seat[data-position="self"] { --row: 5; --column: 2; --rotation: 0deg; }
.boardMode .seat > header {
	grid-area: 3 / var(--column);
	align-content: center;
	align-items: center;
	justify-content: center;
	gap: 2px 8px;
	max-width: 100%;
	min-width: 0;
	margin: 0;
	font-size: clamp(.8rem, 2.6cqi, 1rem);
}
.boardMode .seat > header strong { white-space: nowrap; text-overflow: ellipsis; overflow: hidden; font-weight: normal; }
.boardMode .seat > header b { font-size: 1.15em; letter-spacing: .025em; }
.boardMode .wind { display: inline-block; text-align: center; min-width: 1.55em; line-height: 1.55; border-radius: 50%; background: #092e29; font-weight: bold; }
.boardMode .turn .wind { color: #163e31; background: #ffdb89; }
.boardMode .turn > header b { color: #ffdf95; }
.boardMode .delta { text-align: center; }
.boardMode .seat[data-position="opposite"] > header { grid-area: 1 / 1 / 2 / -1; }
.boardMode .seat[data-position="self"] > header { grid-area: 6 / 1 / 7 / -1; }
.boardMode .summary {
	grid-area: 4 / 2;
	position: relative;
	box-sizing: border-box;
	width: 100%;
	min-height: var(--center);
	flex-direction: column;
	gap: 3px;
	padding: 5px 2px;
	text-align: center;
	font-size: clamp(.72rem, 2.4cqi, .95rem);
	background: #0a312c;
	border-radius: 8%;
}
.boardMode .summary > strong { color: #ffe3a1; }
.compass { position: absolute; inset: 0; width: 100%; height: 100%; stroke: #ffffff35; stroke-width: 1.5; stroke-linecap: round; pointer-events: none; }
.compass .activeEdge { stroke: #ffdb89; stroke-width: 2.5; }
.boardMode .dora > span { display: flex; justify-content: center; gap: 1px; margin-top: 2px; }
.boardMode .dora > span > * { width: var(--face); }
.boardMode .river {
	grid-area: var(--row) / var(--column);
	grid-template-columns: repeat(6, var(--face));
	gap: 1px;
	rotate: var(--rotation);
	min-height: 0;
	padding: 0;
}
.boardMode .river > span { display: flex; }
.boardMode .river > span > * { width: 100%; }
.boardMode .riichi { scale: .73; }
.boardMode .seat[data-position="opposite"] .river { align-self: end; }
.boardMode .seat[data-position="self"] .river { align-self: start; }
.boardMode .seat:is([data-position="left"], [data-position="right"]) .river {
	/* Reserve clearance for the rack even with a fourth discard row. */
	--side-face: min(var(--face), calc((25cqi - 6px) * .7 / var(--river-rows)));
	grid-template-columns: repeat(6, var(--side-face));
	/* Offset by half the rotated height so the first row stays at the inner edge. */
	transform: translateY(50%);
}
.boardMode .seat[data-position="left"] .river { justify-self: end; translate: 50% 0; }
.boardMode .seat[data-position="right"] .river { justify-self: start; translate: -50% 0; }
.boardMode .rack {
	--rack-face: calc((min(52cqi, 296px) - 21px) / var(--rack-size));
	display: flex;
	align-items: center;
	justify-content: center;
	flex-wrap: nowrap;
	gap: 3px;
	rotate: var(--rotation);
}
.boardMode .seat[data-position="opposite"] .rack { grid-area: 2 / 1 / 3 / -1; }
.boardMode .seat[data-position="self"] .rack { grid-area: 7 / 1 / 8 / -1; }
.boardMode .seat:is([data-position="left"], [data-position="right"]) .rack {
	grid-area: 4 / var(--column) / 6;
	width: 0;
}
.boardMode .seat[data-position="left"] .rack { justify-self: start; margin-left: var(--rack-face); }
.boardMode .seat[data-position="right"] .rack { justify-self: end; margin-right: var(--rack-face); }
.boardMode .tiles, .boardMode .meldTiles { align-items: center; flex-wrap: nowrap; gap: 1px; }
.boardMode .tiles > *, .boardMode .meldTiles > * { width: var(--rack-face); flex: none; }
.boardMode .meld { flex: none; max-width: none; margin: 0; }
.boardMode .meldLabel { position: absolute; clip-path: inset(50%); width: 1px; height: 1px; overflow: hidden; }
.boardMode .seat[data-position="self"] .tiles { align-items: center; min-height: 44px; }
.boardMode .seat[data-position="self"] .tiles > * { width: min(calc((100cqi - 19px) / 14), 44px); }
.boardMode .seat[data-position="self"] .meldTiles > * { width: min(calc((100cqi - 26px) / 19), 30px); }

.tileButton {
	display: inline-grid;
	place-items: end center;
	min-height: 44px;
	padding: 2px 0;
	border: 0;
	background: transparent;
	border-radius: 4px;
	cursor: pointer;
	touch-action: manipulation;
}
.tileButton > * { width: 100%; }
.tileButton:focus-visible { outline: 2px solid #f6d78c; outline-offset: 1px; transform: translateY(-4px); }
@media (hover: hover) { .tileButton:hover:not(:disabled) { transform: translateY(-4px); } }
.tileButton:disabled { cursor: default; opacity: .66; }
.drawn { margin-inline-start: 4px; }
.boardMode .actions { padding-top: 12px; }
.boardMode .action {
	flex-direction: row;
	min-height: 44px;
	padding: 6px 14px;
	border: 0;
	background: #f8deb0;
	color: #192d29;
	font-weight: bold;
}
.boardMode .action > span:last-child { display: flex; gap: 1px; }
.boardMode .action > span > * { width: 22px; }
.boardMode .action.pass { color: white; background: #092e29; }
.boardMode .action:hover:not(:disabled), .boardMode .action:focus-visible { background: #ffecce; outline-offset: 2px; }
.boardMode .action.pass:hover:not(:disabled), .boardMode .action.pass:focus-visible { background: #16483d; }
</style>
