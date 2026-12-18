/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import { describe, test, expect, beforeEach, afterEach, vi } from 'vitest';
import { render, fireEvent, cleanup } from '@testing-library/vue';
import { nextTick } from 'vue';
import type * as Misskey from 'misskey-js';
import { createInternationalization } from 'virtual:vite-vue-internationalization';
import { components } from '@features/index/frontend/components.js';
import { directives } from '@features/index/frontend/directives.js';
import { prefer } from '@features/preferences/frontend/preferences.js';
import MkMediaImage from '@features/drive/frontend/components/MkMediaImage.vue';
import MkMediaVideo from '@features/drive/frontend/components/MkMediaVideo.vue';
import MkMediaAudio from '@features/drive/frontend/components/MkMediaAudio.vue';

function createDriveFile(overrides: Partial<Misskey.entities.DriveFile> = {}): Misskey.entities.DriveFile {
	return {
		id: 'file-1',
		createdAt: new Date().toJSON(),
		isSensitive: true,
		name: 'sensitive.png',
		thumbnailUrl: 'https://example.com/thumb.png',
		url: 'https://example.com/image.png',
		type: 'image/png',
		size: 1024,
		md5: '15eca7fba0480996e2245f5185bf39f2',
		blurhash: null,
		comment: null,
		properties: { width: 100, height: 100 },
		...overrides,
	} as Misskey.entities.DriveFile;
}

async function createI18nPlugin() {
	const internationalization = createInternationalization({ initialLocale: 'en-US' });
	await internationalization.ready;
	await internationalization.loadLocale('en-US');
	return internationalization;
}

function dispatchPointerEvent(target: Element, type: string, pointerType: 'mouse' | 'touch' | 'pen') {
	const EventCtor = typeof PointerEvent !== 'undefined' ? PointerEvent : MouseEvent;
	const ev = new EventCtor(type, {
		bubbles: type !== 'pointerenter' && type !== 'pointerleave',
		cancelable: true,
		...(typeof PointerEvent !== 'undefined' ? { pointerType } : {}),
	});
	if (!('pointerType' in ev)) {
		Object.defineProperty(ev, 'pointerType', { value: pointerType });
	}
	target.dispatchEvent(ev);
}

describe('Sensitive media auto-hide on timeline attachments', () => {
	const originalPrefer = {
		nsfw: prefer.s.nsfw,
		autoHideSensitiveMediaSeconds: prefer.s.autoHideSensitiveMediaSeconds,
		animation: prefer.s.animation,
		dataSaverMedia: prefer.s.dataSaver.media,
		confirmWhenRevealingSensitiveMedia: prefer.s.confirmWhenRevealingSensitiveMedia,
	};

	beforeEach(() => {
		vi.useFakeTimers();
		prefer.s.nsfw = 'respect';
		prefer.s.autoHideSensitiveMediaSeconds = 10;
		prefer.s.animation = true;
		prefer.s.dataSaver.media = false;
		prefer.s.confirmWhenRevealingSensitiveMedia = false;
	});

	afterEach(() => {
		cleanup();
		vi.clearAllTimers();
		vi.useRealTimers();
		prefer.s.nsfw = originalPrefer.nsfw;
		prefer.s.autoHideSensitiveMediaSeconds = originalPrefer.autoHideSensitiveMediaSeconds;
		prefer.s.animation = originalPrefer.animation;
		prefer.s.dataSaver.media = originalPrefer.dataSaverMedia;
		prefer.s.confirmWhenRevealingSensitiveMedia = originalPrefer.confirmWhenRevealingSensitiveMedia;
	});

	test('Mouse: pauses while hovered, starts on pointer leave, and renews after re-entry', async () => {
		const i18n = await createI18nPlugin();
		const view = render(MkMediaImage, {
			props: {
				image: createDriveFile(),
				autoHideSensitiveMedia: true,
			},
			global: { directives, components, plugins: [i18n] },
		});

		const root = view.container.firstElementChild as HTMLElement;
		const revealButton = view.getByRole('button');
		expect(view.queryByText('Click to show')).not.toBeNull();

		// Hover and click with mouse
		dispatchPointerEvent(root, 'pointerenter', 'mouse');
		dispatchPointerEvent(root, 'pointerdown', 'mouse');
		await fireEvent.click(revealButton, { detail: 1 });
		await nextTick();
		expect(view.queryByText('Click to show')).toBeNull();

		// Stays revealed indefinitely while hovered
		await vi.advanceTimersByTimeAsync(30_000);
		expect(view.queryByText('Click to show')).toBeNull();

		// Starts 10s timer on pointer leave
		dispatchPointerEvent(root, 'pointerleave', 'mouse');
		await vi.advanceTimersByTimeAsync(9_000);
		expect(view.queryByText('Click to show')).toBeNull();

		// Re-entering pauses timer
		dispatchPointerEvent(root, 'pointerenter', 'mouse');
		await vi.advanceTimersByTimeAsync(20_000);
		expect(view.queryByText('Click to show')).toBeNull();

		// Leaving again renews full 10s duration
		dispatchPointerEvent(root, 'pointerleave', 'mouse');
		await vi.advanceTimersByTimeAsync(9_900);
		expect(view.queryByText('Click to show')).toBeNull();

		await vi.advanceTimersByTimeAsync(100);
		await nextTick();
		expect(view.queryByText('Click to show')).not.toBeNull();
	});

	test('Touch: starts timer immediately from tap completion and ignores touch pointerenter', async () => {
		const i18n = await createI18nPlugin();
		const view = render(MkMediaImage, {
			props: {
				image: createDriveFile(),
				autoHideSensitiveMedia: true,
			},
			global: { directives, components, plugins: [i18n] },
		});

		const root = view.container.firstElementChild as HTMLElement;
		const revealButton = view.getByRole('button');

		dispatchPointerEvent(root, 'pointerdown', 'touch');
		dispatchPointerEvent(root, 'pointerup', 'touch');
		await fireEvent.click(revealButton, { detail: 1 });
		await nextTick();
		expect(view.queryByText('Click to show')).toBeNull();

		// Synthetic touch pointerenter should not pause
		dispatchPointerEvent(root, 'pointerenter', 'touch');

		await vi.advanceTimersByTimeAsync(9_900);
		expect(view.queryByText('Click to show')).toBeNull();

		await vi.advanceTimersByTimeAsync(100);
		await nextTick();
		expect(view.queryByText('Click to show')).not.toBeNull();
	});

	test('Keyboard activation reveals and auto-hides without needing hover leave, preserving focus', async () => {
		const i18n = await createI18nPlugin();
		const view = render(MkMediaImage, {
			props: {
				image: createDriveFile(),
				autoHideSensitiveMedia: true,
			},
			global: { directives, components, plugins: [i18n] },
		});

		const root = view.container.firstElementChild as HTMLElement;
		const revealButton = view.getByRole('button');

		// Even if mouse was previously hovered over the element
		dispatchPointerEvent(root, 'pointerenter', 'mouse');

		revealButton.focus();
		expect(window.document.activeElement).toBe(revealButton);

		await fireEvent.keyDown(revealButton, { key: 'Enter' });
		await fireEvent.click(revealButton, { detail: 0 });
		await nextTick();
		expect(view.queryByText('Click to show')).toBeNull();
		// Focus should stay within root instead of dropping to window.document.body
		expect(root.contains(window.document.activeElement)).toBe(true);

		// Timer runs without needing pointerleave
		await vi.advanceTimersByTimeAsync(10_000);
		await nextTick();
		expect(view.queryByText('Click to show')).not.toBeNull();

		// Focus returns to reveal button without focus loss
		const newRevealButton = view.getByRole('button');
		expect(window.document.activeElement).toBe(newRevealButton);
	});

	test('Auto-hide does not steal focus when focus is outside the media element', async () => {
		const i18n = await createI18nPlugin();
		const externalButton = window.document.createElement('button');
		externalButton.textContent = 'External';
		window.document.body.appendChild(externalButton);

		try {
			const view = render(MkMediaImage, {
				props: {
					image: createDriveFile(),
					autoHideSensitiveMedia: true,
				},
				global: { directives, components, plugins: [i18n] },
			});

			const revealButton = view.getByRole('button', { name: /Click to show/ });
			await fireEvent.keyDown(revealButton, { key: 'Enter' });
			await fireEvent.click(revealButton, { detail: 0 });
			await nextTick();

			externalButton.focus();
			expect(window.document.activeElement).toBe(externalButton);

			await vi.advanceTimersByTimeAsync(10_000);
			await nextTick();
			expect(view.queryByText('Click to show')).not.toBeNull();
			expect(window.document.activeElement).toBe(externalButton);
		} finally {
			externalButton.remove();
		}
	});

	test('Respects configured duration preference (5s, 30s) and Never (null)', async () => {
		const i18n = await createI18nPlugin();
		prefer.s.autoHideSensitiveMediaSeconds = 5;

		const view5 = render(MkMediaImage, {
			props: {
				image: createDriveFile({ id: 'file-5s' }),
				autoHideSensitiveMedia: true,
			},
			global: { directives, components, plugins: [i18n] },
		});

		await fireEvent.click(view5.getByRole('button'), { detail: 0 });
		await nextTick();
		await vi.advanceTimersByTimeAsync(4_900);
		expect(view5.queryByText('Click to show')).toBeNull();
		await vi.advanceTimersByTimeAsync(100);
		await nextTick();
		expect(view5.queryByText('Click to show')).not.toBeNull();
		view5.unmount();

		prefer.s.autoHideSensitiveMediaSeconds = null;
		const viewNever = render(MkMediaImage, {
			props: {
				image: createDriveFile({ id: 'file-never' }),
				autoHideSensitiveMedia: true,
			},
			global: { directives, components, plugins: [i18n] },
		});

		await fireEvent.click(viewNever.getByRole('button'), { detail: 0 });
		await nextTick();
		await vi.advanceTimersByTimeAsync(120_000);
		await nextTick();
		expect(viewNever.queryByText('Click to show')).toBeNull();
	});

	test('Does not auto-hide when always-show policy (nsfw: ignore) is active', async () => {
		const i18n = await createI18nPlugin();
		prefer.s.nsfw = 'ignore';
		prefer.s.dataSaver.media = true;

		const view = render(MkMediaImage, {
			props: {
				image: createDriveFile(),
				autoHideSensitiveMedia: true,
			},
			global: { directives, components, plugins: [i18n] },
		});

		// Hidden only due to dataSaver, not sensitive policy
		await fireEvent.click(view.getByRole('button'), { detail: 0 });
		await nextTick();
		expect(view.queryByText('Click to show')).toBeNull();

		await vi.advanceTimersByTimeAsync(60_000);
		await nextTick();
		expect(view.queryByText('Click to show')).toBeNull();
	});

	test('Does not auto-hide non-sensitive attachments even when hidden by nsfw: force', async () => {
		const i18n = await createI18nPlugin();
		prefer.s.nsfw = 'force';

		const view = render(MkMediaImage, {
			props: {
				image: createDriveFile({ isSensitive: false }),
				autoHideSensitiveMedia: true,
			},
			global: { directives, components, plugins: [i18n] },
		});

		await fireEvent.click(view.getByRole('button'), { detail: 0 });
		await nextTick();
		expect(view.queryByText('Click to show')).toBeNull();

		await vi.advanceTimersByTimeAsync(60_000);
		await nextTick();
		expect(view.queryByText('Click to show')).toBeNull();
	});

	test('Does not auto-hide when autoHideSensitiveMedia is false (non-timeline surface)', async () => {
		const i18n = await createI18nPlugin();
		const view = render(MkMediaImage, {
			props: {
				image: createDriveFile(),
			},
			global: { directives, components, plugins: [i18n] },
		});

		await fireEvent.click(view.getByRole('button'), { detail: 0 });
		await nextTick();
		expect(view.queryByText('Click to show')).toBeNull();

		await vi.advanceTimersByTimeAsync(60_000);
		await nextTick();
		expect(view.queryByText('Click to show')).toBeNull();
	});

	test('Clears stale timers on unmount and item change', async () => {
		const i18n = await createI18nPlugin();
		const view = render(MkMediaImage, {
			props: {
				image: createDriveFile({ id: 'file-a', isSensitive: true }),
				autoHideSensitiveMedia: true,
			},
			global: { directives, components, plugins: [i18n] },
		});

		await fireEvent.click(view.getByRole('button'), { detail: 0 });
		await nextTick();
		expect(view.queryByText('Click to show')).toBeNull();

		// Switch prop to a non-sensitive item before timer fires
		await view.rerender({
			image: createDriveFile({ id: 'file-b', isSensitive: false }),
			autoHideSensitiveMedia: true,
		});
		await nextTick();

		await vi.advanceTimersByTimeAsync(15_000);
		await nextTick();
		expect(view.queryByText('Click to show')).toBeNull();

		// Unmount while another sensitive item has an active timer
		await view.rerender({
			image: createDriveFile({ id: 'file-c', isSensitive: true }),
			autoHideSensitiveMedia: true,
		});
		await nextTick();
		await fireEvent.click(view.getByRole('button'), { detail: 0 });
		await nextTick();
		view.unmount();

		// Advancing timers after unmount should not throw
		await vi.advanceTimersByTimeAsync(15_000);
	});

	test('Supports MkMediaVideo and MkMediaAudio with reduced motion respected', async () => {
		const i18n = await createI18nPlugin();
		prefer.s.animation = false;

		const videoView = render(MkMediaVideo, {
			props: {
				video: createDriveFile({ id: 'video-1', type: 'video/mp4', name: 'video.mp4' }),
				autoHideSensitiveMedia: true,
			},
			global: { directives, components, plugins: [i18n] },
		});

		await fireEvent.click(videoView.getByRole('button'), { detail: 0 });
		await nextTick();
		expect(videoView.queryByText('Click to show')).toBeNull();

		await vi.advanceTimersByTimeAsync(10_000);
		await nextTick();
		expect(videoView.queryByText('Click to show')).not.toBeNull();
		videoView.unmount();

		const audioView = render(MkMediaAudio, {
			props: {
				audio: createDriveFile({ id: 'audio-1', type: 'audio/mpeg', name: 'audio.mp3' }),
				autoHideSensitiveMedia: true,
			},
			global: { directives: { ...directives, panel: {} }, components, plugins: [i18n] },
		});

		const audioRevealBtn = audioView.getByRole('button');
		audioRevealBtn.focus();
		await fireEvent.keyDown(audioRevealBtn, { key: 'Enter' });
		await fireEvent.click(audioRevealBtn, { detail: 0 });
		await nextTick();
		expect(audioView.queryByText('Click to show')).toBeNull();

		await vi.advanceTimersByTimeAsync(10_000);
		await nextTick();
		expect(audioView.queryByText('Click to show')).not.toBeNull();
		expect(window.document.activeElement).toBe(audioView.getByRole('button'));
	});
});
