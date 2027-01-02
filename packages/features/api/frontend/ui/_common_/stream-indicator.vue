<!--
SPDX-FileCopyrightText: syuilo and misskey-project
SPDX-License-Identifier: AGPL-3.0-only
-->

<template>
<div v-if="showWarning" :class="$style.root" class="_panel _shadow" @click="resetDisconnected">
	<div><i class="ti ti-alert-triangle"></i> {{ $locale.sfc.disconnectedFromServer }}</div>
	<div :class="$style.command" class="_buttons">
		<MkButton small primary @click="reload">{{ globalLocale.env.reload }}</MkButton>
		<MkButton small>{{ $locale.sfc.doNothing }}</MkButton>
	</div>
</div>
</template>

<script lang="ts" setup>
import { useLocale } from 'virtual:vite-vue-internationalization';
import { computed, onUnmounted, ref } from 'vue';
import { useStream } from '@features/api/frontend/stream.js';
import MkButton from '@features/ui/frontend/components/MkButton.vue';
import * as os from '@features/ui/frontend/os.js';
import { prefer } from '@features/preferences/frontend/preferences.js';
import { store } from '@features/preferences/frontend/store.js';
import type { Locale } from 'i18n';

const globalLocale = useLocale<Locale>(import.meta.url);

const zIndex = os.claimZIndex('high');

// softReload では短時間の切断で警告を出さず、長時間再接続できない場合のみ表示する
const LONG_DISCONNECT_WARNING_DELAY = 1000 * 15;

const hasDisconnected = ref(false);
const longDisconnected = ref(false);
let warningTimer: number | null = null;

const showWarning = computed(() => {
	if (!hasDisconnected.value) return false;
	if (prefer.s.serverDisconnectedBehavior === 'quiet') return true;
	if (prefer.s.serverDisconnectedBehavior === 'softReload') return longDisconnected.value;
	return false;
});

function clearWarningTimer() {
	if (warningTimer != null) {
		window.clearTimeout(warningTimer);
		warningTimer = null;
	}
}

function onDisconnected() {
	hasDisconnected.value = true;
	if (prefer.s.serverDisconnectedBehavior === 'softReload' && warningTimer == null) {
		warningTimer = window.setTimeout(() => {
			warningTimer = null;
			if (hasDisconnected.value) longDisconnected.value = true;
		}, LONG_DISCONNECT_WARNING_DELAY);
	}
}

function onReconnected() {
	// quiet の警告は従来どおりユーザーが閉じるまで残す
	if (prefer.s.serverDisconnectedBehavior !== 'softReload') return;
	hasDisconnected.value = false;
	longDisconnected.value = false;
	clearWarningTimer();
}

function resetDisconnected() {
	hasDisconnected.value = false;
	longDisconnected.value = false;
	clearWarningTimer();
}

function reload() {
	window.location.reload();
}

if (store.s.realtimeMode) {
	const stream = useStream();
	stream.on('_disconnected_', onDisconnected);
	stream.on('_reconnected_', onReconnected);

	onUnmounted(() => {
		stream.off('_disconnected_', onDisconnected);
		stream.off('_reconnected_', onReconnected);
		clearWarningTimer();
	});
}
</script>

<style lang="scss" module>
.root {
	position: fixed;
	z-index: v-bind(zIndex);
	bottom: calc(var(--MI-minBottomSpacing) + var(--MI-margin));
	right: var(--MI-margin);
	margin: 0;
	padding: 12px;
	font-size: 0.9em;
	max-width: 320px;
}

.command {
	margin-top: 8px;
}
</style>

<locale locale="ar-SA" lang="json">
{
  "disconnectedFromServer": "قُطِع الإتصال بالخادم",
  "doNothing": "تجاهل"
}
</locale>

<locale locale="ca-ES" lang="json">
{
  "disconnectedFromServer": "Desconnectat pel servidor",
  "doNothing": "Ignora"
}
</locale>

<locale locale="cs-CZ" lang="json">
{
  "disconnectedFromServer": "Spojení bylo přerušeno",
  "doNothing": "Ignorovat"
}
</locale>

<locale locale="da-DK" lang="json">
{
  "disconnectedFromServer": "Connection to server has been lost",
  "doNothing": "Ignore"
}
</locale>

<locale locale="de-DE" lang="json">
{
  "disconnectedFromServer": "Die Verbindung zum Server wurde getrennt",
  "doNothing": "Ignorieren"
}
</locale>

<locale locale="en-US" lang="json">
{
  "disconnectedFromServer": "Connection to server has been lost",
  "doNothing": "Ignore"
}
</locale>

<locale locale="es-ES" lang="json">
{
  "disconnectedFromServer": "Desconectado del servidor",
  "doNothing": "No hacer nada"
}
</locale>

<locale locale="fr-FR" lang="json">
{
  "disconnectedFromServer": "Déconnecté·e du serveur",
  "doNothing": "Ignorer"
}
</locale>

<locale locale="id-ID" lang="json">
{
  "disconnectedFromServer": "Terputus koneksi dari peladen",
  "doNothing": "Abaikan"
}
</locale>

<locale locale="it-IT" lang="json">
{
  "disconnectedFromServer": "Connessione persa",
  "doNothing": "Ignora"
}
</locale>

<locale locale="ja-JP" lang="json">
{
  "disconnectedFromServer": "サーバーから切断されました",
  "doNothing": "なにもしない"
}
</locale>

<locale locale="ja-KS" lang="json">
{
  "disconnectedFromServer": "サーバーが機嫌悪いねん",
  "doNothing": "何もせんとく"
}
</locale>

<locale locale="kab-KAB" lang="json">
{
  "disconnectedFromServer": "Connection to server has been lost",
  "doNothing": "Ignore"
}
</locale>

<locale locale="kn-IN" lang="json">
{
  "disconnectedFromServer": "Connection to server has been lost",
  "doNothing": "Ignore"
}
</locale>

<locale locale="ko-KR" lang="json">
{
  "disconnectedFromServer": "서버와의 연결이 끊어졌습니다",
  "doNothing": "무시하기"
}
</locale>

<locale locale="nl-NL" lang="json">
{
  "disconnectedFromServer": "Verbinding met de server onderbroken.",
  "doNothing": "Negeren"
}
</locale>

<locale locale="no-NO" lang="json">
{
  "disconnectedFromServer": "Connection to server has been lost",
  "doNothing": "Ignorer"
}
</locale>

<locale locale="pl-PL" lang="json">
{
  "disconnectedFromServer": "Utracono połączenie z serwerem.",
  "doNothing": "Ignoruj"
}
</locale>

<locale locale="pt-PT" lang="json">
{
  "disconnectedFromServer": "Desconectado do servidor",
  "doNothing": "Nenhuma ação adicional"
}
</locale>

<locale locale="ru-RU" lang="json">
{
  "disconnectedFromServer": "Разорвано соединение с сервером",
  "doNothing": "Ничего не делать"
}
</locale>

<locale locale="sk-SK" lang="json">
{
  "disconnectedFromServer": "Spojenie so serverom bolo prerušené",
  "doNothing": "Ignorovať"
}
</locale>

<locale locale="th-TH" lang="json">
{
  "disconnectedFromServer": "การเชื่อมต่อเซิร์ฟเวอร์ถูกตัด",
  "doNothing": "ช่างมัน"
}
</locale>

<locale locale="tr-TR" lang="json">
{
  "disconnectedFromServer": "Sunucu bağlantısı kesildi",
  "doNothing": "Yoksay"
}
</locale>

<locale locale="ug-CN" lang="json">
{
  "disconnectedFromServer": "Connection to server has been lost",
  "doNothing": "Ignore"
}
</locale>

<locale locale="uk-UA" lang="json">
{
  "disconnectedFromServer": "Зв’язок із сервером було перервано",
  "doNothing": "Нічого не робити"
}
</locale>

<locale locale="vi-VN" lang="json">
{
  "disconnectedFromServer": "Mất kết nối tới máy chủ",
  "doNothing": "Bỏ qua"
}
</locale>

<locale locale="zh-CN" lang="json">
{
  "disconnectedFromServer": "已和服务器断开连接",
  "doNothing": "关闭"
}
</locale>

<locale locale="zh-TW" lang="json">
{
  "disconnectedFromServer": "與伺服器中斷連線",
  "doNothing": "無視"
}
</locale>
