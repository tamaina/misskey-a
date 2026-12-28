/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import { Inject, Injectable } from '@nestjs/common';
import type { OnApplicationShutdown } from '@nestjs/common';
import { DataSource } from 'typeorm';
import { DI } from '@/di-symbols.js';
import { MiMeta } from '../models/Meta.js';
import { updateInstanceMeta } from '../models/update-instance-meta.js';
import { GlobalEventService } from '@features/runtime/backend/services/GlobalEventService.js';
import type { GlobalEvents } from '@features/runtime/backend/services/GlobalEventService.js';
import { bindThis } from '@features/runtime/backend/decorators.js';
import { FeaturedService } from '@features/discovery/backend/services/FeaturedService.js';
import { MiMeta } from '@features/instance/backend/models/Meta.js';
import { GlobalEventSubscriber, type InternalEvent } from '@features/runtime/backend/services/GlobalEventSubscriber.js';
import type { DeepReadonly } from '@features/runtime/backend/types.js';

@Injectable()
export class MetaService implements OnApplicationShutdown {
	private readonly unsubscribe: () => void;
	private cache: DeepReadonly<MiMeta> | undefined;
	private intervalId: NodeJS.Timeout;

	constructor(
		@Inject(DI.db)
		private db: DataSource,

		private featuredService: FeaturedService,
		private globalEventService: GlobalEventService,
		globalEventSubscriber: GlobalEventSubscriber,
	) {
		if (process.env.NODE_ENV !== 'test') {
			this.intervalId = setInterval(() => {
				this.fetch(true).then(meta => {
					// fetch内でもセットしてるけど仕様変更の可能性もあるため一応
					this.cache = meta;
				});
			}, 1000 * 60 * 5);
		}

		this.unsubscribe = globalEventSubscriber.subscribeInternal(this.onInternalEvent);
	}

	@bindThis
	private onInternalEvent({ type, body }: InternalEvent): void {
		switch (type) {
			case 'metaUpdated': {
				this.cache = { // TODO: このあたりのデシリアライズ処理は各modelファイル内に関数としてexportしたい
					...(body.after),
					rootUser: null, // joinなカラムは通常取ってこないので
				};
				break;
			}
			default:
				break;
		}
	}

	// fetch(true) は必ずDBから取得するため、Redis由来の共有データを返さない
	public async fetch(noCache: true): Promise<MiMeta>;
	public async fetch(noCache?: boolean): Promise<DeepReadonly<MiMeta>>;
	@bindThis
	public async fetch(noCache = false): Promise<DeepReadonly<MiMeta>> {
		if (!noCache && this.cache) return this.cache;

		return await this.db.transaction(async transactionalEntityManager => {
			// 過去のバグでレコードが複数出来てしまっている可能性があるので新しいIDを優先する
			const metas = await transactionalEntityManager.find(MiMeta, {
				order: {
					id: 'DESC',
				},
			});

			const meta = metas[0];

			if (meta) {
				this.cache = meta;
				return meta;
			} else {
				// metaが空のときfetchMetaが同時に呼ばれるとここが同時に呼ばれてしまうことがあるのでフェイルセーフなupsertを使う
				const saved = await transactionalEntityManager
					.upsert(
						MiMeta,
						{
							id: 'x',
						},
						['id'],
					)
					.then((x) => transactionalEntityManager.findOneByOrFail(MiMeta, x.identifiers[0]));

				this.cache = saved;
				return saved;
			}
		});
	}

	@bindThis
	public async update(data: Partial<MiMeta>): Promise<MiMeta> {
		const { before, after: updated } = await updateInstanceMeta(this.db, data);

		if (data.hiddenTags) {
			process.nextTick(() => {
				const hiddenTags = new Set<string>(data.hiddenTags);
				if (before) {
					for (const previousHiddenTag of before.hiddenTags) {
						hiddenTags.delete(previousHiddenTag);
					}
				}

				for (const hiddenTag of hiddenTags) {
					this.featuredService.removeHashtagsFromRanking(hiddenTag);
				}
			});
		}

		this.globalEventService.publishInternalEvent('metaUpdated', { before, after: updated });

		return updated;
	}

	@bindThis
	public dispose(): void {
		clearInterval(this.intervalId);
		this.unsubscribe();
	}

	@bindThis
	public onApplicationShutdown(signal?: string | undefined): void {
		this.dispose();
	}
}
