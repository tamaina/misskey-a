/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import { onUnmounted, ref } from 'vue';
import type * as Misskey from 'misskey-js';
import { useGlobalEvent } from '@features/runtime/frontend/events.js';
import type { IPaginator, MisskeyEntity } from '@features/ui/frontend/utility/paginator.js';

export type NewerFetchTrigger = 'poll' | 'notePosted' | 'softReload' | 'retry';

type FetchState<T> = {
	epoch: number;
	isFetching: boolean;
	pendingStreamItems: T[];
	pendingTrigger: NewerFetchTrigger | null;
	promise: Promise<void>;
};

export function useNewerFetch<T extends MisskeyEntity>(options: {
	paginator: IPaginator<T>;
	canShowImmediately: () => boolean;
	flushQueue: () => void;
	stream?: Pick<Misskey.IStream, 'on' | 'off'> | null;
	getRequestParams?: () => Record<string, unknown>;
	/** グループ化通知のように最新ページの再取得で先頭部分を再構築する場合 */
	groupedRefresh?: {
		isSameGroup: (a: T, b: T) => boolean;
		/** 同じグループのまま内容が変化したかを返す */
		hasChanged?: (a: T, b: T) => boolean;
		/** ストリーミングで届いた通知がAPIのグループ化済み通知に含まれるかを返す */
		isDuplicate?: (apiItem: T, streamItem: T) => boolean;
	};
}) {
	const { paginator } = options;
	const refreshError = ref(false);
	const pendingGroupedRefresh = ref(false);

	let currentFetch: FetchState<T> | null = null;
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
		const fetch = currentFetch;
		if (fetch != null && fetch.isFetching && fetch.epoch === fetchEpoch) {
			if (!fetch.pendingStreamItems.some(x => x.id === item.id)) fetch.pendingStreamItems.push(item);
			return;
		}
		applyNewItem(item);
	}

	function isDuplicateOfApiItem(apiItem: T, streamItem: T): boolean {
		const groupedRefresh = options.groupedRefresh!;
		if (groupedRefresh.isDuplicate != null) return groupedRefresh.isDuplicate(apiItem, streamItem);
		return apiItem.id === streamItem.id || groupedRefresh.isSameGroup(apiItem, streamItem);
	}

	async function runGroupedFetch(trigger: NewerFetchTrigger, state: FetchState<T>, isValid: () => boolean, isSoftReload: boolean): Promise<void> {
		const groupedRefresh = options.groupedRefresh!;
		const result = await paginator.fetchNewer({
			latestPage: true,
			catchUp: true,
			apply: false,
			requestParams: options.getRequestParams?.(),
			isValid,
			isSameGroup: groupedRefresh.isSameGroup,
		});
		const buffered = state.pendingStreamItems;
		state.pendingStreamItems = [];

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

		if (result.overflow) {
			// 上限を超えた場合は取得結果を反映せず、ストリーミングで届いた分だけ反映する
			if (isSoftReload) refreshError.value = false;
			applyPendingStreamItems(buffered);
			return;
		}

		if (isSoftReload) {
			refreshError.value = false;
			disconnectSinceId = undefined;
		}

		if (options.canShowImmediately()) {
			const dedupedBuffered = buffered.filter(item => !result.items.some(apiItem => isDuplicateOfApiItem(apiItem, item)));
			paginator.applyLatestItems([...result.items, ...dedupedBuffered], groupedRefresh.isSameGroup);
			pendingGroupedRefresh.value = false;
			options.flushQueue();
			return;
		}

		// 遡っている間は反映を保留し、先頭に戻ったときや新着ボタンから再取得する
		const hasNew = result.items.some(item => {
			const existing = paginator.items.value.find(existing => existing.id === item.id || groupedRefresh.isSameGroup(item, existing));
			if (existing == null) return true;
			if (groupedRefresh.hasChanged != null) return groupedRefresh.hasChanged(item, existing);
			return item.id !== existing.id || (item as { type?: string; }).type !== (existing as { type?: string; }).type;
		});
		if (hasNew) pendingGroupedRefresh.value = true;
		if (buffered.length > 0) applyPendingStreamItems(buffered);
	}

	async function runFetch(trigger: NewerFetchTrigger, state: FetchState<T>): Promise<void> {
		state.isFetching = true;
		const epoch = state.epoch;
		const isValid = () => fetchEpoch === epoch;
		const isSoftReload = trigger === 'softReload' || trigger === 'retry';

		try {
			if (options.groupedRefresh != null) {
				await runGroupedFetch(trigger, state, isValid, isSoftReload);
				return;
			}

			const sinceId = isSoftReload
				? (disconnectSinceId !== undefined ? disconnectSinceId : (paginator.getNewestId() ?? null))
				: undefined;
			const result = await paginator.fetchNewer({
				...(isSoftReload ? { sinceId: sinceId ?? null } : {}),
				catchUp: true,
				toQueue: () => !options.canShowImmediately(),
				extraItems: state.pendingStreamItems,
				requestParams: options.getRequestParams?.(),
				isValid,
			});
			const buffered = state.pendingStreamItems;
			state.pendingStreamItems = [];

			if (result.status === 'success') {
				if (isSoftReload && !result.overflow) {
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
			const buffered = state.pendingStreamItems;
			state.pendingStreamItems = [];
			if (isValid()) applyPendingStreamItems(buffered);
			if (isSoftReload) refreshError.value = true;
			console.error(error);
		} finally {
			state.isFetching = false;
			if (currentFetch === state) currentFetch = null;
		}
	}

	function drainPending(state: FetchState<T>): Promise<void> {
		if (state.epoch !== fetchEpoch) return Promise.resolve();
		const next = state.pendingTrigger;
		if (next == null) return Promise.resolve();
		state.pendingTrigger = null;
		return fetchNewer(next);
	}

	function fetchNewer(trigger: NewerFetchTrigger = 'poll'): Promise<void> {
		const existing = currentFetch;
		if (existing != null) {
			if (existing.epoch === fetchEpoch) {
				if ((trigger === 'softReload' || trigger === 'retry') && existing.pendingTrigger == null) {
					existing.pendingTrigger = trigger;
				}
				return existing.promise.then(() => drainPending(existing));
			}
			// 切断などで無効化された旧世代の取得が終わってから現在の世代で取得する
			const targetEpoch = fetchEpoch;
			return existing.promise.then(() => {
				if (targetEpoch !== fetchEpoch) return;
				return fetchNewer(trigger);
			});
		}
		const state: FetchState<T> = {
			epoch: fetchEpoch,
			isFetching: true,
			pendingStreamItems: [],
			pendingTrigger: null,
			promise: Promise.resolve(),
		};
		currentFetch = state;
		state.promise = runFetch(trigger, state);
		return state.promise.then(() => drainPending(state));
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
		currentFetch = null;
		refreshError.value = false;
		pendingGroupedRefresh.value = false;
		disconnectSinceId = undefined;
	}

	if (options.stream != null) {
		const stream = options.stream;
		const onDisconnected = () => {
			// 補完に失敗して未解決の基準IDがある間は上書きしない
			if (disconnectSinceId === undefined) {
				disconnectSinceId = paginator.getNewestId() ?? null;
			}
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
