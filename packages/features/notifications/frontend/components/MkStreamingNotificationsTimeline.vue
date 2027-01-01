<!--
SPDX-FileCopyrightText: syuilo and misskey-project
SPDX-License-Identifier: AGPL-3.0-only
-->

<template>
<component :is="prefer.s.enablePullToRefresh ? MkPullToRefresh : 'div'" :refresher="() => reload()">
	<MkLoading v-if="paginator.fetching.value"/>

	<MkError v-else-if="paginator.error.value" @retry="paginator.init()"/>

	<div v-else-if="paginator.items.value.length === 0" key="_empty_">
		<slot name="empty"><MkResult type="empty" :text="$locale.sfc.noNotifications"/></slot>
	</div>

	<div v-else ref="rootEl">
		<div v-if="refreshError || paginator.hasNewerOverflow.value" :class="$style.warning">
			<span><i class="ti ti-alert-triangle"></i> {{ paginator.hasNewerOverflow.value ? $locale.sfc.tooManyNewItems : $locale.sfc.refreshFailed }}</span>
			<button class="_button" :class="$style.warningButton" @click="onRefreshAction">{{ paginator.hasNewerOverflow.value ? $locale.sfc.reloadNotifications : $locale.sfc.retry }}</button>
		</div>
		<div v-if="paginator.queuedAheadItemsCount.value > 0 || pendingGroupedRefresh" :class="$style.new">
			<div :class="$style.newBg1"></div>
			<div :class="$style.newBg2"></div>
			<button class="_button" :class="$style.newButton" @click="releaseQueue()"><i class="ti ti-circle-arrow-up"></i> {{ $locale.sfc.newNotification }}</button>
		</div>
		<component
			:is="prefer.s.animation ? TransitionGroup : 'div'" :class="[$style.notifications]"
			:enterActiveClass="$style.transition_x_enterActive"
			:leaveActiveClass="$style.transition_x_leaveActive"
			:enterFromClass="$style.transition_x_enterFrom"
			:leaveToClass="$style.transition_x_leaveTo"
			:moveClass="isBulkRemoving ? undefined : $style.transition_x_move"
			:css="prefer.s.animation ? !isBulkRemoving : undefined"
			tag="div"
		>
			<div v-for="(notification, i) in paginator.items.value" :key="notification.id" :data-scroll-anchor="notification.id" :class="$style.item">
				<div v-if="i > 0 && isSeparatorNeeded(paginator.items.value[i -1].createdAt, notification.createdAt)" :class="$style.date">
					<span><i class="ti ti-chevron-up"></i> {{ getSeparatorInfo(paginator.items.value[i -1].createdAt, notification.createdAt)?.prevText }}</span>
					<span style="height: 1em; width: 1px; background: var(--MI_THEME-divider);"></span>
					<span>{{ getSeparatorInfo(paginator.items.value[i -1].createdAt, notification.createdAt)?.nextText }} <i class="ti ti-chevron-down"></i></span>
				</div>
				<MkNote v-if="['reply', 'quote', 'mention'].includes(notification.type) && 'note' in notification" :class="$style.content" :note="notification.note" :withHardMute="true"/>
				<XNotification v-else :class="$style.content" :notification="notification" :withTime="true" :full="true"/>
			</div>
		</component>
		<button v-show="paginator.canFetchOlder.value" key="_more_" v-appear="prefer.s.enableInfiniteScroll ? paginator.fetchOlder : null" :disabled="paginator.fetchingOlder.value" class="_button" :class="$style.more" @click="paginator.fetchOlder">
			<div v-if="!paginator.fetchingOlder.value">{{ $locale.sfc.loadMore }}</div>
			<MkLoading v-else/>
		</button>
	</div>
</component>
</template>

<script lang="ts" setup>
import { onUnmounted, onMounted, computed, useTemplateRef, TransitionGroup, markRaw, watch } from 'vue';
import * as Misskey from 'misskey-js';
import { notificationTypes } from 'misskey-js';
import { useInterval } from '@features/ui/frontend/shared/use-interval.js';
import XNotification from '@features/notifications/frontend/components/MkNotification.vue';
import MkNote from '@features/notes/frontend/components/MkNote.vue';
import { useStream } from '@features/api/frontend/stream.js';
import MkPullToRefresh from '@features/ui/frontend/components/MkPullToRefresh.vue';
import { prefer } from '@features/preferences/frontend/preferences.js';
import { store } from '@features/preferences/frontend/store.js';
import { isSeparatorNeeded, getSeparatorInfo } from '@features/timelines/frontend/utility/timeline-date-separate.js';
import { Paginator } from '@features/ui/frontend/utility/paginator.js';
import { useBulkRemovalDetector } from '@features/ui/frontend/composables/use-bulk-removal-detector.js';
import { useStreamingQueue } from '@features/ui/frontend/composables/use-streaming-queue.js';
import { useNewerFetch } from '@features/ui/frontend/composables/use-newer-fetch.js';

const props = defineProps<{
	excludeTypes?: typeof notificationTypes[number][] | null;
}>();

const rootEl = useTemplateRef('rootEl');

const paginator = prefer.s.useGroupedNotifications ? markRaw(new Paginator('i/notifications-grouped', {
	limit: 20,
	computedParams: computed(() => ({
		excludeTypes: props.excludeTypes ?? undefined,
	})),
})) : markRaw(new Paginator('i/notifications', {
	limit: 20,
	computedParams: computed(() => ({
		excludeTypes: props.excludeTypes ?? undefined,
	})),
}));

const isBulkRemoving = useBulkRemovalDetector(paginator.items);
let onQueueFlushedHandler: (() => void) | null = null;
const { canShowImmediately, flushQueue, releaseQueue } = useStreamingQueue(rootEl, paginator, {
	onFlush: () => {
		onQueueFlushedHandler?.();
	},
});

function getNotificationGroupKey(notification: Misskey.entities.Notification): string | null {
	const type = notification.type as string;
	if ((type === 'reaction' || type === 'reaction:grouped') && 'noteId' in notification) return `reaction:${notification.noteId}`;
	if ((type === 'renote' || type === 'renote:grouped') && 'noteId' in notification) return `renote:${notification.noteId}`;
	return null;
}

function isSameNotificationGroup(a: Misskey.entities.Notification, b: Misskey.entities.Notification): boolean {
	if (a.id === b.id) return true;
	const aKey = getNotificationGroupKey(a);
	const bKey = getNotificationGroupKey(b);
	return aKey != null && aKey === bKey;
}

const stream = store.s.realtimeMode ? useStream() : null;
const {
	fetchNewer,
	handleStreamItem,
	retry: retryFetch,
	onQueueFlushed,
	reset: resetUpdater,
	refreshError,
	pendingGroupedRefresh,
} = useNewerFetch({
	paginator,
	canShowImmediately,
	flushQueue,
	stream,
	getRequestParams: () => ({ markAsRead: false }),
	...(prefer.s.useGroupedNotifications ? {
		groupedRefresh: {
			isSameGroup: isSameNotificationGroup,
		},
	} : {}),
});

onQueueFlushedHandler = () => {
	void onQueueFlushed();
};

const MIN_POLLING_INTERVAL = 1000 * 10;
const POLLING_INTERVAL =
	prefer.s.pollingInterval === 1 ? MIN_POLLING_INTERVAL * 1.5 * 1.5 :
	prefer.s.pollingInterval === 2 ? MIN_POLLING_INTERVAL * 1.5 :
	prefer.s.pollingInterval === 3 ? MIN_POLLING_INTERVAL :
	MIN_POLLING_INTERVAL;

if (!store.s.realtimeMode) {
	useInterval(() => { void fetchNewer('poll'); }, POLLING_INTERVAL, {
		immediate: false,
		afterMounted: true,
	});
}

function onNotification(notification: Misskey.entities.Notification) {
	const isMuted = props.excludeTypes ? props.excludeTypes.includes(notification.type as typeof notificationTypes[number]) : false;
	if (isMuted || window.document.visibilityState === 'visible') {
		if (store.s.realtimeMode) {
			useStream().send('readNotification');
		}
	}

	if (!isMuted) {
		handleStreamItem(notification);
	}
}

function reload() {
	resetUpdater();
	return paginator.reload();
}

let connection: Misskey.IChannelConnection<Misskey.Channels['main']> | null = null;

onMounted(() => {
	paginator.init();

	if (paginator.computedParams) {
		watch(paginator.computedParams, () => {
			resetUpdater();
			paginator.reload();
		}, { immediate: false, deep: true });
	}

	if (store.s.realtimeMode) {
		connection = useStream().useChannel('main');
		connection.on('notification', onNotification);
		connection.on('notificationFlushed', reload);
	}
});

onUnmounted(() => {
	if (connection) connection.dispose();
});

defineExpose({
	reload,
});

function onRefreshAction() {
	if (paginator.hasNewerOverflow.value) {
		resetUpdater();
		releaseQueue();
	} else {
		void retryFetch();
	}
}
</script>

<style lang="scss" module>
.transition_x_move {
	transition: transform 0.7s cubic-bezier(0.23, 1, 0.32, 1);
}

.transition_x_enterActive {
	transition: transform 0.7s cubic-bezier(0.23, 1, 0.32, 1), opacity 0.7s cubic-bezier(0.23, 1, 0.32, 1);

	&.content,
	.content {
		/* Skip Note Rendering有効時、TransitionGroupで通知を追加するときに一瞬がくっとなる問題を抑制する */
		content-visibility: visible !important;
	}
}

.transition_x_leaveActive {
	transition: height 0.2s cubic-bezier(0,.5,.5,1), opacity 0.2s cubic-bezier(0,.5,.5,1);
}

.transition_x_enterFrom {
	opacity: 0;
	transform: translateY(max(-64px, -100%));
}

@supports (interpolate-size: allow-keywords) {
	.transition_x_enterFrom {
		interpolate-size: allow-keywords; // heightのtransitionを動作させるために必要
		height: 0;
	}
}

.transition_x_leaveTo {
	opacity: 0;
}

.notifications {
	container-type: inline-size;
	background: var(--MI_THEME-panel);
}

.new {
	--gapFill: 0.5px;

	position: sticky;
	top: calc(var(--MI-stickyTop, 0px) - var(--gapFill));
	z-index: 1000;
	width: 100%;
	box-sizing: border-box;
	padding: calc(10px + var(--gapFill)) 0 10px 0;
}

/* 疑似progressive blur */
.newBg1, .newBg2 {
	position: absolute;
	top: 0;
	left: 0;
	right: 0;
	bottom: 0;
}

.newBg1 {
	height: 100%;
	-webkit-backdrop-filter: var(--MI-blur, blur(2px));
	backdrop-filter: var(--MI-blur, blur(2px));
	mask-image: linear-gradient( /* 疑似Easing Linear Gradients */
		to top,
		rgb(0 0 0 / 0%) 0%,
		rgb(0 0 0 / 4.9%) 7.75%,
		rgb(0 0 0 / 10.4%) 11.25%,
		rgb(0 0 0 / 45%) 23.55%,
		rgb(0 0 0 / 55%) 26.45%,
		rgb(0 0 0 / 89.6%) 38.75%,
		rgb(0 0 0 / 95.1%) 42.25%,
		rgb(0 0 0 / 100%) 50%
	);
}

.newBg2 {
	height: 75%;
	-webkit-backdrop-filter: var(--MI-blur, blur(4px));
	backdrop-filter: var(--MI-blur, blur(4px));
	mask-image: linear-gradient( /* 疑似Easing Linear Gradients */
		to top,
		rgb(0 0 0 / 0%) 0%,
		rgb(0 0 0 / 10.4%) 15.5%,
		rgb(0 0 0 / 45%) 22.5%,
		rgb(0 0 0 / 55%) 26.45%,
		rgb(0 0 0 / 89.6%) 38.75%,
		rgb(0 0 0 / 95.1%) 42.25%,
		rgb(0 0 0 / 100%) 50%
	);
}

.newButton {
	position: relative;
	display: block;
	padding: 6px 12px;
	border-radius: 999px;
	width: max-content;
	margin: auto;
	background: var(--MI_THEME-accent);
	color: var(--MI_THEME-fgOnAccent);
	font-size: 90%;

	&:hover {
		background: hsl(from var(--MI_THEME-accent) h s calc(l + 5));
	}

	&:active {
		background: hsl(from var(--MI_THEME-accent) h s calc(l - 5));
	}
}

.warning {
	position: sticky;
	top: var(--MI-stickyTop, 0px);
	z-index: 1001;
	display: flex;
	align-items: center;
	justify-content: center;
	gap: 8px;
	padding: 6px 10px;
	background: var(--MI_THEME-infoBg);
	font-size: 85%;
}

.warningButton {
	padding: 2px 8px;
	color: var(--MI_THEME-accent);
	font-size: 85%;
}

.item {
	border-bottom: solid 0.5px var(--MI_THEME-divider);
}

.date {
	display: flex;
	font-size: 85%;
	align-items: center;
	justify-content: center;
	gap: 1em;
	padding: 8px 8px;
	margin: 0 auto;
	border-bottom: solid 0.5px var(--MI_THEME-divider);
}

.more {
	display: block;
	width: 100%;
	box-sizing: border-box;
	padding: 16px;
	background: var(--MI_THEME-panel);
	border-top: solid 0.5px var(--MI_THEME-divider);
}
</style>

<locale locale="ar-SA" lang="json">
{
  "noNotifications": "ليس هناك أية اشعارات",
  "loadMore": "عرض المزيد"
}
</locale>

<locale locale="ca-ES" lang="json">
{
  "noNotifications": "Cap notificació",
  "loadMore": "Carregar més"
}
</locale>

<locale locale="cs-CZ" lang="json">
{
  "noNotifications": "Žádná oznámení",
  "loadMore": "Zobrazit více"
}
</locale>

<locale locale="da-DK" lang="json">
{
  "noNotifications": "No notifications",
  "loadMore": "Load more"
}
</locale>

<locale locale="de-DE" lang="json">
{
  "noNotifications": "Keine Benachrichtigungen gefunden",
  "loadMore": "Mehr laden"
}
</locale>

<locale locale="en-US" lang="json">
{
  "noNotifications": "No notifications",
  "loadMore": "Load more",
  "newNotification": "New Notification",
  "refreshFailed": "Failed to fetch new notifications",
  "retry": "Retry",
  "tooManyNewItems": "There are too many new notifications",
  "reloadNotifications": "Reload"
}
</locale>

<locale locale="es-ES" lang="json">
{
  "noNotifications": "No hay notificaciones",
  "loadMore": "Ver más"
}
</locale>

<locale locale="fr-FR" lang="json">
{
  "noNotifications": "Aucune notification",
  "loadMore": "Afficher plus …"
}
</locale>

<locale locale="id-ID" lang="json">
{
  "noNotifications": "Belum ada notifikasi",
  "loadMore": "Selebihnya"
}
</locale>

<locale locale="it-IT" lang="json">
{
  "noNotifications": "Nessuna notifica",
  "loadMore": "Mostra di più"
}
</locale>

<locale locale="ja-JP" lang="json">
{
  "noNotifications": "通知はありません",
  "loadMore": "もっと見る",
  "newNotification": "新しい通知",
  "refreshFailed": "新着の取得に失敗しました",
  "retry": "再試行",
  "tooManyNewItems": "新着が多すぎます",
  "reloadNotifications": "再読み込み"
}
</locale>

<locale locale="ja-KS" lang="json">
{
  "noNotifications": "通知はあらへん",
  "loadMore": "まだまだあるで！"
}
</locale>

<locale locale="kab-KAB" lang="json">
{
  "noNotifications": "No notifications",
  "loadMore": "Wali ugar"
}
</locale>

<locale locale="kn-IN" lang="json">
{
  "noNotifications": "ಅಧಿಸೂಚನೆಗಳಿಲ್ಲ",
  "loadMore": "ಇನ್ನಷ್ಟು ನೋಡು"
}
</locale>

<locale locale="ko-KR" lang="json">
{
  "noNotifications": "표시할 알림이 없습니다",
  "loadMore": "더 보기"
}
</locale>

<locale locale="nl-NL" lang="json">
{
  "noNotifications": "Geen meldingen",
  "loadMore": "Laad meer"
}
</locale>

<locale locale="no-NO" lang="json">
{
  "noNotifications": "Ingen varsler",
  "loadMore": "Vis mer"
}
</locale>

<locale locale="pl-PL" lang="json">
{
  "noNotifications": "Brak powiadomień",
  "loadMore": "Załaduj więcej"
}
</locale>

<locale locale="pt-PT" lang="json">
{
  "noNotifications": "Sem notificações",
  "loadMore": "Carregar mais"
}
</locale>

<locale locale="ru-RU" lang="json">
{
  "noNotifications": "Нет уведомлений",
  "loadMore": "Загрузить ещё"
}
</locale>

<locale locale="sk-SK" lang="json">
{
  "noNotifications": "Žiadne oznámenia",
  "loadMore": "Zobraziť viac"
}
</locale>

<locale locale="th-TH" lang="json">
{
  "noNotifications": "ไม่มีการแจ้งเตือน",
  "loadMore": "แสดงเพิ่มเติม"
}
</locale>

<locale locale="tr-TR" lang="json">
{
  "noNotifications": "Bildirim yok",
  "loadMore": "Daha fazla yükle"
}
</locale>

<locale locale="ug-CN" lang="json">
{
  "noNotifications": "No notifications",
  "loadMore": "Load more"
}
</locale>

<locale locale="uk-UA" lang="json">
{
  "noNotifications": "Немає сповіщень",
  "loadMore": "Показати більше"
}
</locale>

<locale locale="vi-VN" lang="json">
{
  "noNotifications": "Chưa có thông báo",
  "loadMore": "Tải thêm"
}
</locale>

<locale locale="zh-CN" lang="json">
{
  "noNotifications": "无通知",
  "loadMore": "查看更多"
}
</locale>

<locale locale="zh-TW" lang="json">
{
  "noNotifications": "沒有通知",
  "loadMore": "載入更多"
}
</locale>
