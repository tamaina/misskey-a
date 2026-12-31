/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import { afterEach, assert, beforeEach, describe, test, vi } from 'vitest';
import type { Theme } from '@features/preferences/frontend/shared/theme.js';
import lightTheme from '@features/preferences/frontend/themes/_light.json5';
import darkTheme from '@features/preferences/frontend/themes/_dark.json5';

vi.mock('@features/runtime/frontend/i18n.js', () => ({
	i18n: {
		ts: {
			_theme: {
				alreadyInstalled: 'already installed',
				invalid: 'invalid',
			},
		},
	},
	updateI18n: vi.fn(),
}));

vi.mock('@features/ui/frontend/os.js', () => ({
	alert: vi.fn(),
}));

const cloneTheme = <T>(value: T): T => structuredClone(value);

const createTheme = (base: 'light' | 'dark', options: {
	id: string;
	name: string;
	accent: string;
	bg: string;
	fg: string;
}): Theme => {
	const builtin = base === 'dark' ? darkTheme : lightTheme;

	return {
		id: options.id,
		name: options.name,
		author: 'tester',
		base,
		props: {
			...cloneTheme(builtin.props),
			accent: options.accent,
			bg: options.bg,
			fg: options.fg,
		},
	};
};

const primaryTheme = createTheme('light', {
	id: 'primary-theme',
	name: 'Primary Theme',
	accent: '#224488',
	bg: '#faf7f2',
	fg: '#1a1a1a',
});

const previewTheme = createTheme('dark', {
	id: 'preview-theme',
	name: 'Preview Theme',
	accent: '#55aa33',
	bg: '#101820',
	fg: '#f4f4f4',
});

const replacementTheme = createTheme('dark', {
	id: 'replacement-theme',
	name: 'Replacement Theme',
	accent: '#bb5500',
	bg: '#18110f',
	fg: '#f6e7df',
});

const loadThemeModule = async () => {
	vi.resetModules();
	return await import('@features/preferences/frontend/theme.js');
};

const resetDocument = () => {
	window.localStorage.clear();
	document.head.innerHTML = '<meta name="theme-color" content="#000000">';
	document.documentElement.className = '';
	document.documentElement.removeAttribute('data-color-scheme');
	document.documentElement.style.cssText = '';
	Reflect.deleteProperty(document, 'startViewTransition');
	Object.defineProperty(document, 'visibilityState', {
		configurable: true,
		value: 'visible',
	});
};

describe('ThemeManager', () => {
	beforeEach(() => {
		resetDocument();
	});

	afterEach(() => {
		window.localStorage.clear();
		vi.restoreAllMocks();
	});

	test.each(['success', 'skipped', 'rejected', 'thrown'])('ViewTransition %s still applies the theme and cleans up', async outcome => {
		const { themeManager } = await loadThemeModule();
		const changed = vi.fn();
		themeManager.on('themeChanged', changed);
		// 起動時の最初の適用ではView Transitionを使わないので、事前に適用しておく
		themeManager.updateTheme(previewTheme);
		await vi.waitFor(() => assert.strictEqual(changed.mock.calls.length, 1));
		changed.mockClear();
		const error = vi.spyOn(console, 'error').mockImplementation(() => {});
		Object.defineProperty(document, 'startViewTransition', {
			configurable: true,
			value: (update: () => Promise<void>) => {
				if (outcome === 'thrown') throw new Error('transition unavailable');
				const done = outcome === 'rejected' ? Promise.reject(new Error('update failed')) : Promise.resolve().then(update);
				return {
					ready: outcome === 'success' ? Promise.resolve() : Promise.reject(new Error('animation skipped')),
					updateCallbackDone: done,
					finished: done.then(() => {}),
				};
			},
		});
		themeManager.updateTheme(primaryTheme);
		await vi.waitFor(() => assert.strictEqual(changed.mock.calls.length, 1));
		assert.strictEqual(document.documentElement.classList.contains('_themeChanging_'), false);
		assert.strictEqual(document.documentElement.dataset.colorScheme, 'light');
		assert.strictEqual(document.documentElement.style.getPropertyValue('--MI_THEME-accent'), themeManager.currentCompiledTheme?.accent);
		assert.strictEqual(window.localStorage.getItem('themeId'), primaryTheme.id);
		assert.strictEqual(error.mock.calls.length, outcome === 'rejected' || outcome === 'thrown' ? 1 : 0);
	});

	test('keeps the transition marker until finished and emits themeChanged after the DOM update', async () => {
		const { themeManager } = await loadThemeModule();
		const changing = vi.fn();
		const changed = vi.fn();
		themeManager.on('themeChanging', changing);
		themeManager.on('themeChanged', changed);
		// 起動時の最初の適用ではView Transitionを使わないので、事前に適用しておく
		themeManager.updateTheme(previewTheme);
		await vi.waitFor(() => assert.strictEqual(changed.mock.calls.length, 1));
		changing.mockClear();
		changed.mockClear();
		let finish!: () => void;
		const finished = new Promise<void>(resolve => { finish = resolve; });
		Object.defineProperty(document, 'startViewTransition', {
			configurable: true,
			value: (update: () => Promise<void>) => {
				const done = Promise.resolve().then(update);
				return { ready: Promise.resolve(), updateCallbackDone: done, finished };
			},
		});
		themeManager.updateTheme(primaryTheme);
		await vi.waitFor(() => assert.strictEqual(changing.mock.calls.length, 1));
		assert.strictEqual(changed.mock.calls.length, 0);
		assert.strictEqual(document.documentElement.classList.contains('_themeChanging_'), true);
		assert.strictEqual(document.documentElement.dataset.colorScheme, 'light');
		finish();
		await vi.waitFor(() => assert.strictEqual(changed.mock.calls.length, 1));
		assert.strictEqual(document.documentElement.classList.contains('_themeChanging_'), false);
	});

	test('a rejected update callback retries the DOM update and cleans up', async () => {
		const { themeManager } = await loadThemeModule();
		const changed = vi.fn();
		themeManager.on('themeChanged', changed);
		// 起動時の最初の適用ではView Transitionを使わないので、事前に適用しておく
		themeManager.updateTheme(previewTheme);
		await vi.waitFor(() => assert.strictEqual(changed.mock.calls.length, 1));
		changed.mockClear();
		themeManager.once('themeChanging', () => { throw new Error('update callback failed'); });
		const error = vi.spyOn(console, 'error').mockImplementation(() => {});
		Object.defineProperty(document, 'startViewTransition', {
			configurable: true,
			value: (update: () => Promise<void>) => {
				const done = Promise.resolve().then(update);
				return { ready: Promise.reject(new Error('update failed')), updateCallbackDone: done, finished: done.then(() => {}) };
			},
		});
		themeManager.updateTheme(primaryTheme);
		await vi.waitFor(() => assert.strictEqual(changed.mock.calls.length, 1));
		assert.strictEqual(error.mock.calls.length, 1);
		assert.strictEqual(document.documentElement.classList.contains('_themeChanging_'), false);
		assert.strictEqual(document.documentElement.style.getPropertyValue('--MI_THEME-accent'), themeManager.currentCompiledTheme?.accent);
		assert.strictEqual(document.head.querySelector('meta[name="theme-color"]')?.getAttribute('content'), themeManager.currentCompiledTheme?.htmlThemeColor);
	});

	test('通常テーマ適用後のプレビューは現在テーマのみを切り替え、キャッシュは保持する', async () => {
		const { themeManager, isPreviewMode } = await loadThemeModule();

		themeManager.updateTheme(primaryTheme);
		const cachedTheme = window.localStorage.getItem('theme');
		const cachedThemeId = window.localStorage.getItem('themeId');

		themeManager.previewTheme(previewTheme);

		assert.strictEqual(themeManager.theme?.id, primaryTheme.id);
		assert.strictEqual(themeManager.currentTheme?.id, previewTheme.id);
		assert.strictEqual(themeManager.currentThemeId, previewTheme.id);
		assert.strictEqual(themeManager.isPreviewMode, true);
		assert.strictEqual(isPreviewMode.value, true);
		assert.strictEqual(document.documentElement.dataset.colorScheme, 'dark');
		assert.strictEqual(document.documentElement.style.getPropertyValue('--MI_THEME-accent'), themeManager.currentCompiledTheme?.accent);
		assert.strictEqual(window.localStorage.getItem('theme'), cachedTheme);
		assert.strictEqual(window.localStorage.getItem('themeId'), cachedThemeId);
	});

	test('プレビュー解除で元のテーマと DOM 状態が復元される', async () => {
		const { themeManager, isPreviewMode } = await loadThemeModule();

		themeManager.updateTheme(primaryTheme);
		const originalCompiledThemeColor = themeManager.currentCompiledTheme?.htmlThemeColor;

		themeManager.previewTheme(previewTheme);
		const previewCompiledThemeColor = themeManager.currentCompiledTheme?.htmlThemeColor;
		assert.strictEqual(themeManager.currentTheme?.id, previewTheme.id);
		assert.notStrictEqual(previewCompiledThemeColor, originalCompiledThemeColor);

		themeManager.clearPreview();

		assert.strictEqual(themeManager.theme?.id, primaryTheme.id);
		assert.strictEqual(themeManager.currentTheme?.id, primaryTheme.id);
		assert.strictEqual(themeManager.currentCompiledTheme?.htmlThemeColor, originalCompiledThemeColor);
		assert.strictEqual(themeManager.isPreviewMode, false);
		assert.strictEqual(isPreviewMode.value, false);
		assert.strictEqual(document.documentElement.dataset.colorScheme, 'light');
		assert.strictEqual(document.documentElement.style.getPropertyValue('--MI_THEME-accent'), themeManager.currentCompiledTheme?.accent);
		assert.strictEqual(document.head.querySelector('meta[name="theme-color"]')?.getAttribute('content'), originalCompiledThemeColor);
		assert.strictEqual(window.localStorage.getItem('themeId'), primaryTheme.id);
	});

	test('プレビュー中に通常テーマを更新するとプレビューを抜けて新しい通常テーマが適用される', async () => {
		const { themeManager, isPreviewMode } = await loadThemeModule();

		themeManager.updateTheme(primaryTheme);
		themeManager.previewTheme(previewTheme);
		themeManager.updateTheme(replacementTheme);

		assert.strictEqual(themeManager.theme?.id, replacementTheme.id);
		assert.strictEqual(themeManager.currentTheme?.id, replacementTheme.id);
		assert.strictEqual(themeManager.isPreviewMode, false);
		assert.strictEqual(isPreviewMode.value, false);
		assert.strictEqual(document.documentElement.dataset.colorScheme, 'dark');
		assert.strictEqual(document.documentElement.style.getPropertyValue('--MI_THEME-accent'), themeManager.currentCompiledTheme?.accent);
		assert.strictEqual(window.localStorage.getItem('themeId'), replacementTheme.id);
	});

	test('themeChanging と themeChanged はプレビュー適用と復帰のたびに発火する', async () => {
		const { themeManager } = await loadThemeModule();
		const events: string[] = [];

		themeManager.on('themeChanging', () => {
			events.push('themeChanging');
		});
		themeManager.on('themeChanged', () => {
			events.push('themeChanged');
		});

		themeManager.updateTheme(primaryTheme);
		themeManager.previewTheme(previewTheme);
		themeManager.clearPreview();

		assert.deepStrictEqual(events, [
			'themeChanging',
			'themeChanged',
			'themeChanging',
			'themeChanged',
			'themeChanging',
			'themeChanged',
		]);
	});
});
