<!--
SPDX-FileCopyrightText: syuilo and misskey-project
SPDX-License-Identifier: AGPL-3.0-only
-->

<template>
<div v-if="instance">
	<XSetup v-if="instance.requireSetup"/>
	<XEntranceClassic v-else-if="(instance.clientOptions.entrancePageStyle ?? 'classic') === 'classic'"/>
	<XEntranceSimple v-else/>
</div>
</template>

<script lang="ts" setup>
import { computed, ref } from 'vue';
import * as Misskey from 'misskey-js';
import { instanceName } from '@features/boot/frontend/shared/config.js';
import XSetup from '@features/boot/frontend/pages/welcome.setup.vue';
import XEntranceClassic from '@features/web/frontend/pages/welcome.entrance.classic.vue';
import XEntranceSimple from '@features/web/frontend/pages/welcome.entrance.simple.vue';
import { definePage } from '@features/navigation/frontend/page.js';
import { instance as cachedInstance, fetchInstance } from '@features/instance/frontend/instance.js';

// This view reads only setup/style; retain ordinary deep reactivity without unwrapping extension JSON.
type WelcomeMeta = Pick<Misskey.entities.MetaDetailed, 'requireSetup'> & {
	clientOptions: Pick<Misskey.entities.MetaDetailed['clientOptions'], 'entrancePageStyle'>;
};
// HTML に埋め込まれた meta (またはそのキャッシュ) があれば取得を待たずに描画する。
// キャッシュが古い場合は fetchInstance() が取得し直す
const instance = ref<WelcomeMeta | null>(Object.keys(cachedInstance).length > 0 ? cachedInstance as WelcomeMeta : null);

fetchInstance().then((res) => {
	instance.value = res;
});

const headerActions = computed(() => []);

const headerTabs = computed(() => []);

definePage(() => ({
	title: instanceName,
	icon: null,
}));
</script>
