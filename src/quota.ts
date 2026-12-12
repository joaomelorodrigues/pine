// How much of a subscription's usage windows is used: Claude Pro/Max and ChatGPT (Codex) sign-ins.
//
// Two sources, both the provider's own numbers, never an estimate:
//  - the headers of the model's answers, which pi hands to an extension (`after_provider_response`):
//    nothing is asked for that, and it is as fresh as the last answer;
//  - the provider's usage address, asked only when a UI asks (the owner looks), at most once a minute,
//    with the sign-in's token, on the host the token is for and nowhere else.
// Every other provider (an API key, a local model server, anything else) has no quota here: nothing is
// read, nothing is asked, and a UI shows nothing.

/** One usage window: what share of it is used, and when it starts again. */
export interface QuotaWindow {
	/** The window's usual name: "5h", "Weekly", "Daily", "Monthly", or its length ("8h", "3d"). */
	label: string;
	/** Percent used, 0 to 100. */
	used: number;
	/** When the window resets, in ms since the epoch, where the provider says. */
	resetsAt?: number;
}

export interface Quota {
	provider: string;
	/** The plan, where the provider says it in plain words ("plus", "pro"). */
	plan?: string;
	windows: QuotaWindow[];
	/** Which window binds: the one the provider names, else the fullest. */
	binding: number;
	/** When these numbers were read, in ms since the epoch. */
	at: number;
}

/** The providers that have usage windows, where their model calls go, and where their usage is asked. */
const KNOWN: Record<string, { origin: string; usage: string }> = {
	anthropic: { origin: "https://api.anthropic.com", usage: "https://api.anthropic.com/api/oauth/usage" },
	"openai-codex": { origin: "https://chatgpt.com", usage: "https://chatgpt.com/backend-api/wham/usage" },
};

/** Whether pine can know the windows of this provider at all. */
export const hasQuota = (provider: string | undefined): boolean => provider !== undefined && Object.hasOwn(KNOWN, provider);

const num = (v: unknown): number | undefined => {
	const n = typeof v === "number" ? v : typeof v === "string" && v.trim() !== "" ? Number(v) : NaN;
	return Number.isFinite(n) ? n : undefined;
};
const percent = (v: number | undefined) => (v === undefined ? undefined : Math.max(0, Math.min(100, v)));

/** A time the provider gave: epoch seconds, epoch ms or an ISO date. */
function when(v: unknown): number | undefined {
	const n = num(v);
	if (n !== undefined) return n > 1e12 ? n : n * 1000;
	if (typeof v !== "string") return undefined;
	const t = Date.parse(v);
	return Number.isFinite(t) ? t : undefined;
}

/** A window's usual name from its length. */
export function windowLabel(minutes: number | undefined): string | undefined {
	if (!minutes || minutes <= 0) return undefined;
	if (minutes === 300) return "5h";
	if (minutes === 1440) return "Daily";
	if (minutes === 10080) return "Weekly";
	if (minutes >= 40320 && minutes <= 44640) return "Monthly";
	return minutes < 2880 ? `${Math.round(minutes / 60)}h` : `${Math.round(minutes / 1440)}d`;
}

const plainPlan = (v: unknown) => (typeof v === "string" && /^[A-Za-z][A-Za-z0-9 _-]{0,23}$/.test(v) ? v.toLowerCase().replace(/_/g, " ") : undefined);

function make(provider: string, windows: QuotaWindow[], named: number, plan: string | undefined, at: number): Quota | undefined {
	if (!windows.length) return undefined;
	let binding = named >= 0 ? named : 0;
	if (named < 0) for (let i = 1; i < windows.length; i++) if (windows[i].used > windows[binding].used) binding = i;
	return { provider, ...(plan ? { plan } : {}), windows, binding, at };
}

/**
 * The windows in the headers of one answer, for a model of a provider that has them and that answered
 * from its own host. Anything else (a local server, a proxy, another provider) gives nothing, whatever
 * headers it sent.
 */
export function fromHeaders(model: { provider?: string; baseUrl?: string } | undefined, headers: Record<string, string> | undefined, at = Date.now()): Quota | undefined {
	const provider = model?.provider;
	if (!provider || !hasQuota(provider) || !headers) return undefined;
	let origin: string | undefined;
	try {
		origin = new URL(String(model?.baseUrl)).origin;
	} catch {}
	if (origin !== KNOWN[provider].origin) return undefined;
	const h = (name: string) => headers[name] ?? headers[name.toLowerCase()];
	if (provider === "anthropic") {
		const windows: QuotaWindow[] = [];
		const claims: string[] = [];
		for (const [key, label, claim] of [["5h", "5h", "five_hour"], ["7d", "Weekly", "seven_day"]] as const) {
			const u = num(h(`anthropic-ratelimit-unified-${key}-utilization`));
			if (u === undefined) continue;
			// A share between 0 and 1 (0.0184 is 1.84 %); the usage address says it in percent.
			windows.push({ label, used: percent(u <= 1 ? u * 100 : u)!, resetsAt: when(h(`anthropic-ratelimit-unified-${key}-reset`)) });
			claims.push(claim);
		}
		return make(provider, windows, claims.indexOf(String(h("anthropic-ratelimit-unified-representative-claim") ?? "")), undefined, at);
	}
	const windows: QuotaWindow[] = [];
	for (const which of ["primary", "secondary"]) {
		const used = percent(num(h(`x-codex-${which}-used-percent`)));
		if (used === undefined) continue;
		const minutes = num(h(`x-codex-${which}-window-minutes`));
		const after = num(h(`x-codex-${which}-reset-after-seconds`));
		const resetsAt = when(h(`x-codex-${which}-reset-at`)) ?? (after !== undefined ? at + after * 1000 : undefined);
		windows.push({ label: windowLabel(minutes) ?? (which === "primary" ? "Short" : "Long"), used, resetsAt });
	}
	return make(provider, windows, -1, plainPlan(h("x-codex-plan-type")), at);
}

/** The windows in what a provider's usage address answered. */
export function fromUsage(provider: string, body: any, at = Date.now()): Quota | undefined {
	if (!body || typeof body !== "object") return undefined;
	if (provider === "anthropic") {
		const windows: QuotaWindow[] = [];
		for (const [key, label] of [["five_hour", "5h"], ["seven_day", "Weekly"]] as const) {
			const w = body[key];
			const used = percent(num(w?.utilization));
			if (used !== undefined) windows.push({ label, used, resetsAt: when(w?.resets_at) });
		}
		return make(provider, windows, -1, undefined, at);
	}
	if (provider === "openai-codex") {
		const limits = body.rate_limit ?? body.rate_limits;
		const windows: QuotaWindow[] = [];
		for (const [key, fallback] of [["primary_window", "Short"], ["secondary_window", "Long"]] as const) {
			const w = limits?.[key];
			const used = percent(num(w?.used_percent));
			if (used === undefined) continue;
			const seconds = num(w?.limit_window_seconds);
			const after = num(w?.reset_after_seconds);
			windows.push({ label: windowLabel(seconds !== undefined ? seconds / 60 : undefined) ?? fallback, used, resetsAt: when(w?.reset_at) ?? (after !== undefined ? at + after * 1000 : undefined) });
		}
		return make(provider, windows, -1, plainPlan(body.plan_type), at);
	}
	return undefined;
}

/** The ChatGPT account a Codex token is for (a claim in the token), which the usage address wants as a header. */
function codexAccount(token: string): string | undefined {
	try {
		const claims = JSON.parse(Buffer.from(token.split(".")[1] ?? "", "base64url").toString("utf8"));
		const id = claims?.["https://api.openai.com/auth"]?.chatgpt_account_id;
		return typeof id === "string" && /^[A-Za-z0-9-]{1,80}$/.test(id) ? id : undefined;
	} catch {
		return undefined;
	}
}

/** What asking needs of pi's model runtime: whether the provider is signed in with a subscription, and its token. */
export interface QuotaAuth {
	isUsingOAuth(provider: string): boolean;
	getAuth(provider: string): Promise<{ auth?: { apiKey?: string } } | undefined>;
}

/** How long an answer of the usage address is good for: a UI that asks again sooner gets the same. */
const ASK_EVERY_MS = 60_000;

/** The latest windows of each provider, from answers and from asking. */
export class Quotas {
	private known = new Map<string, Quota>();
	private asked = new Map<string, number>();
	private asking = new Map<string, Promise<Quota | undefined>>();

	private fetcher: typeof fetch;

	constructor(fetcher: typeof fetch = fetch) {
		this.fetcher = fetcher;
	}

	/** An answer's headers: kept when they say something. Whether they did. */
	note(model: { provider?: string; baseUrl?: string } | undefined, headers: Record<string, string> | undefined): boolean {
		const q = fromHeaders(model, headers);
		if (q) this.known.set(q.provider, q);
		return q !== undefined;
	}

	get(provider: string | undefined): Quota | undefined {
		return provider ? this.known.get(provider) : undefined;
	}

	/**
	 * The windows of a provider, asked of its usage address when what is known is older than a minute.
	 * Only for a subscription sign-in of a provider that has windows; a failed ask keeps what was known.
	 */
	async ask(provider: string | undefined, auth: QuotaAuth | undefined): Promise<Quota | undefined> {
		if (!provider || !hasQuota(provider) || !auth?.isUsingOAuth(provider)) return this.get(provider);
		const running = this.asking.get(provider);
		if (running) return running;
		const now = Date.now();
		const known = this.get(provider);
		if (now - Math.max(this.asked.get(provider) ?? 0, known?.at ?? 0) < ASK_EVERY_MS) return known;
		this.asked.set(provider, now);
		const going = this.fetchUsage(provider, auth)
			.then((q) => {
				// A newer model response may have arrived while the usage request was in flight.
				if (q && this.get(provider) === known) this.known.set(provider, q);
				return this.get(provider);
			})
			.catch(() => this.get(provider))
			.finally(() => this.asking.delete(provider));
		this.asking.set(provider, going);
		return going;
	}

	private async fetchUsage(provider: string, auth: QuotaAuth): Promise<Quota | undefined> {
		const token = (await auth.getAuth(provider))?.auth?.apiKey;
		if (!token) return undefined;
		const headers: Record<string, string> = { authorization: `Bearer ${token}`, accept: "application/json" };
		if (provider === "anthropic") headers["anthropic-beta"] = "oauth-2025-04-20";
		else {
			const account = codexAccount(token);
			if (account) headers["chatgpt-account-id"] = account;
		}
		// The token goes to the host it is for and nowhere else: no redirect is followed.
		const res = await this.fetcher(KNOWN[provider].usage, { headers, redirect: "error", signal: AbortSignal.timeout(10_000) });
		if (!res.ok) {
			await res.body?.cancel().catch(() => {});
			return undefined;
		}
		return fromUsage(provider, await res.json().catch(() => undefined));
	}
}
