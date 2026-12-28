/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import { fileURLToPath } from 'node:url';
import type { Plugin } from 'rolldown';

/**
 * bullmqから未使用のPostgreSQLバックエンドを取り除くプラグイン
 *
 * ルートのindexが`export * from './postgres'`しているため、Redisしか使わない場合でも
 * PostgreSQLバックエンド（インライン化されたSQLを含む）がすべてバンドルされてしまう。
 * force-esmプラグインによってbullmqがESM版に解決されていることを前提とする。
 * 9k の機能ファイルは backend の node_modules の外にあるため、bullmq 本体はここでも ESM 版へ解決する。
 */
export function bullmqRedisPlugin(): Plugin {
	let postgresStubbed = false;

	return {
		name: 'bullmq-redis',
		buildStart() {
			postgresStubbed = false;
		},
		resolveId(source) {
			if (source !== 'bullmq') return null;
			// Feature files live outside backend/node_modules; resolve from this plugin instead.
			return fileURLToPath(import.meta.resolve('bullmq/dist/esm/index.js'));
		},
		load: {
			filter: { id: /[\\/]node_modules[\\/]bullmq[\\/]dist[\\/]esm[\\/]postgres[\\/]index\.js$/ },
			handler() {
				postgresStubbed = true;
				return 'export {};';
			},
		},
		buildEnd(error) {
			if (error == null && !postgresStubbed) {
				this.warn('bullmq PostgreSQL backend entry was not found; the stub is no longer applied. Check the bullmq dist layout.');
			}
		},
	};
}
