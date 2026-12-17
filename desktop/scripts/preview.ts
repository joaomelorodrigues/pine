// The app's page in an ordinary browser (an editor's preview pane), reloading as you edit, on a
// throwaway pine: a home in a temp folder with a few agents and their conversations, on the scripted
// model server of pine's tests, removed when the preview stops (PINE_PREVIEW_BARE=1: two agents and
// no conversations). With --home, on that pine home instead: the daemon that runs there, or one
// started for it that goes on after the preview; neither the home nor its daemon is ever stopped or
// removed by the preview.
//   npm run dev:preview                     (the port from $PORT, this checkout's own by default)
//   npm run dev:preview -- --home ~/.pine
//   npm run dev:preview:home                (the same, at the next port: beside the throwaway one)
//
// The ports are this checkout's (scripts/launch-json.mjs), so that the previews of two checkouts
// on one Mac rarely meet: when two get the same port, the second refuses to start (the port is
// strict) and says so, and $PORT picks another. .claude/launch.json is written with them when it
// is missing. The preview ends, with its throwaway pine, when whatever started it is gone
// (scripts/leash.mjs).
//
// Vite's server stands where the app's main process stands: it holds the daemon's token and makes
// every call for the page (electron/daemon.ts, the same module as the app), and the page holds no
// token. The page gets a stand-in for the preload's bridge (src/preview-bridge.ts) that calls the
// routes below, all under /__pine/.
import { execFileSync, execFile } from "node:child_process";
import { randomBytes } from "node:crypto";
import fs from "node:fs";
import type { IncomingMessage, ServerResponse } from "node:http";
import os from "node:os";
import path from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { parseArgs } from "node:util";
import { createServer, type Plugin } from "vite";
import { startMock } from "../../baseline/tests/mock.mjs";
import { callDaemon, followEvents, mediaFromDaemon, pageCsp } from "../electron/daemon.ts";
import { handleReleaseFallback } from "../../src/releases.ts";
import { connect, type Service } from "../electron/service.ts";
import { ports, writeLaunchJson } from "./launch-json.mjs";
import { whenParentGone } from "./leash.mjs";

const root = path.resolve(import.meta.dirname, "..");

// ---- the throwaway pine ------------------------------------------------------------------------

const write = (file: string, content: string) => {
	fs.mkdirSync(path.dirname(file), { recursive: true });
	fs.writeFileSync(file, content);
};

/**
 * The agents of the throwaway pine: what each is for (the first paragraph of its instructions) and
 * its color. Enough of them, with names a developer would give, for the side bar to be judged as it
 * looks after some months of use rather than on its first day.
 */
const AGENTS: Array<{ id: string; purpose: string; color?: string; approve?: string[] }> = [
	{ id: "main", purpose: "The main agent: it administers pine and hands work to the others.", color: "#ffffff" },
	{ id: "scout", purpose: "Looks things up on the web and says what it found, with its sources.", color: "#5a9be0" },
	{ id: "coder", purpose: "Works in my repositories: fixes, reviews, refactors and benches.", color: "#7cc46a" },
	{ id: "mail", purpose: "Reads my mail, drafts replies and keeps the inbox short.", color: "#d6b44a" },
	{ id: "home", purpose: "Runs the house: heating, lights, the plants and the alarms.", color: "#4ac0b0" },
	{ id: "finance", purpose: "Keeps track of bills, subscriptions and the tax paperwork.", color: "#a77ce0" },
	{ id: "writer", purpose: "Drafts and edits posts, talks and longer texts with me.", color: "#e06a9b" },
	// More than the agent picker's list shows at once, some without a color: its scroll and its search have something to work on.
	{ id: "research", purpose: "Reads papers and long reports and sums them up.", color: "#5ab0e0" },
	{ id: "ops", purpose: "Watches the servers and asks before it touches one.", color: "#e05a5a", approve: ["bash"] },
	{ id: "legal", purpose: "Reads contracts and terms before I sign anything." },
	{ id: "travel", purpose: "Plans trips: trains, flights, places to stay.", color: "#e0a05a" },
	{ id: "health", purpose: "Keeps appointments, prescriptions and results in order." },
	{ id: "garden", purpose: "The vegetable garden: what to sow, water and pick.", color: "#6ac46a" },
	{ id: "music", purpose: "Playlists, concerts and the records I am after." },
	{ id: "photos", purpose: "Sorts, tags and backs up the photo library.", color: "#c47ce0" },
	{ id: "reader", purpose: "Keeps my reading list and notes on what I read." },
	{ id: "support", purpose: "Answers the issues people open on my projects.", color: "#7c9ee0" },
	{ id: "chef", purpose: "Plans the week's meals and the shopping list." },
	{ id: "fitness", purpose: "Training plans and how the week went.", color: "#e07c5a" },
	{ id: "calendar", purpose: "Finds time for things and keeps the week sane." },
	{ id: "kids", purpose: "School, activities and the forms that come with them.", color: "#e0d05a" },
	{ id: "notes", purpose: "Turns meeting notes into tasks and summaries." },
	{ id: "translator", purpose: "Translates between French and English, keeping the tone." },
	{ id: "archivist", purpose: "Files documents and finds them again.", color: "#8a8a8a" },
	{ id: "news", purpose: "A short morning digest of what happened." },
];

/**
 * A pine home on the scripted model server, as desktop/test/app.test.ts writes its own. `bare`: a
 * main agent and a second one, nothing more (what desktop/test/preview.test.ts counts on).
 */
function throwawayHome(modelServer: string, bare: boolean): string {
	const home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "pine-preview-")));
	write(path.join(home, "models.json"), JSON.stringify({ providers: { mock: { name: "Mock", baseUrl: modelServer, api: "openai-completions", apiKey: "sk-mock", models: [{ id: "m", name: "Mock", contextWindow: 128000, maxTokens: 4096, input: ["text", "image"], cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 } }] } } }));
	// Port 0: the system picks one, so that a pine the developer has running is left alone.
	write(path.join(home, "pine.json"), JSON.stringify({ http: { host: "127.0.0.1", port: 0 }, main: "main", defaults: { model: "mock/m", mode: "safe", introduce: false }, security: { askAccess: false }, peers: { visible: false } }, null, 2));
	const agents = bare ? AGENTS.slice(0, 2) : AGENTS;
	for (const a of agents) {
		const config = a.id === "main" ? { delegates: agents.filter((o) => o.id !== "main").map((o) => o.id) } : {};
		write(path.join(home, "agents", a.id, "agent.json"), JSON.stringify(bare ? config : { ...config, color: a.color, approve: a.approve }));
		write(path.join(home, "agents", a.id, "workspace", "AGENTS.md"), `${a.purpose}\n\nYou are ${a.id}.\n`);
	}
	if (!bare) for (const name of PROJECTS) makeRepository(path.join(projectsOf(home), name), name);
	return home;
}

const PROJECTS = ["pine-site", "dotagents", "office-view"];

const projectsOf = (home: string) => `${home}-projects`;

const git = (dir: string, ...args: string[]) => void execFileSync("git", ["-c", "user.name=Preview", "-c", "user.email=preview@pine.invalid", "-c", "commit.gpgsign=false", ...args], { cwd: dir, stdio: "ignore" });

function makeRepository(dir: string, name: string): void {
	write(path.join(dir, "README.md"), `# ${name}\n`);
	write(path.join(dir, "src", "index.ts"), `export const name = "${name}";\n`);
	git(dir, "init", "-b", "main");
	git(dir, "add", ".");
	git(dir, "commit", "-m", `Start ${name}`);
}

function leaveWorktree(dir: string, state: WorktreeSeed): void {
	if (state === "gone") return fs.rmSync(dir, { recursive: true, force: true });
	write(path.join(dir, "src", "change.ts"), `export const changed = "${state}";\n`);
	if (state === "dirty") return;
	git(dir, "add", ".");
	git(dir, "commit", "-m", "A change made in the worktree");
}

/**
 * The conversations of the throwaway pine, by agent: unevenly many, a few pinned.
 * Each is the owner's messages in it; the first is its title, as for a conversation the owner starts
 * in the app. `name` gives one a name of its own instead, as a renamed one has.
 */
type WorktreeSeed = "dirty" | "ahead" | "gone";
type Seeded = { said: string[]; pinned?: boolean; name?: string; project?: string; worktree?: { branch: string; left: WorktreeSeed } };
const CONVERSATIONS: Record<string, Seeded[]> = {
	main: [
		{ name: "main", said: ["Good morning: what is on today?"] },
		{ said: ["Plan the week with everyone", "Put the dentist on Thursday"], pinned: true },
		{ said: ["Weekly summary of what all agents did"] },
		{ said: ["Set up the Telegram bot for alerts", "Only for things that need me today"] },
		{ said: ["Connect my Google calendar"] },
		{ said: ["Add the Mac mini as a model server"] },
		{ said: ["Give coder the pine repository as its folder"] },
		{ said: ["Why did scout's schedule not run last night?"] },
	],
	coder: [
		{ said: ["Fix the flaky login test on CI", "It fails on Windows only, look at the timeout"], pinned: true },
		{ said: ["Review PR #133: undo to any message"] },
		{ said: ["Sync the agent skills with the team's"], project: "dotagents" },
		{ said: ["A lint rule for skills without a description"], project: "dotagents", worktree: { branch: "skill-lint", left: "ahead" } },
		{ said: ["Why does the side bar draw again on every event?", "Measure it first"] },
		{ said: ["Build the Swift helpers with Xcode 27"] },
		{ name: "nightly-bench", said: [] },
		{ said: ["Move the docs site to Vite 7"], project: "pine-site" },
		{ said: ["The dark mode toggle flickers on load", "Only in Safari"], project: "pine-site", worktree: { branch: "dark-mode", left: "dirty" } },
		{ said: ["Write the changelog page"], project: "pine-site", worktree: { branch: "changelog", left: "ahead" } },
		{ said: ["Try WebGPU for the office view"], project: "office-view", worktree: { branch: "webgpu", left: "dirty" } },
		{ said: ["Draw the office view's desks with instancing"], project: "office-view", worktree: { branch: "instancing", left: "gone" } },
		{ said: ["Bench llama.cpp slots against Ollama"] },
		{ said: ["Clean up the old branches in dotagents"] },
		{ said: ["A good name for the --keep flag?"] },
	],
	scout: [
		{ said: ["The best mechanical keyboards under 150 EUR", "Quiet ones, for an open office"] },
		{ said: ["Flights from Lyon to Lisbon in March"] },
		{ said: ["Where to stay in Lisbon for a week"] },
		{ said: ["What changed in Node 24?"] },
		{ said: ["Summarize the latest react-three-fiber release"] },
	],
	mail: [
		{ said: ["Draft a reply to the landlord about the heating", "Firmer, but polite"], pinned: true },
		{ said: ["Unsubscribe me from newsletters I never open"] },
		{ said: ["Find the invoice from the dentist"] },
		{ said: ["A digest of the important mail every morning"] },
	],
	home: [
		{ said: ["Turn the heating down when nobody is home"] },
		{ said: ["Why did the hallway light stay on all night?"] },
		{ said: ["Remind me to water the plants on Sundays"] },
	],
	finance: [
		{ said: ["Sort the October expenses into categories"] },
		{ said: ["How much did subscriptions cost me this year?", "Which ones did I not use?"] },
		{ said: ["What do I need for the tax return?"] },
	],
	writer: [
		{ said: ["Blog post: a year with an agent daemon at home", "Shorter intro, and no jargon"], project: "pine-site" },
		{ said: ["Proofread the docs' first page"], project: "pine-site", worktree: { branch: "proofread", left: "ahead" } },
		{ said: ["Tighten the opening of the meetup talk"] },
	],
};

const SOURCES: Array<{ name: string; type: string; description: string; options: { dir: string; mask?: string } | { run: string; every: string }; agent: string }> = [
	{ name: "site-drafts", type: "folder", description: "New drafts for the docs site", options: { dir: "pine-site", mask: "*.md" }, agent: "writer" },
	{ name: "skill-changes", type: "folder", description: "Skills that change in dotagents", options: { dir: "dotagents" }, agent: "coder" },
	{ name: "disk-space", type: "command", description: "How full the disk is", options: { run: "df -h /", every: "6h" }, agent: "ops" },
];

const SCHEDULES: Array<{ name: string; task: string; cron?: string; every?: string; agent?: string }> = [
	{ name: "morning-mail", task: "Read the mail that came overnight and say what needs me today.", cron: "0 7 * * 1-5", agent: "mail" },
	{ name: "deps-audit", task: "Check the repositories for dependencies with known problems.", cron: "0 2 * * *", agent: "coder" },
	{ name: "weekly-review", task: "Sum up what every agent did this week.", cron: "0 17 * * 5", agent: "main" },
	{ name: "plants", task: "Remind me to water the plants.", every: "72h", agent: "home" },
];

/**
 * Fills the throwaway pine through the control API, as the owner's own hand would in the app: the
 * messages are sent and conversations pinned, so that what the page draws is what a
 * real pine holds (session files, titles, pins) and not a mock of it. The scripted model server
 * echoes each message. One conversation stays working for ten minutes (its answer streams slowly),
 * so that a working conversation can be looked at too. Says what it made, for the terminal.
 */
async function seedThrowaway(daemon: Service, model: { state: { scripts: Record<string, unknown[]>; failNext: unknown[] } }): Promise<string> {
	const call = async (url: string, body: unknown) => {
		const res = await callDaemon(daemon, "POST", url, body);
		if (!res.ok) throw new Error(`${url}: ${JSON.stringify(res.data)}`);
		return res.data;
	};
	// Names like the app's own for a conversation that was only started ("s" and a time in base 36),
	// a little apart, so that each is called by its first message.
	let stamp = Date.now() - 60_000;
	const named = Object.entries(CONVERSATIONS).flatMap(([agent, list]) => list.map((c) => ({ agent, ...c, session: c.name ?? `s${(stamp -= 1000).toString(36)}` })));
	const projects = projectsOf(daemon.home);
	const automations = { sources: 0, schedules: 0 };
	try {
		const worktrees: Array<{ path: string; state: WorktreeSeed }> = [];
		for (const c of named) {
			if (!c.project) continue;
			await call(`/agents/${c.agent}/folder`, { session: c.session, folder: path.join(projects, c.project) });
			if (!c.worktree) continue;
			const made = await call(`/agents/${c.agent}/worktree`, { session: c.session, name: c.worktree.branch });
			if (typeof made?.path === "string") worktrees.push({ path: made.path, state: c.worktree.left });
		}
		// Each conversation's messages in order (a second one waits behind the first anyway); the conversations side by side.
		await Promise.all(named.map(async (c) => {
			for (const prompt of c.said) await call(`/agents/${c.agent}/prompt`, { prompt, session: c.session, wait: false });
		}));
		// The one that works on: a long answer that comes 24 letters every two seconds.
		model.state.scripts.bench = [{ text: "Running the bench on mm against next. ".repeat(160), chunkDelayMs: 2000 }];
		await call("/agents/coder/prompt", { prompt: "Run the whole bench on mm and tell me if anything got slower @@REF:bench@@", session: "nightly-bench", wait: false });
		// Other agents that call for something, one state each, for the activity row under the agent picker: one more at work,
		// one waiting for a yes, one whose run failed, one with an answer.
		model.state.scripts.digest = [{ text: "Reading the reports one by one. ".repeat(160), chunkDelayMs: 2000 }];
		await call("/agents/research/prompt", { prompt: "Sum up this quarter's reports @@REF:digest@@", session: "quarter", wait: false });
		model.state.scripts.restart = [{ tools: [{ name: "bash", args: { command: "uptime" } }] }, { text: "The web server is up again." }];
		await call("/agents/ops/prompt", { prompt: "The web server looks down, restart it @@REF:restart@@", session: "web-down", wait: false });
		// What a run left is marked by the page that saw it end: these end once a page has had time to open.
		await new Promise((r) => setTimeout(r, 10_000));
		model.state.failNext.push({ status: 400, body: { error: { message: "The preview's model refused this one." } } });
		await call("/agents/legal/prompt", { prompt: "Read the lease before Friday", session: "lease", wait: false });
		await new Promise((r) => setTimeout(r, 2000));
		await call("/agents/travel/prompt", { prompt: "Trains to Lyon on Saturday morning", session: "lyon", wait: false });
		for (const c of named) {
			if (c.pinned) await call(`/agents/${c.agent}/pin`, { session: c.session, pinned: true });
		}
		// Seed realistic recent tab focus spans so `Sort by -> Heat` diverges visibly from `Last used`.
		const now = Date.now();
		const hotSeeds: Array<{ agent: string; match: string; agoMs: number; dwellMs: number }> = [
			{ agent: "coder", match: "Why does the side bar draw again", agoMs: 60_000, dwellMs: 8 * 60_000 },
			{ agent: "coder", match: "Move the docs site to Vite 7", agoMs: 5 * 60_000, dwellMs: 4 * 60_000 },
			{ agent: "writer", match: "Blog post: a year with an agent daemon", agoMs: 12 * 60_000, dwellMs: 3 * 60_000 },
		];
		for (const h of hotSeeds) {
			const hit = named.find((c) => c.agent === h.agent && c.said[0]?.includes(h.match));
			if (hit) await call("/ui/attention", { agent: hit.agent, session: hit.session, started: now - h.agoMs - h.dwellMs, ended: now - h.agoMs });
		}
		for (const w of worktrees) leaveWorktree(w.path, w.state);
		for (const x of SOURCES) await call("/sources", { ...x, options: "dir" in x.options ? { ...x.options, dir: path.join(projects, x.options.dir) } : x.options }).then(() => call(`/agents/${x.agent}/subscribe`, { source: x.name })).then(() => automations.sources++);
		for (const x of SCHEDULES) await call("/schedules", x).then(() => automations.schedules++);
		return `${named.length} conversations of ${Object.keys(CONVERSATIONS).length} agents, ${PROJECTS.length} repositories with ${worktrees.length} worktrees, ${automations.sources} sources, ${automations.schedules} schedules`;
	} catch (e) {
		// A preview without its conversations is still a preview.
		return `only in part: ${e instanceof Error ? e.message : e}`;
	}
}

// ---- the routes the page's stand-in calls ------------------------------------------------------

/**
 * The names the preview is reached by: the loopback only, so that no other name (a rebound one)
 * passes for the page. Vite refuses such a name before this (`server.allowedHosts`); this holds
 * when somebody opens that up to reach the preview from another machine.
 */
const LOOPBACK = /^(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/;

/** The page's own origin, from the address it was asked for; none for a name that is not the loopback. */
const ownOrigin = (req: IncomingMessage) => (LOOPBACK.test(req.headers.host ?? "") ? `http://${req.headers.host}` : undefined);

/**
 * A call is the page's when it is a POST of JSON from the page's own origin: a page elsewhere can
 * send neither that content type nor that `Origin` without the browser asking first, which nothing
 * here answers. A GET (the event stream, media) is refused when an `Origin` names another page.
 */
function fromPage(req: IncomingMessage, kind: "call" | "get"): boolean {
	const own = ownOrigin(req);
	if (!own) return false;
	if (kind === "get") return req.method === "GET" && (req.headers.origin === undefined || req.headers.origin === own);
	return req.method === "POST" && /^application\/json\s*(;|$)/i.test(req.headers["content-type"] ?? "") && req.headers.origin === own;
}

/** A call's body: an attachment travels inside it, so the limit is a large one. */
async function readJson(req: IncomingMessage, limit = 64 * 1024 * 1024): Promise<unknown> {
	let size = 0;
	const chunks: Buffer[] = [];
	for await (const chunk of req) {
		size += chunk.length;
		if (size > limit) throw new Error("too large");
		chunks.push(chunk);
	}
	return JSON.parse(Buffer.concat(chunks).toString("utf8"));
}

const json = (res: ServerResponse, status: number, data: unknown) => void res.writeHead(status, { "content-type": "application/json", "cache-control": "no-store" }).end(JSON.stringify(data));

function previewServer(service: Service, nonce: string): Plugin {
	const streams = new Set<AbortController>();
	return {
		name: "pine-preview",
		configureServer(server) {
			server.httpServer?.once("close", () => streams.forEach((s) => s.abort()));
			// A route that throws answers 500 and the preview goes on: a rejection that escaped would end Node.
			server.middlewares.use((req, res, next) => {
				answer(req, res, next).catch((e) => {
					console.error(`preview: ${req.method} ${req.url} failed: ${e instanceof Error ? e.message : e}`);
					if (!res.headersSent) json(res, 500, { error: "the preview failed on this call: its terminal says why" });
					else res.destroy();
				});
			});
			async function answer(req: IncomingMessage, res: ServerResponse, next: () => void): Promise<void> {
				const url = new URL(req.url ?? "/", "http://preview");
				if (!url.pathname.startsWith("/__pine/")) {
					// The page and everything Vite serves for it: the app's policy, with the nonce of the
					// scripts Vite writes into the page and its socket for reloading.
					const host = req.headers.host ?? "localhost";
					const isDesign = url.pathname.toLowerCase().endsWith("/design.html");
					const isView = url.pathname.toLowerCase().endsWith("/view.html");
					res.setHeader(
						"content-security-policy",
						pageCsp({
							media: [],
							connect: [`ws://${host}`],
							script: isDesign || isView ? [`'nonce-${nonce}'`, "blob:"] : [`'nonce-${nonce}'`],
							style: isDesign ? ["blob:", "data:"] : [],
							frame: isDesign || isView ? [] : ["'self'"],
						}),
					);
					// Sandboxed view.html / design.html iframes run with an opaque origin ("null") and load Vite ESM modules cross-origin.
					if (req.headers.origin === "null") {
						res.setHeader("access-control-allow-origin", "*");
						const origSet = res.setHeader.bind(res);
						res.setHeader = ((name: string, value: number | string | readonly string[]) => {
							if (name.toLowerCase() === "access-control-allow-origin") return origSet(name, "*");
							return origSet(name, value);
						}) as typeof res.setHeader;
					}
					return next();
				}
				const route = url.pathname.slice("/__pine".length);
				if (route === "/call") {
					if (!fromPage(req, "call")) return json(res, 403, { error: "not from the page" });
					const notACall = () => json(res, 400, { error: "not a call of the control API: send a JSON object with method, url and body" });
					let parsed: unknown;
					try {
						parsed = await readJson(req);
					} catch {
						return notACall();
					}
					if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) return notACall();
					const asked = parsed as { method?: unknown; url?: unknown; body?: unknown };
					const method = String(asked.method);
					const target = String(asked.url);
					const out = await callDaemon(service, method, target, asked.body);
					if (out.status === 404 && method === "GET" && target.startsWith("/releases/")) {
						const fb = await handleReleaseFallback(path.join(os.tmpdir(), "pine-releases"), target);
						if (fb) return json(res, 200, fb);
					}
					return json(res, 200, out);
				}
				if (!fromPage(req, "get")) return json(res, 403, { error: "not from the page" });
				if (route === "/state") return json(res, 200, { state: { status: "ready", mode: service.mode, started: service.started, home: service.home, version: service.version, from: "the preview" }, platform: process.platform });
				if (route === "/events") {
					res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-store" });
					res.write(": open\n\n");
					const stream = new AbortController();
					streams.add(stream);
					res.once("close", () => (stream.abort(), streams.delete(stream)));
					followEvents(service, stream.signal, {
						batch: (events) => res.write(`data: ${JSON.stringify(events)}\n\n`),
						connection: (up) => res.write(`event: connection\ndata: ${up}\n\n`),
					});
					return;
				}
				if (route === "/pick-folder") {
					if (process.platform !== "darwin") return json(res, 501, { error: "no folder dialog here" });
					const prompt = (url.searchParams.get("title") ?? "Choose a folder").replace(/[\\"]/g, " ");
					const folder = await new Promise<string | undefined>((done) => execFile("osascript", ["-e", "activate", "-e", `POSIX path of (choose folder with prompt "${prompt}")`], (failed, out) => done(failed ? undefined : out.trim().replace(/\/$/, "") || undefined)));
					return json(res, 200, { folder });
				}
				if (route.startsWith("/media/")) {
					const abort = new AbortController();
					res.once("close", () => abort.abort());
					const media = await mediaFromDaemon(service, req.method ?? "GET", route.slice("/media".length), url.search, req.headers.range, abort.signal);
					if (res.destroyed) return;
					res.writeHead(media.status, Object.fromEntries(media.headers));
					// The daemon can drop the answer halfway: that ends this one response, not the preview.
					if (media.body) await pipeline(Readable.fromWeb(media.body as any), res).catch(() => res.destroy());
					else res.end();
					return;
				}
				json(res, 404, { error: "no such route" });
			}
		},
	};
}

// ---- start, and stop everything together -------------------------------------------------------

/**
 * The home `--home` names, as the developer typed it: from the folder `npm run` was typed in
 * (npm itself runs this in desktop/), with `~` for their home folder.
 */
function chosenHome(): string | undefined {
	const { values } = parseArgs({ options: { home: { type: "string" } } });
	if (!values.home) return undefined;
	const typed = values.home.replace(/^~(?=$|\/)/, os.homedir());
	return path.resolve(process.env.INIT_CWD ?? process.cwd(), typed);
}

const chosen = chosenHome();
// Only the throwaway pine needs the scripted model server: a chosen home has its own models.
const mock = chosen ? undefined : await startMock({ strip: /<pine-note>[\s\S]*?<\/pine-note>\s*/g });
// PINE_PREVIEW_BARE=1: the throwaway pine with two agents and no conversations, as desktop/test/preview.test.ts wants it.
const bare = process.env.PINE_PREVIEW_BARE === "1";
const home = chosen ?? throwawayHome(mock!.baseUrl, bare);
let service: Service | undefined;
let server: Awaited<ReturnType<typeof createServer>> | undefined;
let stopping = false;
let port: number | undefined;
let viteCacheDir: string | undefined;

async function stop(code = 0): Promise<never> {
	if (!stopping) {
		stopping = true;
		await server?.close().catch(() => {});
		// The throwaway daemon ends here. One of a chosen home was connected with `keep`, so `stop`
		// leaves it running, whether it ran before the preview or was started for it.
		await service?.stop().catch(() => {});
		await mock?.close?.().catch(() => {});
		if (viteCacheDir) fs.rmSync(viteCacheDir, { recursive: true, force: true });
		// A chosen home is the developer's: it is never removed.
		if (!chosen) for (const dir of [home, projectsOf(home)]) fs.rmSync(dir, { recursive: true, force: true });
	}
	process.exit(code);
}
// On SIGINT, SIGTERM and SIGHUP too.
whenParentGone(() => void stop());
// Whatever goes wrong, the throwaway home and the scripted model server go with the preview.
const crashed = (e: unknown) => {
	console.error("The preview stopped on an error:", e);
	void stop(1);
};
process.on("uncaughtException", crashed);
process.on("unhandledRejection", crashed);

try {
	writeLaunchJson({ onlyIfMissing: true });
} catch (e) {
	console.warn(`.claude/launch.json was not written: ${e instanceof Error ? e.message : e}`);
}

try {
	// pine's command line of this checkout, on this Node. `connect` holds its input open: that is
	// how `pine service` knows its caller is alive.
	// A chosen home (~/.pine) is the developer's: its daemon outlives the preview, as with the Pine
	// app's "keep pine running", and nothing in the preview's end can stop it.
	service = await connect({ argv: [process.execPath, path.join(root, "..", "bin", "pine.js")], env: { ...process.env }, from: "this checkout" }, { home, keep: Boolean(chosen) });
	const nonce = randomBytes(16).toString("base64");
	port = Number(process.env.PORT ?? (chosen ? ports().home : ports().preview));
	viteCacheDir = path.join(os.tmpdir(), `pine-preview-vite-${port}-${process.pid}`);
	server = await createServer({
		root,
		cacheDir: viteCacheDir,
		server: { host: "localhost", port, strictPort: true },
		// The page's stand-in for the bridge exists only where this is true (vite.config.ts sets it false).
		define: { __PINE_PREVIEW__: "true" },
		html: { cspNonce: nonce },
		plugins: [previewServer(service, nonce)],
	});
	await server.listen();
	console.log(`preview  ${server.resolvedUrls?.local[0]}`);
	if (!chosen) {
		console.log(`pine     ${service.base} on a throwaway home in ${home} (removed when the preview stops)`);
		// After the page is served: the page shows the conversations as they come.
		if (!bare) void seedThrowaway(service, mock!).then((said) => console.log(`seeded   ${said}`));
	} else console.log(`pine     ${service.base} on ${home} (${service.started ? "started for the preview, left running after it" : "the daemon that runs there, left running"})`);
} catch (e) {
	const message = e instanceof Error ? e.message : String(e);
	// The port is strict, so that the pane finds the preview where launch.json says: a clash is said, never moved past.
	if ((e as NodeJS.ErrnoException)?.code === "EADDRINUSE" || /already in use/i.test(message)) {
		console.error(`The preview could not start: port ${port} is in use, by another checkout's preview or another program. Start it on a free port: PORT=<free port> npm run ${process.env.npm_lifecycle_event ?? "dev:preview"}`);
	} else console.error(`The preview could not start: ${message}`);
	await stop(1);
}
