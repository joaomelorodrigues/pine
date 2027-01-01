// What pine has to tell or ask its owner at a start: something this version needs that is not here (the
// browser build of the web tools), something it offers (its extension for the owner's own browser), something
// that changed in pine's home while the owner was away (views of pine's that are new, a view of the owner's
// that was moved aside). One list, kept by the daemon, so that every UI reads the same list and an answer
// given in one holds in all of them.
//
// A notice is fixed text of pine's own, with values pine itself made (its version, the name of a view out of
// pine's own folder): never a word from an agent, an event or a page. It decides nothing and starts nothing.
// What a yes does, a UI does with the calls it has anyway; `action.do` names which, and a UI that does not
// know a name shows the text alone.
//
// A new thing of this kind is one more entry in `open()`, with a test in test/notices.test.ts:
// - needed: this pine lacks something until it is done. "Not now" holds until pine is another version.
// - offer:  something the owner may want. "Not now" holds for good; Settings still has it.
// - news:   something changed. It goes when the owner has seen it.
// A worktree that was left behind (a conversation was removed while its work was not merged) is news of
// that kind, told with a number and nothing else: no path and no name, which a conversation chose.
import { browserReady } from "./browser-build.ts";
import { type ChromeState, chromeState } from "./chrome.ts";
import type { PineConfig } from "./config.ts";
import { pineVersion } from "./service.ts";
import type { Kv } from "./store.ts";
import type { ViewNews } from "./views.ts";

export interface Notice {
	id: string;
	kind: "needed" | "offer" | "news";
	title: string;
	text: string;
	/** What a yes does, by a name the UIs know, and what its button says. */
	action?: { do: "fetch-browser" | "own-browser" | "views" | "storage"; label: string; url?: string };
	/** What does the same in a terminal. */
	terminal?: string;
	/** Only a UI on the computer pine runs on can do it: it is about that computer. */
	here?: boolean;
}

/** What `open()` goes by. A test hands its own. */
export interface NoticeFacts {
	version: string;
	/** Whether the browser build this pine drives is on this computer; nothing when it cannot be told. */
	browser: boolean | undefined;
	chrome: Pick<ChromeState, "browsers" | "connected" | "store">;
}

const IDS = ["browser", "own-browser", "views", "worktrees", "unknown-mcp"] as const;
const LATER = "notice:later:";
const VIEWS = "notice:news:views";
const WORKTREES = "notice:news:worktrees";

const names = (list: string[]) => (list.length < 2 ? list.join("") : `${list.slice(0, -1).join(", ")} and ${list.at(-1)}`);
// Ignore "+..." build metadata (a checkout's commits past its tag) so "Not now" holds until the next tag.
const releaseOf = (version: string) => version.split("+")[0];

export class Notices {
	private cfg: PineConfig;
	private kv: Kv;
	/** What the list goes by: this computer and this pine. A test hands its own. */
	facts: () => Promise<NoticeFacts>;

	constructor(cfg: PineConfig, kv: Kv, facts?: () => Promise<NoticeFacts>) {
		this.cfg = cfg;
		this.kv = kv;
		this.facts = facts ?? (async () => ({ version: pineVersion(), browser: await browserReady(), chrome: chromeState(this.cfg) }));
	}

	/** What is open now, what is needed first. */
	async open(): Promise<Notice[]> {
		const f = await this.facts();
		const later = (id: string) => this.kv.get<string>(LATER + id);
		const out: Notice[] = [];
		if (f.browser === false && later("browser") !== releaseOf(f.version)) {
			out.push({
				id: "browser",
				kind: "needed",
				title: "The browser for web tools isn't installed",
				text: "For pages that need a real browser, your agents use a build that pine downloads. Each version of pine expects a matching build, and this one isn't on your computer yet (either it hasn't been downloaded or the copy here is from an older release). It's a one-time download of about 600 MB. Until then, browser tools won't work, though web search and page fetching still do.",
				action: { do: "fetch-browser", label: "Download" },
				terminal: "pine browser-install",
				here: true,
			});
		}
		if (f.chrome.store && f.chrome.browsers.length && !f.chrome.connected && later("own-browser") === undefined) {
			out.push({
				id: "own-browser",
				kind: "offer",
				title: "Let your agents use your browser",
				text: "By default, agents use pine's built-in browser, which doesn't have your logins and gets blocked by some sites. With the Pine extension, they can work in your Chrome, Brave, or Edge instead, inside their own tab group using tabs they open or tabs you drag in. You can always set this up later in Settings > General.",
				action: { do: "own-browser", label: "Get the extension", url: f.chrome.store },
				terminal: `pine chrome install, then add the extension to your browser: ${f.chrome.store}`,
				here: true,
			});
		}
		const views = this.kv.get<ViewNews>(VIEWS);
		if (views && (views.added?.length || views.kept?.length)) {
			const said: string[] = [];
			if (views.added?.length) said.push(views.added.length === 1 ? `pine has a new view: ${views.added[0]}.` : `pine has new views: ${names(views.added)}.`);
			for (const k of views.kept ?? []) said.push(`pine's ${k.view} view was updated. Because you customized it, your version was kept as ${k.as}.`);
			out.push({ id: "views", kind: "news", title: views.added?.length ? "New views" : "Your view was kept", text: `${said.join(" ")} You can switch views from the view panel in the Pine app.`, action: { do: "views", label: "Show the view" } });
		}
		const left = this.kv.get<number>(WORKTREES);
		if (left) {
			out.push({
				id: "worktrees",
				kind: "news",
				title: left === 1 ? "An unmerged worktree was left behind" : `${left} unmerged worktrees were left behind`,
				text: `${left === 1 ? "A conversation was deleted while its worktree still had unmerged changes, so the worktree is still in your repository." : `${left} conversations were deleted while their worktrees still had unmerged changes, so those worktrees are still in your repository.`} pine removes a worktree once its changes are merged. After the retention period in General > Cleanup, it commits any open changes to the branch and removes the folder. To handle it now or discard the work, open Settings > Storage.`,
				action: { do: "storage", label: "Show storage" },
				terminal: "pine storage",
			});
		}
		const unknown = this.cfg.unknownBundledMcp ?? [];
		if (unknown.length && later("unknown-mcp") !== releaseOf(f.version)) {
			const list = unknown.map((u) => `${u.name} ("${u.pine}" in ${u.where})`);
			out.push({
				id: "unknown-mcp",
				kind: "news",
				title: unknown.length === 1 ? "Skipped an unknown bundled MCP server" : `Skipped ${unknown.length} unknown bundled MCP servers`,
				text: `${names(list)} ${unknown.length === 1 ? "isn't" : "aren't"} included in this version of pine (for example, if you switched branches or downgraded). Pine skipped ${unknown.length === 1 ? "it" : "them"} so it could still start, and left your config untouched.`,
			});
		}
		return out;
	}

	/**
	 * The owner's answer in a UI. "later": not now (until the next version for what is needed, for good for an
	 * offer). "seen": news was read. What was done needs no answer: it is not open any more.
	 */
	async answer(id: string, answer: string): Promise<Notice[]> {
		if (!(IDS as readonly string[]).includes(id)) throw new Error(`there is no notice "${id}". There are: ${IDS.join(", ")}`);
		if (answer !== "later" && answer !== "seen") throw new Error('answer is "later" or "seen"');
		if (id === "views") this.kv.forget(VIEWS);
		else if (id === "worktrees") this.kv.forget(WORKTREES);
		else this.kv.set(LATER + id, releaseOf((await this.facts()).version));
		return this.open();
	}

	/** A conversation was removed and its worktree stayed, since its work is not merged: told until the owner has seen it. */
	worktreeLeft(): void {
		this.kv.set(WORKTREES, (this.kv.get<number>(WORKTREES) ?? 0) + 1);
	}

	/** No worktree is nobody's any more: there is nothing left to tell. */
	worktreesSettled(): void {
		if (this.kv.get<number>(WORKTREES)) this.kv.forget(WORKTREES);
	}

	/** A start gave this home views or moved one of the owner's aside: told until the owner has seen it. */
	views(news: ViewNews): void {
		if (!news.added.length && !news.kept.length) return;
		const had = this.kv.get<ViewNews>(VIEWS);
		const kept = [...(had?.kept ?? []), ...news.kept];
		this.kv.set(VIEWS, { added: [...new Set([...(had?.added ?? []), ...news.added])], kept: kept.filter((k, i) => kept.findIndex((x) => x.as === k.as) === i) });
	}
}
