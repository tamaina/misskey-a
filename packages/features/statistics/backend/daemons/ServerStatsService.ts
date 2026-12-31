/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import { cpus } from 'node:os';
import { Inject, Injectable } from '@nestjs/common';
import Xev from 'xev';
import { GlobalEventService } from '@features/runtime/backend/services/GlobalEventService.js';
import { bindThis } from '@features/runtime/backend/decorators.js';
import { MiMeta } from '@features/persistence/backend/repositories/models.js';
import { DI } from '@/di-symbols.js';
import type { OnApplicationShutdown } from '@nestjs/common';

const ev = new Xev();

const interval = 2000;

const roundCpu = (num: number) => Math.round(num * 1000) / 1000;
const round = (num: number) => Math.round(num * 10) / 10;

@Injectable()
export class ServerStatsService implements OnApplicationShutdown {
	private disposing: Promise<void> | undefined;
	private pending = new Set<Promise<void>>();
	private logListener: ((request: { id: string; length?: number }) => void) | undefined;
	private intervalId: NodeJS.Timeout | null = null;

	constructor(
		@Inject(DI.meta)
		private meta: MiMeta,

		private globalEventService: GlobalEventPublishService,
	) {
	}

	/**
	 * Report server stats regularly
	 */
	@bindThis
	public async start(): Promise<void> {
		if (this.intervalId || this.disposing) return;
		if (!this.meta.enableServerMachineStats) return;

		const log = [] as any[];

		this.logListener = x => {
			ev.emit(`serverStatsLog:${x.id}`, log.slice(0, x.length));
		};
		ev.on('requestServerStatsLog', this.logListener);

		const tick = async () => {
			const cpu = await cpuUsage();
			const memStats = await mem();
			const netStats = await net();
			const fsStats = await fs();

			const stats = {
				cpu: roundCpu(cpu),
				mem: {
					used: round(memStats.total - memStats.available),
					active: round(memStats.active),
				},
				net: {
					rx: round(Math.max(0, netStats.rx_sec)),
					tx: round(Math.max(0, netStats.tx_sec)),
				},
				fs: {
					r: round(Math.max(0, fsStats.rIO_sec ?? 0)),
					w: round(Math.max(0, fsStats.wIO_sec ?? 0)),
				},
			};
			if (this.disposing) return;
			ev.emit('serverStats', stats);
			this.globalEventService.publishStatisticsStream('serverStats', stats);
			log.unshift(stats);
			if (log.length > 200) log.pop();
		};

		const runTick = () => {
			if (this.disposing) return;
			const task = tick();
			this.pending.add(task);
			void task.then(() => this.pending.delete(task), error => {
				this.pending.delete(task);
				console.error('Statistics collection failed:', error);
			});
		};
		runTick();
		this.intervalId = setInterval(runTick, interval);
	}

	@bindThis
	public dispose(): Promise<void> {
		return this.disposing ??= (async () => {
			clearInterval(this.intervalId ?? undefined);
			if (this.logListener) ev.off('requestServerStatsLog', this.logListener);
			const results = await Promise.allSettled([...this.pending]);
			const errors = results.filter(result => result.status === 'rejected').map(result => result.reason);
			if (errors.length) throw new AggregateError(errors, 'Statistics cleanup failed');
		})();
	}

	@bindThis
	public async onApplicationShutdown(): Promise<void> {
		await this.dispose();
	}
}

// CPU STAT
function getCpuTimes() {
	let idle = 0;
	let total = 0;
	for (const { times } of cpus()) {
		idle += times.idle;
		total += times.user + times.nice + times.sys + times.idle + times.irq;
	}
	return { idle, total };
}

async function cpuUsage(): Promise<number> {
	const start = getCpuTimes();
	await new Promise((res) => setTimeout(res, 1000));
	const end = getCpuTimes();
	const total = end.total - start.total;
	const idle = end.idle - start.idle;
	if (total <= 0 || idle < 0 || idle > total) return 0;
	return 1 - idle / total;
}

// MEMORY STAT
async function mem() {
	const si = await import('systeminformation');
	const data = await si.mem();
	return data;
}

// NETWORK STAT
async function net() {
	const si = await import('systeminformation');
	const iface = await si.networkInterfaceDefault();
	const data = await si.networkStats(iface);
	return data[0];
}

// FS STAT
async function fs() {
	const si = await import('systeminformation');
	return await si.disksIO().catch(() => ({ rIO_sec: 0, wIO_sec: 0 }));
}
