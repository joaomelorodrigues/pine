import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, fn, waitFor, within } from "storybook/test";
import type { AgentDetail, AgentInfo, CatalogSyncStatus, CatalogView, McpServer, Overview, OwnBrowser, PermissionsList, Route, Schedule, Setting, WebSearch } from "./api.ts";
import { store } from "./model.ts";
import { Button } from "@/components/ui/button";
import { Dialog } from "@/components/ui/dialog";
import { SettingsDialog } from "./settings-parts.tsx";
import { AgentExportTab, CatalogsTab, ImportAgentTab, NewRoute, NewSchedule, Routes, Schedules, Settings, SettingsItem, ThemePicker, ThingDialog } from "./Settings.tsx";
import { THEMES } from "../.storybook/themes.ts";
import type { ThemeEntry } from "./theme.ts";

// The settings tab as the app shows it, without a daemon: the bridge's `call` is a stand-in that
// answers each address with what is written below, as the control API would. An address it does
// not know answers 404, which a page shows as its error.

const overview: Overview = {
	version: "0.38.0",
	home: "/Users/owner/.pine",
	main: "main",
	platform: "darwin",
	sandbox: true,
	browser: true,
	warnings: ["The agent scout works in bypass mode: it has your whole account, without a sandbox."],
	modelNotes: [],
	log: "/Users/owner/.pine/data/pine.log",
};

const settings: Setting[] = [
	{ key: "defaults.model", title: "Model", about: "The model an agent runs on when its agent.json names none.", kind: "model", now: "anthropic/claude-sonnet", live: true },
	{ key: "defaults.mode", title: "Mode", about: "How much an agent asks, and how far it reaches.\nsafe and manual work in the sandbox; auto and bypass without one.", kind: { one: ["manual", "safe", "auto", "bypass"] }, now: "safe", live: true },
	{ key: "defaults.thinking", title: "Reasoning", about: "How long the model thinks before answering.", kind: { one: ["off", "minimal", "low", "medium", "high", "xhigh"] }, now: "medium", live: true },
	{ key: "ui.toolCalls", title: "Tool calls in conversations", about: "How tool calls are shown while an agent works.", kind: { one: ["compact", "standard", "extended"] }, now: "standard", live: true },
	{ key: "defaults.replySuggestions", title: "Ghost reply suggestions", about: "When on (the default), agents suggest a short follow-up reply at the end of their answer with no extra turn, shown as Tab-acceptable ghost text in the composer.", kind: "boolean", now: "true", live: true },
	{ key: "defaults.chatTitles", title: "Auto-title conversations", about: "When on (the default), agents name unnamed conversations at the end of their answer with no extra turn, and update the title sparingly if the topic shifts. Names you set yourself are never changed.", kind: "boolean", now: "true", live: true },
	{ key: "defaults.search", title: "Web search", about: "Agents use this search engine by default. They can pick a different one for a single search.", kind: { one: ["brave", "keenable", "duckduckgo"] }, now: "keenable", live: true },
	{ key: "defaults.browser", title: "Browser", about: "Which web browser agents use in your conversations.", kind: { one: ["pine", "chrome"] }, now: "pine", live: true },
	{ key: "limits.taskTimeout", title: "Time for a task", about: "How long one task may run before pine stops it.", kind: "duration", now: "10m", live: true },
	{ key: "limits.parallel", title: "Model slots", about: "How many requests go to the models at once.", kind: { from: 1, to: 16 }, now: "4", live: false },
	{ key: "security.askAccess", title: "Ask for access", about: "Ask you when a command needs more than its sandbox gives it.", kind: "boolean", now: "true", live: true },
	{ key: "security.bypassWhenTainted", title: "Bypass after outside content", about: "Whether bypass mode still asks nothing once a conversation has read outside content.", kind: "boolean", now: "false", live: true },
	{ key: "cleanup.tidy", title: "Workspace tidying", about: "How pine cleans up unused files in agent workspaces.", kind: { one: ["auto", "ask", "off"] }, now: "auto", live: true },
	{ key: "cleanup.conversationDays", title: "Old conversations", about: "Days before idle conversations are removed.", kind: { from: 0, to: 3650 }, now: "90", live: true },
	{ key: "cleanup.cacheMb", title: "Cache limit (MB)", about: "Maximum cache size per agent.", kind: { from: 0, to: 100000 }, now: "500", live: true },
];

// One name longer than a control: its list is as wide as it, and wraps it at a phone's width.
const models = ["anthropic/claude-sonnet", "anthropic/claude-haiku", "fireworks/accounts/my-company/routers/deepseek-v4-instruct-turbo", "local/qwen3-coder"];
const catalog = [...models, "anthropic/claude-opus", "local/gemma-4-vision"];

const agents: AgentInfo[] = [
	{ id: "main", main: true, description: "Your assistant: it runs pine and hands work to the others.", workspace: "/Users/owner/.pine/agents/main/workspace", model: "anthropic/claude-sonnet", mode: "safe", thinking: "medium", delegates: ["scout", "mail"] },
	{ id: "scout", main: false, description: "Looks things up on the web and reports what it found.", color: "#e0805a", workspace: "/Users/owner/.pine/agents/scout/workspace", model: "local/qwen3-coder", mode: "bypass", thinking: "low", delegates: [] },
	{ id: "mail", main: false, description: "", workspace: "/Users/owner/.pine/agents/mail/workspace", model: "anthropic/claude-haiku", mode: "auto", thinking: "off", delegates: [] },
];

const globalMcp: McpServer[] = [
	{ name: "browser", scope: "global", agents: ["main", "scout", "mail"], target: "bundled:browser", remote: false, taints: true, approve: "never", enabled: true },
	{ name: "linear", scope: "global", agents: ["main"], target: "https://mcp.linear.app/mcp", remote: true, taints: false, approve: "never", enabled: true },
	{ name: "docs", scope: "global", agents: ["main", "scout"], target: "https://docs.example.com/mcp", remote: true, taints: true, approve: "tainted", enabled: true },
	{ name: "archive", scope: "global", agents: ["main"], target: "https://archive.example.com/mcp", remote: true, taints: false, approve: "always", enabled: false },
];

const mcp: McpServer[] = [
	...globalMcp,
	{ name: "notes", scope: "scout", agents: ["scout"], target: "npx -y @example/notes-mcp@1.2.0 --root ~/notes", remote: false, taints: false, approve: "always", enabled: true },
	{ name: "calendar", scope: "main", session: "planning", agents: ["main"], target: "https://calendar.example.com/mcp", remote: true, taints: false, approve: "never", enabled: false },
];

/** The page of the agent scout: its color (coral) among the presets, and the rest of what can be changed. */
const scout: AgentDetail = {
	id: "scout",
	main: false,
	description: "Looks things up on the web and reports what it found.",
	color: "#e0805a",
	workspace: "/Users/owner/.pine/agents/scout/workspace",
	dir: "/Users/owner/.pine/agents/scout",
	model: "local/qwen3-coder",
	defaultModel: "anthropic/claude-sonnet",
	thinking: "low",
	mode: "bypass",
	tools: ["read", "bash", "grep"],
	allTools: ["read", "bash", "edit", "write", "grep", "find", "ls"],
	delegates: [],
	listen: [],
	publish: [],
	subagents: true,
	subagentWait: "never",
	defaultSubagentWait: "agent",
	network: true,
	read: [],
	write: [],
	holdings: { conversations: ["main"], sources: [], servers: ["notes"], schedules: [], skills: [], routes: [], files: 3, outside: true },
	files: { instructions: "You look things up on the web.\n" },
};

const pineSocialDetail: AgentDetail = {
	...scout,
	id: "pine-social",
	description: "PR demo reels and stable release announcements.",
	color: "#0d9488",
	workspace: "/Users/owner/.pine/agents/pine-social/workspace",
	dir: "/Users/owner/.pine/agents/pine-social",
	mode: "auto",
	origin: {
		catalog: "pmndre",
		source: "https://github.com/pmndre/pine-agents.git",
		plugin: "pine-social",
		version: "1.0.1",
		commit: "e9dac27c4f01b2a3c4d5e6f708192a3b4c5d6e7f",
		importedAt: "2026-12-20T10:00:00.000Z",
		kind: "agent",
	},
};

const pineSocialStatus: CatalogSyncStatus = {
	agentId: "pine-social",
	origin: pineSocialDetail.origin!,
	upstreamCommit: "4a1f9c2d8e7f6a5b4c3d2e1f0a9b8c7d6e5f4a3b",
	upstreamVersion: "1.0.2",
	upToDate: false,
	hasLocalChanges: true,
	hasUpstreamChanges: true,
	files: [
		{ path: "AGENTS.md", area: "instructions", state: "both-modified" },
		{ path: "TOOLS.md", area: "instructions", state: "upstream-only" },
	],
	untrackedWorkspaceFiles: [],
};

/** One route of each kind: state set without an agent, a model's look passed on, an agent woken on that, a decision a filter reads, a pause between alarms. */
const routes: Route[] = [
	{ name: "mode", on: ["source/house/message"], when: { "payload.topic": "house/mode" }, set: { "house/mode": "{{payload.value}}" } },
	{ name: "classify", on: ["source/cam/added"], debounceMs: 4000, call: { prompt: "Camera file {{payload.file}}", system: "Answer PERSON, VEHICLE, ANIMAL or NOTHING." }, publish: { topic: "cam/classified" } },
	{ name: "intruder", on: ["cam/classified"], when: { "payload.text": { regex: "^PERSON" }, "state.house/mode": "away" }, agent: "main", session: "new", prompt: "The camera saw somebody while the house is empty: {{payload.text}}" },
	{ name: "mail-judge", on: ["source/inbox/mail"], ask: { model: "decider", data: "{{payload.subject}} {{payload.text}}", questions: { kind: { type: "choice", question: "What is it?", options: { invoice: "A bill to pay", other: "Anything else" } } } }, publish: { topic: "mail/judged" } },
	{ name: "smoke", on: ["source/house/message", "hook/smoke"], throttleMs: 300_000, agent: "scout", trust: "owner" },
];

/** A schedule of each kind: set times for one agent, an interval in a side conversation, once for all agents. */
const schedules: Schedule[] = [
	{ name: "morning", scope: "main", session: "main", when: 'at the times "0 7 * * 1-5" (minute hour day month weekday)', task: "Look at my calendar for today and tell me what is coming.", next: Date.UTC(2026, 10, 20, 6, 0), topic: "timer/morning@main" },
	{ name: "prices", scope: "scout", session: "shopping", when: "every 6h", task: "Look whether the price of the bike on my list has dropped below 900 euros.", next: Date.UTC(2026, 10, 19, 18, 0), topic: "timer/prices@scout" },
	{ name: "dentist", scope: "global", when: "once, at 2026-11-20 17:00", task: "Remind me to call the dentist.", next: Date.UTC(2026, 10, 20, 16, 0), topic: "timer/dentist" },
];

const answers: Record<string, unknown> = {
	"/overview": overview,
	"/agents/scout/detail": scout,
	"/agents/pine-social/detail": pineSocialDetail,
	"/catalogs/agents/pine-social/status": pineSocialStatus,
	"/catalogs/agents/pine-social/status?refresh=1": pineSocialStatus,
	"/settings": settings,
	"/models": models,
	"/models?all=1": catalog,
	"/models/hidden": ["anthropic/claude-opus", "acp-claude-acp/haiku", "local/gemma-4-vision"],
	// Signed-in accounts, a hidden provider, and both ways to connect.
	"/models/providers": [
		{ id: "anthropic", name: "Anthropic", signedIn: true, oauth: true, models: 6, hidden: false },
		{ id: "openai-codex", name: "OpenAI", signedIn: true, oauth: true, apiKey: false, models: 12, hidden: false },
		{ id: "github-copilot", name: "GitHub Copilot", signedIn: false, oauth: true, apiKey: false, models: 0, hidden: false },
		{ id: "mistral", name: "Mistral", signedIn: false, oauth: false, models: 0, hidden: false },
		{ id: "openrouter", name: "OpenRouter", signedIn: true, oauth: true, models: 412, hidden: true },
	],
	"/models/servers": [
		{ name: "local", baseUrl: "http://127.0.0.1:8080/v1", key: "none", runs: 8, models: [{ id: "qwen3-coder", contextWindow: 65536, images: false, reasoning: true }, { id: "gemma-4-vision", contextWindow: 32768, images: true, reasoning: false, limit: 1 }, { id: "nomic-embed-text-v2-moe-long-name-of-a-model", contextWindow: 8192, images: false, reasoning: false }] },
		{ name: "studio", baseUrl: "http://studio.local:1234/v1", key: "PINE_MODEL_STUDIO_API_KEY in .env", runs: 8, models: [{ id: "glm-5.3", contextWindow: 131072, images: true, reasoning: true }] },
	],
	// Extensions: a package from npm for all agents, one from git with a skill, a file placed by hand, one of an
	// agent's own that is no longer on disk; and what pi has that pine does not.
	"/extensions": [
		{ source: "npm:pi-web-tools@1.4.2", kind: "npm", name: "pi-web-tools", version: "1.4.2", description: "Search and fetch tools with citations.", scope: "global", path: "/Users/me/.pine/packages/npm/node_modules/pi-web-tools", managed: true, extensions: ["extensions/search.ts", "extensions/fetch.ts"], skills: [], unused: ["2 prompt templates"] },
		{ source: "git:github.com/example/pi-review@3f2c1a9b7d", kind: "git", name: "pi-review", version: "3f2c1a9b7d", description: "A review checklist as a tool, with the skill that says when to run it.", scope: "global", path: "/Users/me/.pine/packages/git/github.com/example/pi-review", managed: true, extensions: ["src/review.ts"], skills: ["review"], unused: [] },
		{ source: "/Users/me/.pine/agents/scout/extensions/citations.ts", kind: "file", name: "citations", description: "Cite the paragraph for every legal claim.", scope: "agent", agent: "scout", path: "/Users/me/.pine/agents/scout/extensions/citations.ts", managed: false, extensions: ["citations.ts"], skills: [], unused: [] },
		{ source: "npm:pi-notes@0.9.0", kind: "npm", name: "pi-notes", scope: "agent", agent: "scout", path: "", managed: true, extensions: [], skills: [], unused: [], problem: "it is not installed here any more; remove it and install it again" },
	],
	"/extensions/pi": [
		{ source: "npm:pi-web-tools@1.4.2", name: "pi-web-tools", version: "1.4.2", kind: "npm", installed: true },
		{ source: "npm:pi-git-helpers@2.0.1", name: "pi-git-helpers", version: "2.0.1", description: "Commit, branch and review helpers for a coding session.", kind: "npm", installed: false },
	],
	"/mcp": mcp,
	"/mcp/states": { linear: "needs sign-in", docs: "connected", notes: "connected" },
	"/search": {
		engine: "keenable", chosen: "keenable",
		keys: { brave: { set: false, console: "https://api-dashboard.search.brave.com" }, keenable: { set: false, console: "https://app.keenable.ai/console/api-keys" } },
	} satisfies WebSearch,
	"/chrome": { set: false, browsers: [], folder: "/Users/owner/.pine/extension" } satisfies OwnBrowser,
	"/permissions": {
		global: [{ action: "bash", target: "git push *", effect: "ask" }],
		agents: { main: [], scout: [{ action: "bash", target: "git push *", effect: "deny" }], mail: [] },
	} satisfies PermissionsList,
	"/routes": routes,
	// Decision models: one on a model server of the owner's own, which a route asks; TypeSafe not signed in.
	"/decisions": { typesafe: { signedIn: false, console: "https://console.typesafe.ai" }, models: [{ name: "decider", model: "decider", server: "studio", where: "the model server studio", routes: ["mail-judge"] }] },
	"/acp": {
		offered: ["antigravity-acp", "gemini", "claude-acp", "codex-acp", "opencode"],
		installed: [
			{ id: "claude-acp", name: "Claude Agent", version: "0.114.0", models: ["acp-claude-acp/default", "acp-claude-acp/opus", "acp-claude-acp/sonnet", "acp-claude-acp/haiku"], auth: ["oauth"], running: false, users: [], login: "pine acp login claude-acp" },
			{ id: "antigravity-acp", name: "Google Antigravity", version: "1.5.29", models: ["acp-antigravity-acp/default", "acp-antigravity-acp/gemini-4-neon", "acp-antigravity-acp/gemini-4-carbon"], auth: ["oauth"], running: true, users: ["main", "scout"], login: "pine acp login antigravity-acp" },
			{ id: "gemini", name: "Gemini CLI", version: "0.34.0", models: ["acp-gemini/default"], auth: ["oauth"], running: false, users: [], login: "pine acp login gemini", signIn: "Authentication required" },
		],
	},
	"/schedules": schedules,
	// The files for all agents, under the list on the Agents page: one written, two still empty.
	"/shared": [
		{ name: "AGENTS.md", about: "Traits and behaviour for all agents: how every agent is to be and to act.", text: "Answer in English, briefly.\n" },
		{ name: "TOOLS.md", about: "Tooling for all agents: defaults and preferences for the tools, and other technical details of your setup.", text: "" },
		{ name: "USER.md", about: "What every agent knows about you.", text: "" },
	],
	"/storage": {
		total: 42_500_000,
		agents: [
			{ id: "main", conversations: 12_000_000, runs: 2_500_000, workspace: 8_000_000, scratch: 1_200_000, caches: 4_000_000, trash: 500_000, home: 1_000_000 },
			{ id: "scout", conversations: 3_000_000, runs: 800_000, workspace: 2_500_000, scratch: 0, caches: 2_000_000, trash: 0, home: 200_000 },
		],
		pine: { database: 2_400_000, log: 900_000, media: 1_000_000, snapshots: 400_000, sources: 100_000 },
		orphans: [],
	},
	"/catalogs": {
		catalogs: [
			{
				id: "pmndre",
				name: "Pine Official Agents",
				source: "https://github.com/pmndre/pine-agents.git",
				builtin: true,
				enabled: true,
				commit: "8b6851f9c2e3a4b5d6e7f8091a2b3c4d5e6f7a8b",
				refreshedAt: new Date(Date.now() - 4 * 60_000).toISOString(),
				entries: [
					{
						name: "pine-social",
						description: "Drafts and publishes release announcements and reels for X, LinkedIn, and YouTube.",
						version: "1.0.0",
						source: "./agents/pine-social",
						sourceType: "local",
						kind: "agent",
						skills: ["release-announcement"],
						mcpServers: ["r2-upload"],
						requiredEnv: ["GITHUB_TOKEN", "LINKEDIN_TOKEN", "YOUTUBE_CLIENT_ID"],
					},
					{
						name: "ops-hygiene",
						description: "Audits daemon status, logs, and scheduled maintenance tasks.",
						version: "1.0.0",
						source: "./agents/ops-hygiene",
						sourceType: "local",
						kind: "agent",
						skills: ["daemon-hygiene"],
						mcpServers: [],
						requiredEnv: [],
					},
				],
			},
			{
				id: "stackone",
				name: "StackOne Agent Plugins",
				source: "https://github.com/StackOneHQ/agent-plugins.git",
				enabled: true,
				commit: "a4f91c23d4e5f6a7b8c9d0e1f2a3b4c5d6e7f809",
				refreshedAt: new Date(Date.now() - 60 * 60_000).toISOString(),
				entries: [
					{
						name: "bigquery-toolkit",
						description: "Read-only BigQuery SQL queries and table schema inspection.",
						version: "1.0.0",
						source: "./plugins/bigquery-toolkit",
						sourceType: "local",
						kind: "plugin",
						skills: ["bq-query-runner", "bq-schema-inspector"],
						mcpServers: ["bigquery-mcp"],
						requiredEnv: ["BIGQUERY_PROJECT_ID"],
					},
				],
			},
		] satisfies CatalogView[],
	},
};

window.pine.call = async (_method, url) => (url in answers ? { ok: true, status: 200, data: answers[url] } : { ok: false, status: 404, data: { error: `no stand-in for ${url}` } });

function Tab({ section, agent, local = true, width = "max-w-250" }: { section: string; agent?: string; local?: boolean; width?: string }) {
	// What the bridge's `state()` says: false under a bridge with no "this computer" (a phone, a browser).
	store.local = local;
	store.section = section;
	store.settingsAgent = agent;
	store.agents = agents;
	return (
		<div className={`flex h-180 w-full ${width}`}>
			<Settings />
		</div>
	);
}

const meta = {
	component: Tab,
	parameters: { layout: "padded" },
	// What a story sets on the store is put back after it: the next story starts from the store as it was.
	beforeEach: () => {
		const { local, opened, service, prefs, connected, section, settingsAgent, agents, openHosts, canPair, canAddHost, serviceHost, machinesChosen } = store;
		return () => void Object.assign(store, { local, opened, service, prefs, connected, section, settingsAgent, agents, openHosts, canPair, canAddHost, serviceHost, machinesChosen });
	},
} satisfies Meta<typeof Tab>;

/** Nothing of a local machine on the page: no row for it, no "This Mac" or "This computer", nothing to use or set up there. */
async function noLocalMachine(root: HTMLElement) {
	await expect(root.querySelector('[data-environment="local"]')).toBeNull();
	await expect(within(root).queryAllByText(/This (Mac|computer)|Use this (Mac|computer)|Setting up pine/)).toHaveLength(0);
}
export default meta;
type Story = StoryObj<typeof meta>;

/** pine's own settings: the version and home, a note on the setup, and a control of each kind. */
export const General: Story = { args: { section: "general" } };

/** The desktop rail and the full set of macOS appearance controls. */
export const GeneralWide: Story = {
	args: { section: "general", width: "max-w-320" },
	beforeEach: ({ globals }) => {
		const { platform, windowAppearance, themes, theme } = store;
		store.platform = "darwin";
		store.windowAppearance = { active: true, live: true };
		store.themes = THEMES;
		store.theme = globals.theme;
		answers["/overview"] = { ...overview, warnings: [] };
		return () => {
			answers["/overview"] = overview;
			Object.assign(store, { platform, windowAppearance, themes, theme });
		};
	},
};

/** Narrow / mobile layout matching Manual.tsx: top search + grouped section Select dropdown. */
export const GeneralMobile: Story = {
	args: { section: "general", width: "max-w-96" },
	play: async ({ canvas }) => {
		await expect(await canvas.findByRole("combobox", { name: "Settings section" })).toBeVisible();
	},
};

/** General while pine has not answered yet: a skeleton card for the overview and skeleton groups for the settings, no Pulse. */
export const GeneralLoading: Story = {
	args: { section: "general" },
	beforeEach: () => {
		const call = window.pine.call;
		// The overview and the settings never answer: the page stays on its first load.
		window.pine.call = (method, url) => (url === "/overview" || url === "/settings" ? new Promise(() => {}) : call(method, url));
		return () => void (window.pine.call = call);
	},
	play: async ({ canvasElement, canvas, userEvent }) => {
		await userEvent.click(await canvas.findByRole("tab", { name: "Agent defaults" }));
		await expect(canvasElement.querySelector("[data-slot=settings-overview-skeleton]")).not.toBeNull();
		await expect(canvasElement.querySelectorAll("[data-slot=settings-group-skeleton]").length).toBeGreaterThan(0);
		await expect(canvasElement.querySelectorAll("[data-slot=settings-page] [data-slot=pulse]")).toHaveLength(0);
	},
};

/** The list of agents, each a row to open: main, its mode, its model and workspace. */
export const Agents: Story = { args: { section: "agents" } };

/** One agent's page: at the top its avatar in its color (coral), which opens the color, and its name, which renames it; then its model, mode, tools and files. */
export const AgentPage: Story = { args: { section: "agents", agent: "scout" } };

/** A catalog-installed agent shows its discreet Source row with sync status and chat launch actions under Conversations & workspace. */
export const AgentPageCatalogOrigin: Story = { args: { section: "agents", agent: "pine-social" } };

/** Extensions: those for all agents with their versions, the agents' own, and what pi has that pine does not, each with Install. */
export const Extensions: Story = { args: { section: "extensions" } };

/** Shared MCP servers, web search settings and links to each agent’s own servers. */
export const McpServers: Story = { args: { section: "mcp" } };

/** Providers, expanded local servers with per-model limits, and the default model. */
export const Models: Story = {
	args: { section: "models" },
	play: async ({ canvas, canvasElement, userEvent }) => {
		await userEvent.click(await canvas.findByRole("button", { name: /^local\b/ }));
		await userEvent.click(canvas.getByRole("button", { name: /^studio\b/ }));
		const local = (await canvas.findByText("qwen3-coder")).closest("[data-server]");
		await expect(local).toHaveAttribute("data-server", "local");
		local?.scrollIntoView({ block: "center" });
		await expect(canvasElement.querySelectorAll('[data-server="local"] [data-model]')).toHaveLength(3);
		await expect(within(canvasElement).getByText("66k context · text only · can reason")).toBeInTheDocument();
		// Each model says its number: one has its own, the others what holds everywhere. No number for a whole server.
		await expect(canvasElement.querySelector('[data-setting^="server-runs:"]')).toBeNull();
		await expect(canvasElement.querySelector('[data-setting="model-runs:studio/glm-5.3"] [data-slot=select-trigger]')).toHaveTextContent("Pine default (8)");
		await expect(canvasElement.querySelector('[data-setting="model-runs:local/gemma-4-vision"] [data-slot=select-trigger]')).toHaveTextContent("1 at a time");
		await expect(canvasElement.querySelector('[data-setting="model-runs:local/qwen3-coder"] [data-slot=select-trigger]')).toHaveTextContent("Pine default (8)");
		await userEvent.click(await canvas.findByRole("button", { name: /^Claude/ }));
		await expect(canvas.getByRole("checkbox", { name: /claude-opus/ })).not.toBeChecked();
		await expect(canvas.getByRole("checkbox", { name: /claude-sonnet/ })).toBeChecked();
		await expect(canvas.getAllByRole("checkbox", { name: "Show all" }).length).toBeGreaterThan(0);
		await expect(canvas.getByRole("checkbox", { name: /gemma-4-vision/ })).not.toBeChecked();
	},
};

/** Models › Coding agents (ACP): signed-in and unsigned vendor CLIs, plus the explanation of why ACP exists. */
export const ModelsAcp: Story = {
	args: { section: "models" },
	play: async ({ canvas, canvasElement, userEvent }) => {
		await userEvent.click(await canvas.findByRole("tab", { name: "Coding agents (ACP)" }));
		await expect(await canvas.findByText("What is this for?")).toBeVisible();
		await expect(await canvas.findByText("Claude Agent")).toBeVisible();
		const claude = canvasElement.querySelector('[data-acp="claude-acp"]') as HTMLElement;
		await expect(within(claude).getByText("signed in")).toBeVisible();
		await expect(within(claude).queryByRole("button", { name: "Sign in" })).toBeNull();
		const gemini = canvasElement.querySelector('[data-acp="gemini"]') as HTMLElement;
		await expect(within(gemini).getByText("not signed in")).toBeVisible();
		await expect(within(gemini).getByRole("button", { name: "Sign in" })).toBeVisible();
		await expect(within(gemini).getByText("Gemini CLI needs a sign-in")).toBeVisible();
		await userEvent.click(within(claude).getByRole("button", { name: "Claude Agent" }));
		await expect(within(claude).getByRole("checkbox", { name: /haiku/ })).not.toBeChecked();
		await expect(within(claude).getByRole("checkbox", { name: /sonnet/ })).toBeChecked();
		await expect(within(claude).getByRole("checkbox", { name: "Show all" })).toBeVisible();
	},
};

/** Safety & Limits: approval gates, taint rules, concurrency limits, and timeouts. */
export const Safety: Story = { args: { section: "safety" } };

/** Storage: disk usage breakdown, abandoned worktrees, and automatic cleanup rules. */
export const Storage: Story = {
	args: { section: "storage" },
	beforeEach: () => {
		const call = window.pine.call;
		let orphans = [
			{ path: "/Users/me/dev/pine/.pine/worktrees/smxl3clop", branch: "pine/smxl3clop", repo: "/Users/me/dev/pine", bytes: 1_400_000_000 },
			{ path: "/Users/me/dev/pine/.pine/worktrees/smxqnfmzo", branch: "pine/smxqnfmzo", repo: "/Users/me/dev/pine", bytes: 21_000_000 },
			{ path: "/Users/me/dev/pine/.pine/worktrees/smxl39hpg", branch: "pine/smxl39hpg", repo: "/Users/me/dev/pine", bytes: 40_000_000 },
			{ path: "/Users/me/dev/pine/.pine/worktrees/smxlyk9cc", branch: "pine/smxlyk9cc", repo: "/Users/me/dev/pine", bytes: 20_000_000 },
		];
		window.pine.call = async (method, url, body) => {
			if (url === "/storage") return { ok: true, status: 200, data: { ...(answers["/storage"] as Record<string, unknown>), orphans } };
			if (method === "POST" && url === "/worktrees/remove") {
				const req = body as { path?: string; how?: "fold" | "discard" } | undefined;
				const match = orphans.find((o) => o.path === req?.path);
				orphans = orphans.filter((o) => o.path !== req?.path);
				return { ok: true, status: 200, data: req?.how === "fold" && match ? { branch: match.branch } : {} };
			}
			return call(method, url, body);
		};
		return () => void (window.pine.call = call);
	},
};

/** The search at the top of the navigation, with words typed: what fits in place of the page, best first, and the pages with nothing that fits faded. */
export const Search: Story = {
	args: { section: "general" },
	play: async ({ canvas, userEvent }) => {
		await userEvent.type(await canvas.findByRole("searchbox", { name: "Search Settings" }), "mode");
		await canvas.findByText("“mode”");
		await expect(await canvas.findByText("General › Agent defaults · How much an agent asks, and how far it reaches.")).toBeVisible();
	},
};

/** Words that fit nothing in Settings. */
export const SearchFindsNothing: Story = {
	args: { section: "general" },
	play: async ({ canvas, userEvent }) => {
		await userEvent.type(await canvas.findByRole("searchbox", { name: "Search Settings" }), "zzqqxx");
		await canvas.findByText("No matches in Settings");
	},
};

/** This computer and two machines added over SSH, the app on one of them: in use there, Use and Forget on the others. */
export const Environments: Story = {
	args: { section: "pair" },
	render: (args) => {
		store.prefs = { ...store.prefs, hosts: ["me@build-box", "studio"], use: "me@build-box" };
		store.service = { status: "ready", mode: "on build-box", started: false, home: "build-box:~/.pine", version: "0.23.0", from: "ssh me@build-box", host: "me@build-box", label: "build-box" };
		store.connected = true;
		store.openHosts = ["me@build-box"];
		return <Tab {...args} />;
	},
};

/** Multi-window Pair: studio is open in another window (badge shown), every row offers Open in new window, and Forget asks before closing that window. */
export const EnvironmentsMultiWindow: Story = {
	args: { section: "pair" },
	render: (args) => {
		store.prefs = { ...store.prefs, hosts: ["me@build-box", "studio"], use: "me@build-box" };
		store.service = { status: "ready", mode: "on build-box", started: false, home: "build-box:~/.pine", version: "0.23.0", from: "ssh me@build-box", host: "me@build-box", label: "build-box" };
		store.connected = true;
		store.openHosts = ["me@build-box", "studio"];
		return <Tab {...args} />;
	},
	play: async ({ canvasElement, userEvent }) => {
		const studio = canvasElement.querySelector('[data-environment="studio"]') as HTMLElement;
		await expect(within(studio).getByText("in another window")).toBeVisible();
		await expect(canvasElement.querySelectorAll('[data-slot="open-in-new-window"]')).toHaveLength(3);
		await userEvent.click(within(studio).getByRole("button", { name: "Forget" }));
		const confirm = await within(document.body).findByRole("button", { name: "Close the window and forget" });
		await waitFor(() => expect(confirm).toBeVisible());
	},
};

/** Events › Schedules: what a schedule is, then each schedule said as When and Then, with New schedule. */
export const ScheduleList: Story = {
	args: { section: "events" },
	render: () => {
		store.agents = agents;
		return (
			<div className="flex w-full max-w-250 flex-col gap-6">
				<Schedules />
				{/* A row opens in the app's one dialog, which App.tsx holds. */}
				<ThingDialog />
			</div>
		);
	},
};

/** The form for a new schedule as it opens: When (set times, an interval, once), Then whom it wakes with what task, a name. */
export const NewScheduleForm: Story = {
	args: { section: "events" },
	render: () => {
		store.agents = agents;
		return (
			<Dialog open>
				<SettingsDialog className="sm:max-w-2xl"><NewSchedule made={() => {}} /></SettingsDialog>
			</Dialog>
		);
	},
};

/** Events › Routes: when a route is needed at all, then each route said as When and Then, with New route. */
export const RouteList: Story = {
	args: { section: "events" },
	render: () => {
		store.agents = agents;
		return (
			<div className="flex w-full max-w-250 flex-col gap-6">
				<Routes />
				{/* A row opens in the app's one dialog, which App.tsx holds. */}
				<ThingDialog />
			</div>
		);
	},
};

/** The form for a new route as it opens: When (a topic, an optional condition, how often), Then waking an agent, a name. */
export const NewRouteWake: Story = {
	args: { section: "events" },
	render: () => {
		store.agents = agents;
		return (
			<Dialog open>
				<SettingsDialog className="sm:max-w-2xl"><NewRoute made={() => {}} /></SettingsDialog>
			</Dialog>
		);
	},
};

/** The same form with Then set to Ask a model: the question, its instructions, the model and the topic its answer goes out on. */
export const NewRouteAsk: Story = {
	args: { section: "events" },
	render: () => {
		store.agents = agents;
		return (
			<Dialog open>
				<SettingsDialog className="sm:max-w-2xl"><NewRoute made={() => {}} does="ask" /></SettingsDialog>
			</Dialog>
		);
	},
	// The dialog scrolls at half the window's height: what this story is about begins at Then.
	play: async () => {
		await new Promise(requestAnimationFrame);
		const viewport = document.querySelector("[data-slot=dialog-content] [data-slot=scroll-area-viewport]");
		const then = [...document.querySelectorAll("[data-slot=dialog-content] legend")].find((l) => l.textContent === "Then");
		if (viewport && then) viewport.scrollTop += then.getBoundingClientRect().top - viewport.getBoundingClientRect().top;
	},
};

/** The same form with Then set to Make a decision: the question, how it is answered, what of the event is judged, who decides (the models and a source that decides), the answer's name and topic. */
export const NewRouteDecide: Story = {
	args: { section: "events" },
	render: () => {
		store.agents = agents;
		return (
			<Dialog open>
				<SettingsDialog className="sm:max-w-2xl"><NewRoute made={() => {}} does="decide" /></SettingsDialog>
			</Dialog>
		);
	},
	play: NewRouteAsk.play,
};

// The client's own SSH key, as a bridge with an SSH of its own gives it (the mobile and the web bridge) (the desktop's bridge has none, and shows no row for it).
window.pine.deviceKey = async () => ({ key: "ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIGq3lYcVb0mXkJ2yq8rV6tZsP4dW1nE9fKcH7uR2aB3m pine-android", copy: async () => {}, share: async () => {} });

/** A bridge with no local machine (a phone's, a browser's): only the machines added, no row for this computer, nothing about a port of it or its terminal, and the client's key to copy or share. */
export const EnvironmentsWithoutLocal: Story = {
	args: { section: "pair", local: false },
	render: Environments.render,
	play: async ({ canvasElement, canvas }) => {
		await canvas.findByText("This device's key");
		await expect(canvasElement.querySelector('[data-environment="me@build-box"]')).not.toBeNull();
		await noLocalMachine(canvasElement);
	},
};

const PAIRED_HOST = "paired:q1w2e3r4t5y6u7i8o9p0a1s2d3f4g5h6j7k8l9z0x-_";

/** A browser connected to a paired computer: once open (`opened: true`), Settings > Environments keeps `<PairHowTo />` and the SSH link visible alongside the connected row. */
export const EnvironmentsPaired: Story = {
	args: { section: "pair", local: false },
	render: (args) => {
		store.prefs = { ...store.prefs, hosts: [PAIRED_HOST], use: PAIRED_HOST, names: { [PAIRED_HOST]: "Studio Mac" } };
		store.service = { status: "ready", mode: "on Studio Mac", started: false, home: "Studio Mac:~/.pine", version: "0.38.0", from: "paired Studio Mac", host: PAIRED_HOST, label: "Studio Mac" };
		store.opened = true;
		store.connected = true;
		store.canPair = true;
		store.canAddHost = true;
		store.serviceHost = "pine-main.drcmda.workers.dev";
		return <Tab {...args} />;
	},
	play: async ({ canvasElement }) => {
		await expect(canvasElement.querySelector(`[data-environment="${PAIRED_HOST}"] [data-slot="badge"]`)).toHaveTextContent("in use");
		await expect(canvasElement.querySelector('[data-slot="pair-how-to"]')).not.toBeNull();
		await expect(canvasElement.querySelector('[data-slot="ssh-instead"]')).not.toBeNull();
		await noLocalMachine(canvasElement);
	},
};

const fingerprint = "SHA256:Xv2k0yq3pZ8bW9cQm1sT4uE7rN6aL5dH2fJ0gK3iO8Y";
const trusted = fn();

/** A machine met for the first time, under a bridge that keeps host keys of its own: its row shows the host key's fingerprint and Trust this key, the owner's yes to exactly that one. */
export const EnvironmentsHostKeyToConfirm: Story = {
	args: { section: "pair", local: false },
	render: (args) => {
		store.prefs = { ...store.prefs, hosts: ["me@build-box", "studio"], use: "me@build-box" };
		store.service = { status: "error", kind: "ssh", host: "me@build-box", fingerprint, changed: false, message: `This device does not know me@build-box yet. Its host key's fingerprint is ${fingerprint}. If that is what the machine shows, trust it and connect.` };
		store.connected = false;
		return <Tab {...args} />;
	},
	beforeEach: () => {
		trusted.mockClear();
		window.pine.trustHostKey = trusted;
		return () => void delete (window.pine as Partial<typeof window.pine>).trustHostKey;
	},
	play: async ({ canvasElement, userEvent }) => {
		const row = canvasElement.querySelector<HTMLElement>('[data-environment="me@build-box"]')!;
		await expect(row.querySelector('[data-slot="host-key-fingerprint"]')).toHaveTextContent(fingerprint);
		// At a phone's width the three buttons go below the text instead of squeezing it into a column.
		await expect(row.querySelector('[data-slot="item-content"]')!.getBoundingClientRect().width).toBeGreaterThan(row.getBoundingClientRect().width / 2);
		await expect(canvasElement.querySelector('[data-environment="studio"] [data-slot="trust-host-key"]')).toBeNull();
		await userEvent.click(row.querySelector<HTMLElement>('[data-slot="trust-host-key"]')!);
		await expect(trusted).toHaveBeenCalledTimes(1);
		await expect(trusted).toHaveBeenCalledWith("me@build-box", fingerprint);
		await noLocalMachine(canvasElement);
	},
};

/** General under a bridge with no local machine: the theme, the agent accent, notifications and the pine in use, without what only this computer has (its home folder, Keep running, Restart, the pine command, the browser build, the Electron version). */
export const AppWithoutLocal: Story = {
	args: { section: "general", local: false },
	play: async ({ canvasElement, canvas }) => {
		await canvas.findByText("Theme");
		await noLocalMachine(canvasElement);
	},
};

// The app's preferences as the main process keeps them: what is set is answered back, as `pine:prefs` does.
window.pine.prefs = async (change) => ({ ...store.prefs, ...change });
// `pine` for a terminal, as General asks about it on this computer: not set up. (Without this the stand-in's answer
// is a function and no promise, and the page of every story with a local machine throws.)
window.pine.command = async () => ({ state: "none", text: "" });

/** Export agent tab: configure format, version, workspace files, fine-grained skills/MCP/automations, and live required env vars. */
export const ExportAgent: Story = {
	args: { section: "agents" },
	beforeEach: () => {
		const prev = window.pine.call;
		window.pine.call = async (method, url, body) => {
			if (method === "GET" && url === "/agents/pine-social/export") {
				return {
					ok: true,
					status: 200,
					data: {
						agentId: "pine-social",
						filename: "pine-social.pine-agent.zip",
						description: "Publishes release reels and announcements.",
						workspaceFiles: [
							{ name: "AGENTS.md", exists: true, bytes: 3480, required: true, defaultIncluded: true },
							{ name: "SOUL.md", exists: true, bytes: 1840, required: false, defaultIncluded: true },
							{ name: "TOOLS.md", exists: true, bytes: 920, required: false, defaultIncluded: true },
							{ name: "MEMORY.md", exists: true, bytes: 4300, required: false, defaultIncluded: false },
						],
						skills: ["pr-reel", "release-notes"],
						mcpServers: [
							{ name: "github", requiredEnv: ["GITHUB_TOKEN"] },
							{ name: "linear", requiredEnv: ["LINEAR_API_KEY"] },
						],
						automations: [
							{ kind: "source", name: "pr-merged", requiredEnv: [] },
							{ kind: "route", name: "reel-trigger", requiredEnv: [] },
							{ kind: "schedule", name: "weekly-recap", requiredEnv: ["X_API_TOKEN"] },
						],
						defaults: {
							model: "anthropic/claude-sonnet",
							mode: "auto",
							thinking: "medium",
							toolCount: 8,
						},
					},
				};
			}
			return prev(method, url, body);
		};
		return () => void (window.pine.call = prev);
	},
	render: () => (
		<div className="mx-auto flex w-full max-w-2xl flex-col gap-6 p-4">
			<AgentExportTab agent={{ id: "pine-social" }} />
		</div>
	),
	play: async ({ userEvent }) => {
		const body = within(document.body);
		await expect(body.getByRole("button", { name: /Export \.zip/i })).toBeInTheDocument();
		await userEvent.click(await body.findByRole("button", { name: /Customize contents/i }));
		const toolsCheckbox = await body.findByLabelText("TOOLS.md");
		const memoryCheckbox = await body.findByLabelText("MEMORY.md");
		await expect(toolsCheckbox).toHaveAttribute("aria-checked", "true");
		await expect(memoryCheckbox).toHaveAttribute("aria-checked", "false");
		await expect(body.getByText("LINEAR_API_KEY")).toBeInTheDocument();
		await userEvent.click(body.getByLabelText("linear"));
		await waitFor(async () => {
			await expect(body.queryByText("LINEAR_API_KEY")).toBeNull();
		});
		await userEvent.click(memoryCheckbox);
		await expect(document.body.querySelector("[data-find=agent-export-memory-warning]")).not.toBeNull();
		await userEvent.type(body.getByLabelText(/Extra workspace files/i), "templates/brief.md");
		await userEvent.click(body.getByRole("button", { name: "Add" }));
		await expect(body.getByText("templates/brief.md")).toBeInTheDocument();
	},
};

/** Import agent tab: paste a bundle source, preview skills, MCP servers, disabled automations, and missing .env variables inline. */
export const ImportAgent: Story = {
	args: { section: "agents" },
	beforeEach: () => {
		const prev = window.pine.call;
		window.pine.call = async (method, url, body) => {
			if (method === "POST" && url === "/agents/import") {
				const req = (body ?? {}) as { id?: string; dryRun?: boolean; env?: Record<string, string> };
				const disabled = { sources: ["release-feed"], routes: ["notify-release"], schedules: ["weekly-digest"] };
				const missingEnv = req.env?.R2_API_KEY ? [] : ["R2_API_KEY"];
				return {
					ok: true,
					status: 200,
					data: {
						id: req.id || "pine-social",
						description: "Publishes release reels and announcements.",
						version: "1.0.0",
						workspace: "/Users/owner/.pine/agents/pine-social/workspace",
						skills: ["pr-reel", "release-notes"],
						mcpServers: ["github", "r2-upload"],
						requiredEnv: ["GITHUB_TOKEN", "R2_API_KEY"],
						missingEnv,
						automations: disabled,
						disabledItems: disabled,
						dryRun: req.dryRun === true,
					},
				};
			}
			return prev(method, url, body);
		};
		return () => void (window.pine.call = prev);
	},
	render: () => (
		<div className="mx-auto flex w-full max-w-2xl flex-col gap-6 p-4">
			<ImportAgentTab imported={fn()} />
		</div>
	),
	play: async ({ userEvent }) => {
		const body = within(document.body);
		await userEvent.type(await body.findByLabelText("Search agents or paste a source"), "https://github.com/pmndre/pine-social-bundle");
		await userEvent.click(await body.findByRole("button", { name: "Preview" }));
		await waitFor(async () => {
			await expect(document.body.querySelector("[data-find=agent-import-preview]")).not.toBeNull();
		});
		const secretInput = await body.findByLabelText("R2_API_KEY");
		await expect(secretInput).toHaveAttribute("type", "password");
		await expect(body.getByRole("button", { name: "Import pine-social" })).toBeInTheDocument();
	},
};

function mockCatalogCalls() {
	const prev = window.pine.call;
	window.pine.call = async (method, url, body) => {
		if (method === "GET" && url === "/catalogs/p2p") {
			const scoutEntry = {
				sourceKind: "peer",
				sourceId: "mm",
				sourceName: "mm",
				hostName: "mm",
				peerId: "peer-mm-1234",
				online: true,
				canInvoke: true,
				agentId: "scout",
				exportable: true,
				card: {
					name: "scout",
					description: "Runs fast web & repo research tasks over isolated WebRTC A2A.",
					version: "0.22.2",
					supportedInterfaces: [
						{
							url: "pine-p2p://peer-mm-1234/scout",
							protocolBinding: "PINE_WEBRTC_JSONRPC",
							protocolVersion: "1.0",
						},
					],
					capabilities: {
						streaming: true,
						pushNotifications: false,
						stateTransitionHistory: true,
						extensions: [
							{
								uri: "https://pmndre.dev/pine/a2a/exportable-bundle/v1",
								description: "Exposes a secret-free Agent Plugins 1.1.0 bundle for local cloning over PeerChannel.",
							},
						],
					},
					defaultInputModes: ["text/plain"],
					defaultOutputModes: ["text/plain", "application/json"],
					skills: [
						{ id: "web-research", name: "web-research", description: "Search docs and summarize", tags: ["skill", "research"] },
					],
				},
			};
			return {
				ok: true,
				status: 200,
				data: {
					sources: [
						{
							kind: "peer",
							id: "mm",
							name: "mm",
							hostName: "mm",
							peerId: "peer-mm-1234",
							online: true,
							canInvoke: true,
							refreshedAt: Date.now() - 12_000,
							entries: [scoutEntry],
						},
					],
					entries: [scoutEntry],
				},
			};
		}
		if (method === "POST" && url === "/catalogs/p2p/refresh") {
			return window.pine.call("GET", "/catalogs/p2p");
		}
		if (method === "POST" && url === "/catalogs/p2p/invoke") {
			return {
				ok: true,
				status: 200,
				data: {
					task: {
						id: "task-a2a-01",
						contextId: "ctx-01",
						status: { state: "TASK_STATE_COMPLETED", timestamp: new Date().toISOString() },
						metadata: { agent: "scout" },
						artifacts: [
							{
								artifactId: "art-01",
								name: "response",
								parts: [
									{ text: "Found **3 relevant releases** on GitHub." },
									{ data: { latest: "v0.22.2", count: 3 }, mediaType: "application/json" },
									{ url: "https://github.com/pmndre/pine/releases", filename: "releases.html", mediaType: "text/html" },
								],
							},
						],
					},
				},
			};
		}
		if (method === "POST" && url === "/catalogs/p2p/clone") {
			const req = (body ?? {}) as { id?: string; dryRun?: boolean; env?: Record<string, string> };
			return {
				ok: true,
				status: 200,
				data: {
					id: req.id || "scout",
					description: "Runs fast web & repo research tasks over isolated WebRTC A2A.",
					version: "1.0.0",
					workspace: "/Users/owner/.pine/agents/scout/workspace",
					skills: ["web-research"],
					mcpServers: [],
					requiredEnv: [],
					missingEnv: [],
					automations: { sources: [], routes: [], schedules: [] },
					dryRun: req.dryRun === true,
					sourceKind: "peer",
					sourceId: "mm",
					remoteAgent: "scout",
					sha256: "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855",
					bytes: 4280,
				},
			};
		}
		if (method === "POST" && url === "/catalogs/pmndre/install") {
			const req = (body ?? {}) as { plugin?: string; id?: string; dryRun?: boolean; env?: Record<string, string> };
			const missingEnv = ["LINKEDIN_TOKEN", "YOUTUBE_CLIENT_ID"].filter((k) => !req.env?.[k]);
			return {
				ok: true,
				status: 200,
				data: {
					mode: "agent",
					catalog: "pmndre",
					plugin: req.plugin || "pine-social",
					provenance: {
						catalog: "pmndre",
						source: "https://github.com/pmndre/pine-agents.git",
						plugin: req.plugin || "pine-social",
						version: "1.0.0",
						commit: "8b6851f9c2e3a4b5d6e7f8091a2b3c4d5e6f7a8b",
						importedAt: new Date().toISOString(),
						kind: "agent",
					},
					result: {
						id: req.id || "pine-social",
						description: "Drafts and publishes release announcements and reels for X, LinkedIn, and YouTube.",
						version: "1.0.0",
						workspace: "/Users/owner/.pine/agents/pine-social/workspace",
						skills: ["release-announcement"],
						mcpServers: ["r2-upload"],
						requiredEnv: ["GITHUB_TOKEN", "LINKEDIN_TOKEN", "YOUTUBE_CLIENT_ID"],
						missingEnv,
						disabledItems: { sources: ["release-feed"], routes: ["notify-release"], schedules: [] },
						dryRun: req.dryRun === true,
					},
				},
			};
		}
		if (method === "POST" && url === "/catalogs/stackone/install") {
			const req = (body ?? {}) as { plugin?: string; mode?: "agent" | "attach"; id?: string; agentId?: string; dryRun?: boolean; env?: Record<string, string> };
			const missingEnv = req.env?.BIGQUERY_PROJECT_ID ? [] : ["BIGQUERY_PROJECT_ID"];
			if (req.mode === "agent") {
				return {
					ok: true,
					status: 200,
					data: {
						mode: "agent",
						catalog: "stackone",
						plugin: req.plugin || "bigquery-toolkit",
						provenance: {
							catalog: "stackone",
							source: "https://github.com/StackOneHQ/agent-plugins.git",
							plugin: req.plugin || "bigquery-toolkit",
							version: "1.0.0",
							commit: "a4f91c23d4e5f6a7b8c9d0e1f2a3b4c5d6e7f809",
							importedAt: new Date().toISOString(),
							kind: "plugin",
						},
						result: {
							id: req.id || "bigquery-toolkit",
							description: "Read-only BigQuery SQL queries and table schema inspection.",
							version: "1.0.0",
							workspace: "/Users/owner/.pine/agents/bigquery-toolkit/workspace",
							skills: ["bq-query-runner", "bq-schema-inspector"],
							mcpServers: ["bigquery-mcp"],
							requiredEnv: ["BIGQUERY_PROJECT_ID"],
							missingEnv,
							disabledItems: { sources: [], routes: [], schedules: [] },
							dryRun: req.dryRun === true,
						},
					},
				};
			}
			return {
				ok: true,
				status: 200,
				data: {
					mode: "attach",
					catalog: "stackone",
					plugin: req.plugin || "bigquery-toolkit",
					provenance: {
						catalog: "stackone",
						source: "https://github.com/StackOneHQ/agent-plugins.git",
						plugin: req.plugin || "bigquery-toolkit",
						version: "1.0.0",
						commit: "a4f91c23d4e5f6a7b8c9d0e1f2a3b4c5d6e7f809",
						importedAt: new Date().toISOString(),
						kind: "plugin",
					},
					result: {
						agentId: req.agentId || "main",
						plugin: req.plugin || "bigquery-toolkit",
						version: "1.0.0",
						description: "Read-only BigQuery SQL queries and table schema inspection.",
						skills: ["bq-query-runner", "bq-schema-inspector"],
						mcpServers: ["bigquery-mcp"],
						requiredEnv: ["BIGQUERY_PROJECT_ID"],
						missingEnv,
						dryRun: req.dryRun === true,
					},
				},
			};
		}
		return prev(method, url, body);
	};
	return () => void (window.pine.call = prev);
}

/** Settings > Agents > Import / Browse drill-down: complete agents only, partial skills/tools quietly noted. */
export const CatalogsBrowse: Story = {
	args: { section: "agents" },
	beforeEach: mockCatalogCalls,
	play: async ({ canvasElement, userEvent }) => {
		const root = within(canvasElement);
		await waitFor(async () => {
			await expect(root.getByText("Shared with you")).toBeInTheDocument();
			await expect(root.getByText("scout")).toBeInTheDocument();
		});
		const browseBtn = await root.findByRole("button", { name: /Import \/ Browse/i });
		await userEvent.click(browseBtn);
		await waitFor(async () => {
			await expect(canvasElement.querySelector("[data-find=agent-catalogs]")).not.toBeNull();
			await expect(root.getByText("pine-social")).toBeInTheDocument();
			await expect(root.queryByText("bigquery-toolkit")).toBeNull();
			await expect(root.getByText(/skipped — only complete agents install here/i)).toBeInTheDocument();
		});
	},
};

/** Import / Browse view with the collapsible Sources disclosure expanded. */
export const CatalogsAddSource: Story = {
	args: { section: "agents" },
	beforeEach: mockCatalogCalls,
	render: () => {
		store.agents = agents;
		return (
			<div className="mx-auto flex w-full max-w-2xl flex-col gap-6 p-4">
				<CatalogsTab onOpenAgent={fn()} />
			</div>
		);
	},
	play: async ({ userEvent }) => {
		const body = within(document.body);
		await userEvent.click(await body.findByRole("button", { name: /Sources/i }));
		await waitFor(async () => {
			await expect(document.body.querySelector("[data-find=catalog-add-source]")).not.toBeNull();
		});
		await expect(body.getByRole("button", { name: "Add" })).toBeDisabled();
	},
};

/** Inline install preview for a complete catalog agent with disabled automations and missing .env vars. */
export const CatalogsInstallPineAgent: Story = {
	args: { section: "agents" },
	beforeEach: mockCatalogCalls,
	render: () => {
		store.agents = agents;
		return (
			<div className="mx-auto flex w-full max-w-2xl flex-col gap-6 p-4">
				<CatalogsTab onOpenAgent={fn()} />
			</div>
		);
	},
	play: async ({ userEvent }) => {
		const body = within(document.body);
		await body.findByText("pine-social");
		const installButtons = body.getAllByRole("button", { name: "Install…" });
		await userEvent.click(installButtons[0]);
		await waitFor(async () => {
			await expect(document.body.querySelector("[data-find=catalog-install-preview]")).not.toBeNull();
			await expect(body.getByRole("button", { name: "Install pine-social" })).toBeEnabled();
		});
		const secretInput = await body.findByLabelText("LINKEDIN_TOKEN");
		await expect(secretInput).toHaveAttribute("type", "password");
	},
};

/** Settings > Agents > Shared with you: zero-modal drill-down to clone a shared remote agent. */
export const AgentsSharedP2PClone: Story = {
	args: { section: "agents" },
	beforeEach: mockCatalogCalls,
	play: async ({ canvasElement, userEvent }) => {
		const root = within(canvasElement);
		await root.findByText("scout");
		await userEvent.click(await root.findByRole("button", { name: "Clone" }));
		await waitFor(async () => {
			await expect(canvasElement.querySelector("[data-find=catalog-p2p-clone-panel]")).not.toBeNull();
			await expect(root.getByRole("button", { name: "Clone scout" })).toBeEnabled();
		});
	},
};

/** The theme picker of General: pine's themes, pmndre in force, and a file in the folder that is not a theme. */
export const Theme: Story = {
	args: { section: "general" },
	render: () => {
		store.themes = [...THEMES, { id: "half-done", name: "half-done", problem: 'it names no color for the page: a theme needs "editor.background" and "editor.foreground" in "colors"' } satisfies ThemeEntry];
		store.theme = "pmndre";
		return (
			<div className="w-full max-w-200">
				<ThemePicker />
			</div>
		);
	},
};

/** The entries of the settings' navigation, by their label. */
const entries = (root: HTMLElement) => [...root.querySelectorAll("[data-slot=sidebar-menu-button][data-section]")].map((b) => b.textContent);

/** Pair is always the final entry in the navigation, and Browser access controls appear only when offered. */
async function accessHiddenInPair(root: HTMLElement) {
	await expect(entries(root).slice(-1)).toEqual(["Pair"]);
	await expect(root.querySelector('[data-section="pair"]')).toHaveAttribute("aria-current", "page");
	await expect(root.querySelector('[data-setting="access"]')).toBeNull();
}

/** The local app lists Pair at the end of System and includes Browser access controls inside it. */
export const AccessOffered: Story = {
	args: { section: "pair" },
	beforeEach: () => {
		const access = window.pine.access;
		window.pine.access = async () => ({ enabled: false, visible: true, service: "https://pine.example.workers.dev", openAtLogin: false, status: "off", devices: [] });
		return () => void (window.pine.access = access);
	},
	play: async ({ canvasElement, userEvent }) => {
		await expect(entries(canvasElement).slice(-2)).toEqual(["Storage", "Pair"]);
		await userEvent.click(await within(canvasElement).findByRole("button", { name: /Advanced/i }));
		await expect(within(canvasElement).findByText("Allow remote connections")).resolves.toBeVisible();
	},
};

/** A bridge with no local machine (the web client, a phone): legacy "access" redirects to Pair without Browser access controls. */
export const AccessNotOfferedWithoutLocal: Story = {
	args: { section: "access", local: false },
	play: async ({ canvasElement }) => await accessHiddenInPair(canvasElement),
};

/** The desktop app on another machine's pine: Browser access is this computer's door, so it is hidden inside Pair. */
export const AccessNotOfferedOnAnotherMachine: Story = {
	args: { section: "access" },
	render: Environments.render,
	play: async ({ canvasElement }) => await accessHiddenInPair(canvasElement),
};

/** A bridge that has no calls for Browser access: Pair stays active without Browser access controls. */
export const AccessNotOfferedWithoutBridgeCalls: Story = {
	args: { section: "access" },
	beforeEach: () => {
		(window.pine as unknown as Record<string, unknown>).access = false;
		return () => void delete (window.pine as Partial<typeof window.pine>).access;
	},
	play: async ({ canvasElement }) => await accessHiddenInPair(canvasElement),
};

/** The outline row of the Settings lists: a title with its badges, lines below it, and actions. */
export const SettingsItemDefault: Story = {
	args: { section: "general" },
	render: () => <SettingsItem title="linear" description={["https://mcp.linear.app/mcp", "for main"]} actions={<Button variant="outline" size="sm">Sign in</Button>} />,
};

export const CompactActions: Story = {
	args: { section: "models" },
	render: () => (
		<div className="w-72 max-w-full">
			<SettingsItem
				title="Cloud Agent"
				description="Models: cloud/default"
				actions={<>
					<Button variant="outline" size="sm">Sign in</Button>
					<Button variant="outline" size="sm">Ask for models again</Button>
					<Button variant="ghost" size="sm">Remove</Button>
				</>}
			/>
		</div>
	),
};

/** The same row while its list loads: a bar for the title, bars for the lines, a block for the actions. */
export const SettingsItemSkeleton: Story = {
	args: { section: "general" },
	render: () => <SettingsItem skeleton />,
	play: async ({ canvasElement }) => {
		await expect(canvasElement.querySelector("[data-slot=settings-item-skeleton] [data-slot=skeleton]")).not.toBeNull();
	},
};

/** Nothing the page asks for answers: it stays on its first load, drawn as skeletons, with no Pulse and no "…". */
function neverAnswers(section: string, agent?: string): Story {
	return {
		args: { section, agent },
		beforeEach: () => {
			const call = window.pine.call;
			window.pine.call = () => new Promise(() => {});
			return () => void (window.pine.call = call);
		},
		play: async ({ canvasElement }) => {
			const page = canvasElement.querySelector("[data-slot=settings-page]")!;
			await expect(page.querySelectorAll("[data-slot=skeleton]").length).toBeGreaterThan(0);
			await expect(page.querySelectorAll("[data-slot=pulse], [data-slot=spinner]")).toHaveLength(0);
			// A value still to come is a bar, never an element that says only "…".
			await expect([...page.querySelectorAll("*")].filter((x) => x.textContent?.trim() === "…")).toHaveLength(0);
		},
	};
}

/** Models on its first load: the fallback model, the providers and the own servers as skeleton rows. */
export const ModelsLoading = neverAnswers("models");
/** MCP servers on their first load. */
export const McpLoading = neverAnswers("mcp");
/** Skills on their first load. */
export const SkillsLoading = neverAnswers("skills");
/** Extensions before the list arrived: bars in the shape of its rows. */
export const ExtensionsLoading = neverAnswers("extensions");
/** Events on their first load: sources, schedules and routes as skeleton rows. */
export const EventsLoading = neverAnswers("events");
/** One agent's page while its Overview loads. */
export const AgentPageLoading = neverAnswers("agents", "scout");
/** The shared instructions on their first load. */
export const InstructionsLoading = neverAnswers("instructions");

/** Only some addresses never answer: the rest of the page is drawn, and what waits on them is pending. */
function withholding(section: string, urls: string[]) {
	return {
		args: { section },
		beforeEach: () => {
			const call = window.pine.call;
			window.pine.call = (method, url) => (urls.includes(url) ? new Promise(() => {}) : call(method, url));
			return () => void (window.pine.call = call);
		},
	} satisfies Story;
}

/** MCP servers listed while their states are still asked: each state badge is a bar, not "…". */
export const McpStatesLoading: Story = {
	...withholding("mcp", ["/mcp/states"]),
	play: async ({ canvasElement }) => {
		await within(canvasElement).findByText("linear");
		const rows = canvasElement.querySelectorAll("[data-find^='mcp:']");
		await expect(rows.length).toBe(globalMcp.length);
		// The server turned off says so; the others wait on their state.
		await expect(canvasElement.querySelectorAll("[data-find^='mcp:'] [data-slot=skeleton]")).toHaveLength(globalMcp.filter((x) => x.enabled).length);
	},
};

/** General with its settings drawn while the models are still asked: the model select is pending, not a list of one. */
export const GeneralModelsLoading: Story = {
	...withholding("general", ["/models"]),
	play: async ({ canvasElement, canvas, userEvent }) => {
		await userEvent.click(await canvas.findByRole("tab", { name: "Agent defaults" }));
		const row = await waitFor(() => canvasElement.querySelector('[data-setting-key="defaults.model"]') ?? Promise.reject(new Error("no model row")));
		await expect(row.querySelector("[data-pending]")).not.toBeNull();
		await expect(row.querySelector("[data-slot=select-trigger]")).toBeNull();
	},
};
