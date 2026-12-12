/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import { Inject, Injectable, type OnApplicationShutdown } from '@nestjs/common';
import { DI } from '@/di-symbols.js';
import type { MiMeta, UserIpsRepository } from '@features/persistence/backend/repositories/models.js';

/** IPの記録済みかどうかを覚えておくユーザー・セッション組の上限 */
const MAX_USER_IP_HISTORIES = 20_000;
/** 1キーあたりに覚えておくIP数の上限 */
const MAX_IPS_PER_USER = 32;

/** Authentication-side IP history, independent of endpoint execution. */
@Injectable()
export class ApiIpLoggingService implements OnApplicationShutdown {
 private readonly histories = new Map<string, Set<string>>();
 private readonly clearIntervalId = setInterval(() => this.histories.clear(), 1000 * 60 * 60).unref();
 constructor(@Inject(DI.meta) private readonly meta: MiMeta,
  @Inject(DI.userIpsRepository) private readonly userIps: Pick<UserIpsRepository, 'query'>) {}
 async log(ip: string, userId: string, browserSessionId: string | null = null) {
  if (!this.meta.enableIpLogging) return;
  const key = JSON.stringify([userId, browserSessionId]);
  let history = this.histories.get(key);
  if (history?.has(ip)) return;
  // 1時間ごとに全てクリアするが、その間もアクティブなユーザー数やIP数に比例して増え続けないよう上限を設ける。
  if (history == null) {
   if (this.histories.size >= MAX_USER_IP_HISTORIES) {
    const oldest = this.histories.keys().next();
    if (!oldest.done) this.histories.delete(oldest.value);
   }
   history = new Set();
   this.histories.set(key, history);
  } else if (history.size >= MAX_IPS_PER_USER) {
   const oldest = history.values().next();
   if (!oldest.done) history.delete(oldest.value);
  }
  history.add(ip);
  try {
   const now = new Date();
   // The unique index contains an expression; TypeORM's orUpdate accepts only
   // column/constraint names. Keep its NULL-session bucket in parameterized SQL.
   await this.userIps.query(`INSERT INTO "user_ip" ("createdAt", "lastSeenAt", "userId", "ip", "browserSessionId")
    VALUES ($1, $1, $2, $3, $4)
    ON CONFLICT ("userId", "ip", (COALESCE("browserSessionId", ''))) DO UPDATE SET "lastSeenAt" = EXCLUDED."lastSeenAt"`,
   [now, userId, ip, browserSessionId]);
  } catch {}
 }
 onApplicationShutdown() { clearInterval(this.clearIntervalId); }
}
