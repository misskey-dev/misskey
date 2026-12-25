/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import { cpus } from 'node:os';
import { Inject, Injectable } from '@nestjs/common';
import Xev from 'xev';
import { bindThis } from '@/decorators.js';
import { MiMeta } from '@/models/_.js';
import { DI } from '@/di-symbols.js';
import type { OnApplicationShutdown } from '@nestjs/common';

const ev = new Xev();

const interval = 2000;

const roundCpu = (num: number) => Math.round(num * 1000) / 1000;
const round = (num: number) => Math.round(num * 10) / 10;

@Injectable()
export class ServerStatsService implements OnApplicationShutdown {
	private intervalId: NodeJS.Timeout | null = null;

	constructor(
		@Inject(DI.meta)
		private meta: MiMeta,
	) {
	}

	/**
	 * Report server stats regularly
	 */
	@bindThis
	public async start(): Promise<void> {
		if (!this.meta.enableServerMachineStats) return;

		const log = [] as any[];

		ev.on('requestServerStatsLog', x => {
			ev.emit(`serverStatsLog:${x.id}`, log.slice(0, x.length));
		});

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
					rx: round(Math.max(0, netStats.rx_sec ?? 0)),
					tx: round(Math.max(0, netStats.tx_sec ?? 0)),
				},
				fs: {
					r: round(Math.max(0, fsStats.rIO_sec ?? 0)),
					w: round(Math.max(0, fsStats.wIO_sec ?? 0)),
				},
			};
			ev.emit('serverStats', stats);
			log.unshift(stats);
			if (log.length > 200) log.pop();
		};

		tick();

		this.intervalId = setInterval(tick, interval);
	}

	@bindThis
	public dispose(): void {
		if (this.intervalId) {
			clearInterval(this.intervalId);
		}
	}

	@bindThis
	public onApplicationShutdown(signal?: string | undefined): void {
		this.dispose();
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
	const si = await import('systeminformation/mem');
	const data = await si.mem();
	return data;
}

// NETWORK STAT
async function net() {
	const { networkInterfaceDefault } = await import('systeminformation/network-interface-default');
	const { networkStats } = await import('systeminformation/network-stats');
	const iface = await networkInterfaceDefault();
	const data = await networkStats(iface);
	return data[0];
}

// FS STAT
async function fs() {
	const { disksIO } = await import('systeminformation/disks-io');
	return await disksIO().catch(() => ({ rIO_sec: 0, wIO_sec: 0 }));
}
