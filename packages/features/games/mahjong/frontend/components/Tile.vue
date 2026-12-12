<!--
SPDX-FileCopyrightText: syuilo and misskey-project
SPDX-License-Identifier: AGPL-3.0-only
Adapted from upstream PR #13112 hand-tiles.vue. Asset/source provenance: ../../README.md.
-->
<template>
<span :class="[$style.tile, { [$style.back]: !face }]" :data-sideways="sideways ? 'true' : undefined" :title="label" role="img" :aria-label="label">
	<span :class="$style.tileInner">
		<span :class="$style.tileBg1"></span><span :class="$style.tileBg2"></span><span :class="$style.tileBg3"></span>
		<img v-if="face" :src="`/client-assets/mahjong/tiles/${face.t}${face.red ? 'r' : ''}.png`" :class="$style.tileFg1" alt=""/>
	</span>
</span>
</template>
<script setup lang="ts">
import { computed } from 'vue';
import { coreTileToDisplay } from '../../shared/tiles.js';
const props = defineProps<{ tile: string; sideways?: boolean }>();
const face = computed(() => coreTileToDisplay(props.tile));
const label = computed(() => face.value ? props.tile : '🀫');
</script>
<style module>
.tile { display: inline-block; vertical-align: bottom; position: relative; width: var(--tile-width, 30px); aspect-ratio: .7; }
.tileInner { display: block; position: relative; width: 100%; height: 100%; overflow: clip; border-radius: 11% / 8%; }
/* Reserve the rotated footprint, but keep the same face dimensions. */
.tile[data-sideways="true"] { width: calc(var(--tile-width, 30px) / .7); aspect-ratio: calc(1 / .7); }
.tile[data-sideways="true"] > .tileInner {
	position: absolute;
	left: 50%;
	top: 50%;
	width: var(--tile-width, 30px);
	height: calc(var(--tile-width, 30px) / .7);
	transform: translate(-50%, -50%) rotate(90deg);
}
.tileBg1 { position: absolute; inset: 0; background: #c2b99f; }
.tileBg2 { position: absolute; inset: 0 0 6%; background: #fffef6; border-radius: inherit; }
.tileBg3 { position: absolute; inset: 0 0 auto; height: 4%; background: #fff; }
.tileFg1 { position: absolute; inset: 4% 2% 10%; width: 96%; height: 86%; object-fit: contain; pointer-events: none; }
.back .tileBg1 { background: #efdfb9; }
.back .tileBg2 { background: #e5a94e; inset: 0 0 15%; }
.back .tileBg3 { background: #f9ca73; }
</style>
