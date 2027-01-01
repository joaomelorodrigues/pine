// What can be asked for by name: in the palette, from a menu, or typed with a slash in front, as
// in the terminal UI. One list, so that the three never differ.
import { api } from "./api.ts";
import { isPick, store, type Tab } from "./model.ts";
import { canShareText, shareConversation } from "./share.ts";
import { ago, errText, MODES, oneLine, plural, REASONING, short } from "./text.ts";
import { agentName } from "./agent-names.ts";

export interface Command {
	name: string;
	/** What the palette calls it. */
	title: string;
	about: string;
	hint?: string;
	keys?: string;
	/** Needs a conversation in front. */
	chat?: boolean;
	/** Optional runtime availability check (hidden from palette/completions when false). */
	available?: () => boolean;
	run(args: string, tab: Tab | undefined): void | Promise<void>;
}

const chat = (tab: Tab | undefined): Tab | undefined => (tab?.kind === "chat" ? tab : (store.flash("Switch to a conversation first."), undefined));
const menu = (name: string) => () => store.command(name);

export const COMMANDS: Command[] = [
	{
		name: "ask",
		title: "Quick ask",
		about: "Ask the main agent a quick question in a new conversation",
		hint: "[question]",
		keys: "⌘J",
		run: (args) => (args.trim() ? void store.submitQuickAsk(args) : store.openQuickAsk(true)),
	},
	{ name: "new", title: "New conversation", about: "A new conversation with this agent, in a new tab", hint: "[name]", keys: "⌘T", run: (args, tab) => (args.trim() && tab ? store.openTab(tab.agent, args.trim()) : store.newConversation()) },
	{ name: "new-goal", title: "New goal", about: "Start a new conversation in Goal mode (runs until a judge confirms the goal is met)", run: () => store.openGoalDraft() },
	{ name: "new-swarm", title: "New swarm", about: "Start a new conversation in Swarm mode (splits work across sub-agents on a board)", run: () => store.openSwarmDraft() },
	{ name: "new-board-task", title: "New board task", about: "Post the first task to an agent's board and open it", run: () => store.openBoardTaskDraft() },
	{
		name: "agent", title: "New conversation with another agent", about: "Open a tab with another agent", hint: "<id> [session]", keys: "⇧⌘T",
		run: (args) => {
			const [id, session] = args.trim().split(/\s+/);
			if (!id) return store.command("agent");
			if (!store.agent(id)) return store.flash(`There is no agent "${id}".`, "bad");
			return store.openTab(id, session || "main");
		},
	},
	{
		name: "sessions", title: "Open a conversation", about: "This agent's conversations", hint: "[name]", chat: true,
		run: async (args, tab) => {
			const t = chat(tab);
			if (!t) return;
			if (args.trim()) return store.openTab(t.agent, args.trim());
			const list = await api.sessions(t.agent).catch(() => []);
			const session = await store.pick({ title: `Conversations with ${agentName(t.agent)}`, items: list.map((s) => ({ value: s.session, label: `${s.pinned ? "📌 " : ""}${store.titleOf(t.agent, s.session)}`, about: `${plural(s.tasks, "message")} · ${ago(s.last)}${s.folder ? ` · ${s.folder}` : ""}` })), current: t.session, placeholder: "Search conversations" });
			if (session) await store.openTab(t.agent, session);
		},
	},
	{ name: "close", title: "Close tab", about: "Close this tab. The conversation stays in the list", keys: "⌘W", run: menu("close") },
	{ name: "close-others", title: "Close other tabs", about: "Close all tabs except this one. The conversations stay in the list", run: (_a, tab) => store.closeTabs("others", tab) },
	{ name: "close-right", title: "Close tabs to the right", about: "Close the tabs to the right of this one", run: (_a, tab) => store.closeTabs("right", tab) },
	{ name: "close-all", title: "Close all tabs", about: "Close all tabs, including the agent's main conversation. A tab waiting for your answer stays open", run: (_a, tab) => store.closeTabs("all", tab) },
	{ name: "rename", title: "Rename conversation", about: "Give this conversation a new name", hint: "<name>", chat: true, run: (args, tab) => (chat(tab) ? (args.trim() ? store.rename(tab!.agent, tab!.session, args.trim()) : store.askRename(tab!)) : undefined) },
	{ name: "pin", title: "Pin conversation", about: "Keep this conversation even when it goes unused", chat: true, run: (_a, tab) => (chat(tab) ? store.pin(tab!, true) : undefined) },
	{ name: "unpin", title: "Unpin conversation", about: "Let pine remove this conversation after it goes unused for a while", chat: true, run: (_a, tab) => (chat(tab) ? store.pin(tab!, false) : undefined) },
	{ name: "reset", title: "Start over", about: "Forget this conversation and start fresh", chat: true, run: menu("reset") },
	{
		name: "untaint", title: "Trust thread", about: "Clear this conversation's outside-content mark without resetting it", chat: true,
		run: async (_a, tab) => {
			const t = chat(tab);
			if (t) await store.untaint(t.agent, t.session);
		},
	},
	{ name: "undo", title: "Undo last message", about: "Restore the files the agent changed and put your message back in the message box", keys: "⇧⌘Z", chat: true, run: menu("undo") },
	{ name: "branch", title: "Branch conversation", about: "Continue in a new conversation that starts as a copy of this one, which stays unchanged. You can also branch from one of your messages. --worktree puts the new conversation in a separate worktree", hint: "[--worktree]", chat: true, run: (args) => store.command(/(^|\s)(--worktree|-w)(\s|$)/.test(args) ? "branch-worktree" : "branch") },
	{ name: "worktree", title: "Worktree", about: "Work in a separate checkout of the folder's repository, apart from other conversations. In a worktree, this merges, updates or discards it", chat: true, run: menu("worktree") },
	{ name: "redo", title: "Redo", about: "Bring back the message you undid, until you send a new one", keys: "⇧⌘Y", chat: true, run: menu("redo") },
	{ name: "compact", title: "Shorten the conversation", about: "Replace the earlier part with a summary to free up the model's context", chat: true, run: menu("compact") },
	{
		name: "folder", title: "Conversation folder", about: "Open one of your folders for this conversation, or none", hint: "[path|none]", chat: true,
		run: (args, tab) => {
			const t = chat(tab);
			if (!t) return;
			const wanted = args.trim();
			return wanted ? store.setFolder(t, /^(none|off|-)$/i.test(wanted) ? null : wanted) : store.pickFolder(t);
		},
	},
	{
		name: "code", title: "Code panel", about: "Agent, files, changes, running programs, board, terminal, browser, design and canvas for the current conversation", hint: "[agent|pinned|files|changes|base|turn|running|board|terminal|browser|design|canvas|off]", keys: "⌥⌘B",
		run: (args) => {
			const word = args.trim().toLowerCase();
			if (!word) return store.command("code");
			if (word === "off") return void (store.close("code"), store.touch());
			if (!["agent", "pinned", "changes", "base", "turn", "files", "shared", "artifacts", "running", "board", "terminal", "browser", "simulator", "design", "canvas"].includes(word)) return store.flash("The panel shows: agent, pinned, files, shared, changes, base, turn, running, board, terminal, browser, simulator, design, canvas.");
			return store.command(`code-${word === "shared" ? "artifacts" : word}`);
		},
	},
	{
		name: "canvas",
		title: "Canvas",
		about: "Interactive HTML playground shared across you, agents, and room guests (`fullscreen`, `off`)",
		hint: "[id|fullscreen|off]",
		chat: true,
		run: async (args, tab) => {
			const t = chat(tab);
			if (!t) return;
			const raw = args.trim();
			const lower = raw.toLowerCase();
			if (lower === "fullscreen" || lower === "fs") {
				store.setCanvasFullscreen(!(store.shown("code") && store.codeView === "canvas" && store.designFullscreen));
				return;
			}
			if (lower === "off") {
				if (store.shown("code") && store.codeView === "canvas") store.close("code");
				void api.canvasOpen(t.agent, t.session, { open: false }).catch(() => {});
				return;
			}
			store.setCodeView("canvas");
			if (!store.shown("code")) store.open("code");
			if (raw) void api.canvasOpen(t.agent, t.session, { open: true, activeId: raw }).catch(() => {});
		},
	},
	{ name: "terminal", title: "Terminal", about: "Your own shell in the conversation's folder, in the panel", keys: "⌃`", chat: true, run: () => store.command("code-terminal") },
	{ name: "browser", title: "Browser", about: "The agent's browser, in the panel", keys: "⇧⌘B", run: menu("browser") },
	{
		name: "simulator",
		title: "Simulator",
		about: "Live iOS simulator and Android emulator/device view, in the code panel",
		chat: true,
		run: (_args, tab) => {
			const t = chat(tab);
			if (!t) return;
			t.simulatorActive = true;
			store.setCodeView("simulator");
			if (!store.shown("code")) store.open("code");
		},
	},
	{
		name: "design",
		title: "Design",
		about: "Visual HTML design canvas, in the panel (`file`, `folder`, `~/path`, `fullscreen`, `off`)",
		hint: "[workspace|fullscreen|off]",
		keys: "⇧⌘U",
		chat: true,
		run: async (args, tab) => {
			const t = chat(tab);
			if (!t) return;
			const raw = args.trim().replace(/^["']|["']$/g, "");
			if (!raw) return store.command("design");
			const lower = raw.toLowerCase();
			if (lower === "fullscreen" || lower === "fs") {
				if (store.shown("code") && store.codeView === "design" && store.designFullscreen) {
					store.setDesignFullscreen(false);
				} else {
					store.setDesignFullscreen(true);
				}
				return;
			}
			if (lower === "off") {
				if (store.shown("code") && store.codeView === "design") store.close("code");
				void store.updateDesign(t, { open: false });
				return;
			}
			const cleaned = raw.replace(/^@/, "");
			let targetSlug = cleaned;
			let targetScope: "session" | "agent" | undefined;
			if (cleaned.startsWith("session:")) {
				targetScope = "session";
				targetSlug = cleaned.slice("session:".length);
			} else if (cleaned.startsWith("agent:")) {
				targetScope = "agent";
				targetSlug = cleaned.slice("agent:".length);
			} else {
				const list = await api.designWorkspaces(t.agent, t.session).catch(() => ({ workspaces: [] }));
				const match =
					list.workspaces.find((w) => w.scope === "session" && w.slug === cleaned) ??
					list.workspaces.find((w) => w.scope !== "session" && w.slug === cleaned);
				if (match) targetScope = match.scope ?? "agent";
			}
			await store.openDesign(t, targetSlug, undefined, targetScope);
		},
	},
	{
		name: "design-fullscreen",
		title: "Toggle Design fullscreen",
		about: "Expand or restore the Design canvas to fill the window",
		chat: true,
		run: () => store.toggleDesignFullscreen(),
	},
	{ name: "view", title: "Views", about: "All of pine at a glance: live sessions, agents, and custom views", keys: "⇧⌘O", run: menu("view") },
	{ name: "goal", title: "Goal", about: "Keep the agent working until a goal is met", hint: "[objective|pause|resume|clear]", chat: true, run: (args, tab) => (chat(tab) ? (args.trim() ? store.setGoal(tab!, args) : store.askGoal(tab!)) : undefined) },
	{ name: "btw", title: "Side question", about: "Ask a quick question without steering, pausing a goal, or adding to the conversation", hint: "<question>", keys: "⌘↩", chat: true, run: (args, tab) => (chat(tab) ? store.askBtw(tab!, args) : undefined) },
	{ name: "swarm", title: "Swarm", about: "Have the agent lead a job. Sub-agents work through it on the board, and the answer is checked", hint: "[what is to be done|pause|resume|clear]", chat: true, run: (args, tab) => (chat(tab) ? store.setSwarm(tab!, args) : undefined) },
	{ name: "stop", title: "Stop", about: "Stop what the agent is doing", keys: "⌘.", run: (_a, tab) => (tab?.busy ? store.stop(tab) : store.flash("Nothing is running.")) },
	{
		name: "model", title: "Model", about: "Show or switch this conversation's model", hint: "[provider/id|default]", keys: "⇧⌘M", chat: true,
		run: async (args, tab) => {
			const t = chat(tab);
			if (!t) return;
			const wanted = args.trim();
			if (!wanted) return store.pickModel(t);
			if (wanted.toLowerCase() === "default") return void (await store.setSessionModel(t, null));
			const models = await api.models().catch(() => [] as string[]);
			const hit = models.find((m) => m === wanted) ?? (models.filter((m) => m.includes(wanted)).length === 1 ? models.find((m) => m.includes(wanted)) : undefined);
			if (!hit) return store.flash(`No single model matches "${wanted}".`, "bad");
			await store.setSessionModel(t, hit);
		},
	},
	{
		name: "reasoning", title: "Reasoning", about: "Show or switch this conversation's reasoning level", hint: `[${REASONING.join("|")}|default]`, chat: true,
		run: async (args, tab) => {
			const t = chat(tab);
			if (!t) return;
			const level = args.trim().toLowerCase();
			if (!level) return store.pickReasoning(t);
			if (level === "default") return store.setReasoning(t, null);
			if (!REASONING.includes(level)) return store.flash(`Reasoning must be one of ${REASONING.join(", ")}, or default.`, "bad");
			return store.setReasoning(t, level);
		},
	},
	{
		name: "mode", title: "Mode", about: "Show or switch this conversation's mode", hint: "[auto|safe|manual|bypass|plan|default]", keys: "⇧⌘P", chat: true,
		run: (args, tab) => {
			const t = chat(tab);
			if (!t) return;
			const mode = args.trim().toLowerCase();
			if (!mode) return store.pickMode(t);
			if (mode === "default") return store.setMode(t, null);
			if (!MODES.some((m) => m.value === mode)) return store.flash("Modes: auto, safe, plan, manual, bypass, or default.", "bad");
			return store.setMode(t, mode);
		},
	},
	{
		name: "voice", title: "Dictate the message", about: "Speak the message instead of typing it. Speech is recognised on this device", hint: "[language, for example de-DE]", keys: "⌃R", chat: true,
		run: (args) => {
			if (args.trim()) store.voiceLanguage = args.trim();
			return store.command("voice");
		},
	},
	{ name: "stash", title: "Stash the message", about: "Put the message aside, with its quotes and files, to bring it back later", keys: "⇧⌘S", chat: true, run: menu("stash") },
	{ name: "attach", title: "Attach files", about: "Attach files to your next message", keys: "⇧⌘A", chat: true, run: menu("attach") },
	{ name: "detach", title: "Remove attached files", about: "Remove the files attached to the next message", hint: "[n]", chat: true, run: (args, tab) => {
		if (!tab) return;
		const n = Number(args.trim());
		if (n >= 1) tab.attachments.splice(n - 1, 1);
		else tab.attachments = [];
		tab.touch();
	} },
	{
		name: "status", title: "Status", about: "Running tasks and live sessions",
		run: async (_a, tab) => {
			const s = await store.attempt(() => api.status());
			if (!s || !tab) return;
			tab.note(`${plural(s.running.length, "task")} running, ${plural(s.sessions.length, "live session")}, ${plural(s.approvals, "approval")} waiting, ${plural(s.questions ?? 0, "open question")}`, "muted", {
				lines: [...s.running.map((r) => ({ text: `#${r.task} ${r.agent}/${r.session} (${r.kind})` })), ...s.sessions.map((x) => ({ text: `${x.agent}/${x.session} · ${x.busy ? "busy" : "idle"} · ${x.mode}${x.tainted ? ` · outside content: ${x.tainted}` : ""}` }))],
			});
			tab.touch();
		},
	},
	{ name: "sources", title: "Event sources", about: "Sources that can wake an agent, whether each is running, and who is subscribed", run: menu("settings:events") },
	{
		name: "subscribe", title: "Subscribe to an event source", about: "Wake on events from a source: this conversation (local), the agent, or all agents (global)", hint: "[local|agent|global] <source> [what to do]", chat: true,
		run: async (args, tab) => {
			const t = chat(tab);
			if (!t) return;
			const words = args.trim().split(/\s+/).filter(Boolean);
			const scope = ["local", "agent", "global"].includes(words[0]) ? words.shift()! : "local";
			const source = words.shift();
			if (!source) return store.command("settings:events");
			const note = words.join(" ") || undefined;
			try {
				if (scope === "global") await api.subscribeAll(source, { note });
				else await api.subscribe(t.agent, source, { note, session: scope === "agent" ? "main" : t.session });
				t.note(scope === "global" ? `All agents are subscribed to ${source}.` : `${scope === "agent" || t.session === "main" ? `${agentName(t.agent)} is` : "This conversation is"} subscribed to ${source}${scope === "local" && t.session !== "main" ? "; the subscription ends when this tab is closed" : ""}.`);
			} catch (e) {
				t.note(`Not subscribed: ${errText(e)}`, "bad");
			}
			t.touch();
		},
	},
	{
		name: "unsubscribe", title: "End a subscription", about: "End a subscription for this conversation, the agent, or all agents", hint: "[local|agent|global] <source>", chat: true,
		run: async (args, tab) => {
			const t = chat(tab);
			if (!t) return;
			const words = args.trim().split(/\s+/).filter(Boolean);
			const scope = ["local", "agent", "global"].includes(words[0]) ? words.shift()! : "local";
			const source = words.shift();
			if (!source) return store.flash("Name the source: /unsubscribe [local|agent|global] <source>");
			try {
				const done = scope === "global" ? (await api.unsubscribeAll(source)).unsubscribed : (await api.unsubscribe(t.agent, source, scope === "agent" ? "main" : t.session)).unsubscribed;
				t.note(done ? `No longer subscribed to ${source}.` : `There was no such subscription to ${source}.`);
			} catch (e) {
				t.note(`Not changed: ${errText(e)}`, "bad");
			}
			t.touch();
		},
	},
	{ name: "mcp", title: "MCP servers", about: "List them, add one, or sign in to one", run: menu("settings:mcp") },
	{ name: "attention", title: "Attention", about: "Handle waiting permissions, tokens, and questionnaires", keys: "⇧⌘N", run: menu("attention") },
	{ name: "events", title: "Event log", about: "Watch everything that happens, live", keys: "⇧⌘L", run: menu("events") },
	{ name: "files", title: "Files", about: "Look through the files in pine's home", run: menu("files") },
	{ name: "manual", title: "Manual", about: "Read pine's manual: what pine can do and how", run: menu("manual") },
	{
		name: "tasks", title: "Recent tasks", about: "This agent's recent tasks", chat: true,
		run: async (_a, tab) => {
			const t = chat(tab);
			if (!t) return;
			const list = await store.attempt(() => api.tasks(t.agent, 15));
			if (!list) return;
			const id = await store.pick({ title: `Recent tasks for ${agentName(t.agent)}`, items: list.map((x) => ({ value: String(x.id), label: `#${x.id} ${x.status}`, about: `${x.kind} · ${x.session} · ${short(oneLine(x.meta?.label ?? x.prompt), 80)}` })), placeholder: "Search tasks" });
			if (id) await store.openTask(Number(id));
		},
	},
	{ name: "task", title: "Show one task", about: "Show the steps of one task, such as a sub-agent's", hint: "<id>", run: (args) => (Number(args) > 0 ? store.openTask(Number(args)) : store.flash("Enter the task number, like /task 12")) },
	{
		name: "approve", title: "Allow pending request", about: "Allow the action waiting for approval", hint: "[id] [always]",
		run: async (args) => answer(args, true),
	},
	{ name: "deny", title: "Refuse pending request", about: "Refuse the action waiting for approval", hint: "[id]", run: async (args) => answer(args, false) },
	{
		name: "state", title: "Shared state", about: "Small facts that agents and routes share", hint: "[key pattern]",
		run: async (args, tab) => {
			const list = await store.attempt(() => api.state(args.trim() || "#"));
			if (!list || !tab) return;
			tab.note(list.length ? `Shared state (${list.length})` : "No shared state matches.", "muted", { lines: list.slice(0, 60).map((s) => ({ text: `${s.key} = ${short(JSON.stringify(s.value), 160)}` })) });
			tab.touch();
		},
	},
	{
		name: "emit", title: "Publish an event", about: "Publish an event as yourself, through a form or directly with a topic and JSON", hint: "[topic] [json]",
		run: async (args) => {
			const at = args.trim().indexOf(" ");
			const topic = at < 0 ? args.trim() : args.trim().slice(0, at);
			if (!topic) return store.setPublishing(true);
			let payload: unknown = null;
			if (at >= 0) {
				try {
					payload = JSON.parse(args.trim().slice(at + 1));
				} catch {
					return store.flash("The payload is not JSON.", "bad");
				}
			}
			await store.publish(topic, payload);
		},
	},
	{ name: "copy", title: "Copy last answer", about: "Copy the agent's last answer as Markdown", keys: "⇧⌘C", chat: true, run: menu("copy") },
	{
		name: "export", title: "Export conversation", about: "Save this conversation as Markdown, or copy it", hint: "[copy] [full]", keys: "⇧⌘E", chat: true,
		run: async (args, tab) => {
			const t = chat(tab);
			if (!t) return;
			const full = /\bfull\b/.test(args);
			if (!/\bcopy\b/.test(args)) return store.exportConversation(t, full);
			const text = await store.attempt(() => store.markdownOf(t, full));
			if (text) (await navigator.clipboard.writeText(text), store.flash("Copied the conversation as Markdown."));
		},
	},
	{
		name: "share", title: "Share conversation", about: "Share this conversation through your device's share sheet", hint: "[full]", chat: true,
		available: () => canShareText(),
		run: async (args, tab) => {
			const t = chat(tab);
			if (!t) return;
			if (!canShareText()) return store.flash("Native share is not available on this device. Use /export instead.");
			await shareConversation(t.agent, t.session, /\bfull\b/.test(args));
		},
	},
	{
		name: "notify", title: "Notifications", about: "Notify you when the agent is done or needs you while the window is in the background", hint: "[on|off]",
		run: async (args) => {
			const word = args.trim().toLowerCase();
			const on = word === "on" ? true : word === "off" ? false : !store.prefs.notify;
			store.prefs = await window.pine.prefs({ notify: on });
			store.touch();
			store.flash(on ? "Notifications are on." : "Notifications are off.");
		},
	},
	{ name: "clear", title: "Clear the view", about: "Clear this tab's view. The conversation is kept", chat: true, run: menu("clear") },
	{ name: "settings", title: "Settings", about: "Agents, models, MCP servers, skills, events and pine's own settings", keys: "⌘,", run: menu("settings") },
	{ name: "sidebar", title: "Toggle sidebar", about: "Show or hide the list of agents and conversations", keys: "⌘B", run: menu("sidebar") },
	{ name: "open", title: "Open a folder", about: "Start a conversation that works in one of your folders", keys: "⌘O", run: menu("open-folder") },
	{ name: "device", title: "Add a device", about: "Pair a phone or browser with this computer by scanning a code or opening a link", keys: "⇧⌘D", run: menu("add-device") },
	{ name: "updates", title: "Check for updates", about: "Ask GitHub whether there is a newer Pine app", run: menu("updates") },
	{ name: "help", title: "Keys and commands", about: "Keyboard shortcuts and slash commands", run: menu("help") },
];

async function answer(args: string, allow: boolean): Promise<void> {
	const words = args.split(/\s+/).filter(Boolean);
	const always = allow && words.includes("always");
	const id = words.find((w) => w !== "always") ?? "";
	const pending = await api.approvals().catch(() => []);
	const target = id || (pending.length === 1 ? pending[0].id : "");
	if (!target) return store.flash(pending.length ? `Several requests are waiting: ${pending.map((p) => p.id).join(", ")}` : "Nothing is waiting for approval.");
	const req = pending.find((p) => p.id === target);
	// One that needs a value is answered in its dialog, a sign-in's choice from its card above the composer.
	if (allow && req && (req.inputs?.length || isPick(req))) return store.ask(target);
	await store.decide(target, allow, always);
}

/** Match a known slash command at the start of text following a leading `/`. */
export function findSlash(text: string): { cmd: Command; args: string } | undefined {
	const m = /^(\S+)(?:\s+([\s\S]*))?$/.exec(text);
	if (!m) return undefined;
	const cmd = COMMANDS.find((c) => c.name === m[1].toLowerCase());
	return cmd ? { cmd, args: (m[2] ?? "").trim() } : undefined;
}

/** Run what was typed after a slash. Returns false when nothing matched a known command. */
export async function runSlash(text: string, tab: Tab | undefined): Promise<boolean> {
	const match = findSlash(text);
	if (!match) return false;
	try {
		await match.cmd.run(match.args, tab);
	} catch (e) {
		store.flash(errText(e), "bad");
	}
	return true;
}
