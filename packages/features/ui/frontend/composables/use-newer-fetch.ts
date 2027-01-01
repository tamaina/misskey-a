/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import { onUnmounted, ref } from 'vue';
import type * as Misskey from 'misskey-js';
import { useGlobalEvent } from '@features/runtime/frontend/events.js';
import type { IPaginator, MisskeyEntity } from '@features/ui/frontend/utility/paginator.js';

export type NewerFetchTrigger = 'poll' | 'notePosted' | 'softReload' | 'retry';

export function useNewerFetch<T extends MisskeyEntity>(options: {
	paginator: IPaginator<T>;
	canShowImmediately: () => boolean;
	flushQueue: () => void;
	stream?: Pick<Misskey.IStream, 'on' | 'off'> | null;
	getRequestParams?: () => Record<string, unknown>;
	/** グループ化通知のように最新ページの再取得で先頭部分を再構築する場合 */
	groupedRefresh?: {
		isSameGroup: (a: T, b: T) => boolean;
	};
}) {
	const { paginator } = options;
	const refreshError = ref(false);
	const pendingGroupedRefresh = ref(false);

	let activeFetch: Promise<void> | null = null;
	let pendingTrigger: NewerFetchTrigger | null = null;
	let isFetching = false;
	let pendingStreamItems: T[] = [];
	let disconnectSinceId: string | null | undefined;
	let fetchEpoch = 0;

	function applyNewItem(item: T): void {
		if (options.canShowImmediately()) {
			options.flushQueue();
			paginator.prepend(item);
		} else {
			paginator.enqueue(item);
		}
	}

	function applyPendingStreamItems(items: T[]): void {
		for (const item of items) applyNewItem(item);
	}

	/** ストリーミングで届いた新着を、取得中ならバッファして API の結果とマージする */
	function handleStreamItem(item: T): void {
		if (isFetching) {
			if (!pendingStreamItems.some(x => x.id === item.id)) pendingStreamItems.push(item);
			return;
		}
		applyNewItem(item);
	}

	async function runGroupedFetch(trigger: NewerFetchTrigger, isValid: () => boolean, isSoftReload: boolean): Promise<void> {
		const groupedRefresh = options.groupedRefresh!;
		const result = await paginator.fetchNewer({
			latestPage: true,
			apply: false,
			requestParams: options.getRequestParams?.(),
			isValid,
		});
		const buffered = pendingStreamItems;
		pendingStreamItems = [];

		if (result.status === 'error') {
			if (isValid()) applyPendingStreamItems(buffered);
			if (isSoftReload) refreshError.value = true;
			return;
		}
		if (result.status === 'skipped') {
			if (isValid()) applyPendingStreamItems(buffered);
			return;
		}
		if (!isValid()) return;

		if (isSoftReload) {
			refreshError.value = false;
			disconnectSinceId = undefined;
		}

		if (options.canShowImmediately()) {
			paginator.applyLatestItems([...result.items, ...buffered], groupedRefresh.isSameGroup);
			pendingGroupedRefresh.value = false;
			options.flushQueue();
			return;
		}

		// 遡っている間は反映を保留し、先頭に戻ったときや新着ボタンから再取得する
		const hasNew = result.items.some(item => !paginator.items.value.some(existing => existing.id === item.id || groupedRefresh.isSameGroup(item, existing)));
		if (hasNew) pendingGroupedRefresh.value = true;
		if (buffered.length > 0) applyPendingStreamItems(buffered);
	}

	async function runFetch(trigger: NewerFetchTrigger): Promise<void> {
		isFetching = true;
		pendingStreamItems = [];
		const epoch = fetchEpoch;
		const isValid = () => fetchEpoch === epoch;
		const isSoftReload = trigger === 'softReload' || trigger === 'retry';

		try {
			if (options.groupedRefresh != null) {
				await runGroupedFetch(trigger, isValid, isSoftReload);
				return;
			}

			const sinceId = isSoftReload
				? (disconnectSinceId !== undefined ? disconnectSinceId : (paginator.getNewestId() ?? null))
				: undefined;
			const result = await paginator.fetchNewer({
				...(isSoftReload ? { sinceId: sinceId ?? null } : {}),
				toQueue: () => !options.canShowImmediately(),
				extraItems: pendingStreamItems,
				requestParams: options.getRequestParams?.(),
				isValid,
			});
			const buffered = pendingStreamItems;
			pendingStreamItems = [];

			if (result.status === 'success') {
				if (isSoftReload) {
					refreshError.value = false;
					disconnectSinceId = undefined;
				}
			} else if (result.status === 'error') {
				if (isValid()) applyPendingStreamItems(buffered);
				if (isSoftReload) refreshError.value = true;
			} else {
				if (isValid()) applyPendingStreamItems(buffered);
			}
			if (isValid()) options.flushQueue();
		} catch (error) {
			const buffered = pendingStreamItems;
			pendingStreamItems = [];
			if (isValid()) applyPendingStreamItems(buffered);
			if (isSoftReload) refreshError.value = true;
			console.error(error);
		} finally {
			isFetching = false;
		}
	}

	async function fetchNewer(trigger: NewerFetchTrigger = 'poll'): Promise<void> {
		if (activeFetch != null) {
			if (trigger === 'softReload' || trigger === 'retry') {
				if (pendingTrigger == null) pendingTrigger = trigger;
			}
			await activeFetch;
			if (pendingTrigger != null) {
				const next = pendingTrigger;
				pendingTrigger = null;
				return fetchNewer(next);
			}
			return;
		}
		const promise = runFetch(trigger);
		activeFetch = promise;
		try {
			await promise;
		} finally {
			if (activeFetch === promise) activeFetch = null;
		}
	}

	/** 遅延していたグループ化通知の再取得を、先頭に戻ったときなどに実行する */
	async function onQueueFlushed(): Promise<void> {
		if (options.groupedRefresh == null) return;
		if (!pendingGroupedRefresh.value) return;
		if (paginator.fetching.value) {
			pendingGroupedRefresh.value = false;
			return;
		}
		if (!options.canShowImmediately()) return;
		await fetchNewer('retry');
	}

	function retry(): Promise<void> {
		return fetchNewer('retry');
	}

	function reset(): void {
		fetchEpoch++;
		refreshError.value = false;
		pendingGroupedRefresh.value = false;
		pendingStreamItems = [];
		disconnectSinceId = undefined;
	}

	if (options.stream != null) {
		const stream = options.stream;
		const onDisconnected = () => {
			disconnectSinceId = paginator.getNewestId() ?? null;
			fetchEpoch++;
		};
		stream.on('_disconnected_', onDisconnected);
		onUnmounted(() => {
			stream.off('_disconnected_', onDisconnected);
		});
	}

	useGlobalEvent('softReload', (event) => {
		void fetchNewer(event.reason === 'manual' ? 'retry' : 'softReload');
	});

	return {
		fetchNewer,
		handleStreamItem,
		retry,
		onQueueFlushed,
		reset,
		refreshError,
		pendingGroupedRefresh,
	};
}
