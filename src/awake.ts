import { type ChildProcess, spawn } from "node:child_process";
import fs from "node:fs";
import { errText, type Logger, onPath } from "./util.ts";

export interface WakeEvent {
	/** Estimated milliseconds the process was suspended/asleep. */
	sleptMs: number;
	/** Wall-clock timestamp of the last awake sample before sleep. */
	from: number;
	/** Wall-clock timestamp when wake was observed. */
	to: number;
}

export interface AwakeClockOptions {
	/** Heartbeat cadence (ms) while watched. Default 5 s. */
	tickMs?: number;
	/** Wall-clock jump (ms) treated as OS sleep/suspend. Default 20 s. */
	sleepGapMs?: number;
	/** Injectable wall clock for tests. Default Date.now. */
	wall?: () => number;
}

/**
 * Tracks monotonic awake time (excluding OS sleep/suspend gaps) and reports wakes.
 *
 * Node's `setTimeout` on macOS counts system sleep as elapsed time, so a 10-minute background
 * timeout fires immediately when a laptop wakes after a 15-minute sleep even though the task only
 * ran for a few seconds. Sampling wall time on a short heartbeat lets timers pause across sleep
 * and notifies the scheduler to re-arm / catch up immediately on wake (including on Linux where
 * `CLOCK_MONOTONIC` pauses during suspend and otherwise leaves `runAt` timers stalled).
 */
export class AwakeClock {
	private tickMs: number;
	private sleepGapMs: number;
	private wall: () => number;
	private lastWall: number;
	private awakeMs = 0;
	private listeners = new Set<(e: WakeEvent) => void>();
	private activeTimers = 0;
	private heart?: NodeJS.Timeout;
	private stopped = false;

	constructor(opts: AwakeClockOptions = {}) {
		this.tickMs = opts.tickMs ?? 5_000;
		this.sleepGapMs = opts.sleepGapMs ?? Math.max(20_000, this.tickMs * 4);
		this.wall = opts.wall ?? Date.now;
		this.lastWall = this.wall();
	}

	private watching(): boolean {
		return this.listeners.size > 0 || this.activeTimers > 0;
	}

	private syncHeart(): void {
		if (this.stopped) return;
		if (this.watching()) {
			if (!this.heart) {
				// Anchor wall time when transitioning from idle so an unwatched gap never looks like sleep.
				this.lastWall = this.wall();
				if (this.tickMs > 0) {
					this.heart = setInterval(() => this.now(), this.tickMs);
					this.heart.unref();
				}
			}
		} else if (this.heart) {
			clearInterval(this.heart);
			this.heart = undefined;
		}
	}

	/** Current awake milliseconds. Also detects sleep jumps on demand before any timer callback fires. */
	now(): number {
		const raw = this.wall();
		const delta = raw - this.lastWall;
		if (delta <= 0) {
			this.lastWall = raw;
			return this.awakeMs;
		}
		if (this.watching() && delta > this.sleepGapMs) {
			const from = this.lastWall;
			this.lastWall = raw;
			const credited = Math.min(delta, this.tickMs);
			this.awakeMs += credited;
			const event: WakeEvent = { sleptMs: delta - credited, from, to: raw };
			for (const fn of [...this.listeners]) {
				try {
					fn(event);
				} catch {
					// One wake listener must never break others or stall timers.
				}
			}
			return this.awakeMs;
		}
		this.lastWall = raw;
		this.awakeMs += delta;
		return this.awakeMs;
	}

	/** Subscribe to OS sleep/wake transitions. Returns an unsubscribe callback. */
	onWake(fn: (e: WakeEvent) => void): () => void {
		if (this.stopped) return () => {};
		this.listeners.add(fn);
		this.syncHeart();
		return () => {
			this.listeners.delete(fn);
			this.syncHeart();
		};
	}

	/**
	 * Run `fn` after `ms` of awake time (excluding OS sleep gaps). Returns a cancel function.
	 * If the underlying `setTimeout` wakes up after system sleep, `now()` excludes the sleep gap
	 * and re-arms for the remaining awake budget.
	 */
	setTimeout(fn: () => void, ms: number, unref = false): () => void {
		if (this.stopped) return () => {};
		this.activeTimers++;
		this.syncHeart();
		const deadline = this.now() + Math.max(0, ms);
		let timer: NodeJS.Timeout | undefined;
		let done = false;
		const finish = () => {
			if (done) return;
			done = true;
			clearTimeout(timer);
			timer = undefined;
			this.activeTimers = Math.max(0, this.activeTimers - 1);
			this.syncHeart();
		};
		const arm = () => {
			if (done || this.stopped) return finish();
			const remaining = deadline - this.now();
			if (remaining <= 0) {
				finish();
				fn();
				return;
			}
			timer = setTimeout(arm, Math.min(2 ** 31 - 1, remaining));
			if (unref) timer.unref();
		};
		arm();
		return finish;
	}

	stop(): void {
		this.stopped = true;
		if (this.heart) {
			clearInterval(this.heart);
			this.heart = undefined;
		}
		this.listeners.clear();
		this.activeTimers = 0;
	}
}

/**
 * Prevents the OS from putting the machine to sleep while agent tasks are actively running.
 *
 * - macOS: `/usr/bin/caffeinate -i -s -w <pid>`. `-i` prevents idle sleep (display may still sleep);
 *   `-s` prevents system / DarkWake Maintenance Sleep on AC power only (macOS automatically ignores
 *   `-s` on battery and obeys thermal/low-power sleep); `-w` auto-releases if pine crashes.
 * - Linux: `systemd-inhibit --what=idle --mode=block cat` with an open stdin pipe so closing stdin
 *   or a daemon crash releases the lock cleanly. Silently disabled if unavailable (containers/WSL).
 */
export class SleepLock {
	private log: Logger;
	private child?: ChildProcess;
	private releaseTimer?: NodeJS.Timeout;
	private active = false;
	private broken = false;
	private stopped = false;
	private command?: [string, string[], "pipe" | "ignore"] | null;

	constructor(log: Logger) {
		this.log = log;
	}

	private disabled(): boolean {
		return this.stopped || this.broken || process.env.PINE_NO_KEEP_AWAKE === "1";
	}

	private resolve(): [string, string[], "pipe" | "ignore"] | null {
		if (this.command !== undefined) return this.command;
		if (process.platform === "darwin") {
			this.command = fs.existsSync("/usr/bin/caffeinate") ? ["/usr/bin/caffeinate", ["-i", "-s", "-w", String(process.pid)], "ignore"] : null;
		} else if (process.platform === "linux") {
			const inhibit = onPath("systemd-inhibit");
			const cat = onPath("cat");
			this.command = inhibit && cat ? [inhibit, ["--what=idle", "--who=pine", "--why=Running agent tasks", "--mode=block", cat], "pipe"] : null;
		} else {
			this.command = null;
		}
		return this.command;
	}

	/** Keep the system awake while `active` is true, releasing after a brief idle grace period. */
	sync(active: boolean): void {
		if (this.stopped) return;
		this.active = active;
		if (active) {
			clearTimeout(this.releaseTimer);
			this.releaseTimer = undefined;
			this.acquire();
			return;
		}
		if (!this.child || this.releaseTimer) return;
		this.releaseTimer = setTimeout(() => {
			this.releaseTimer = undefined;
			if (!this.active) this.release();
		}, 1_000);
		this.releaseTimer.unref();
	}

	private acquire(): void {
		if (this.child || this.disabled()) return;
		const cmd = this.resolve();
		if (!cmd) return;
		const [bin, args, stdinMode] = cmd;
		const startedAt = Date.now();
		try {
			const child = spawn(bin, args, { stdio: [stdinMode, "ignore", "ignore"] });
			this.child = child;
			child.unref();
			child.once("error", (e) => {
				if (this.child === child) this.child = undefined;
				this.broken = true;
				this.log.debug(`sleep lock disabled (${bin}): ${errText(e)}`);
			});
			child.once("exit", (code) => {
				if (this.child === child) this.child = undefined;
				// If the inhibitor exited immediately with an error (e.g. no logind in a container), stop trying.
				if (this.active && code && Date.now() - startedAt < 2_000) {
					this.broken = true;
					this.log.debug(`sleep lock unavailable (${bin} exited ${code})`);
				}
			});
		} catch (e) {
			this.broken = true;
			this.log.debug(`sleep lock disabled (${bin}): ${errText(e)}`);
		}
	}

	private release(): void {
		const child = this.child;
		this.child = undefined;
		if (!child) return;
		try {
			child.stdin?.end();
		} catch {}
		try {
			child.kill("SIGTERM");
		} catch {}
	}

	stop(): void {
		this.stopped = true;
		this.active = false;
		clearTimeout(this.releaseTimer);
		this.releaseTimer = undefined;
		this.release();
	}
}
