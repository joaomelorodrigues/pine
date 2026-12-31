// What the search of Settings finds, and where each thing is. A page asks the daemon for what it shows only
// when it is open, so the search cannot look at the pages: it has an index of its own. Two parts:
// - PLACES: what the page itself draws (the app's own switches, a page's sections, an agent's fields). Each
//   names the element it points at by a selector.
// - entries(): what pine has (its settings, agents, providers, servers, skills, sources, schedules, routes,
//   machines), built from the lists the pages ask for anyway.
// No React, no store: the palette and the tests use it too.
import type { AgentInfo, Extension, McpServer, ModelServer, Provider, Route, Schedule, Setting, Skill, SourceInfo } from "./api.ts";
import { providerName, providerWords } from "./providers.ts";
import { queryWords, tightFuzzy, wordBoundaryIndex } from "./search.ts";
import { agentName } from "./agent-names.ts";

/** Where a found thing is: a page of Settings, an optional sub-tab, an agent's page, and the element in it. */
export interface Place {
	section: string;
	agent?: string;
	/** A sub-tab inside the page to activate before scrolling to `find`. */
	tab?: string;
	/** A selector of the element to scroll to and mark. Without one the page opens at its top. */
	find?: string;
	/** The words for the search of the Models page, which lists only a few providers without one. */
	filter?: string;
}

export interface Entry {
	id: string;
	title: string;
	/** The way to it, as the navigation and the headings say it: ["Safety & Limits", "Limits & timeouts"]. */
	path: string[];
	about?: string;
	/** Words people may use for it that its title and its line do not. */
	words?: string;
	place: Place;
}

/** What decides whether a part of a page is there at all. */
export interface Shown {
	local: boolean;
	updates: boolean;
	selfUpdate: boolean;
	access: boolean;
	windowAppearance?: boolean;
	mobilePush?: boolean;
}

export const LABELS: Record<string, string> = {
	models: "Models",
	agents: "Agents",
	mcp: "Tools & Web",
	vault: "Vault",
	skills: "Skills",
	extensions: "Extensions",
	events: "Events",
	general: "General",
	safety: "Safety & Limits",
	storage: "Storage",
	pair: "Pair",
};

/** The sidebar navigation, grouped from everyday essentials to system/connection settings. */
export const NAV_GROUPS: Array<{ id: string; label: string; sections: Array<keyof typeof LABELS> }> = [
	{ id: "core", label: "Core", sections: ["models", "agents"] },
	{ id: "capabilities", label: "Capabilities", sections: ["mcp", "vault", "skills", "extensions", "events"] },
	{ id: "system", label: "System", sections: ["general", "safety", "storage", "pair"] },
];

/** Where each backend setting key lives in the redesigned Settings. */
export const GENERAL_DEFAULT_KEYS = ["defaults.model", "defaults.mode", "defaults.thinking"] as const;
export const TIMEOUT_KEYS = ["defaults.bashTimeoutSec", "defaults.taskTimeoutSec"] as const;

export interface SettingPlacement {
	section: string;
	tab?: string;
	group: string;
}

/** Show the same short labels on the page and in search. Keep the daemon's titles as search terms. */
const SHORT_TITLES: Record<string, string> = {
	"ui.toolCalls": "Tool calls",
	"ui.messageTimes": "Date and time on messages",
	"ui.phoneAlerts": "Phone notifications",
	"defaults.replySuggestions": "Suggest replies",
	"defaults.chatTitles": "Name chats by what they are about",
	"defaults.titleModel": "Model for chat titles",
	"defaults.search": "Default search engine",
	"defaults.browser": "Default browser",
};
export function settingTitle(s: Setting): string {
	return SHORT_TITLES[s.key] ?? s.title ?? s.key;
}

/** Map a backend setting key to the page, sub-tab and card heading that shows it (undefined = handled specially or hidden). */
export function settingPlace(key: string): SettingPlacement | undefined {
	if (key === "ui.toolCalls" || key === "ui.messageTimes" || key === "ui.phoneAlerts" || key === "defaults.replySuggestions" || key === "defaults.chatTitles" || key === "defaults.titleModel") return { section: "general", tab: "appearance", group: "Appearance" };
	if ((GENERAL_DEFAULT_KEYS as readonly string[]).includes(key)) return { section: "general", tab: "defaults", group: "Agent defaults" };
	if (key === "defaults.search") return { section: "mcp", group: "Web search" };
	if (key === "defaults.browser" || key === "defaults.closeBrowserTabs") return { section: "mcp", group: "Browser" };
	if (key === "defaults.standardSkills") return { section: "skills", group: "Standard skills" };
	if (key.startsWith("security.")) return { section: "safety", group: "Security & approvals" };
	if (key.startsWith("limits.") || (TIMEOUT_KEYS as readonly string[]).includes(key)) return { section: "safety", group: "Limits & timeouts" };
	if (key.startsWith("defaults.")) return { section: "safety", group: "More agent defaults" };
	if (key.startsWith("cleanup.")) return { section: "storage", tab: "cleanup", group: "Cleanup rules" };
	return undefined;
}

/** Legacy export kept for callers that list high-level setting groups. */
export const GROUPS: Array<{ prefix: string; title: string; about: string }> = [
	{ prefix: "defaults.", title: "Agent defaults", about: "Shared defaults for all agents unless an agent sets its own." },
	{ prefix: "limits.", title: "Limits & timeouts", about: "How many tasks can run at once, and how long commands or tasks can run." },
	{ prefix: "security.", title: "Security & approvals", about: "When pine asks for your permission before an agent acts." },
	{ prefix: "cleanup.", title: "Cleanup rules", about: "What pine deletes automatically and when. Each agent can set its own rules too." },
	{ prefix: "ui.toolCalls", title: "Appearance", about: "How conversations show what an agent is doing in this app, the terminal, and the web client." },
];

// CSS string escapes keep quotes and backslashes in paths (especially Windows skill directories) literal.
const attr = (name: string, value: string) => `[data-${name}="${value.replace(/["\\\n\r\f]/g, (c) => `\\${c.charCodeAt(0).toString(16)} `)}"]`;
const at = (name: string) => attr("find", name);

type Static = { id: string; section: string; tab?: string; path?: string[]; title: string; about?: string; words?: string; find?: string; when?: (s: Shown) => boolean };

const appearance = { section: "general", tab: "appearance", path: ["Appearance"] };
const app = { section: "general", tab: "app", path: ["App & pine"] };
const system = { ...app, path: [...app.path, "System & CLI"] };

export const PLACES: Static[] = [
	// General
	{ id: "brand-name", ...appearance, title: "App name", about: "Give the app a name of your own in the sidebar and the window title.", words: "brand branding white label title rename pine" },
	{ id: "brand-logo", ...appearance, title: "Logo", about: "Use your own logo in place of Pine's.", words: "brand branding white label icon picture image" },
	{ id: "brand-show", ...appearance, title: "Show in the sidebar", about: "Choose whether the logo and name show at the foot of the sidebar.", words: "brand branding hide logo name footer" },
	{ id: "theme", ...appearance, title: "Theme", about: "Pick the app's colors using any VS Code color theme.", words: "dark light appearance color colour look", find: "[data-setting=theme]" },
	{ id: "window-backdrop", ...appearance, title: "Window blur / backdrop", about: "Choose the frosted blur or glass backdrop behind translucent window surfaces.", words: "transparency translucent vibrancy blur acrylic mica glass frosted material ghostty subtle medium strong", find: at("window-backdrop"), when: (s) => s.windowAppearance === true },
	{ id: "window-opacity", ...appearance, title: "Background opacity", about: "Adjust how opaque panels and the terminal are over the window backdrop.", words: "transparency translucent alpha opacity background-opacity ghostty", find: at("window-opacity"), when: (s) => s.windowAppearance === true },
	{ id: "hover-previews", ...appearance, title: "Preview conversations on hover", about: "Open a preview card with recent messages and live status when hovering a conversation in the sidebar.", words: "sidebar hover preview card hovercard popover tooltip transcript", find: at("hover-previews") },
	{ id: "open-links", ...appearance, title: "Open links in", about: "Choose whether clicked web links in conversations open in Pine's browser or your browser.", words: "link url web browser external default click open pine system", find: at("open-links") },
	{ id: "notifications", ...appearance, title: "Desktop notifications", about: "Get desktop alerts when an agent finishes, stops, or needs your input while the app is in the background.", words: "notify alert banner sound done", find: at("notifications"), when: (s) => !s.mobilePush },
	{ id: "mobile-notifications", ...appearance, title: "System notifications", about: "End-to-end encrypted push alerts for approvals, questions, finished turns, and live progress.", words: "push notify alert banner sound done live updates live activities lock screen", find: at("notifications"), when: (s) => s.mobilePush === true },
	{ id: "live-activities", ...appearance, title: "Live Updates & Live Activities", about: "Show ongoing progress for active agent runs on the Lock Screen and status bar.", words: "live updates live activities dynamic island progress ongoing push notification", find: at("live-activities"), when: (s) => s.mobilePush === true },
	{ id: "worktree-by-default", ...appearance, title: "Start new repository chats in a worktree", about: "Check \"As worktree\" by default when starting a new conversation in a git repository.", words: "git worktree branch repo folder new conversation default", find: at("worktree-by-default") },
	{ id: "updates", ...app, title: "Updates", about: "Check if a newer version of Pine is available right now.", words: "version release new check restart upgrade", find: "[data-setting=updates]", when: (s) => s.updates },
	{ id: "updates-at-start", ...app, title: "Check for updates at start", about: "Check GitHub for a new app version each time Pine starts.", words: "github version", find: at("updates-at-start"), when: (s) => s.updates },
	{ id: "auto-update", ...app, title: "Update automatically", about: "Download app updates in the background and install them when you restart or quit.", words: "background install download", find: at("auto-update"), when: (s) => s.updates && s.selfUpdate },
	{ id: "pine", ...app, title: "pine and the log", about: "Status, logs, and restart controls for the background service running your agents.", words: "daemon service connected version log restart sandbox", find: at("pine") },
	{ id: "keep-running", ...app, title: "Keep Pine running after the app quits", about: "Keep schedules, event sources, and Telegram active even after you quit the app.", words: "background quit close window daemon tray", find: at("keep-running"), when: (s) => s.local },
	{ id: "command", ...system, title: "pine terminal command", about: "Install or remove the pine command so you can run pine from your terminal.", words: "cli shell path install command line", find: at("command"), when: (s) => s.local },
	{ id: "home", ...system, title: "Home folder", about: "The folder on this computer where pine stores your agents and settings.", words: "~/.pine data location directory", find: at("home"), when: (s) => s.local },

	// Models
	{ id: "default-model", section: "models", tab: "providers", title: "Default model", about: "The AI model all agents use unless an agent picks its own.", words: "fallback llm", find: "[data-setting=fallback-model]" },
	{ id: "providers", section: "models", tab: "providers", title: "Subscriptions and API keys", about: "Connect your cloud AI accounts or API keys.", words: "sign in login account key token internet cloud claude chatgpt openai anthropic gemini mistral openrouter copilot hide show hidden models", find: at("providers") },
	{ id: "model-servers", section: "models", tab: "providers", title: "Local servers", about: "Connect a local AI server running on your own computer.", words: "local llama.cpp llama ollama lm studio server offline limit runs at the same time at once parallel concurrent slots", find: at("model-servers") },
	{ id: "acp", section: "models", tab: "acp", title: "Coding agents (ACP)", about: "Use a vendor's coding agent CLI (like Claude Code, Google Antigravity, Gemini CLI, or Codex) with your existing subscription.", words: "acp agent client protocol claude code codex coding agent program plan subscription anthropic google pro max ultra install registry harness antigravity gemini opencode cursor", find: at("acp") },
	{ id: "decision-models", section: "models", tab: "decisions", title: "Decision models", about: "Fast models that answer quick yes/no, choice, or level questions for automation routes.", words: "decision decide typesafe jev pinecone classify classifier probability option judge triage urgent route ask", find: at("decision-models") },

	// Agents
	{ id: "new-agent", section: "agents", tab: "list", title: "New agent", about: "Create a new agent with its own instructions, model, and permissions.", words: "create add make agent" },
	{ id: "catalogs", section: "agents", tab: "catalogs", title: "Catalogs", about: "Browse and install Pine agents and third-party plugins from Git or local marketplace catalogs.", words: "catalogs catalog marketplace taps tap plugins plugin agents install registry", find: at("agent-catalogs") },
	{ id: "import-agent", section: "agents", tab: "import", title: "Import agent", about: "Import an Agent Plugins bundle from a git URL, .zip archive, or local folder.", words: "import bundle plugin git zip agent", find: at("agent-import") },
	{ id: "shared-instructions", section: "agents", tab: "shared", title: "Instructions for all agents", about: "Shared instruction files that every agent reads before replying.", words: "AGENTS.md TOOLS.md USER.md shared everybody prompt rules notes", find: at("shared-instructions") },

	// Tools & Web (section: mcp)
	{ id: "add-mcp", section: "mcp", title: "MCP servers", about: "Add external tool servers (MCP) that give your agents extra abilities.", words: "add tools connect integration plugin mcp", find: at("mcp-servers") },
	{ id: "web-search", section: "mcp", title: "Web search", about: "Pick which search engine agents use, and add API keys for Brave or Keenable.", words: "brave keenable duckduckgo search engine api key token", find: at("web-search") },
	{ id: "browser", section: "mcp", path: ["Browser"], title: "Browser for the web tools", about: "Download or check the built-in browser that agents use to open web pages.", words: "chromium playwright download fetch web", find: "[data-setting=browser]", when: (s) => s.local },
	{ id: "vault", section: "vault", title: "Password vault", about: "Let agents sign in to websites with logins from Bitwarden or Vaultwarden, without seeing the password.", words: "bitwarden vaultwarden password manager login credentials secrets sign in unlock lock", find: "[data-setting=vault]" },
	{ id: "own-browser", section: "mcp", path: ["Browser"], title: "Your own browser", about: "Let agents open pages in your own Chrome, Brave, or Edge inside a separate tab group.", words: "chrome brave edge extension tab group logins cookies sign in captcha", find: "[data-setting=own-browser]" },

	// Skills & Extensions
	{ id: "new-skill", section: "skills", title: "New skill", about: "Add a reusable step-by-step guide that agents can follow.", words: "add write recipe how-to" },
	{ id: "install-extension", section: "extensions", title: "Install an extension", about: "Install a pi extension or package from npm, git, or a local file.", words: "add plugin plugins package pi npm git addon add-on install" },

	// Events
	{ id: "sources", section: "events", tab: "sources", title: "Sources", about: "Watch folders, web pages, email, chats, or devices and report when something changes.", words: "subscribe watch trigger telegram mail folder webhook", find: at("sources") },
	{ id: "schedules", section: "events", tab: "schedules", title: "Schedules", about: "Run agent tasks automatically on a schedule or when pine starts.", words: "cron timer reminder every morning later", find: at("schedules") },
	{ id: "routes", section: "events", tab: "routes", title: "Routes", about: "Rules that react automatically when an event arrives.", words: "rule automation filter", find: at("routes") },
	{ id: "event-log", section: "events", title: "Event log", about: "Live history of events from your sources, schedules, and agents.", words: "history what happened" },

	// Safety & Limits
	{ id: "safety-security", section: "safety", title: "Security & approvals", about: "When pine asks for your permission before an agent acts.", words: "approval timeout sandbox ask access", find: at("safety-security") },
	{ id: "safety-permissions", section: "safety", title: "Saved permissions", about: "Persistent allow, ask, and deny rules for tools, commands, apps, and local browser hosts.", words: "permissions rules allow ask deny persist always bash computer send", find: at("safety-permissions") },
	{ id: "safety-limits", section: "safety", title: "Limits & timeouts", about: "How many tasks and helpers can run at once, download limits, and time limits.", words: "concurrent parallel subagents pool download timeout bash task", find: at("safety-limits") },

	// Storage
	{ id: "storage-agents", section: "storage", tab: "usage", title: "What each agent takes", about: "Disk space used by each agent's chats, workspace files, designs, temp files, caches, and trash.", words: "disk space size room full cache trash temp clear tidy clean conversations designs", find: at("storage-agents") },
	{ id: "storage-pine", section: "storage", tab: "usage", title: "What pine itself takes", about: "Disk space used by pine's database, logs, saved pictures, and undo history.", words: "database log events pictures undo disk space size", find: at("storage-pine") },
	{ id: "storage-trash", section: "storage", tab: "trash", title: "Trash", about: "Inspect files tidied out of agents' workspaces, put them back, or delete them permanently.", words: "trash bin restore put back delete empty file viewer preview", find: at("storage-trash") },
	{ id: "storage-cleanup", section: "storage", tab: "cleanup", title: "Automatic cleanup rules", about: "Rules for what old files, designs, logs, and chats pine deletes automatically.", words: "cleanup tidy retention days cache trash temp logs events worktree designs", find: at("storage-cleanup") },

	// Pair (single Devices screen + collapsed Advanced)
	{ id: "peers-list", section: "pair", title: "Devices", about: "Paired computers, phones, browsers, and nearby devices on this network.", words: "peer pair device computer phone browser nearby trust sandbox owner qr code ssh", find: at("peers-list"), when: (s) => s.local },
	{ id: "peers-this", section: "pair", title: "Visible on this network", about: "Let your other devices find this computer on the same Wi-Fi without a link.", words: "visible network bonjour lan discoverable", find: "[data-setting=peers-this]", when: (s) => s.local },
	{ id: "access-login", section: "pair", title: "Open Pine at login", about: "Start Pine when you sign in so this computer stays reachable.", words: "login startup autostart boot", find: "[data-setting=access-login]", when: (s) => s.access },
	{ id: "access-computer", section: "pair", path: ["Advanced"], title: "Allow remote connections", about: "Keep this computer reachable from your paired computers, phones, and browsers while Pine is open.", words: "browser access remote phone mobile web pair qr p2p relay", find: "[data-setting=access]", when: (s) => s.local },
	{ id: "peers-service", section: "pair", path: ["Advanced"], title: "Connection service", about: "Helps your devices find this computer and relays encrypted traffic when a direct link isn't possible.", words: "peers meet signaling webrtc relay browser access worker url", find: "[data-setting=peers-service]", when: (s) => s.local },
	{ id: "access-test-services", section: "pair", path: ["Advanced"], title: "Test services", about: "Allow preview builds of the web client to pair with this computer while testing.", words: "preview pr test sensitive browser access", find: "[data-setting=access-test-services]", when: (s) => s.access },
	{ id: "machine-needs", section: "pair", title: "Machine requirements", about: "What a remote computer needs set up before you can connect over SSH.", words: "environments ssh key authorized_keys setup", find: at("machine-needs"), when: (s) => !s.local },
];

/** The fields of an agent's page, found for each agent, with the tab they live on. */
export const AGENT_PLACES: Array<{ id: string; tab: string; path: string; title: string; about?: string; words?: string; main?: false }> = [
	{ id: "model", tab: "overview", path: "Overview", title: "Model", about: "Pick the AI model this agent uses, or follow the global default.", words: "llm" },
	{ id: "reasoning", tab: "overview", path: "Overview", title: "Reasoning", about: "Set how long the model thinks before answering.", words: "thinking effort think" },
	{ id: "mode", tab: "overview", path: "Overview", title: "Mode", about: "Choose whether this agent works in a sandbox (locked workspace) and when it asks permission.", words: "safe manual auto bypass sandbox ask" },
	{ id: "scroll", tab: "overview", path: "Overview", title: "When you send a message", about: "Control how the chat scrolls when you send a new message.", words: "scroll conversation" },
	{ id: "subagent-wait", tab: "overview", path: "Overview", title: "Wait for sub-agents", about: "Decide if this agent waits for its helper sub-agents to finish or moves on.", words: "subagent background wait" },
	{ id: "standard-skills", tab: "overview", path: "Overview", title: "Standard skills", about: "Load read-only skills from ~/.agents/skills and from .agents/skills and .claude/skills in an opened project folder.", words: "agents skills claude standard dotagents project" },
	{ id: "notify", tab: "overview", path: "Overview", title: "Notifications", about: "Send a desktop notification when this agent finishes, stops, or needs your input while Pine is in the background.", words: "notify mute silence alert banner sound quiet autonomous" },
	{ id: "conversations", tab: "overview", path: "Overview", title: "Conversations and workspace", about: "View this agent's chats and open its workspace folder.", words: "workspace folder files chats" },
	{ id: "designs", tab: "overview", path: "Overview", title: "Designs", about: "View or clear this agent's saved design workspaces.", words: "designs artboard canvas clear folder" },
	{ id: "id", tab: "overview", path: "Overview", title: "Agent id", about: "The name of this agent's folder, addresses and commands.", words: "rename id folder command" },
	{ id: "export", tab: "export", path: "Export", title: "Export bundle", about: "Package this agent as a portable, secret-free Agent Plugins bundle (.zip archive or local folder).", words: "export download zip folder bundle plugin share backup memory tools skills mcp" },
	{ id: "remove", tab: "overview", path: "Overview", title: "Remove this agent", about: "Delete this agent along with its chats, skills, sources, schedules, and routes.", words: "delete", main: false },
	{ id: "instructions", tab: "instructions", path: "Instructions", title: "Instructions", about: "Edit the instruction and memory files this agent reads before replying.", words: "AGENTS.md SOUL.md TOOLS.md MEMORY.md prompt files" },
	{ id: "network", tab: "permissions", path: "Permissions", title: "Network for shell commands", about: "Let shell commands reach the internet in safe or manual mode.", words: "internet offline" },
	{ id: "tools", tab: "permissions", path: "Permissions", title: "Built-in tools", about: "Pick which built-in tools (like bash, read, edit, and write) this agent can use.", words: "bash edit write read grep" },
	{ id: "delegates", tab: "permissions", path: "Permissions", title: "Can delegate to", about: "Choose which other agents this agent can hand tasks to.", words: "hand tasks other agents" },
	{ id: "folders", tab: "permissions", path: "Permissions", title: "Folders outside the workspace", about: "Give this agent read or write access to extra folders outside its workspace.", words: "read write access directory" },
	{ id: "listen", tab: "permissions", path: "Permissions", title: "Events its routes can react to", about: "List custom event topics this agent's own routes can react to.", words: "listen topics routes hear webhook hook emit own events", main: false },
	{ id: "mcp", tab: "capabilities", path: "Capabilities", title: "MCP servers", about: "External tool servers (MCP) only this agent can use.", words: "tools connect integration own" },
	{ id: "skills", tab: "capabilities", path: "Capabilities", title: "Skills", about: "Reusable step-by-step guides only this agent uses.", words: "recipe how-to own" },
	{ id: "extensions", tab: "capabilities", path: "Capabilities", title: "Extensions", about: "pi extensions and packages installed only for this agent.", words: "plugin plugins package pi addon own" },
	{ id: "sources", tab: "automations", path: "Automations", title: "Sources", about: "Event sources that watch for changes for this agent.", words: "events subscribe listen watch trigger own" },
	{ id: "schedules", tab: "automations", path: "Automations", title: "Schedules", about: "Timed tasks that run on a schedule for this agent.", words: "cron timer reminder every morning own" },
	{ id: "routes", tab: "automations", path: "Automations", title: "Routes", about: "Rules that react automatically to events for this agent.", words: "rule automation filter events own" },
	{ id: "work", tab: "work", path: "Work", title: "Work", about: "Boards, goals, swarms, and step lists of this agent.", words: "tasks board todo steps goal swarm progress" },
	{ id: "cleanup", tab: "cleanup", path: "Cleanup", title: "Cleanup", about: "Set automatic cleanup rules for this agent, overriding the global defaults.", words: "tidy delete remove old days cache temp trash storage disk space conversations folders workspace automatic ask off unused received" },
	{ id: "protect", tab: "cleanup", path: "Cleanup", title: "Protected files and folders", about: "Files and folders in this workspace that pine and the agent can never delete.", words: "protect keep safe never delete folder files tidy" },
];

/** The tab of an agent's page that a kind of thing is on: what wakes it, or what it can do. */
export const agentTabOf = (part: string): string => (["events", "sources", "schedules", "routes"].includes(part) ? "automations" : "capabilities");

/** What pine has, as the pages show it. Each list may be missing: a page that failed to load finds nothing. */
export interface Lists {
	settings?: Setting[];
	agents?: AgentInfo[];
	providers?: Provider[];
	modelServers?: ModelServer[];
	mcp?: McpServer[];
	skills?: Skill[];
	extensions?: Extension[];
	sources?: SourceInfo[];
	schedules?: Schedule[];
	routes?: Route[];
	/** The machines of Settings > Pair, with the names this app gives them. */
	machines?: Array<{ host: string; name: string }>;
}

const where = (scope: string, session?: string) => (scope === "global" ? "all agents" : session ? `${agentName(scope)}, one conversation` : agentName(scope));

/** Every entry for this state: the places that are there, then what pine has. */
export function entries(shown: Shown, lists: Lists): Entry[] {
	const out: Entry[] = [];
	const add = (e: Entry) => out.push(e);
	for (const p of PLACES) {
		if (!p.when || p.when(shown)) {
			add({ id: `place:${p.id}`, title: p.title, path: [LABELS[p.section], ...(p.path ?? [])], about: p.about, words: p.words, place: { section: p.section, tab: p.tab, find: p.find } });
		}
	}
	for (const x of lists.settings ?? []) {
		const dest = settingPlace(x.key);
		if (!dest) continue;
		const extra =
			x.key === "defaults.search"
				? " brave keenable duckduckgo search engine api key"
				: x.key === "defaults.browser"
					? " chrome brave edge built-in browser"
					: x.key === "defaults.replySuggestions"
						? " ghost placeholder autocomplete suggestion follow-up tab composer reply"
						: x.key === "defaults.chatTitles"
							? " title name sidebar conversation auto summary topic"
							: "";
		add({
			id: `setting:${x.key}`,
			title: settingTitle(x),
			path: [LABELS[dest.section], dest.group],
			about: x.about.split("\n")[0],
			words: `${x.key}${extra} ${x.title ?? ""}`,
			place: { section: dest.section, tab: dest.tab, find: attr("setting-key", x.key) },
		});
	}
	for (const a of lists.agents ?? []) {
		add({ id: `agent:${a.id}`, title: agentName(a.id), path: [LABELS.agents], about: a.description || undefined, words: `agent ${a.id} ${a.main ? "main administers" : ""}`, place: { section: "agents", agent: a.id } });
		for (const f of AGENT_PLACES) {
			if (f.main !== false || !a.main) {
				add({
					id: `agent:${a.id}:${f.id}`,
					title: f.title,
					path: [LABELS.agents, a.id, ...(f.path === f.title ? [] : [f.path])],
					about: f.about,
					words: f.words,
					place: { section: "agents", agent: a.id, tab: f.tab, find: at(`agent-${f.id}`) },
				});
			}
		}
	}
	const mine = new Set((lists.modelServers ?? []).map((x) => x.name));
	for (const p of lists.providers ?? []) {
		if (p.id !== "mock" && !mine.has(p.id)) {
			const status = [p.signedIn ? "signed in" : "", p.hidden ? "hidden" : ""].filter(Boolean).join(" · ") || undefined;
			add({ id: `provider:${p.id}`, title: providerName(p), path: [LABELS.models, "Subscriptions and API keys"], about: status, words: `${providerWords(p)} provider sign in api key${p.hidden ? " hidden hide show" : " hide"}`, place: { section: "models", tab: "providers", find: attr("provider", p.id), filter: p.id } });
		}
	}
	for (const x of lists.modelServers ?? []) {
		add({ id: `model-server:${x.name}`, title: x.name, path: [LABELS.models, "Local servers"], about: x.baseUrl, words: x.models.map((m) => m.id).join(" "), place: { section: "models", tab: "providers", find: at(`model-server:${x.name}`) } });
	}
	// Each thing is where it belongs: what is for all agents on its page, an agent's own on the agent's page.
	const home = (agent: string | undefined, section: string, part: string, find: string, tab?: string): { path: string[]; place: Place } =>
		agent
			? { path: [LABELS.agents, agent, part], place: { section: "agents", agent, tab: agentTabOf(section), find: at(find) } }
			: { path: section === "events" ? [LABELS.events, part] : [LABELS[section]], place: { section, tab, find: at(find) } };
	const own = (scope: string) => (scope === "global" ? undefined : scope);
	for (const x of lists.mcp ?? []) add({ id: `mcp:${x.scope}:${x.name}`, title: x.name, about: where(x.scope, x.session), words: x.target, ...home(own(x.scope), "mcp", "MCP servers", `mcp:${x.scope}:${x.name}`) });
	for (const x of lists.skills ?? []) add({ id: `skill:${x.dir}`, title: x.name, about: x.description, ...home(x.agent, "skills", "Skills", `skill:${x.dir}`) });
	for (const x of lists.extensions ?? []) add({ id: `extension:${x.scope}:${x.agent ?? ""}:${x.source}`, title: x.name, about: x.description, words: `extension plugin package ${x.source}`, ...home(x.agent, "extensions", "Extensions", `extension:${x.agent ?? ""}:${x.source}`) });
	for (const x of lists.sources ?? []) add({ id: `source:${x.scope}:${x.name}`, title: x.name, about: x.description ?? x.type, words: `${x.type} source`, ...home(own(x.scope), "events", "Sources", `source:${x.scope}:${x.name}`, "sources") });
	for (const x of lists.schedules ?? []) add({ id: `schedule:${x.scope}:${x.name}`, title: x.name, about: x.when, words: `schedule ${x.task ?? ""}`, ...home(own(x.scope), "events", "Schedules", `schedule:${x.scope}:${x.name}`, "schedules") });
	for (const r of lists.routes ?? []) add({ id: `route:${r.name}`, title: r.name, words: `route ${r.on.join(" ")}`, ...home(r.of, "events", "Routes", `route:${r.name}`, "routes") });
	for (const m of lists.machines ?? []) add({ id: `machine:${m.host}`, title: m.name, path: [LABELS.pair], about: m.name === m.host ? undefined : m.host, words: `${m.host} machine ssh environment`, place: { section: "pair", find: attr("environment", m.host) } });
	return out;
}

/**
 * The entries that fit the words, best first: exact title, every word at a word boundary in the title,
 * every word in the title, every word in title/path/keywords, every word including description, then tight
 * fuzzy subsequence on the title.
 */
export function search(all: Entry[], query: string): Entry[] {
	const q = query.trim().toLowerCase();
	if (!q) return [];
	const words = queryWords(q);
	const scored: Array<{ e: Entry; score: number }> = [];
	for (const e of all) {
		const title = e.title.toLowerCase();
		const named = `${title} ${e.path.join(" ")} ${e.words ?? ""}`.toLowerCase();
		const said = `${named} ${e.about ?? ""}`.toLowerCase();
		const score =
			title === q
				? 6
				: words.every((w) => title.includes(w))
					? words.every((w) => wordBoundaryIndex(title, w) >= 0)
						? title.startsWith(words[0])
							? 5
							: 4.5
						: 3.5
					: words.every((w) => named.includes(w))
						? words.every((w) => wordBoundaryIndex(named, w) >= 0)
							? 2.5
							: 2
						: words.every((w) => said.includes(w))
							? 1
							: words.length === 1 && q.length >= 3 && tightFuzzy(q, e.title) > 0
								? 0.5
								: 0;
		if (score) scored.push({ e, score });
	}
	// Stable: within a score, the order of the pages.
	return scored.sort((a, b) => b.score - a.score).map((x) => x.e);
}
