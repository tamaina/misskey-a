/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import { onActivated, onDeactivated, onUnmounted, watch } from 'vue';
import type { Ref } from 'vue';
import { getScrollContainer, scrollToTop } from '@features/ui/frontend/shared/scroll.js';
import { useDocumentVisibility } from '@features/ui/frontend/shared/use-document-visibility.js';
import type { IPaginator } from '@features/ui/frontend/utility/paginator.js';

// useScrollPositionKeeperによるスクロール位置の復元が終わるのを待つ時間 (ms)
const SCROLL_RESTORATION_DELAY = 150;

/**
 * ストリーミングで更新されるリストにおいて、新着をすぐに表示するかキューに積むかの判断と、キューの反映を行う。
 *
 * 次のいずれかの間は、新着をキューに積む:
 * - 先頭以外を表示している
 * - ブラウザのタブなどが非表示になっている
 * - KeepAliveによって非表示になっている
 */
export function useStreamingQueue(rootEl: Readonly<Ref<HTMLElement | null>>, paginator: IPaginator, options?: {
	onFlush?: () => void;
}) {
	const visibility = useDocumentVisibility();
	let scrollContainer: HTMLElement | null = null;
	let isDeactivated = false;
	let isRestoringScroll = false;
	let restorationTimer: number | null = null;

	function isTop() {
		if (scrollContainer == null) return true;
		if (rootEl.value == null) return true;
		const scrollTop = scrollContainer.scrollTop;
		const tlTop = rootEl.value.offsetTop - scrollContainer.offsetTop;
		return scrollTop <= tlTop;
	}

	/** 新着をすぐに表示してよいかどうか。falseの場合はキューに積む */
	function canShowImmediately() {
		// KeepAliveで非表示の間はDOMから切り離されてscrollTopが0になり、isTop()が常にtrueを返すため、先に判定する
		return !isDeactivated && !isRestoringScroll && visibility.value !== 'hidden' && isTop();
	}

	/** コンポーネントがアクティブでタブが表示されているかどうか */
	function isVisible() {
		return !isDeactivated && visibility.value !== 'hidden';
	}

	/** 新着をすぐに表示してよい状態であれば、キューを反映する */
	function flushQueue() {
		if (!canShowImmediately()) return;
		paginator.releaseQueue();
		options?.onFlush?.();
	}

	/** 先頭に移動してキューを反映する */
	function releaseQueue() {
		paginator.releaseQueue();
		if (rootEl.value != null) scrollToTop(rootEl.value);
		options?.onFlush?.();
	}

	function onScroll() {
		if (isDeactivated) return;
		flushQueue();
	}

	function attachScrollContainer() {
		if (scrollContainer != null || rootEl.value == null) return;
		scrollContainer = getScrollContainer(rootEl.value);
		scrollContainer?.addEventListener('scroll', onScroll, { passive: true }); // ほんとはscrollendにしたいけどiosが非対応
	}

	function clearRestorationTimer() {
		if (restorationTimer == null) return;
		window.clearTimeout(restorationTimer);
		restorationTimer = null;
	}

	watch(rootEl, attachScrollContainer, { immediate: true });

	watch(visibility, () => {
		if (canShowImmediately()) flushQueue();
	});

	onDeactivated(() => {
		isDeactivated = true;
		isRestoringScroll = false;
		clearRestorationTimer();
	});

	onActivated(() => {
		if (!isDeactivated) return; // 初回マウント時
		isDeactivated = false;
		// スクロール位置が復元されるまでは新着を直接挿入しない
		isRestoringScroll = true;

		// 非表示の間に読み込みが終わった場合、DOMから切り離されていてスクロールコンテナを取得できていない
		attachScrollContainer();

		// 離れる前は先頭にいなくても、復元の結果先頭になることがある
		restorationTimer = window.setTimeout(() => {
			restorationTimer = null;
			isRestoringScroll = false;
			flushQueue();
		}, SCROLL_RESTORATION_DELAY);
	});

	onUnmounted(() => {
		clearRestorationTimer();
		isRestoringScroll = false;
		scrollContainer?.removeEventListener('scroll', onScroll);
	});

	return {
		canShowImmediately,
		isVisible,
		flushQueue,
		releaseQueue,
	};
}
