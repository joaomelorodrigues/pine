// Settings > Models > Agent Client Protocol as the page follows it: the programs installed, what the
// ACP Registry offers (read only when the owner asks: it is on the web), and what a program said when
// it was installed or asked again (its models, or that it needs a sign-in). The daemon does each step
// (src/acp-install.ts); here is what the page holds of it. No React: the section subscribes (`useModel`).
import { type AcpAnswer, type AcpAvailable, type AcpLimit, type AcpProgress, type AcpPrograms as Listed, type AcpSignIn, api } from "./api.ts";
import { Model, store } from "./model.ts";
import { errText } from "./text.ts";

export type AcpStep = "install" | "refresh" | "remove";

export const PROGRESS_EVERY_MS = 500;

/** What a step under way is doing, in words for the owner. */
const LIMIT_NAMES: Record<string, string> = { five_hour: "5-hour limit", seven_day: "Weekly limit", seven_day_opus: "Weekly Opus limit", seven_day_sonnet: "Weekly Sonnet limit", overage: "Extra usage" };

/** A program's usage limit in a line: "5-hour limit: 72% used, resets at 23:00". */
export function limitText(limit: AcpLimit, now = Date.now()): string {
	const name = limit.type ? (LIMIT_NAMES[limit.type] ?? `${limit.type.replace(/_/g, " ")} limit`) : "Usage limit";
	const state = limit.status === "rejected" ? "used up" : limit.used !== undefined ? `${limit.used}% used` : limit.status === "allowed_warning" ? "nearly used up" : "not reached";
	let resets = "";
	if (limit.resetsAt) {
		const at = new Date(limit.resetsAt);
		const time = at.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
		resets = at.toDateString() === new Date(now).toDateString() ? `, resets at ${time}` : `, resets ${at.toLocaleDateString([], { weekday: "long" })} at ${time}`;
	}
	return `${name}: ${state}${resets}`;
}

export function progressText(p: AcpProgress | undefined): string {
	if (!p) return "Getting ready";
	if (p.step === "download") return p.total ? `Downloading ${megabytes(p.done ?? 0)} of ${megabytes(p.total)}` : `Downloading${p.done ? ` ${megabytes(p.done)}` : ""}`;
	return { unpack: "Unpacking", npm: "Installing", copy: "Copying", ask: "Starting it" }[p.step];
}

/** How much of a download is done, from 0 to 100; null where nobody knows (another step, or no size). */
export function progressValue(p: AcpProgress | undefined): number | null {
	return p?.step === "download" && p.total ? Math.min(100, Math.floor(((p.done ?? 0) / p.total) * 100)) : null;
}

const megabytes = (n: number) => `${Math.round(n / 1e6)} MB`;

export class AcpPrograms extends Model {
	/** What is installed, and whether anything can run here. Not there until it loaded. */
	list?: Listed;
	/** Why the list did not load. */
	error?: string;
	/** What can be installed, once the owner asked. */
	available?: AcpAvailable[];
	/** The registry is being read. */
	looking = false;
	/** Why the registry could not be read. */
	lookError?: string;
	/** The program a step is under way for. */
	busy?: { id: string; step: AcpStep };
	/** How far the step under way is, as the daemon says while it works. */
	progress?: AcpProgress;
	/** The sign-in under way here: whose, and where it is (the page to open, a code it waits for). */
	signing?: { id: string } & AcpSignIn;
	private login?: { id: string; timer?: ReturnType<typeof setTimeout> };
	/** What a program said that the owner still has to act on (a sign-in it needs), by its id. */
	answers = new Map<string, AcpAnswer>();

	async load(): Promise<void> {
		try {
			this.list = await api.acp();
			this.error = undefined;
		} catch (e) {
			this.error = errText(e);
		}
		this.touch();
	}

	/** What can be installed: asked of the registry now, since the owner asked. */
	async look(): Promise<void> {
		this.looking = true;
		this.lookError = undefined;
		this.touch();
		try {
			this.available = await api.acpAvailable();
		} catch (e) {
			this.lookError = errText(e);
		}
		this.looking = false;
		this.touch();
	}

	/** Install a program the owner confirmed. Its answer is kept (`answers`); nothing when it failed, which is said. */
	install(id: string): Promise<AcpAnswer | undefined> {
		return this.ask(id, "install", () => api.acpInstall(id));
	}

	/** Ask a program again for its models (after a sign-in, or when it has new ones). */
	refresh(id: string): Promise<AcpAnswer | undefined> {
		return this.ask(id, "refresh", () => api.acpRefresh(id));
	}

	/** Remove a program with its sign-in. The daemon refuses while something runs on it, and that is said. */
	async remove(id: string): Promise<boolean> {
		if (this.busy) return false;
		this.busy = { id, step: "remove" };
		this.touch();
		const done = await store.attempt(() => api.acpRemove(id));
		this.busy = undefined;
		if (done) {
			const name = this.list?.installed.find((p) => p.id === id)?.name ?? id;
			this.answers.delete(id);
			if (this.available) this.available = this.available.map((a) => (a.id === id ? { ...a, installed: undefined } : a));
			store.flash(`Removed ${name}.`);
		}
		await this.after();
		return Boolean(done);
	}

	private async ask(id: string, step: AcpStep, call: () => Promise<AcpAnswer>): Promise<AcpAnswer | undefined> {
		if (this.busy) return undefined;
		this.busy = { id, step };
		this.progress = undefined;
		this.answers.delete(id);
		this.touch();
		// A program can be hundreds of megabytes: what the daemon is at is asked while it works.
		const busy = this.busy;
		const follow = async () => {
			const list = await api.acp().catch(() => undefined);
			if (this.busy !== busy) return;
			if (list?.progress?.[id]) {
				this.progress = list.progress[id];
				this.touch();
			}
			watch = setTimeout(follow, PROGRESS_EVERY_MS);
		};
		let watch = setTimeout(follow, PROGRESS_EVERY_MS);
		const answer = await store.attempt(call);
		clearTimeout(watch);
		this.busy = undefined;
		this.progress = undefined;
		if (answer) {
			if (answer.signIn) this.answers.set(id, answer);
			if (this.available) this.available = this.available.map((a) => (a.id === id ? { ...a, installed: answer.version ?? a.version } : a));
			const name = answer.name ?? this.list?.installed.find((p) => p.id === id)?.name ?? id;
			store.flash(answer.signIn ? `${name} needs a sign-in.` : step === "install" ? `Installed ${name}.` : `${name}'s models are up to date.`);
		}
		await this.after();
		return answer;
	}

	/**
	 * Sign in to a program: pine runs its own sign-in, and says the page to open and whether it waits for
	 * a code (`signing`). Ends with a notice when it worked, and with what it said when it did not.
	 */
	async signIn(id: string): Promise<void> {
		// Closing the dialog can race the start request, even before we have a state to show.
		clearTimeout(this.login?.timer);
		const run = { id };
		this.login = run;
		this.signing = { id, step: "starting" };
		this.touch();
		const state = await store.attempt(() => api.acpLogin(id));
		if (this.login !== run) return;
		if (!state) {
			this.login = undefined;
			this.signing = undefined;
			return this.touch();
		}
		this.signing = { id, ...state };
		if (state.step === "starting" || state.step === "waiting") this.watchSignIn();
		this.touch();
	}

	/** The code the sign-in page showed, handed to the program. */
	async sendCode(code: string): Promise<boolean> {
		const run = this.login;
		if (!run || !this.signing?.asks || !code.trim()) return false;
		const ok = await store.attempt(() => api.acpLoginCode(run.id, code.trim()));
		if (!ok || this.login !== run) return false;
		this.signing = { ...this.signing, asks: false };
		this.touch();
		return true;
	}

	/** Stop the sign-in under way (the owner closed it). */
	async cancelSignIn(): Promise<void> {
		const run = this.login;
		clearTimeout(run?.timer);
		this.login = undefined;
		this.signing = undefined;
		this.touch();
		if (run) await api.acpLoginCancel(run.id).catch(() => undefined);
	}

	private watchSignIn(): void {
		const run = this.login;
		if (!run) return;
		const { id } = run;
		run.timer = setTimeout(async () => {
			const list = await api.acp().catch(() => undefined);
			if (this.login !== run) return;
			if (!list) return this.watchSignIn();
			const state = list.signIn?.[id];
			// A different window may have cancelled it, or the daemon restarted.
			if (!state || state.step === "done") {
				this.login = undefined;
				this.signing = undefined;
			} else {
				this.signing = { id, ...state };
				if (state.step === "starting" || state.step === "waiting") this.watchSignIn();
			}
			this.list = list;
			this.touch();
			if (state?.step === "done") {
				const name = list.installed.find((p) => p.id === id)?.name ?? id;
				this.answers.delete(id);
				store.flash(`Signed in to ${name}.`);
				await this.after();
			}
		}, PROGRESS_EVERY_MS);
	}

	/** The list again, and the agents, whose model may answer now (or no more). */
	private async after(): Promise<void> {
		await Promise.all([this.load(), store.refreshAgents()]);
	}
}
