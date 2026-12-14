<!--
SPDX-FileCopyrightText: syuilo and misskey-project
SPDX-License-Identifier: AGPL-3.0-only
-->

<template>
<div
	ref="rootEl"
	tabindex="-1"
	:class="[hide ? $style.hidden : $style.visible, (image.isSensitive && prefer.s.highlightSensitiveMedia) && $style.sensitive]"
	@click="onClick"
	@contextmenu.stop="onContextmenu"
	@pointerdown="autoHide.onPointerDown"
	@pointerenter="autoHide.onPointerEnter"
	@pointerleave="autoHide.onPointerLeave"
	@keydown="autoHide.onKeyDown"
>
	<component
		:is="disableImageLink ? 'div' : 'a'"
		v-bind="disableImageLink ? {
			title: image.name,
			class: $style.imageContainer,
		} : {
			title: image.name,
			class: $style.imageContainer,
			href: image.url,
			style: 'cursor: zoom-in;'
		}"
	>
		<MkImgWithBlurhash
			v-if="prefer.s.enableHighQualityImagePlaceholders"
			:hash="image.blurhash"
			:src="(prefer.s.dataSaver.media && hide) ? null : url"
			:forceBlurhash="hide"
			:cover="cover"
			:coverBlurhash="image.isSensitive || hide"
			:alt="image.comment || image.name"
			:title="image.comment || image.name"
			:width="image.properties.width"
			:height="image.properties.height"
			:style="hide ? 'filter: brightness(0.7);' : null"
			:transition="autoHide.shouldAnimateSensitiveTransition.value ? {
				duration: 300,
				enterActiveClass: $style.sensitiveFadeEnterActive,
				leaveActiveClass: $style.sensitiveFadeLeaveActive,
				enterFromClass: $style.sensitiveFadeEnterFrom,
				leaveToClass: $style.sensitiveFadeLeaveTo,
			} : null"
			:class="[$style.image, autoHide.shouldAnimateSensitiveTransition.value && $style.animateSensitive]"
			:marker="marker"
		/>
		<div
			v-else-if="prefer.s.dataSaver.media || hide"
			:title="image.comment || image.name"
			:style="hide ? 'background: #888;' : null"
			:class="$style.image"
		></div>
		<img
			v-else
			:src="url"
			:alt="image.comment || image.name"
			:title="image.comment || image.name"
			:class="$style.image"
			:data-marker="marker"
		/>
	</component>
	<Transition
		:css="autoHide.shouldAnimateSensitiveTransition.value"
		:enterActiveClass="autoHide.shouldAnimateSensitiveTransition.value ? $style.hiddenOverlayEnterActive : ''"
		:leaveActiveClass="autoHide.shouldAnimateSensitiveTransition.value ? $style.hiddenOverlayLeaveActive : ''"
		:enterFromClass="autoHide.shouldAnimateSensitiveTransition.value ? $style.hiddenOverlayEnterFrom : ''"
		:leaveToClass="autoHide.shouldAnimateSensitiveTransition.value ? $style.hiddenOverlayLeaveTo : ''"
	>
		<button
			v-if="hide && controls"
			ref="revealButtonEl"
			type="button"
			:class="$style.hiddenText"
			@click.stop="onRevealClick"
		>
			<div :class="$style.hiddenTextWrapper">
				<b v-if="image.isSensitive" style="display: block;"><i class="ti ti-eye-exclamation"></i> {{ globalLocale.env.sensitive }}{{ prefer.s.dataSaver.media ? ` (${$locale.sfc.image}${image.size ? ' ' + bytes(image.size) : ''})` : '' }}</b>
				<b v-else style="display: block;"><i class="ti ti-photo"></i> {{ prefer.s.dataSaver.media && image.size ? bytes(image.size) : $locale.sfc.image }}</b>
				<span style="display: block;">{{ $locale.sfc.clickToShow }}</span>
			</div>
		</button>
		<div v-else-if="hide" :class="$style.hiddenText">
			<div :class="$style.hiddenTextWrapper">
				<b v-if="image.isSensitive" style="display: block;"><i class="ti ti-eye-exclamation"></i> {{ globalLocale.env.sensitive }}{{ prefer.s.dataSaver.media ? ` (${$locale.sfc.image}${image.size ? ' ' + bytes(image.size) : ''})` : '' }}</b>
				<b v-else style="display: block;"><i class="ti ti-photo"></i> {{ prefer.s.dataSaver.media && image.size ? bytes(image.size) : $locale.sfc.image }}</b>
			</div>
		</div>
	</Transition>
	<template v-if="!hide && controls">
		<div :class="$style.indicators">
			<div v-if="['image/gif', 'image/apng'].includes(image.type)" :class="$style.indicator">GIF</div>
			<div v-if="image.comment" :class="$style.indicator">ALT</div>
			<div v-if="image.isSensitive" :class="$style.indicator" style="color: var(--MI_THEME-warn);" :title="globalLocale.env.sensitive"><i class="ti ti-eye-exclamation"></i></div>
		</div>
		<button :class="[$style.menu, $style.menuBottom]" class="_button" @click.stop="showMenu"><i class="ti ti-dots" style="vertical-align: middle;" aria-hidden="true"></i></button>
		<button :class="[$style.menu, $style.menuTop]" class="_button" @click.stop="hide = true"><i class="ti ti-eye-off" style="vertical-align: middle;" aria-hidden="true"></i></button>
	</template>
</div>
</template>

<script lang="ts" setup>
import { useLocale } from 'virtual:vite-vue-internationalization';
import { watch, ref, computed, useTemplateRef } from 'vue';
import * as Misskey from 'misskey-js';
import { getStaticImageUrl } from '@features/drive/frontend/utility/media-proxy.js';
import bytes from '@features/ui/frontend/filters/bytes.js';
import MkImgWithBlurhash from '@features/drive/frontend/components/MkImgWithBlurhash.vue';
import * as os from '@features/ui/frontend/os.js';
import { prefer } from '@features/preferences/frontend/preferences.js';
import { shouldHideFileByDefault, canRevealFile } from '@features/drive/frontend/utility/sensitive-file.js';
import { useSensitiveMediaAutoHide } from '@features/drive/frontend/composables/use-sensitive-media-auto-hide.js';
import { getFileMenu } from '@features/drive/frontend/utility/get-file-menu.js';
import type { MediaComponentExposes } from '@features/drive/frontend/types/media-component.js';
import type { Locale } from 'i18n';

const globalLocale = useLocale<Locale>(import.meta.url);

const props = withDefaults(defineProps<{
	image: Misskey.entities.DriveFile;
	raw?: boolean;
	cover?: boolean;
	disableImageLink?: boolean;
	controls?: boolean;
	marker?: string;
	autoHideSensitiveMedia?: boolean;
}>(), {
	cover: false,
	disableImageLink: false,
	controls: true,
	autoHideSensitiveMedia: false,
});

const emit = defineEmits<{
	(event: 'mediaClick', ev: PointerEvent): void;
}>();

const rootEl = useTemplateRef('rootEl');
const revealButtonEl = useTemplateRef('revealButtonEl');
const hide = ref(true);

const autoHide = useSensitiveMediaAutoHide({
	file: () => props.image,
	enabled: () => props.autoHideSensitiveMedia,
	hide,
	getRootEl: () => rootEl.value,
	getRevealFocusEl: () => revealButtonEl.value,
	getRevealedFocusEl: () => rootEl.value,
});

const url = computed(() => (props.raw || prefer.s.loadRawImages)
	? props.image.url
	: prefer.s.disableShowingAnimatedImages
		? getStaticImageUrl(props.image.url)
		: props.image.thumbnailUrl!,
);

async function onRevealClick(ev: Event) {
	if (!props.controls || !hide.value) {
		return;
	}

	await autoHide.reveal(ev, () => canRevealFile(props.image));
}

async function onClick(ev: PointerEvent) {
	if (!props.controls) {
		emit('mediaClick', ev);
		return;
	}

	if (hide.value) {
		ev.stopPropagation();
		await onRevealClick(ev);
	} else {
		emit('mediaClick', ev);
	}
}

// Plugin:register_note_view_interruptor を使って書き換えられる可能性があるためwatchする
watch(() => props.image, (newImage) => {
	autoHide.reset();
	hide.value = shouldHideFileByDefault(newImage);
}, {
	deep: true,
	immediate: true,
});

function showMenu(ev: PointerEvent) {
	os.popupMenu(getFileMenu(props.image, (newHide) => { hide.value = newHide; }), (ev.currentTarget ?? ev.target ?? undefined) as HTMLElement | undefined);
}

function onContextmenu(ev: PointerEvent) {
	os.contextMenu(getFileMenu(props.image, (newHide) => { hide.value = newHide; }), ev);
}

defineExpose<MediaComponentExposes>({
	isRevealed: () => !hide.value,
});
</script>

<style lang="scss" module>
.hidden {
	position: relative;

	&:focus:not(:focus-visible) {
		outline: none;
	}
}

.sensitive {
	position: relative;

	&::after {
		content: "";
		position: absolute;
		top: 0;
		left: 0;
		width: 100%;
		height: 100%;
		pointer-events: none;
		border-radius: inherit;
		box-shadow: inset 0 0 0 4px var(--MI_THEME-warn);
	}
}

.hiddenText {
	position: absolute;
	left: 0;
	top: 0;
	width: 100%;
	height: 100%;
	z-index: 1;
	display: flex;
	justify-content: center;
	align-items: center;
	cursor: pointer;
	border: none;
	background: transparent;
	padding: 0;
	margin: 0;
	font: inherit;
	appearance: none;
	touch-action: manipulation;
	-webkit-tap-highlight-color: transparent;
}

.hiddenTextWrapper {
	display: table-cell;
	text-align: center;
	font-size: 0.8em;
	color: #fff;
}

.visible {
	position: relative;
	//box-shadow: 0 0 0 1px var(--MI_THEME-divider) inset;
	background: var(--MI_THEME-bg);
	background-size: 16px 16px;

	&:focus:not(:focus-visible) {
		outline: none;
	}
}

html[data-color-scheme=dark] .visible {
	--c: rgb(255 255 255 / 2%);
	background-image: linear-gradient(45deg, var(--c) 16.67%, var(--MI_THEME-bg) 16.67%, var(--MI_THEME-bg) 50%, var(--c) 50%, var(--c) 66.67%, var(--MI_THEME-bg) 66.67%, var(--MI_THEME-bg) 100%);
}

html[data-color-scheme=light] .visible {
	--c: rgb(0 0 0 / 2%);
	background-image: linear-gradient(45deg, var(--c) 16.67%, var(--MI_THEME-bg) 16.67%, var(--MI_THEME-bg) 50%, var(--c) 50%, var(--c) 66.67%, var(--MI_THEME-bg) 66.67%, var(--MI_THEME-bg) 100%);
}

.menu {
	display: block;
	position: absolute;
	background-color: rgba(0, 0, 0, 0.3);
	-webkit-backdrop-filter: var(--MI-blur, blur(15px));
	backdrop-filter: var(--MI-blur, blur(15px));
	color: #fff;
	font-size: 0.8em;
	width: 28px;
	height: 28px;
	text-align: center;
}

.menuBottom {
	border-radius: 8px 0 8px 0;
	bottom: 0;
	right: 0;
}

.menuTop {
	border-radius: 0 8px 0 8px;
	top: 0;
	right: 0;
}

.imageContainer {
	display: block;
	overflow: hidden;
	width: 100%;
	height: 100%;
	background-position: center;
	background-size: contain;
	background-repeat: no-repeat;
}

.indicators {
	display: inline-flex;
	position: absolute;
	top: 10px;
	left: 10px;
	pointer-events: none;
	opacity: .5;
	gap: 6px;
}

.indicator {
	/* Hardcode to black because either --MI_THEME-bg or --MI_THEME-fg makes it hard to read in dark/light mode */
	background-color: black;
	border-radius: 6px;
	color: hsl(from var(--MI_THEME-accent) h s calc(l + 10));
	display: inline-block;
	font-weight: bold;
	font-size: 0.8em;
	padding: 2px 5px;
}

.image {
	display: block;
	width: 100%;
	height: 100%;
	object-fit: contain;
	object-position: center;
}

.animateSensitive {
	transition: filter 300ms ease;
}

.sensitiveFadeEnterActive,
.sensitiveFadeLeaveActive,
.hiddenOverlayEnterActive,
.hiddenOverlayLeaveActive {
	transition: opacity 300ms ease;
}

.sensitiveFadeLeaveActive {
	position: absolute;
	top: 0;
	left: 0;
}

.sensitiveFadeEnterFrom,
.sensitiveFadeLeaveTo,
.hiddenOverlayEnterFrom,
.hiddenOverlayLeaveTo {
	opacity: 0;
}

@media (prefers-reduced-motion: reduce) {
	.animateSensitive,
	.sensitiveFadeEnterActive,
	.sensitiveFadeLeaveActive,
	.hiddenOverlayEnterActive,
	.hiddenOverlayLeaveActive {
		transition: none;
	}
}
</style>

<locale locale="ar-SA" lang="json">
{
	"image": "صور",
	"clickToShow": "اضغط للعرض"
}
</locale>

<locale locale="ca-ES" lang="json">
{
	"image": "Imatge",
	"clickToShow": "Fes clic per mostrar"
}
</locale>

<locale locale="cs-CZ" lang="json">
{
	"image": "Obrázky",
	"clickToShow": "Klikněte pro zobrazení"
}
</locale>

<locale locale="da-DK" lang="json">
{
	"image": "Image",
	"clickToShow": "Click to show"
}
</locale>

<locale locale="de-DE" lang="json">
{
	"image": "Bild",
	"clickToShow": "Zum Anzeigen anklicken"
}
</locale>

<locale locale="en-US" lang="json">
{
	"image": "Image",
	"clickToShow": "Click to show"
}
</locale>

<locale locale="es-ES" lang="json">
{
	"image": "Imágenes",
	"clickToShow": "Haz clic para verlo"
}
</locale>

<locale locale="fr-FR" lang="json">
{
	"image": "Images",
	"clickToShow": "Cliquer pour afficher"
}
</locale>

<locale locale="id-ID" lang="json">
{
	"image": "Gambar",
	"clickToShow": "Klik untuk melihat"
}
</locale>

<locale locale="it-IT" lang="json">
{
	"image": "Immagini",
	"clickToShow": "Media nascosto, cliccare solo se si intende vedere"
}
</locale>

<locale locale="ja-JP" lang="json">
{
	"image": "画像",
	"clickToShow": "クリックして表示"
}
</locale>

<locale locale="ja-KS" lang="json">
{
	"image": "画像",
	"clickToShow": "押したら見えるで"
}
</locale>

<locale locale="kab-KAB" lang="json">
{
	"image": "Image",
	"clickToShow": "Click to show"
}
</locale>

<locale locale="kn-IN" lang="json">
{
	"image": "Image",
	"clickToShow": "Click to show"
}
</locale>

<locale locale="ko-KR" lang="json">
{
	"image": "이미지",
	"clickToShow": "클릭하여 보기"
}
</locale>

<locale locale="nl-NL" lang="json">
{
	"image": "Afbeeldingen",
	"clickToShow": "Klik om te bekijken"
}
</locale>

<locale locale="no-NO" lang="json">
{
	"image": "Bilde",
	"clickToShow": "Klikk for å vise"
}
</locale>

<locale locale="pl-PL" lang="json">
{
	"image": "Zdjęcia",
	"clickToShow": "Kliknij, aby wyświetlić"
}
</locale>

<locale locale="pt-PT" lang="json">
{
	"image": "imagem",
	"clickToShow": "Clique para ver"
}
</locale>

<locale locale="ru-RU" lang="json">
{
	"image": "Изображения",
	"clickToShow": "Нажмите для просмотра"
}
</locale>

<locale locale="sk-SK" lang="json">
{
	"image": "Obrázky",
	"clickToShow": "Kliknutím zobrazíte"
}
</locale>

<locale locale="th-TH" lang="json">
{
	"image": "รูปภาพ",
	"clickToShow": "คลิกเพื่อแสดง"
}
</locale>

<locale locale="tr-TR" lang="json">
{
	"image": "Görsel",
	"clickToShow": "Göstermek için tıklayın"
}
</locale>

<locale locale="ug-CN" lang="json">
{
	"image": "Image",
	"clickToShow": "Click to show"
}
</locale>

<locale locale="uk-UA" lang="json">
{
	"image": "Зображення",
	"clickToShow": "Натисніть для перегляду"
}
</locale>

<locale locale="vi-VN" lang="json">
{
	"image": "Hình ảnh",
	"clickToShow": "Nhấn để xem"
}
</locale>

<locale locale="zh-CN" lang="json">
{
	"image": "图片",
	"clickToShow": "点击以显示"
}
</locale>

<locale locale="zh-TW" lang="json">
{
	"image": "圖片",
	"clickToShow": "點擊查看"
}
</locale>
