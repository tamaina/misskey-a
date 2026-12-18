<!--
SPDX-FileCopyrightText: misskey-project
SPDX-License-Identifier: AGPL-3.0-only
-->
<template>
<PageWithHeader>
	<div class="_spacer" style="--MI_SPACER-w: 1000px;">
		<div class="_gaps">
			<header v-if="!roomId"><h1>{{ $locale.sfc.title }}</h1><p>{{ $locale.sfc.description }}</p></header>
			<p v-if="error" role="alert" :class="$style.error">{{ error }} <button type="button" class="_textButton" @click="refresh()">{{ $locale.sfc.retry }}</button></p>
			<p v-if="actionError" role="alert" :class="$style.error">{{ actionError }} <button type="button" class="_textButton" @click="actionError = ''">{{ $locale.sfc.dismiss }}</button></p>
			<nav v-if="roomId" :class="$style.roomNav">
				<MkA to="/mahjong"><i class="ti ti-arrow-left" aria-hidden="true"></i> {{ $locale.sfc.roomList }}</MkA>
				<a v-if="isZen" :href="roomPath">{{ $locale.sfc.normalView }}</a>
				<a v-else-if="view" :href="roomPath + '?zen'" target="_blank" rel="noopener noreferrer" @click="openGame">
					<i class="ti ti-external-link" aria-hidden="true"></i> {{ $locale.sfc.popOut }}
				</a>
			</nav>
			<Table v-if="view && (view.status === 'playing' || view.status === 'ended')" :view="view" :userId="$i!.id" :names="names" :busy="busy" :seconds="seconds" @action="submit"/>
			<MkFolder :canPage="false">
				<template #icon><i class="ti ti-book" aria-hidden="true"></i></template>
				<template #label>{{ $locale.sfc.rulesTitle }}</template>
				<template #suffix>{{ ruleVersion }}</template>
				<div class="_gaps_s" :class="$style.rules">
					<p>{{ $locale.sfc.timeControl }}: {{ timingText(view?.timeControl ?? timeControl) }}</p>
					<p v-if="(view?.timeControl ?? timeControl) !== 'unlimited'">{{ $locale.sfc.timeouts }}</p>
					<p>{{ $locale.sfc.points }}</p>
					<p>{{ $locale.sfc.abortPolicy }}</p>
					<dl><template v-for="(value, key) in rules" :key="key"><dt>{{ key }}</dt><dd>{{ typeof value === 'object' ? JSON.stringify(value) : String(value) }}</dd></template></dl>
				</div>
			</MkFolder>
			<template v-if="!roomId">
				<section class="_panel _gaps" :class="$style.lobby">
					<h2>{{ $locale.sfc.invite }}</h2>
					<label :class="$style.timeControl">
						{{ $locale.sfc.timeControl }}
						<select v-model="timeControl" :disabled="busy" :class="$style.timeSelect">
							<option v-for="item in timeControlNames" :key="item" :value="item">{{ timingText(item) }}</option>
						</select>
					</label>
					<div class="_buttons"><MkButton v-for="slot in [0, 1, 2]" :key="slot" :disabled="busy" @click="pick(slot)">{{ invitees[slot]?.username ?? $locale.sfc.select }}</MkButton></div>
					<MkButton primary :disabled="busy || invitees.filter(Boolean).length !== 3" @click="create">{{ $locale.sfc.create }}</MkButton>
				</section>
				<section class="_panel _gaps" :class="$style.lobby">
					<h2>{{ $locale.sfc.rooms }}</h2>
					<p v-if="rooms.length === 0">{{ $locale.sfc.noRooms }}</p>
					<MkA v-for="room in rooms" :key="room.id" :to="`/mahjong/${room.id}`" :class="$style.roomLink">{{ $locale.sfc[room.status] }} · {{ room.users.map(id => names[id] ?? id).join(' / ') }}</MkA>
					<MkButton v-if="hasMoreRooms" :disabled="busy || refreshing" @click="loadMore">{{ $locale.sfc.loadMoreRooms }}</MkButton>
				</section>
			</template>
			<template v-else-if="view">
				<section v-if="view.status === 'waiting'" class="_panel _gaps" :class="$style.lobby">
					<h2>{{ $locale.sfc.waiting }}</h2><p>{{ $locale.sfc.consent }}</p>
					<p>{{ $locale.sfc.timeControl }}: {{ timingText(view.timeControl) }}</p>
					<ul><li v-for="(id, i) in view.users" :key="id">{{ names[id] ?? id }} · {{ view.ready[i] ? $locale.sfc.ready : $locale.sfc.notReady }}</li></ul>
					<div class="_buttons"><MkButton primary :disabled="busy || view.ready[view.users.indexOf($i!.id)]" @click="ready">{{ $locale.sfc.agree }}</MkButton><MkButton :disabled="busy" @click="cancel">{{ $locale.sfc.decline }}</MkButton></div>
				</section>
				<p v-else-if="view.status === 'cancelled'">{{ $locale.sfc.cancelledNotice }}</p>
				<MkButton v-if="view.status === 'playing'" danger :disabled="busy || confirmingAbort" @click="abort">{{ $locale.sfc.abort }}</MkButton>
			</template>
			<p v-else>{{ $locale.sfc.loading }}</p>
		</div>
	</div>
</PageWithHeader>
</template>
<script setup lang="ts">
import { computed, ref, watch, onActivated, onBeforeUnmount, onDeactivated } from 'vue';
import { $i } from '@features/auth/frontend/i.js';
import { misskeyApi } from '@features/api/frontend/utility/misskey-api.js';
import { useInterval } from '@features/ui/frontend/shared/use-interval.js';
import { useRouter } from '@features/navigation/frontend/router.js';
import { definePage } from '@features/navigation/frontend/page.js';
import * as os from '@features/ui/frontend/os.js';
import MkFolder from '@features/ui/frontend/components/MkFolder.vue';
import MkButton from '@features/ui/frontend/components/MkButton.vue';
import { defaultTimeControl, rules, ruleVersion, timeControls } from '../../shared/rules.js';
import { roomListPageSize, timeControlNames } from '../../shared/view.schema.js';
import type { TimeControl } from '../../shared/view.schema.js';
import Table from '../components/Table.vue';
import type { MahjongView } from '../../shared/view.schema.js';
import type { Endpoints, entities } from 'misskey-js';

const props = defineProps<{ roomId?: string }>();
const router = useRouter();
const isZen = new URLSearchParams(window.location.search).has('zen');
const roomPath = computed(() => '/mahjong/' + encodeURIComponent(props.roomId ?? ''));
const view = ref<MahjongView | null>(null);
type RoomList = Endpoints['mahjong/rooms']['res'];
const rooms = ref<RoomList>([]);
const names = ref<Record<string, string>>({});
const invitees = ref<(entities.UserLite | null)[]>([null, null, null]);
const busy = ref(false);
const confirmingAbort = ref(false);
const refreshing = ref(false);
const hasMoreRooms = ref(false);
let expandedLobby = false;
const error = ref('');
const actionError = ref('');
const clock = ref(Date.now());
const offset = ref(0);
const timeControl = ref<TimeControl>(defaultTimeControl);
const seconds = computed(() => {
	const deadline = view.value?.phase?.deadline;
	return deadline == null ? null : Math.max(0, Math.ceil((deadline - clock.value - offset.value) / 1000));
});

function openGame(event: MouseEvent) {
	if (event.button !== 0 || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;

	// Keep the ordinary link for browsers that block popup windows.
	const popup = window.open('about:blank', '_blank', 'popup,width=960,height=900');
	if (!popup) return;
	popup.opener = null;
	popup.location.replace(roomPath.value + '?zen');
	event.preventDefault();
}

function timingText(value: TimeControl) {
	const preset = timeControls[value];
	const label = $locale.value.sfc[value];
	if (preset === null) return label;
	const unit = $locale.value.sfc.seconds;
	return label + '（' + $locale.value.sfc.discardTime + ' ' + preset.discard / 1000 + unit
		+ '・' + $locale.value.sfc.reactionTime + ' ' + preset.reaction / 1000 + unit
		+ '・' + $locale.value.sfc.resultTime + ' ' + preset.result / 1000 + unit + '）';
}

const refreshTimeoutMs = 5000;
const mutationTimeoutMs = 5000;
let mutationRequest: AbortController | undefined;
let refreshRequest: AbortController | undefined;
let generation = 0;
let inactive = false;

function accept(next: MahjongView) {
	if (next.id !== props.roomId || (view.value && next.revision < view.value.revision)) return;
	view.value = next;
	offset.value = next.serverTime - Date.now();
}

async function resolveNames(ids: string[]) {
	for (const id of ids) {
		if (names.value[id]) continue;
		names.value[id] = id;
		void misskeyApi('users/show', { userId: id }).then(user => { names.value[id] = `@${user.username}`; }).catch(() => {});
	}
}

function stopRefresh() {
	refreshRequest?.abort();
	refreshRequest = undefined;
	refreshing.value = false;
}

async function refresh(roomOffset = 0) {
	if (refreshRequest || busy.value || inactive) return;
	const request = new AbortController();
	refreshRequest = request;
	refreshing.value = true;

	async function fetchWithinDeadline<T>(fetch: () => Promise<T>): Promise<T> {
		const timeout = window.setTimeout(() => request.abort(), refreshTimeoutMs);
		try {
			return await fetch();
		} finally {
			window.clearTimeout(timeout);
		}
	}

	const current = generation;
	try {
		if (props.roomId) {
			const roomId = props.roomId;
			const next = await fetchWithinDeadline(() => misskeyApi('mahjong/show', { roomId }, undefined, request.signal));
			if (current === generation && !request.signal.aborted) { accept(next); void resolveNames(next.users); }
		} else {
			let pageOffset: number | null = roomOffset;
			while (pageOffset !== null) {
				const input = pageOffset ? { offset: pageOffset } : undefined;
				const next: RoomList = await fetchWithinDeadline(() => misskeyApi('mahjong/rooms', input, undefined, request.signal));
				if (current !== generation || request.signal.aborted) return;
				void resolveNames(next.flatMap(room => room.users));
				if (pageOffset === 0 && expandedLobby && next.length === roomListPageSize) {
					// A changed head can expose more rooms even after reaching the old end.
					if (next.some((room, index) => room.id !== rooms.value[index]?.id)) hasMoreRooms.value = true;
					const updated = new Set(next.map(room => room.id));
					rooms.value = [...next, ...rooms.value.filter(room => !updated.has(room.id))];
					break;
				}

				const previous: RoomList = pageOffset ? rooms.value : [];
				const merged = new Map<string, RoomList[number]>([...previous, ...next].map(room => [room.id, room]));
				hasMoreRooms.value = next.length === roomListPageSize;
				expandedLobby = pageOffset > 0;
				rooms.value = [...merged.values()];
				// Recovering the offset may cross fully loaded pages; don't make users click for each.
				pageOffset = pageOffset > 0 && hasMoreRooms.value && merged.size === previous.length ? pageOffset + roomListPageSize : null;
			}
		}
		if (current === generation) error.value = '';
	} catch {
		if (current === generation) error.value = $locale.value.sfc.connectionError;
	} finally {
		if (refreshRequest === request) {
			refreshRequest = undefined;
			refreshing.value = false;
		}
	}
}

function loadMore() {
	// Room status can reorder any page without changing the first page. Re-scan the
	// tail on demand rather than reusing an offset from a different ordering.
	if (hasMoreRooms.value) void refresh(roomListPageSize);
}

function stopMutation() {
	mutationRequest?.abort();
	mutationRequest = undefined;
	busy.value = false;
}

async function perform(fn: (signal: AbortSignal) => Promise<MahjongView>, onSuccess = accept) {
	if (busy.value || inactive) return;
	const current = generation;
	const request = new AbortController();
	stopRefresh();
	mutationRequest = request;
	busy.value = true;
	const timeout = window.setTimeout(() => request.abort(), mutationTimeoutMs);
	try {
		const next = await fn(request.signal);
		if (current === generation && !request.signal.aborted) {
			actionError.value = '';
			onSuccess(next);
		}
	} catch (err) {
		if (current === generation) {
			actionError.value = typeof err === 'object' && err !== null && 'code' in err && err.code === 'ROOM_LIMIT'
				? $locale.value.sfc.roomLimit
				: $locale.value.sfc.actionError;
		}
	} finally {
		window.clearTimeout(timeout);
		if (mutationRequest === request) {
			mutationRequest = undefined;
			busy.value = false;
			// The server may have applied the action even if its reply was lost. Never replay it here.
			void refresh();
		}
	}
}

async function pick(slot: number) {
	const current = generation;
	const user = await os.selectUser({ includeSelf: false, localOnly: true });
	if (current === generation && user && !invitees.value.some((candidate, index) => index !== slot && candidate?.id === user.id)) invitees.value[slot] = user;
}

let createAttempt: { payload: string; requestId: string } | undefined;

function create() {
	void perform(signal => {
		const timing = timeControl.value;
		const invited = invitees.value.filter((user): user is entities.UserLite => user !== null).map(user => user.id);
		const payload = JSON.stringify([timing, invited]);
		if (createAttempt?.payload !== payload) createAttempt = { payload, requestId: crypto.randomUUID() };
		return misskeyApi('mahjong/create', { timeControl: timing, invitees: invited, requestId: createAttempt.requestId }, undefined, signal);
	}, room => {
		createAttempt = undefined;
		router.push('/mahjong/:roomId', { params: { roomId: room.id } });
	});
}

function ready() { void perform(signal => misskeyApi('mahjong/ready', { roomId: props.roomId! }, undefined, signal)); }

function cancel() {
	void perform(signal => misskeyApi('mahjong/cancel', { roomId: props.roomId!, expectedStatus: 'waiting' }, undefined, signal));
}

async function abort() {
	if (busy.value || confirmingAbort.value || inactive) return;
	const roomId = props.roomId;
	const current = generation;
	confirmingAbort.value = true;
	try {
		const { canceled } = await os.confirm({ type: 'warning', title: $locale.value.sfc.abort, text: $locale.value.sfc.abortConfirm });
		if (!canceled && current === generation && roomId && view.value?.status === 'playing') {
			void perform(signal => misskeyApi('mahjong/cancel', { roomId, expectedStatus: 'playing' }, undefined, signal));
		}
	} finally {
		if (current === generation) confirmingAbort.value = false;
	}
}

function submit(actionId: string) {
	const phaseId = view.value?.phase?.id;
	if (!phaseId) return;
	const requestId = crypto.randomUUID();
	void perform(signal => misskeyApi('mahjong/submit', { roomId: props.roomId!, phaseId, actionId, requestId }, undefined, signal));
}

function invalidateRequests() {
	generation++;
	stopRefresh();
	stopMutation();
	confirmingAbort.value = false;
}

function deactivate() {
	inactive = true;
	invalidateRequests();
}

watch(() => props.roomId, () => {
	invalidateRequests();
	view.value = null;
	rooms.value = [];
	hasMoreRooms.value = false;
	expandedLobby = false;
	error.value = '';
	actionError.value = '';
	void refresh();
}, { immediate: true });
onBeforeUnmount(deactivate);
onDeactivated(deactivate);
onActivated(() => {
	if (!inactive) return;
	inactive = false;
	void refresh();
});
useInterval(() => { void refresh(); }, 2000, { immediate: false, afterMounted: true });
useInterval(() => { clock.value = Date.now(); }, 250, { immediate: true, afterMounted: true });
definePage(() => ({ title: $locale.value.sfc.title, icon: 'ti ti-cards' }));
</script>
<locale locale="ja-JP" lang="json">
{"title":"麻雀","roomList":"部屋一覧","popOut":"別ウィンドウで開く","normalView":"通常表示に戻る","description":"同じサーバーの4人で遊ぶ招待制の東南戦。観戦・牌譜の公開はありません。","rulesTitle":"対局ルールを確認","timeouts":"時間切れはツモ切り（不可なら最後の合法牌）、反応は見送り、局結果は自動で次へ進みます。全員切断時は次の接続で処理します。","timeControl":"持ち時間","fast":"速め","standard":"標準","relaxed":"ゆっくり","unlimited":"制限なし","discardTime":"打牌","reactionTime":"反応","resultTime":"局結果","seconds":"秒","points":"25,000点持ち・30,000点返し、ウマ20/10/-10/-20。同点は起家に近い順。ランキングへの反映はありません。","invite":"3人を招待","select":"参加者を選ぶ","create":"部屋を作る","rooms":"参加中・招待された部屋","noRooms":"招待された部屋はまだありません。","loadMoreRooms":"さらに表示","waiting":"準備中","playing":"対局中","ended":"終了","cancelled":"取り消し・中断","consent":"上のルールと時間切れ方針を確認して、全員が準備完了すると開始します。","ready":"準備完了","notReady":"確認待ち","agree":"確認して準備完了","decline":"辞退して部屋を閉じる","loading":"読み込み中…","retry":"再接続","connectionError":"部屋を取得できません。招待と接続状態を確認してください。","dismiss":"閉じる","roomLimit":"同時に作成できるのは3部屋までです。既存の部屋を閉じてから、もう一度お試しください。","actionError":"操作の結果を確認できませんでした。最新の状態を確認してください。","abort":"対局を中断する","abortPolicy":"参加者は誰でも対局全体を中断できます。中断すると全員の操作が終了し、再開や勝敗の確定は行いません。","abortConfirm":"他の3人も含めてこの対局を終了します。元の対局は再開できません。勝敗は付かず、新しい部屋を作れます。中断しますか？","cancelledNotice":"この部屋は参加者により取り消し・中断されました。再開はできません。新しい部屋で対局してください。"}
</locale>
<style module>
.roomNav { display: flex; justify-content: space-between; align-items: center; flex-wrap: wrap; gap: 4px 12px; font-size: .9em; }
.roomNav > a { display: inline-flex; align-items: center; gap: 4px; min-height: 36px; }
.lobby { padding: 20px; }
.rules p { margin: 0; }
.rules dl { display: grid; grid-template-columns: 1fr 1fr; gap: 8px; font-size: .85em; }
.rules dd { margin: 0; overflow-wrap: anywhere; }
.lobby h2 { font-size: 1.1em; margin: 0; }
.timeControl { display: grid; gap: 6px; }
.timeSelect { width: 100%; padding: 8px; color: inherit; background: var(--MI_THEME-panel); border: 1px solid var(--MI_THEME-divider); border-radius: 6px; font: inherit; }
.roomLink { display: block; padding: 12px; border-radius: 8px; background: var(--MI_THEME-buttonBg); overflow-wrap: anywhere; }
.error { color: var(--MI_THEME-error); }
</style>
