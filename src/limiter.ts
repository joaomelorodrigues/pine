/**
 * Bounds how many agent runs talk to the model server at once. Higher priority waits less;
 * equal priorities are first come, first served.
 */
export class Limiter {
	max: number;
	private active = 0;
	private queue: Array<{ priority: number; key?: number; resolve: (acquired: boolean) => void }> = [];
	private onChange?: () => void;

	constructor(max: number, onChange?: () => void) {
		this.max = Math.max(1, max);
		this.onChange = onChange;
	}

	get stats() {
		return { active: this.active, waiting: this.queue.length, max: this.max };
	}

	/** Current waiting line, in the order slots will be handed out (1-based position). */
	waitingList(): Array<{ key?: number; priority: number; position: number }> {
		return this.queue.map((e, i) => ({ key: e.key, priority: e.priority, position: i + 1 }));
	}

	async acquire(priority = 0, signal?: AbortSignal): Promise<Slot> {
		await this.take(priority, signal);
		return new Slot(this, priority);
	}

	/** Wait for a slot with a removable key (e.g. a task id). Returns undefined if dropped before acquiring. */
	async tryAcquire(priority = 0, key?: number): Promise<Slot | undefined> {
		const ok = await this.takeKeyed(priority, key);
		return ok ? new Slot(this, priority) : undefined;
	}

	async take(priority: number, signal?: AbortSignal): Promise<void> {
		if (!(await this.takeKeyed(priority, undefined, signal))) signal?.throwIfAborted();
	}

	private takeKeyed(priority: number, key?: number, signal?: AbortSignal): Promise<boolean> {
		if (signal?.aborted) return Promise.resolve(false);
		if (this.active < this.max) {
			this.active++;
			return Promise.resolve(true);
		}
		return new Promise((resolve) => {
			const abort = () => this.remove(this.queue.indexOf(entry));
			const entry = {
				priority, key,
				resolve(ok: boolean) {
					signal?.removeEventListener("abort", abort);
					resolve(ok);
				},
			};
			signal?.addEventListener("abort", abort, { once: true });
			// Most runs join at the back, after all others of the same priority.
			this.queue.splice(this.queue.findLastIndex((e) => e.priority >= priority) + 1, 0, entry);
			this.onChange?.();
		});
	}

	/** Remove a queued waiter before it acquires a slot, shifting everyone behind it forward. */
	drop(key: number): boolean {
		return this.remove(this.queue.findIndex((e) => e.key === key));
	}

	private remove(i: number): boolean {
		if (i < 0) return false;
		const [removed] = this.queue.splice(i, 1);
		removed.resolve(false);
		this.onChange?.();
		return true;
	}

	setMax(n: number): void {
		if (!Number.isFinite(n)) return;
		const next = Math.max(1, Math.floor(n));
		if (next === this.max) return;
		this.max = next;
		const drained = this.drain();
		if (!drained && this.queue.length > 0) this.onChange?.();
	}

	free(): void {
		this.active--;
		const had = this.queue.length > 0;
		const drained = this.drain();
		if (!drained && had) this.onChange?.();
	}

	private drain(): boolean {
		let changed = false;
		while (this.active < this.max && this.queue.length > 0) {
			const next = this.queue.shift()!;
			this.active++;
			changed = true;
			next.resolve(true);
		}
		if (changed) this.onChange?.();
		return changed;
	}
}

/** One run's place at the model server. A run that only waits for other runs lends its place out with suspend(). */
export class Slot {
	private limiter: Limiter;
	private priority: number;
	private held = true;
	private done = false;
	private waiters = 0;
	private reacquiring?: Promise<void>;
	private resume?: AbortController;
	/** Called when this slot enters or leaves a suspended wait (sub-agents, delegates, approvals). */
	onSuspend?: (suspended: boolean) => void;

	constructor(limiter: Limiter, priority: number) {
		this.limiter = limiter;
		this.priority = priority;
	}

	/** Give the place up while `fn` runs (a delegated task, sub-agents), then take one again before returning. */
	async suspend<T>(fn: () => Promise<T>): Promise<T> {
		while (this.reacquiring) await this.reacquiring;
		const was = this.waiters++;
		if (was === 0) this.onSuspend?.(true);
		if (this.held && !this.done) {
			this.held = false;
			this.limiter.free();
		}
		try {
			return await fn();
		} finally {
			this.waiters--;
			if (this.waiters === 0 && !this.held && !this.done && !this.reacquiring) {
				// A run that already started goes ahead of runs that have not.
				this.reacquiring = this.reacquire();
			}
			while (this.reacquiring) await this.reacquiring;
			if (this.waiters === 0) this.onSuspend?.(false);
		}
	}

	private async reacquire(): Promise<void> {
		this.resume = new AbortController();
		try {
			await this.limiter.take(this.priority + 1000, this.resume.signal);
			this.held = true;
			if (this.done) this.release();
		} catch (e) {
			if (!this.resume.signal.aborted) throw e;
		} finally {
			this.resume = undefined;
			this.reacquiring = undefined;
		}
	}

	/** An aborted run need not queue again, but keeps any active slot until it actually ends. */
	cancel(): void {
		this.done = true;
		this.resume?.abort();
	}

	release(): void {
		this.cancel();
		if (!this.held) return;
		this.held = false;
		this.limiter.free();
	}
}
