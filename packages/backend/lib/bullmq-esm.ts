/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import { fileURLToPath } from 'node:url';
import type { Plugin } from 'rolldown';

/**
 * bullmqをESMビルドからバンドルし、未使用のPostgreSQLバックエンドを取り除くプラグイン
 *
 * bullmqのpackage.jsonにはexportsが無いため、通常はmain（CJSビルド）が選ばれてtree-shakingが効かない。
 * また、ルートのindexが`export * from './postgres'`しているため、Redisしか使わない場合でも
 * PostgreSQLバックエンド（インライン化されたSQLを含む）がすべてバンドルされてしまう。
 */
export function bullmqEsmPlugin(): Plugin {
	const postgresEntryRegex = /[\\/]node_modules[\\/]bullmq[\\/]dist[\\/]esm[\\/]postgres[\\/]index\.js$/;
	let postgresStubbed = false;

	return {
		name: 'bullmq-esm',
		buildStart() {
			postgresStubbed = false;
		},
		resolveId(source) {
			if (source !== 'bullmq') return null;
			// Feature files live outside backend/node_modules; resolve from this plugin instead.
			return fileURLToPath(import.meta.resolve('bullmq/dist/esm/index.js'));
		},
		load(id) {
			if (!postgresEntryRegex.test(id)) return null;
			postgresStubbed = true;
			return 'export {};';
		},
		buildEnd(error) {
			if (error == null && !postgresStubbed) {
				this.warn('bullmq PostgreSQL backend entry was not found; the stub is no longer applied. Check the bullmq dist layout.');
			}
		},
	};
}
