/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import { computed, nextTick, onScopeDispose, ref, watch } from 'vue';
import type { Ref } from 'vue';
import type * as Misskey from 'misskey-js';
import { prefer } from '@features/preferences/frontend/preferences.js';

export type RevealTrigger = 'mouse' | 'touch' | 'keyboard';

export type UseSensitiveMediaAutoHideOptions = {
	file: () => Misskey.entities.DriveFile;
	enabled: () => boolean;
	hide: Ref<boolean>;
	getRootEl: () => HTMLElement | null;
	getRevealFocusEl: () => HTMLElement | null;
	getRevealedFocusEl?: () => HTMLElement | null;
};

function isHoverPointerType(pointerType: string | null | undefined): boolean {
	return pointerType === 'mouse' || pointerType === 'pen';
}

export function getSensitiveMediaAutoHideDelayMs(): number | null {
	const seconds = prefer.s.autoHideSensitiveMediaSeconds;
	if (typeof seconds !== 'number' || !Number.isFinite(seconds) || seconds <= 0) {
		return null;
	}
	return seconds * 1000;
}

export function useSensitiveMediaAutoHide(options: UseSensitiveMediaAutoHideOptions) {
	let timerId: number | null = null;
	let timerGeneration = 0;
	let isDisposed = false;
	let isMouseHovered = false;
	let lastPointerType: string | null = null;
	const wasManuallyRevealed = ref(false);

	const shouldAnimateSensitiveTransition = computed(() => {
		if (!options.enabled() || !options.file().isSensitive) return false;
		if (prefer.s.animation === false) return false;
		return true;
	});

	function canAutoHide(): boolean {
		if (isDisposed || !options.enabled()) return false;
		if (!options.file().isSensitive) return false;
		if (prefer.s.nsfw === 'ignore') return false;
		return getSensitiveMediaAutoHideDelayMs() != null;
	}

	function clearTimer() {
		timerGeneration++;
		if (timerId != null) {
			window.clearTimeout(timerId);
			timerId = null;
		}
	}

	function scheduleAutoHide() {
		clearTimer();
		if (options.hide.value || !wasManuallyRevealed.value || !canAutoHide()) {
			return;
		}

		const delayMs = getSensitiveMediaAutoHideDelayMs();
		if (delayMs == null) return;

		const generation = timerGeneration;
		timerId = window.setTimeout(() => {
			timerId = null;
			if (isDisposed || generation !== timerGeneration) return;
			if (options.hide.value || !wasManuallyRevealed.value || !canAutoHide()) return;
			if (isMouseHovered) return;

			const rootEl = options.getRootEl();
			const hadFocusWithin = rootEl != null
				&& window.document.activeElement != null
				&& rootEl.contains(window.document.activeElement);

			wasManuallyRevealed.value = false;
			options.hide.value = true;

			if (hadFocusWithin) {
				nextTick(() => {
					if (isDisposed) return;
					const revealFocusEl = options.getRevealFocusEl();
					if (revealFocusEl != null && revealFocusEl.isConnected) {
						revealFocusEl.focus({ preventScroll: true });
					} else if (rootEl != null && rootEl.isConnected) {
						rootEl.focus({ preventScroll: true });
					}
				});
			}
		}, delayMs);
	}

	function resolveRevealTrigger(ev?: Event): RevealTrigger {
		const rememberedPointerType = lastPointerType;
		lastPointerType = null;

		if (ev == null) {
			return 'keyboard';
		}

		if (typeof KeyboardEvent !== 'undefined' && ev instanceof KeyboardEvent) {
			return 'keyboard';
		}

		const pointerType = 'pointerType' in ev && typeof (ev as PointerEvent).pointerType === 'string'
			? (ev as PointerEvent).pointerType
			: '';

		if (pointerType === 'touch') {
			return 'touch';
		}
		if (isHoverPointerType(pointerType)) {
			return 'mouse';
		}

		if (rememberedPointerType === 'touch') {
			return 'touch';
		}
		if (isHoverPointerType(rememberedPointerType)) {
			return 'mouse';
		}

		if (typeof MouseEvent !== 'undefined' && ev instanceof MouseEvent) {
			if (ev.detail === 0) {
				return 'keyboard';
			}
			return 'mouse';
		}

		return 'keyboard';
	}

	function onPointerDown(ev: PointerEvent) {
		lastPointerType = ev.pointerType || null;
		if (ev.pointerType === 'touch') {
			isMouseHovered = false;
		} else if (isHoverPointerType(ev.pointerType)) {
			isMouseHovered = true;
		}
	}

	function onPointerEnter(ev: PointerEvent) {
		if (ev.pointerType === 'touch') return;
		isMouseHovered = true;
		if (!options.hide.value && wasManuallyRevealed.value) {
			clearTimer();
		}
	}

	function onPointerLeave(ev: PointerEvent) {
		if (ev.pointerType === 'touch') return;
		isMouseHovered = false;
		if (!options.hide.value && wasManuallyRevealed.value) {
			scheduleAutoHide();
		}
	}

	function onKeyDown(ev: KeyboardEvent) {
		if (ev.key === 'Enter' || ev.key === ' ') {
			lastPointerType = null;
		}
	}

	async function reveal(ev: Event | undefined, canReveal: () => Promise<boolean>): Promise<boolean> {
		const trigger = resolveRevealTrigger(ev);
		const targetFileId = options.file().id;
		const rootEl = options.getRootEl();
		const hadFocusWithin = rootEl != null
			&& window.document.activeElement != null
			&& rootEl.contains(window.document.activeElement);

		if (trigger === 'mouse') {
			isMouseHovered = true;
		} else {
			isMouseHovered = false;
		}

		if (!(await canReveal())) {
			return false;
		}

		if (isDisposed || options.file().id !== targetFileId) {
			return false;
		}

		options.hide.value = false;
		wasManuallyRevealed.value = canAutoHide();

		if (wasManuallyRevealed.value) {
			if (trigger === 'keyboard' || trigger === 'touch' || !isMouseHovered) {
				scheduleAutoHide();
			} else {
				clearTimer();
			}
		} else {
			clearTimer();
		}

		if (hadFocusWithin) {
			nextTick(() => {
				if (isDisposed) return;
				const revealedFocusEl = options.getRevealedFocusEl?.() ?? options.getRootEl();
				if (revealedFocusEl != null && revealedFocusEl.isConnected) {
					revealedFocusEl.focus({ preventScroll: true });
				}
			});
		}

		return true;
	}

	function reset() {
		clearTimer();
		wasManuallyRevealed.value = false;
		isMouseHovered = false;
		lastPointerType = null;
	}

	watch(options.hide, (isHidden) => {
		if (isHidden) {
			clearTimer();
			wasManuallyRevealed.value = false;
		}
	});

	watch(() => options.file().isSensitive, (isSensitive) => {
		if (!isSensitive) {
			clearTimer();
			wasManuallyRevealed.value = false;
		}
	});

	watch(
		[
			() => prefer.r?.autoHideSensitiveMediaSeconds?.value,
			() => prefer.r?.nsfw?.value,
		],
		() => {
			if (options.hide.value || !wasManuallyRevealed.value) return;
			if (!canAutoHide()) {
				clearTimer();
				wasManuallyRevealed.value = false;
				return;
			}
			if (!isMouseHovered) {
				scheduleAutoHide();
			}
		},
	);

	onScopeDispose(() => {
		isDisposed = true;
		clearTimer();
	});

	return {
		shouldAnimateSensitiveTransition,
		onPointerDown,
		onPointerEnter,
		onPointerLeave,
		onKeyDown,
		reveal,
		reset,
	};
}
