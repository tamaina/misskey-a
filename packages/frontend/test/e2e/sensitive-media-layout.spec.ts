/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { resolve } from 'node:path';
import { test, expect, devices } from '@playwright/test';
import vue from '@vitejs/plugin-vue';
import { build } from 'vite';
import unwind from '../../lib/rollup-plugin-unwind-css-module-class-name.js';

test.use({ ...devices['Pixel 7'] });

test('built sensitive attachments keep the reveal button centred over both images', async ({ page }) => {
	const root = resolve(import.meta.dirname, '../..');
	const componentRoot = resolve(root, '../features/drive/frontend/components');
	const fixture = resolve(root, 'sensitive-media-layout-fixture.js');
	const dependencies = new Map<string, string>([
		['virtual:vite-vue-internationalization', 'export const useLocale = () => ({ env: { sensitive: "Sensitive" } });'],
		['@features/preferences/frontend/preferences.js', 'export const prefer = { s: { animation: true, enableHighQualityImagePlaceholders: true, nsfw: "respect", autoHideSensitiveMediaSeconds: 1, dataSaver: {} } };'],
		['@features/drive/frontend/utility/media-proxy.js', 'export const getStaticImageUrl = url => url;'],
		['@features/drive/frontend/utility/sensitive-file.js', 'export const shouldHideFileByDefault = file => file.isSensitive; export const canRevealFile = async () => true;'],
		['@features/drive/frontend/utility/get-file-menu.js', 'export const getFileMenu = () => [];'],
		['@features/drive/frontend/utility/lightbox.js', 'export const isPreviewable = () => true; export const getType = () => "image";'],
		['@features/runtime/frontend/utility/id.js', 'export const genId = () => "fixture";'],
		['@features/ui/frontend/filters/bytes.js', 'export default String;'],
		['@features/ui/frontend/os.js', 'export const popupMenu = () => {};'],
		['@features/drive/frontend/components/MkBlurhash.vue', 'import { h, vShow, withDirectives } from "vue"; export default { props: ["show", "blurhash", "onlyAvgColor"], render() { return withDirectives(h("canvas", { style: { background: "grey" } }), [[vShow, this.show]]); } };'],
		...['MkMediaAudio', 'MkMediaVideo', 'MkMediaBanner', 'MkLightbox'].map(name => [`@features/drive/frontend/components/${name}.vue`, 'export default {};'] as const),
	]);
	const result = await build({
		configFile: false,
		root,
		logLevel: 'silent',
		plugins: [{
			name: 'sensitive-media-layout-fixture',
			enforce: 'pre',
			resolveId(id) {
				if (id === fixture) return id;
				if (dependencies.has(id)) return '\0' + id;
				if (id.startsWith('@features/') && !id.includes('?')) return resolve(root, '../features', id.slice('@features/'.length).replace(/\.js$/, '.ts'));
				return null;
			},
			load(id) {
				if (id.startsWith('\0') && dependencies.has(id.slice(1))) return dependencies.get(id.slice(1));
				if (id === fixture) return `
					import { createApp, h } from 'vue';
					import MkMediaList from ${JSON.stringify(resolve(componentRoot, 'MkMediaList.vue'))};
					const sample = 'data:image/svg+xml;base64,' + btoa('<svg xmlns="http://www.w3.org/2000/svg" width="20" height="50"><rect width="20" height="50" fill="purple"/></svg>');
					const mediaList = [100, 150].map((height, index) => ({
						id: String(index), type: 'image/png', isSensitive: true,
						url: sample, thumbnailUrl: sample, properties: { width: 100, height },
					}));
					const app = createApp({ render: () => h(MkMediaList, { mediaList, autoHideSensitiveMedia: true }) });
					app.config.globalProperties.$locale = { sfc: { clickToShow: 'Click to show' } };
					app.mount('#app');
				`;
				if (id === resolve(componentRoot, 'MkMediaImage.vue')) {
					return readFileSync(id, 'utf8').replace(/<locale [^>]+>[\s\S]*?<\/locale>/g, '');
				}
				return null;
			},
		}, vue(), unwind()],
		build: {
			write: false,
			minify: true,
			cssMinify: 'lightningcss',
			lib: { entry: fixture, formats: ['iife'], name: 'SensitiveMediaFixture' },
			rolldownOptions: { external: ['vue'], output: { globals: { vue: 'Vue' } } },
		},
	});
	const bundle = Array.isArray(result) ? result[0] : result;
	if (!('output' in bundle)) throw new Error('Unexpected watched build');

	await page.setContent('<!doctype html><meta name="viewport" content="width=device-width, initial-scale=1"><div id="app"></div>');
	await page.addStyleTag({ content: '._button { display: inline-block; }' });
	await page.addScriptTag({ content: readFileSync(createRequire(import.meta.url).resolve('vue/dist/vue.runtime.global.prod.js'), 'utf8') });
	for (const item of bundle.output) {
		if (item.type === 'asset' && item.fileName.endsWith('.css')) await page.addStyleTag({ content: String(item.source) });
	}
	for (const item of bundle.output) {
		if (item.type === 'chunk') await page.addScriptTag({ content: item.code });
	}

	const buttons = page.getByRole('button', { name: 'Sensitive Click to show' });
	const previews = page.locator('.chromatic-ignore');
	const thumbnail = previews.first().locator('img');
	const placeholder = previews.first().locator('canvas');
	await expect(buttons).toHaveCount(2);
	const assertOverlay = async (i: number) => {
		await expect(buttons.nth(i)).toHaveCSS('position', 'absolute');
		await expect(buttons.nth(i)).toHaveCSS('display', 'flex');
		await expect(buttons.nth(i)).toHaveCSS('-webkit-tap-highlight-color', 'rgba(0, 0, 0, 0)');
		const overlay = await buttons.nth(i).boundingBox();
		const preview = await previews.nth(i).boundingBox();
		expect(preview?.height).toBeGreaterThan(0);
		expect(overlay).toEqual(preview);
		const text = await buttons.nth(i).locator('div').boundingBox();
		expect(text!.y + text!.height / 2).toBeCloseTo(preview!.y + preview!.height / 2, 0);
	};
	await assertOverlay(0);
	await assertOverlay(1);
	const left = (await previews.nth(0).boundingBox())!;
	const right = (await previews.nth(1).boundingBox())!;
	expect(left.y).toBe(right.y);
	expect(left.height).toBe(right.height);
	expect(left.x + left.width).toBeLessThan(right.x);
	await expect(thumbnail).toHaveCSS('object-fit', 'contain');
	await expect(placeholder).toHaveCSS('object-fit', 'cover');

	await page.keyboard.press('Tab');
	await expect(buttons.first()).toBeFocused();
	await expect(buttons.first()).toHaveCSS('outline-style', 'auto');
	await buttons.first().tap();
	await expect(buttons).toHaveCount(1);
	await expect(thumbnail).toBeVisible();
	await expect(thumbnail).toHaveCSS('object-fit', 'contain');
	await expect(placeholder).toHaveCSS('object-fit', 'cover');
	await expect(buttons).toHaveCount(2);
	await expect(thumbnail).toHaveCSS('object-fit', 'contain');
	await expect(placeholder).toHaveCSS('object-fit', 'cover');
	await assertOverlay(0);
});
