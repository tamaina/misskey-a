/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import { ref, shallowRef, triggerRef } from 'vue';
import * as Misskey from 'misskey-js';
import type { ComputedRef, Ref, ShallowRef, UnwrapRef } from 'vue';
import { misskeyApi } from '@features/api/frontend/utility/misskey-api.js';

const MAX_ITEMS = 30;
const MAX_QUEUE_ITEMS = 100;
const FIRST_FETCH_LIMIT = 15;
const SECOND_FETCH_LIMIT = 30;
const MAX_NEWER_FETCH_ITEMS = MAX_QUEUE_ITEMS;

export type FetchNewerOptions<T> = {
	toQueue?: boolean | (() => boolean);
	sinceId?: string | null;
	requestParams?: Record<string, unknown>;
	/** 取得中にストリーミングで届いた要素。API の結果とマージする */
	extraItems?: T[];
	/** 取得結果を反映してよいかを返す。false の場合は古い結果として破棄する */
	isValid?: () => boolean;
	/** sinceId を使わずに最新ページを取得する (グループ化通知など) */
	latestPage?: boolean;
	/** 既存一覧との重なりを検出するまで追加取得し、上限超過時は反映を保留する */
	catchUp?: boolean;
	/** latestPage で追加取得する際の上限ID */
	untilId?: string | null;
	/** latestPage で既存一覧との重複判定に使うグループ判定 */
	isSameGroup?: (a: T, b: T) => boolean;
	/** サーバー側のフィルターにより短いページが返る場合、追加取得を続ける */
	continueOnShortPage?: boolean;
	/** false の場合は取得結果を反映せずに返す */
	apply?: boolean;
};

export type PaginatorReloadOptions = {
	requestParams?: Record<string, unknown>;
};

export type FetchNewerResult<T> =
	| { status: 'success'; items: T[]; overflow: boolean; }
	| { status: 'error'; }
	| { status: 'skipped'; };

function compareNewestFirst(a: MisskeyEntity, b: MisskeyEntity): number {
	if (a.id === b.id) return 0;
	return a.id > b.id ? -1 : 1;
}

export type MisskeyEntity = {
	id: string;
	createdAt: string;
	_shouldInsertAd_?: boolean;
};

type AbsEndpointType = {
	req: unknown;
	res: unknown;
};

type FilterPaginatorCompatibleEndpoints<E extends Record<string, AbsEndpointType>> = {
	[K in keyof E]: E[K]['res'] extends Array<{ id: string }>
		? [Exclude<E[K]['req'], undefined>] extends [object] ? K : never
		: never
}[keyof E];
export type PaginatorCompatibleEndpointPaths = FilterPaginatorCompatibleEndpoints<Misskey.Endpoints>;
export type PaginatorCompatibleEndpoints = {
	[K in PaginatorCompatibleEndpointPaths]: {
		req: Exclude<Misskey.Endpoints[K]['req'], undefined>;
		res: Misskey.Endpoints[K]['res'];
	};
};

export type ExtractorFunction<P extends IPaginator, T> = (item: UnwrapRef<P['items']>[number]) => T;

export interface IPaginator<T = unknown, _T = T & MisskeyEntity> {
	/**
	 * 外部から直接操作しないでください
	 */
	items: Ref<_T[]> | ShallowRef<_T[]>;
	queuedAheadItemsCount: Ref<number>;
	hasNewerOverflow: Ref<boolean>;
	fetching: Ref<boolean>;
	fetchingOlder: Ref<boolean>;
	fetchingNewer: Ref<boolean>;
	canFetchOlder: Ref<boolean>;
	canFetchNewer: Ref<boolean>;
	canSearch: boolean;
	error: Ref<boolean>;
	fetchOlderFailed: Ref<boolean>;
	computedParams: ComputedRef<PaginatorCompatibleEndpoints[PaginatorCompatibleEndpointPaths]['req'] | null | undefined> | null;
	initialId: MisskeyEntity['id'] | null;
	initialDate: number | null;
	initialDirection: 'newer' | 'older';
	noPaging: boolean;
	searchQuery: Ref<null | string>;
	order: Ref<'newest' | 'oldest'>;

	init(options?: PaginatorReloadOptions): Promise<void>;
	reload(options?: PaginatorReloadOptions): Promise<void>;
	fetchOlder(): Promise<void>;
	fetchNewer(options?: FetchNewerOptions<any>): Promise<FetchNewerResult<_T>>;
	getNewestId(): string | null | undefined;
	applyLatestItems(newItems: _T[], isSameGroup?: (a: _T, b: _T) => boolean): void;
	trim(trigger?: boolean): void;
	unshiftItems(newItems: (_T)[]): void;
	pushItems(oldItems: (_T)[]): void;
	prepend(item: _T): void;
	enqueue(item: _T): void;
	releaseQueue(): void;
	removeItem(id: string): void;
	updateItem(id: string, updater: (item: _T) => _T): void;
}

export class Paginator<
	Endpoint extends PaginatorCompatibleEndpointPaths,
	E extends PaginatorCompatibleEndpoints[Endpoint] = PaginatorCompatibleEndpoints[Endpoint],
	T extends E['res'][number] & MisskeyEntity = E['res'][number] & MisskeyEntity,
	SRef extends boolean = false,
> implements IPaginator {
	/**
	 * 外部から直接操作しないでください
	 */
	public items: SRef extends true ? ShallowRef<T[]> : Ref<T[]>;

	public queuedAheadItemsCount = ref(0);
	public hasNewerOverflow = ref(false);
	public fetching = ref(true);
	public fetchingOlder = ref(false);
	public fetchingNewer = ref(false);
	public canFetchOlder = ref(false);
	public canFetchNewer = ref(false);
	public canSearch = false;
	public error = ref(false);
	public fetchOlderFailed = ref(false);
	private endpoint: Endpoint;
	private limit: number;
	private params: E['req'] | (() => E['req']) | undefined;
	public computedParams: ComputedRef<E['req'] | null | undefined> | null;
	public initialId: MisskeyEntity['id'] | null = null;
	public initialDate: number | null = null;

	// 初回読み込み時、initialIdを基準にそれより新しいものを取得するか古いものを取得するか
	// newer: initialIdより新しいものを取得する
	// older: initialIdより古いものを取得する (default)
	public initialDirection: 'newer' | 'older';

	private offsetMode: boolean;
	public noPaging: boolean;
	public searchQuery = ref<null | string>('');
	private searchParamName: keyof E['req'] | 'search';
	private canFetchDetection: 'safe' | 'limit' | null = null;
	private aheadQueue: T[] = [];
	private useShallowRef: SRef;
	private generation = 0;
	private activeFetches = new Set<{ removedIds: Set<string>; }>();
	private lastNewerRequestParams: Record<string, unknown> | undefined;
	private fetchNewerPromise: Promise<FetchNewerResult<T>> | null = null;

	// 配列内の要素をどのような順序で並べるか
	// newest: 新しいものが先頭 (default)
	// oldest: 古いものが先頭
	// NOTE: このようなプロパティを用意してこっち側で並びを管理せずに、Setで持っておき参照者側が好きに並び変えるような設計の方がすっきりしそうなものの、Vueのレンダリングのたびに並び替え処理が発生することになったりしそうでパフォーマンス上の懸念がある
	public order: Ref<'newest' | 'oldest'>;

	constructor(endpoint: Endpoint, props: {
		limit?: number;
		params?: E['req'] | (() => E['req']);
		computedParams?: ComputedRef<E['req'] | null | undefined>;

		/**
		 * 検索APIのような、ページング不可なエンドポイントを利用する場合
		 * (そのようなAPIをこの関数で使うのは若干矛盾してるけど)
		 */
		noPaging?: boolean;

		offsetMode?: boolean;

		initialId?: MisskeyEntity['id'];
		initialDate?: number | null;
		initialDirection?: 'newer' | 'older';

		order?: 'newest' | 'oldest';

		// 一部のAPIはさらに遡れる場合でもパフォーマンス上の理由でlimit以下の結果を返す場合があり、その場合はsafe、それ以外はlimitにすることを推奨
		canFetchDetection?: 'safe' | 'limit';

		useShallowRef?: SRef;

		canSearch?: boolean;
		searchParamName?: keyof E['req'];
	}) {
		this.endpoint = endpoint;
		this.useShallowRef = (props.useShallowRef ?? false) as SRef;
		if (this.useShallowRef) {
			this.items = shallowRef<T[]>([]);
		} else {
			this.items = ref<T[]>([]) as Ref<T[]>;
		}

		this.limit = props.limit ?? FIRST_FETCH_LIMIT;
		this.params = props.params;
		this.computedParams = props.computedParams ?? null;
		this.order = ref(props.order ?? 'newest');
		this.initialId = props.initialId ?? null;
		this.initialDate = props.initialDate ?? null;
		this.initialDirection = props.initialDirection ?? 'older';
		this.canFetchDetection = props.canFetchDetection ?? null;
		this.noPaging = props.noPaging ?? false;
		this.offsetMode = props.offsetMode ?? false;
		this.canSearch = props.canSearch ?? false;
		this.searchParamName = props.searchParamName ?? 'search';

		this.getNewestId = this.getNewestId.bind(this);
		this.getOldestId = this.getOldestId.bind(this);
		this.init = this.init.bind(this);
		this.reload = this.reload.bind(this);
		this.fetchOlder = this.fetchOlder.bind(this);
		this.fetchNewer = this.fetchNewer.bind(this);
		this.unshiftItems = this.unshiftItems.bind(this);
		this.pushItems = this.pushItems.bind(this);
		this.prepend = this.prepend.bind(this);
		this.enqueue = this.enqueue.bind(this);
		this.releaseQueue = this.releaseQueue.bind(this);
		this.removeItem = this.removeItem.bind(this);
		this.updateItem = this.updateItem.bind(this);
	}

	public getNewestId(): string | null | undefined {
		// 様々な要因により並び順は保証されないのでソートが必要
		const ids = [
			...this.aheadQueue.map(x => x.id),
			...this.items.value.map(x => x.id),
		];
		if (ids.length === 0) return undefined;
		return ids.sort().at(-1);
	}

	private getOldestId(): string | null | undefined {
		// 様々な要因により並び順は保証されないのでソートが必要
		return this.items.value.map(x => x.id).sort().at(0);
	}

	private beginFetch(): { removedIds: Set<string>; } {
		const fetch = { removedIds: new Set<string>() };
		this.activeFetches.add(fetch);
		return fetch;
	}

	private endFetch(fetch: { removedIds: Set<string>; }): void {
		this.activeFetches.delete(fetch);
	}

	public async init(options: PaginatorReloadOptions = {}): Promise<void> {
		const generation = ++this.generation;
		this.items.value = [];
		this.aheadQueue = [];
		this.queuedAheadItemsCount.value = 0;
		this.hasNewerOverflow.value = false;
		this.lastNewerRequestParams = undefined;
		this.fetchNewerPromise = null;
		this.fetching.value = true;
		this.fetchingOlder.value = false;
		this.fetchingNewer.value = false;
		this.fetchOlderFailed.value = false;

		const data: E['req'] = {
			...(typeof this.params === 'function' ? this.params() : this.params),
			...(this.computedParams ? this.computedParams.value : {}),
			...(this.searchQuery.value != null && this.searchQuery.value.trim() !== '' ? { [this.searchParamName]: this.searchQuery.value } : {}),
			...(options.requestParams ?? {}),
			limit: this.limit ?? FIRST_FETCH_LIMIT,
			allowPartial: true,
			...((this.initialId == null && this.initialDate == null) && this.initialDirection === 'newer' ? {
				sinceId: '0',
			} : this.initialDirection === 'newer' ? {
				sinceId: this.initialId ?? undefined,
				sinceDate: this.initialDate ?? undefined,
			} : (this.initialId || this.initialDate) && this.initialDirection === 'older' ? {
				untilId: this.initialId ?? undefined,
				untilDate: this.initialDate ?? undefined,
			} : {}),
		};

		const fetch = this.beginFetch();
		try {
			const apiRes = (await misskeyApi<T[], Endpoint>(this.endpoint, data).catch(() => null));
			if (generation !== this.generation) return;

			if (apiRes == null) {
				this.error.value = true;
				this.fetching.value = false;
				return;
			}

			// 逆順で返ってくるので
			if ((this.initialId || this.initialDate) && this.initialDirection === 'newer') {
				apiRes.reverse();
			}

			const items = apiRes.filter(x => !fetch.removedIds.has(x.id));
			for (let i = 0; i < items.length; i++) {
				const item = items[i];
				if (i === 3) item._shouldInsertAd_ = true;
			}

			this.pushItems(items, fetch);

			if (this.canFetchDetection === 'limit') {
				if (apiRes.length < FIRST_FETCH_LIMIT) {
					(this.initialDirection === 'older' ? this.canFetchOlder : this.canFetchNewer).value = false;
				} else {
					(this.initialDirection === 'older' ? this.canFetchOlder : this.canFetchNewer).value = true;
				}
			} else if (this.canFetchDetection === 'safe' || this.canFetchDetection == null) {
				if (apiRes.length === 0 || this.noPaging) {
					(this.initialDirection === 'older' ? this.canFetchOlder : this.canFetchNewer).value = false;
				} else {
					(this.initialDirection === 'older' ? this.canFetchOlder : this.canFetchNewer).value = true;
				}
			}

			this.error.value = false;
			this.fetching.value = false;
		} finally {
			this.endFetch(fetch);
		}
	}

	public reload(options?: PaginatorReloadOptions): Promise<void> {
		return this.init(options);
	}

	public async fetchOlder(): Promise<void> {
		if (!this.canFetchOlder.value || this.fetching.value || this.fetchingOlder.value || this.items.value.length === 0) return;
		const generation = this.generation;
		this.fetchingOlder.value = true;
		const fetch = this.beginFetch();

		const data: E['req'] = {
			...(typeof this.params === 'function' ? this.params() : this.params),
			...(this.computedParams ? this.computedParams.value : {}),
			...(this.searchQuery.value != null && this.searchQuery.value.trim() !== '' ? { [this.searchParamName]: this.searchQuery.value } : {}),
			limit: SECOND_FETCH_LIMIT,
			...(this.offsetMode ? {
				offset: this.items.value.length,
			} : {
				untilId: this.getOldestId(),
			}),
		};

		try {
			const apiRes = (await misskeyApi<T[], Endpoint>(this.endpoint, data).catch(_ => {
				return null;
			}));
			if (generation !== this.generation) return;

			this.fetchingOlder.value = false;

			if (apiRes == null) {
				this.fetchOlderFailed.value = true;
				return;
			}

			this.fetchOlderFailed.value = false;

			const items = apiRes.filter(x => !fetch.removedIds.has(x.id));
			for (let i = 0; i < items.length; i++) {
				const item = items[i];
				if (i === 10) item._shouldInsertAd_ = true;
			}

			if (this.order.value === 'oldest') {
				this.unshiftItems(items.toReversed(), false, fetch);
			} else {
				this.pushItems(items, fetch);
			}

			if (this.canFetchDetection === 'limit') {
				if (apiRes.length < FIRST_FETCH_LIMIT) {
					this.canFetchOlder.value = false;
				} else {
					this.canFetchOlder.value = true;
				}
			} else if (this.canFetchDetection === 'safe' || this.canFetchDetection == null) {
				if (apiRes.length === 0) {
					this.canFetchOlder.value = false;
				} else {
					this.canFetchOlder.value = true;
				}
			}
		} finally {
			this.endFetch(fetch);
		}
	}

	public async fetchNewer(options: FetchNewerOptions<T> = {}): Promise<FetchNewerResult<T>> {
		if (this.fetchNewerPromise != null) return this.fetchNewerPromise;
		this.lastNewerRequestParams = options.requestParams;
		const promise = this.doFetchNewer(options);
		this.fetchNewerPromise = promise;
		try {
			return await promise;
		} finally {
			if (this.fetchNewerPromise === promise) this.fetchNewerPromise = null;
		}
	}

	private async doFetchNewer(options: FetchNewerOptions<T>): Promise<FetchNewerResult<T>> {
		const generation = this.generation;
		const fetch = this.beginFetch();
		this.fetchingNewer.value = true;

		const isValid = () => generation === this.generation && (options.isValid?.() ?? true);
		const finishSkipped = (): FetchNewerResult<T> => {
			if (generation === this.generation) this.fetchingNewer.value = false;
			return { status: 'skipped' };
		};
		const requestBase = {
			...(typeof this.params === 'function' ? this.params() : this.params),
			...(this.computedParams ? this.computedParams.value : {}),
			...(this.searchQuery.value != null && this.searchQuery.value.trim() !== '' ? { [this.searchParamName]: this.searchQuery.value } : {}),
			...(options.requestParams ?? {}),
		};

		try {
			if (options.latestPage) {
				const existingInitialIds = new Set(this.items.value.map(x => x.id));
				const hasExisting = this.items.value.length > 0 || this.aheadQueue.length > 0;
				const fetched = new Map<string, T>();
				let untilId = options.untilId ?? null;
				let overflow = false;

				while (true) {
					const data = {
						...requestBase,
						limit: this.limit,
						allowPartial: true,
						...(untilId != null ? { untilId } : {}),
					} as E['req'];
					const apiRes = await misskeyApi<T[], Endpoint>(this.endpoint, data).catch(() => null);
					if (!isValid()) return finishSkipped();
					if (apiRes == null) {
						if (generation === this.generation) this.fetchingNewer.value = false;
						return { status: 'error' };
					}
					if (apiRes.length === 0) break;

					const pageItems = [...apiRes]
						.filter(x => !fetch.removedIds.has(x.id))
						.sort(compareNewestFirst);
					for (const item of pageItems) {
						if (!fetched.has(item.id)) fetched.set(item.id, item);
					}
					if (!options.catchUp || !hasExisting) break;

					const newCount = [...fetched.values()].filter(x => !existingInitialIds.has(x.id) && !fetch.removedIds.has(x.id)).length;
					if (newCount > MAX_NEWER_FETCH_ITEMS) {
						overflow = true;
						break;
					}

					const currentExisting = [...this.items.value, ...this.aheadQueue];
					const overlaps = pageItems.some(item => currentExisting.some(existing => existing.id === item.id || options.isSameGroup?.(item, existing) === true));
					if (overlaps) break;

					const nextUntilId = pageItems[pageItems.length - 1]?.id ?? null;
					if (nextUntilId == null || (untilId != null && nextUntilId >= untilId)) break;
					untilId = nextUntilId;
				}

				if (generation !== this.generation) return { status: 'skipped' };
				this.fetchingNewer.value = false;
				const items = [...fetched.values()].filter(x => !fetch.removedIds.has(x.id)).sort(compareNewestFirst);
				if (overflow) this.hasNewerOverflow.value = true;
				if (!overflow && options.apply !== false) this.applyLatestItems(items, options.isSameGroup);
				return { status: 'success', items, overflow };
			}

			const baseSinceId = options.sinceId !== undefined ? options.sinceId : this.getNewestId();
			const ascending = !this.offsetMode && baseSinceId != null;
			let cursor: string | null | undefined = baseSinceId;
			const fetched = new Map<string, T>();
			let overflow = false;
			let error = false;
			let lastPageLength = 0;
			const existingIds = new Set<string>([
				...this.items.value.map(x => x.id),
				...this.aheadQueue.map(x => x.id),
			]);
			const requestBaseRecord = requestBase as Record<string, unknown>;
			const hasServerSideFilter = (Array.isArray(requestBaseRecord.excludeTypes) && requestBaseRecord.excludeTypes.length > 0)
				|| (Array.isArray(requestBaseRecord.includeTypes) && requestBaseRecord.includeTypes.length > 0);
			const mayReturnShortPage = options.continueOnShortPage ?? hasServerSideFilter;

			while (true) {
				const data: E['req'] = {
					...requestBase,
					limit: SECOND_FETCH_LIMIT,
					...(this.offsetMode ? {
						offset: this.items.value.length,
					} : ascending ? {
						sinceId: cursor ?? undefined,
					} : {}),
				} as E['req'];
				const apiRes = await misskeyApi<T[], Endpoint>(this.endpoint, data).catch(() => null);
				if (!isValid()) return finishSkipped();
				if (apiRes == null) {
					error = true;
					break;
				}
				lastPageLength = apiRes.length;
				if (apiRes.length === 0) break;

				const pageItems = apiRes.filter(x => !fetch.removedIds.has(x.id));
				for (const item of pageItems) {
					if (!fetched.has(item.id)) fetched.set(item.id, item);
				}
				if (!options.catchUp || !ascending) break;

				// 降順で返るAPIもあるため、カーソルにはページ内の最大IDを使う
				let pageMaxId: string | null = null;
				for (const item of pageItems) {
					if (pageMaxId == null || item.id > pageMaxId) pageMaxId = item.id;
				}
				if (pageMaxId == null) break;
				if (cursor != null && pageMaxId <= cursor) break;
				cursor = pageMaxId;

				const newCount = [...fetched.values()].filter(x => !existingIds.has(x.id) && !fetch.removedIds.has(x.id)).length;
				if (newCount > MAX_NEWER_FETCH_ITEMS) {
					overflow = true;
					break;
				}
				if (apiRes.length < SECOND_FETCH_LIMIT && !mayReturnShortPage) break;
			}

			if (generation !== this.generation) return { status: 'skipped' };
			this.fetchingNewer.value = false;

			if (error) return { status: 'error' };

			const fetchedNewestFirst = [...fetched.values()].sort(compareNewestFirst);
			const extraItems = options.extraItems ?? [];
			const newItems = [
				...fetchedNewestFirst,
				...extraItems,
			].filter(x => !fetch.removedIds.has(x.id));

			const toQueue = typeof options.toQueue === 'function' ? options.toQueue() : options.toQueue ?? false;
			let queueOverflow = false;
			if (options.apply !== false) {
				if (overflow) {
					// 取得上限を超えたため API の結果は反映しない。ストリーミングで届いた分だけ反映する
					const extra = extraItems.filter(x => !fetch.removedIds.has(x.id));
					queueOverflow = this.mergeNewerItems(extra, toQueue);
				} else {
					queueOverflow = this.mergeNewerItems(newItems, toQueue);
				}
			}
			const totalOverflow = overflow || (options.catchUp === true && queueOverflow);
			if (totalOverflow) this.hasNewerOverflow.value = true;

			if (newItems.length === 0) {
				if (!totalOverflow) this.canFetchNewer.value = false;
				// 余計なre-renderを防止するためここで終了
				return { status: 'success', items: [], overflow: totalOverflow };
			}

			if (this.canFetchDetection === 'limit') {
				if (lastPageLength < FIRST_FETCH_LIMIT) {
					this.canFetchNewer.value = false;
				} else {
					this.canFetchNewer.value = true;
				}
			}
			// canFetchDetectionが'safe'の場合・apiRes.length === 0 の場合は apiRes.length === 0 の場合に canFetchNewer.value = false になるが、
			// 余計な re-render を防ぐために上部で処理している。そのため、ここでは何もしない
			return { status: 'success', items: newItems, overflow: totalOverflow };
		} finally {
			this.endFetch(fetch);
		}
	}

	private mergeNewerItems(newItems: T[], toQueue: boolean): boolean {
		const unique = new Map<string, T>();
		for (const item of newItems) {
			if (!unique.has(item.id)) unique.set(item.id, item);
		}

		const existingIds = new Set<string>();
		for (const item of this.items.value) existingIds.add(item.id);
		for (const item of this.aheadQueue) existingIds.add(item.id);

		const toAdd = [...unique.values()].filter(x => !existingIds.has(x.id));
		if (toAdd.length === 0) return false;

		let overflow = false;
		if (toQueue) {
			const merged = [...this.aheadQueue, ...toAdd];
			merged.sort(compareNewestFirst);
			if (merged.length > MAX_QUEUE_ITEMS) {
				merged.splice(MAX_QUEUE_ITEMS);
				overflow = true;
			}
			this.aheadQueue = merged;
			this.queuedAheadItemsCount.value = this.aheadQueue.length;
		} else {
			const merged = [...toAdd, ...this.items.value];
			merged.sort((a, b) => this.order.value === 'oldest' ? -compareNewestFirst(a, b) : compareNewestFirst(a, b));
			this.items.value = merged;
			if (this.useShallowRef) triggerRef(this.items);
		}
		return overflow;
	}

	public applyLatestItems(newItems: T[], isSameGroup?: (a: T, b: T) => boolean): void {
		const unique = new Map<string, T>();
		for (const item of newItems) {
			if (!unique.has(item.id)) unique.set(item.id, item);
		}
		const incoming = [...unique.values()];
		if (incoming.length === 0) return;
		const incomingIds = new Set(incoming.map(x => x.id));
		// グループ化通知は隣接した通知だけをまとめるため、同じ対象ノートの過去の別グループは置換範囲外として残す
		let oldestIncomingId: string | null = null;
		for (const item of incoming) {
			if (oldestIncomingId == null || item.id < oldestIncomingId) oldestIncomingId = item.id;
		}
		const isInReplacementRange = (item: T) => oldestIncomingId == null || item.id >= oldestIncomingId;
		const isMatched = (item: T) => incomingIds.has(item.id) || (isSameGroup != null && isInReplacementRange(item) && incoming.some(n => isSameGroup(n, item)));
		const existing = this.items.value.filter(x => !isMatched(x));
		this.aheadQueue = this.aheadQueue.filter(x => !isMatched(x));
		this.queuedAheadItemsCount.value = this.aheadQueue.length;
		const merged = [...incoming, ...existing];
		merged.sort((a, b) => this.order.value === 'oldest' ? -compareNewestFirst(a, b) : compareNewestFirst(a, b));
		this.items.value = merged;
		if (this.useShallowRef) triggerRef(this.items);
	}

	public trim(trigger = true): void {
		if (this.items.value.length >= MAX_ITEMS) this.canFetchOlder.value = true;
		this.items.value = this.items.value.slice(0, MAX_ITEMS);
		if (this.useShallowRef && trigger) triggerRef(this.items);
	}

	public unshiftItems(newItems: T[], trim = true, fetch?: { removedIds: Set<string>; }): void {
		if (newItems.length === 0) return; // これやらないと余計なre-renderが走る
		const existingIds = new Set([...this.items.value.map(x => x.id), ...this.aheadQueue.map(x => x.id)]);
		const filtered = newItems.filter(x => {
			if (existingIds.has(x.id) || fetch?.removedIds.has(x.id) === true) return false;
			existingIds.add(x.id);
			return true;
		});
		if (filtered.length === 0) return;
		this.items.value.unshift(...filtered); // ストリーミングやポーリングのタイミングによっては重複することがあるため
		if (trim) this.trim(true);
		if (this.useShallowRef) triggerRef(this.items);
	}

	public pushItems(oldItems: T[], fetch?: { removedIds: Set<string>; }): void {
		if (oldItems.length === 0) return; // これやらないと余計なre-renderが走る
		const existingIds = new Set([...this.items.value.map(x => x.id), ...this.aheadQueue.map(x => x.id)]);
		const filtered = oldItems.filter(x => {
			if (existingIds.has(x.id) || fetch?.removedIds.has(x.id) === true) return false;
			existingIds.add(x.id);
			return true;
		});
		if (filtered.length === 0) return;
		this.items.value.push(...filtered);
		if (this.useShallowRef) triggerRef(this.items);
	}

	public prepend(item: T): void {
		if (this.items.value.some(x => x.id === item.id) || this.aheadQueue.some(x => x.id === item.id)) return;
		this.items.value.unshift(item);
		this.trim(false);
		if (this.useShallowRef) triggerRef(this.items);
	}

	public enqueue(item: T): void {
		if (this.items.value.some(x => x.id === item.id) || this.aheadQueue.some(x => x.id === item.id)) return;
		this.aheadQueue.unshift(item);
		if (this.aheadQueue.length > MAX_QUEUE_ITEMS) {
			this.aheadQueue.pop();
			this.hasNewerOverflow.value = true;
		}
		this.queuedAheadItemsCount.value = this.aheadQueue.length;
	}

	public releaseQueue(): void {
		if (this.hasNewerOverflow.value) {
			// 上限を超えた場合は新しい要素を部分的に反映せず、最新の一覧を取得し直す
			const requestParams = this.lastNewerRequestParams;
			this.hasNewerOverflow.value = false;
			this.aheadQueue = [];
			this.queuedAheadItemsCount.value = 0;
			void this.reload(requestParams == null ? undefined : { requestParams });
			return;
		}
		if (this.aheadQueue.length === 0) return; // これやらないと余計なre-renderが走る
		const queue = this.aheadQueue;
		this.aheadQueue = [];
		this.queuedAheadItemsCount.value = 0;
		this.mergeNewerItems(queue, false);
		this.trim(true);
	}

	public removeItem(id: string): void {
		for (const fetch of this.activeFetches) fetch.removedIds.add(id);
		this.aheadQueue = this.aheadQueue.filter(x => x.id !== id);
		this.queuedAheadItemsCount.value = this.aheadQueue.length;

		const index = this.items.value.findIndex(x => x.id === id);
		if (index !== -1) {
			this.items.value.splice(index, 1);
			if (this.useShallowRef) triggerRef(this.items);
		}
	}

	public updateItem(id: string, updater: (item: T) => T): void {
		// queue内の項目も更新する
		const queueIndex = this.aheadQueue.findIndex(x => x.id === id);
		if (queueIndex !== -1) {
			this.aheadQueue[queueIndex] = updater(this.aheadQueue[queueIndex]!);
		}

		const index = this.items.value.findIndex(x => x.id === id);
		if (index !== -1) {
			const item = this.items.value[index]!;
			this.items.value[index] = updater(item);
			if (this.useShallowRef) triggerRef(this.items);
		}
	}
}
