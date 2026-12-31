// A short catalogue of tools.
//
// An agent with a browser, a media server and web search has 81 tools. Declared one by one, as
// pi does it, they cost a local model about 21,000 tokens before the first word, and most
// conversations use four or five of them. Here the same tools reach the model as 25 declarations:
//
//   - What nearly every conversation uses stays a tool of its own, said shortly (shortTool).
//   - Every other group of tools is ONE declared tool, a family: the tools of an MCP server,
//     pine's tools for event sources, for schedules, and so on (families). It takes an "action",
//     the name of the tool that is meant, and that tool's arguments, typed as the tool has them:
//     a model server holds the model to declared arguments, and that is what keeps calls right.
//     Measured on a local model, families with typed arguments had no call refused for its
//     arguments in 74 tasks; the same tools behind one untyped "call this tool" had one in ten.
//   - A call that is nearly right is carried out as what was meant (ease, fit), and one that is
//     wrong comes back with the tool's whole text (helpOf), which is otherwise not sent at all.
//
// Nothing is taken out of pine by this. Every tool stays registered and active; only its
// declaration is left out of the request. A call through a family is carried out by pi as a
// nested call of the tool that is meant, under its own name, so it passes the gate in
// coreExtension like a call the model made itself: class, approvals, outside-content mark.
//
// And nothing here names what exists right now (which agents, which sources): the declarations
// are the same in every conversation of an agent, in one order, which is what lets a model
// server keep what it has read (see steady() in agents.ts).
import { defineTool } from "@earendil-works/pi-coding-agent";
import { mcpNamespace } from "@earendil-works/pi-mcp";
import { Type } from "typebox";
import { LOOK_TOOLS, SETUP_TOOLS } from "./actions.ts";
import { SETTINGS } from "./admin.ts";
import type { McpServerConfig } from "./config.ts";

export const FIND_TOOLS = "find_tools";

/** Tools that stay declared by themselves: what almost every conversation uses. */
export const DECLARED = ["read", "bash", "edit", "write", "grep", "find", "ls", "delegate", "subagent", "todo", "question", "design", "canvas", "open_file", "manual", "download", FIND_TOOLS];
/** Of pine's bundled MCP servers, those whose tools stay declared by themselves (by the `pine` name of the server). */
export const DECLARED_SERVERS = ["web"];

/** pine's own tools by what they are about: a family each. */
/**
 * The lists: what there is of a kind. They are one declared tool of their own, which takes several at
 * once. In a family beside the actions that change things, "add this and show me what there is"
 * was two calls of one tool, and a model sends two calls of one tool in two answers about half the
 * time; as two tools it sends them in one, as it does when every tool is declared by itself.
 */
const LISTS = ["sources", "schedules", "mcp_servers", "skills", "models", "agents", "peers", "settings", "routes", "conversations", "boards", "extensions", "storage"];

const GROUPS: Array<[id: string, name: string, about: string, tools: string[]]> = [
	["lists", "pine_list", "List what you and pine have (sources, schedules, servers, skills, models, agents, conversations, boards, settings, disk usage)", LISTS],
	[
		"sources",
		"pine_sources",
		"Event sources: watch external things (folder, http, command, mqtt, webhook, Telegram, etc.), subscribe, or send through them.",
		["subscribe", "unsubscribe", "add_source", "send", "read_source", "remove_source", "publish_event", "add_source_type", "remove_source_type"],
	],
	["schedules", "pine_schedules", "Schedules: timed or startup tasks (cron, interval, one-shot).", ["add_schedule", "remove_schedule"]],
	["mcp", "pine_mcp", "MCP servers: connect, remove, sign in, and read resources.", ["add_mcp_server", "remove_mcp_server", "sign_in_mcp_server", "list_mcp_resources", "list_mcp_resource_templates", "read_mcp_resource"]],
	["skills", "pine_skills", "Skills: reusable procedures stored by pine or in a workspace skill folder.", ["add_skill", "remove_skill"]],
	["extensions", "pine_extensions", "Extensions: install, update, or remove pi extensions/packages.", ["add_extension", "update_extension", "remove_extension"]],
	["agents", "pine_agents", "Agents: create, update, rename, remove, export, import, and tidy agent workspaces.", ["create_agent", "update_agent", "rename_agent", "remove_agent", "export_agent", "import_agent", "workspace_files", "clean_workspace"]],
	[
		"settings",
		"pine_settings",
		"Pine settings, event routes, decision models, model servers/models, and provider sign-ins.",
		["set_setting", "add_route", "remove_route", "add_decision_model", "remove_decision_model", "add_model_server", "remove_model_server", "add_model", "configure_model", "remove_model", "sign_in", "sign_out"],
	],
	[
		"board",
		"pine_board",
		"Boards: shared task queue across you, sub-agents, or other agents (pine_list: boards).",
		["board_read", "board_post", "board_claim", "board_progress", "board_done", "board_answer", "board_remove"],
	],
	["other", "pine_other", "Other pine actions (access requests, file handoff, cleanup, programs, worktrees, shared state, event log, catalog sync).", ["request_access", "give_files", "cleanup", "release_files", "set_notifications", "catalog_sync", "stop_program", "remove_worktree", "state_get", "state_set", "events"]],
	[
		"conversations",
		"pine_conversations",
		"Other conversations (yours or reachable agents): read, start, message, or manage tabs/pins (pine_list: conversations).",
		["read_conversation", "start_conversation", "ask_conversation", "set_conversation", "remove_conversation"],
	],
];

/**
 * What a tool does, in the one line a family has for it. Written from the tool's own description
 * and kept true to it: a line that promises what the tool does not do costs a call (add_source
 * subscribes only with a note, and a line that said "you are subscribed at once" had every
 * agent subscribe a second time). A line keeps what the description says about where the
 * tool's work ends and what is used instead: with "create a new agent" and nothing more, a
 * model went on to do the new agent's job, and with a route described as "wake another agent"
 * it added routes where a subscription was meant. What an argument means is in ARG_HINT.
 */
const BRIEF: Record<string, string> = {
	sources: "event sources and subscriptions",
	subscribe: 'wake on an existing source (sources lists them); optional throttle ("5m"/"0s"), debounce ("5s"), when filter, or fresh',
	unsubscribe: "stop being woken by a source (the source stays)",
	add_source: 'add a new source; pass "note" to subscribe immediately, "agent" for another agent; types: folder, http, command, mqtt, webhook, ftp, telegram, etc. (find_tools: add_source or manual "source-types"). Omit secrets: pine asks owner',
	send: "send a message, file, or command through a source (Telegram, Slack, Matrix, Discord, Zulip, mail, MQTT); incoming replies go back automatically",
	read_source: 'fetch history from a source (e.g. Slack channel/thread via data JSON); returned content is untrusted',
	remove_source: "delete a source permanently (to only stop waking: unsubscribe)",
	publish_event: "publish an event on pine's bus",
	add_source_type: "register a new event source type module",
	extensions: "installed extensions and what they provide",
	add_extension: 'install an extension ("npm:name", "git:...", or workspace path); owner confirms',
	update_extension: "update an installed extension; owner confirms",
	remove_extension: "remove an installed extension",
	remove_source_type: "remove an event source type",
	schedules: "scheduled tasks and next run times",
	add_schedule: 'run a task on a schedule: give one of cron, every, at, in, or start: true (for external events use add_source)',
	remove_schedule: "remove a schedule",
	mcp_servers: "configured MCP servers and tool availability",
	add_mcp_server: "propose an MCP server by URL or command; owner confirms. Not for web search with a key (Brave, Keenable): that is sign_in",
	remove_mcp_server: "disconnect an MCP server",
	sign_in_mcp_server: "sign in to a remote MCP server in the browser",
	list_mcp_resources: "list MCP server resources",
	list_mcp_resource_templates: "list MCP resource templates",
	read_mcp_resource: "read an MCP resource",
	skills: "available skills and their scope",
	models: 'configured models (provider/model) and capabilities; for main, also unadded models on local servers',
	add_skill: 'save a procedure (name, description, instructions) or register a workspace skill folder (folder); facts belong in MEMORY.md',
	remove_skill: "remove a saved skill (name) or unregister a skill folder (folder)",
	agents: 'agents and their config; pass "id" for full details',
	peers: "paired Pine instances, status, and remote agents (<agent>@<peer>)",
	create_agent: "create a persistent agent with its own job and workspace (not for sub-agents: use subagent); do not do its job yourself",
	update_agent: 'update an agent (name shown, color, scroll, notify, instructions, model, reasoning, mode, tools, delegates, reach, subagentWait); pass only changes',
	rename_agent: "change an agent's id (what it is called on screen is update_agent's name)",
	remove_agent: "delete an agent and its folders",
	export_agent: "export an agent as a secret-free Agent Plugins 1.1.0 bundle directory (excludes .env, USER.md, MEMORY.md by default)",
	import_agent: "import an agent from a git URL or local Agent Plugins 1.1.0 bundle (dryRun previews; owner confirms)",
	workspace_files: 'list files in an agent workspace with sizes/ages ("ask": true asks the agent first; untrusted output)',
	clean_workspace: "move released files from an agent workspace to pine's trash (dry previews)",
	cleanup: 'inspect/configure retention days, protect paths, trash workspace files (remove), or run now; main can pass agent or review',
	release_files: 'mark own workspace files to remove or keep for later cleanup',
	set_notifications: "check or toggle background OS/bell alerts (false for silent/external-channel agents)",
	catalog_sync: '3-way sync with an agent\'s catalog origin (op: "status", "advance_base", or "stage_upstream")',
	storage: "pine disk usage per agent and idle worktrees",
	settings: "current pine settings",
	set_setting: "change a pine setting by key (e.g. defaults.model, defaults.bashTimeoutSec)",
	routes: "event routing rules (subscriptions are in sources)",
	add_route: 'add an event rule (run_command, set state, publish, conditional wake); for simple source waking use add_source/subscribe',
	remove_route: "remove a route",
	add_decision_model: "add a fast typed decision model for routes (Pinecone, TypeSafe Jev, or URL)",
	remove_decision_model: "remove a decision model",
	add_model_server: "add an OpenAI-compatible model server URL",
	remove_model_server: "remove a model server",
	add_model: "add a model from a model server (server/model) or signed-in provider (provider/model)",
	configure_model: "update a model's context, max_output, pictures, reasoning, or runs",
	remove_model: "remove an added model",
	sign_in: "sign in to a model provider, web search (brave, keenable), or typesafe (owner enters secrets in dialog)",
	sign_out: "remove a provider, web search, or typesafe sign-in",
	request_access: "ask owner for a folder outside your workspace or shell network access",
	give_files: "deliver finished downloads, files, or folders as cards to your owner (zero-copy locally), to a shared room, or as copies to the calling agent",
	stop_program: "stop a running/background program by id, or list running programs if id omitted",
	remove_worktree: "list or remove an open sub-task worktree from this conversation",
	boards: "available boards and open/taken/done counts",
	board_read: "read a board's tasks (or one task in full with id)",
	board_post: 'post a task (type "task", optional after deps) or note (type "note") to a board (default: current)',
	board_answer: "answer a blocked task's question so it resumes",
	board_claim: "claim a ready task by id or oldest ready",
	board_progress: "update numeric progress on a held task (current, total?, unit?, label?, etaSec?)",
	board_done: "settle a held task (done, failed, blocked, or open)",
	board_remove: "remove a board, or one task/note by id",
	state_get: "read shared state",
	state_set: "write shared state",
	events: "query recent events from pine's event log (untrusted events taint the conversation)",
	conversations: "reachable conversations, status, folder/worktree, and last activity",
	read_conversation: "read recent messages of a conversation (tainted ones taint yours)",
	start_conversation: "start a new persistent conversation and return its reply (fails if name exists; does not open a tab)",
	ask_conversation: "message an existing persistent conversation and return its reply",
	set_conversation: "pin, open/close tab, or rename a conversation (pass only changes)",
	remove_conversation: "permanently delete another conversation",
};

/** The tools of pine's bundled browser, said shortly and with what a model gets wrong (a target is a reference from the page text). */
const BROWSER_BRIEF: Record<string, string> = {
	browser_navigate: "open a web address in the currently active browser (check <pine-note> first: if Pine in Chrome is connected, switch with browser_to_chrome before remote/public URLs or browser_to_pine before localhost/dev URLs if not already in that browser); returns page text with element references",
	browser_snapshot: "the page as text, with a reference for each element (what click and type take as target)",
	browser_click: "click an element; target is the element's reference from the page text",
	browser_login: "sign in on this page with a login from your owner's password vault: username, password and submit are references of fields and button; pine fills it in, you never see the password; your owner is asked",
	browser_type: "type text into a field; target is the field's reference; submit presses Enter after it",
	browser_fill_form: "fill several fields at once",
	browser_select_option: "pick an option in a dropdown",
	browser_press_key: "press one key or shortcut in the page, e.g. Enter, Shift+Tab or ControlOrMeta+a",
	browser_input: "combine shortcuts, holds, drags, pinch, zoom, swipe, rotation, pen and touch in one page (start paths with move; find_tools: browser_input)",
	browser_hover: "move your pointer in the page over an element (the browser's own pointer, never your owner's real mouse)",
	browser_mouse_move_xy: "move your pointer to a position in the page: x and y in the page's points, from the top left of what is shown, as a screenshot shows it. For what has no element to name: a canvas, a map, a drawing",
	browser_mouse_click_xy: "click at a position in the page (x, y as for browser_mouse_move_xy); where there is an element, browser_click is surer",
	browser_mouse_drag_xy: "drag with the left button from one position to another (startX, startY, endX, endY)",
	browser_mouse_down: "press a mouse button where your pointer is, and hold it",
	browser_mouse_up: "let the mouse button go",
	browser_mouse_wheel: "turn the wheel where your pointer is: deltaY down the page, deltaX to the right",
	browser_find: "search the page text for words or a regular expression",
	browser_wait_for: "wait for text to appear or to go, or for a number of seconds",
	browser_navigate_back: "go back one page",
	browser_tabs: 'list, open, close or select a tab (in Pine in Chrome, action "new" with newWindow: true opens a new foreground browser window when your owner asks for a separate window)',
	browser_take_screenshot: "a picture of the page or of one element",
	browser_console_messages: "what the page wrote to the console",
	browser_handle_dialog: "answer a dialog the page opened",
	browser_file_upload: "upload local files when a file chooser is open (paths: array of file paths; omit paths to cancel the chooser)",
	browser_drop: "drop local files or text data onto an element (target from page text; paths and/or data)",
	browser_close: "close the browser with every tab you opened (never your owner's), when your owner asks or <pine-note> says so (a page you have read can stay open otherwise)",
	browser_show: "show the browser as a window on your owner's screen",
	browser_hide: "take the browser's window off your owner's screen again",
	browser_to_chrome: 'switch to Pine in Chrome: opens a "pine" tab group inside your owner\'s real browser (Chrome, Brave or Edge) where all their logins and auth are already present. When Pine in Chrome is connected and not already active (see <pine-note>), call this first before browser_navigate for any remote/public website (normal browsing, reading pages, shopping, portals, logins/auth) — or when your owner says "my browser", "Chrome", "Brave", "your tab group" or "the extension". Pass newWindow: true only when your owner explicitly asks for a new or separate browser window',
	browser_to_pine: "switch back to Pine's built-in Playwright browser (isolated, no personal logins): ALWAYS call this before browser_navigate for localhost, 127.0.0.1, dev servers, app debugging, and local MCP/preview services when currently in Pine in Chrome",
};

/** What an argument is, in a few words, where its name and type do not say it. From the tool's own words for it. */
const ARG_HINT: Record<string, string> = {
	"add_schedule.name": "short, like morning-mail",
	"add_schedule.task": "what you are to do then, self-contained",
	"add_schedule.cron": 'five fields, local time: "0 7 * * 1-5" is weekdays at 7',
	"add_schedule.every": '"15m", "2h"; at least "1m"',
	"add_schedule.at": 'once, local time: "2026-12-24 17:00"',
	"add_schedule.in": 'once, after: "10s", "20m", "2h"',
	"add_schedule.start": "true: each time pine starts (not now: from the next start on)",
	"add_source.description": "one line: what it reports",
	"add_source.options": 'the options of the type, e.g. {"dir": "~/Scans", "mask": "*.pdf"}',
	"add_source.note": "what you are to do when it reports something; with it you are subscribed at once",
	"add_source.own": "true only if your owner said nobody else can put content there",
	"add_source.ask": "names of secret options pine is to ask your owner for",
	"subscribe.note": "what you are to do when it reports something",
	"subscribe.when": 'JSON filter, e.g. {"payload.value.state":"FINISH"}',
	"subscribe.throttle": 'wake at most once in this long, with what came meanwhile ("5m"; "0s": every event by itself)',
	"subscribe.debounce": 'wait until the source was quiet this long ("5s"), then wake once with the whole burst',
	"subscribe.fresh": "true: every event in a new, empty conversation (a source that reports all day)",
	"add_source.when": 'JSON filter, e.g. {"payload.value.state":"FINISH"}',
	"add_source.throttle": 'wake at most once in this long, with what came meanwhile ("5m"; "0s": every event by itself)',
	"add_source.debounce": 'wait until the source was quiet this long ("5s"), then wake once with the whole burst',
	"add_source.fresh": "true: every event in a new, empty conversation (a source that reports all day)",
	"send.data": 'further fields as JSON, e.g. {"topic": "lamp/set", "message": "on"}',
	"read_source.data": 'what to read, as JSON, e.g. {"channel": "C0123", "limit": 20}',
	"add_mcp_server.command": 'for a local server: "npx -y some-package"',
	"add_mcp_server.url": "for a remote server: the https address",
	"add_mcp_server.secrets": "NAMES of environment variables it reads keys from",
	"add_skill.instructions": "the steps, in Markdown, written to yourself",
	"add_skill.description": "what it is for and when to use it",
	"add_skill.files": "a folder in your workspace that goes along",
	"add_skill.folder": "instead of name and instructions: a folder in your workspace to make a skill folder, e.g. skills",
	"remove_skill.folder": "instead of a name: a skill folder of yours to stop using; its files stay",
	"create_agent.instructions": 'who it is and how it works, written to the agent itself ("You are ..."): the agent\'s job, what it should and should not do, how it reports. This becomes the agent\'s instruction file. The first paragraph says what the agent is for: other agents read it',
	"create_agent.model": "provider/model; leave out for pine's default",
	"create_agent.name": 'what it is called on screen where that is no id, as your owner wrote it: "Pine Bot"',
	"create_agent.color": "the agent's color in the Pine app, #rrggbb; only when your owner names one",
	"create_agent.notify": "whether UIs send unfocused/background notifications for this agent (default true); set false for autonomous agents with their own channel or silent scheduled/event work",
	"update_agent.instructions": "the whole new text, which replaces what is there; the first paragraph says what the agent is for. Read the present text first (pine_list: agents with id)",
	"agents.id": "with agents: one agent in full",
	"update_agent.name": 'what the agent is called on screen, as your owner writes it ("Pine Bot"); its id stays, and "none" shows the id again',
	"update_agent.color": 'the agent\'s color in the Pine app, #rrggbb; "none" takes it away',
	"update_agent.scroll": "where the agent's conversations go in the Pine app when your owner sends a message: top (the message moves to the top; the default) or follow (stay at the end, follow the answer)",
	"update_agent.notify": "whether UIs send unfocused/background notifications for this agent (default true); set false for autonomous agents with their own channel or silent scheduled/event work",
	"update_agent.soul": "the whole new text of the agent's SOUL.md (character and tone), when your owner speaks of how it should be or sound",
	"update_agent.tooling": "the whole new text of the agent's own TOOLS.md: defaults and preferences for tools for this agent alone, on top of the TOOLS.md for all agents",
	"update_agent.model": 'provider/model, or "default"',
	"update_agent.tools": "all of the agent's built-in tools, separated by commas",
	"update_agent.delegates": 'the agents it may hand work to, separated by commas; "*" is all',
	"update_agent.read": "folders outside the agent's workspace it may read, full paths",
	"update_agent.write": "folders outside the agent's workspace it may change, full paths",
	"update_agent.forget": "folders to take away from it again",
	"workspace_files.agent": "whose workspace; leave out for your own",
	"workspace_files.folder": "a folder in it, to list what is inside",
	"workspace_files.ask": "true: the agent first says itself what it still needs and what can go",
	"release_files.remove": "what you no longer need, names from the top of your workspace",
	"cleanup.sweep": 'folders emptied by age, with days, e.g. "audio: 3"',
	"cleanup.protect": "paths in your workspace never removed, added",
	"cleanup.remove": "files of your own workspace into its trash now",
	"cleanup.now": "true: clean up now by your settings",
	"cleanup.dry": "with review: only show what would go",
	"cleanup.days": "with review: days without use for this time only, when your owner names a number",
	"release_files.keep": "what you rely on and want left alone",
	"set_notifications.enabled": "true for Pine background alerts when unfocused (default), false to mute them for yourself; omit to check",
	"clean_workspace.ask": "true: put the list to your owner, when they are there and asked for it",
	"clean_workspace.agent": "whose workspace; leave out for your own",
	"clean_workspace.remove": "the names to take away, exactly as workspace_files lists them",
	"clean_workspace.why": "one sentence on why these can go",
	"clean_workspace.dry": "true: only show what would go and what would stay; nothing is removed",
	"clean_workspace.days": "only when your owner names a number of days for this time; fewer than the setting is put to them",
	"update_agent.subagentWait": 'whether it waits for its sub-agents: agent (it decides), always, never; "default" for the setting defaults.subagentWait',
	"rename_agent.to": "the new id: lowercase letters, digits, - and _",
	"remove_agent.keep_files": "true to keep the agent's folder",
	"export_agent.outDir": "output directory path; leave out for <workspace>/<id>.pine-agent",
	"export_agent.include": "extra workspace-relative paths to include (never .env, USER.md, keys, or sessions)",
	"export_agent.includeMemory": "true to include MEMORY.md (default false)",
	"export_agent.version": 'semver bundle version (default "1.0.0")',
	"import_agent.source": 'git URL ("https://...", "git:github.com/owner/repo") or local bundle folder path',
	"import_agent.dryRun": "true to preview skills, MCP servers, disabled automations, and requiredEnv without writing",
	"catalog_sync.op": '"status" (3-way diff), "advance_base" (update origin-base/ after approved pull), or "stage_upstream" (build secret-free bundle for PR)',
	"catalog_sync.agent": "target catalog-installed agent id (defaults to yourself; only main may target another agent)",
	"catalog_sync.refresh": "true to fetch latest upstream commit from the catalog source first",
	"catalog_sync.diff": "true to include unified diffs (base -> local and base -> upstream) in status",
	"catalog_sync.contents": "true to include full base/local/upstream contents for 3-way merging",
	"catalog_sync.files": 'optional sync paths to inspect or overlay (e.g. ["AGENTS.md", "files/runbook.md"])',
	"catalog_sync.outDir": "destination directory for stage_upstream (defaults to <workspace>/<plugin>-upstream)",
	"catalog_sync.includeLocal": "for stage_upstream: overlay local changes onto origin-base/ (default true)",
	"catalog_sync.syncSkills": "for advance_base: also reinstall updated upstream skills/ into the agent",
	"set_setting.value": 'as text; "default" removes the entry',
	"add_route.on": "the topic it listens to, as sources shows it",
	"add_route.when": "JSON filter on the event",
	"add_route.agent": "the agent to wake",
	"add_route.prompt": "what that agent is told",
	"add_route.set": 'shared state to write, as JSON: {"house/mode": "{{payload.value}}"}',
	"add_model_server.url": "the server's address, e.g. http://127.0.0.1:8080",
	"add_model.model": "server/model or provider/model, e.g. studio/qwen3-coder",
	"add_model.like": "a provider's model that came with pine, to copy its setup",
	"configure_model.model": "server/model, as the models list names it",
	"configure_model.runs": "1 to 64; 0 for pine's own limit",
	"remove_model.model": "server/model, as the models list names it",
	"read_conversation.name": "the conversation's name",
	"read_conversation.agent": "whose it is; leave out for your own",
	"start_conversation.name": "name for the new conversation (must not already exist)",
	"start_conversation.message": "first message to send to the new conversation, self-contained",
	"start_conversation.agent": "whose conversation to start; leave out for your own",
	"start_conversation.wait": "false: do not wait; the answer arrives later as a separate message. Default true",
	"start_conversation.files": "paths of files to copy to another agent's conversation (omit for your own)",
	"ask_conversation.name": "the conversation's name, as conversations lists it",
	"ask_conversation.message": "what to ask or tell that conversation, self-contained",
	"ask_conversation.agent": "whose it is; leave out for your own",
	"ask_conversation.wait": "false: do not wait; the answer arrives later as a separate message. Default true",
	"ask_conversation.files": "paths of files to copy to another agent's conversation (omit for your own)",
	"set_conversation.name": "the conversation's name",
	"set_conversation.agent": "whose it is; leave out for your own",
	"remove_conversation.name": "the conversation's name",
	"remove_conversation.agent": "whose it is; leave out for your own",
	"read_conversation.last": "how many, from the end; default 10",
	"read_conversation.before": "a number: what stands before it",
	"set_conversation.tab": "true opens it, false closes it",
	"board_read.board": "a board's name; leave out for this conversation's",
	"board_post.board": "a board's name; leave out for this conversation's",
	"board_claim.board": "a board's name; leave out for this conversation's",
	"board_remove.board": "a board's name; leave out for this conversation's",
	"board_remove.id": "one task or note, to remove only that",
	"board_post.on": "for a note: the task it is about",
	"board_post.scope": "needed for a new board with a name: whom it is for",
	"board_post.files": "workspace file paths to attach as artifacts (conversation/room boards only)",
	"board_post.artifacts": "existing conversation/room artifact IDs to attach",
	"board_answer.all": "true: for every task that has or will have the same question",
	"board_done.result": "the result, why it failed, or the question",
	"board_done.files": "workspace file paths to attach as artifacts (conversation/room boards only)",
	"board_done.artifacts": "existing conversation/room artifact IDs to attach",
	"board_progress.id": "the task's number (must be held by you)",
	"board_progress.current": "completed or current count (>= 0)",
	"board_progress.total": "optional target total (> 0)",
	"board_progress.unit": 'optional short unit (e.g. "frames", "tests", "%")',
	"board_progress.label": "optional short phase or step label",
	"board_progress.etaSec": "optional estimated seconds remaining (>= 0)",
	"request_access.path": "absolute path of the file or folder",
	"request_access.write": "true to also change files there",
	"request_access.network": "true for network in your shell instead of a path",
};

/** Arguments whose values are a fixed few, which the tools say in words: declared as choices, the model is held to them. */
const CHOICES: Record<string, string[]> = {
	"update_agent.mode": ["auto", "safe", "manual", "bypass", "plan", "default"],
	"update_agent.thinking": ["off", "minimal", "low", "medium", "high", "xhigh", "max"],
	"update_agent.scroll": ["top", "follow", "default"],
};

/** What a sub-agent is told when it calls what is not its to do. */
/** What a sub-agent is told where its owner would be asked: it works by itself, and nobody is asked on its behalf. */
export const SUBAGENT_CANNOT_ASK = "You are a sub-agent: your owner is not asked on your behalf, and this needs their yes. Do not retry and do not look for another way. Say in your answer what you needed and why; the conversation that started you can ask.";
export const NOT_A_SUBAGENTS = "You are a sub-agent: this is not yours to do. Say in your answer what should be done, and the conversation that started you sees to it.";

interface Tool {
	name: string;
	description: string;
	parameters: any;
}

/** An abbreviation's dot, which ends no sentence. */
const ABBREVIATION = /\b(e\.g|i\.e|etc|vs|cf)$/i;

/**
 * The first sentence of a text, at most `max` characters. A sentence ends at a dot or a colon, but not
 * one in brackets or quotes: `Make this the FIRST call (drawing: "new") when ...` is not "Make this the
 * FIRST call (drawing", which says the opposite of what the tool meant.
 */
const firstSentence = (text: string, max = 110): string => {
	const flat = text.replace(/\s+/g, " ").trim();
	let end = -1;
	let depth = 0;
	let quoted = false;
	for (let i = 0; i < flat.length && end < 0; i++) {
		const ch = flat[i];
		if (ch === '"') quoted = !quoted;
		else if (quoted) continue;
		else if (ch === "(" || ch === "[") depth++;
		else if (ch === ")" || ch === "]") depth = Math.max(0, depth - 1);
		else if (!depth && (ch === "." || ch === ":") && (i + 1 === flat.length || flat[i + 1] === " ") && !ABBREVIATION.test(flat.slice(0, i))) end = i;
	}
	const s = end > 20 ? flat.slice(0, end) : flat;
	return s.length > max ? `${s.slice(0, max - 1).replace(/\s+\S*$/, "")}…` : s;
};

/** A schema as a type in a few characters: string, "a"|"b", string[], {x: number, y?: string}. */
function typeOf(s: any, depth = 0): string {
	if (!s || typeof s !== "object") return "any";
	if (Array.isArray(s.enum)) return s.enum.map((v: unknown) => JSON.stringify(v)).join("|");
	if (s.const !== undefined) return JSON.stringify(s.const);
	const variants = s.anyOf ?? s.oneOf;
	if (Array.isArray(variants)) return [...new Set(variants.map((v: any) => typeOf(v, depth)))].join("|");
	if (s.type === "array") return `${typeOf(s.items, depth)}[]`;
	if (s.type === "object" || s.properties) {
		const props = Object.entries(s.properties ?? {});
		if (!props.length || depth > 1) return "object";
		const req = new Set<string>(s.required ?? []);
		return `{${props.map(([k, v]) => `${k}${req.has(k) ? "" : "?"}: ${typeOf(v, depth + 1)}`).join(", ")}}`;
	}
	return Array.isArray(s.type) ? s.type.join("|") : (s.type ?? "any");
}

/** Everything about one tool, as text: for a call that got its arguments wrong, and for find_tools. */
export function helpOf(tool: Tool, short: string, via?: { name: string; key: string; value: string; several?: boolean }): string {
	const req = new Set<string>(tool.parameters?.required ?? []);
	const lines = [`## ${short}`];
	if (via) lines.push(`Call tool "${via.name}" with ${via.key}: ${via.several ? `[${JSON.stringify(via.value)}]` : JSON.stringify(via.value)}.`);
	lines.push(tool.description.trim());
	const props = Object.entries(tool.parameters?.properties ?? {}) as Array<[string, any]>;
	if (!props.length) lines.push("Arguments: none.");
	else {
		lines.push("Arguments:");
		for (const [name, s] of props) {
			lines.push(`- ${name}${req.has(name) ? "" : " (optional)"}: ${typeOf(s)}${s?.description ? `. ${String(s.description).trim()}` : ""}${s?.default !== undefined ? ` Default: ${JSON.stringify(s.default)}.` : ""}`);
			// What an object or a list of objects holds, where its parts are described.
			const inner = s?.type === "array" ? s.items : s;
			for (const [k, v] of Object.entries(inner?.properties ?? {}) as Array<[string, any]>) if (v?.description) lines.push(`  - ${k}: ${String(v.description).trim()}`);
		}
	}
	return lines.join("\n");
}

// ---- The tools that stay declared by themselves, said shortly --------------------------------------

/** Short descriptions of the built-in tools and pine's everyday ones: enough to make the first call right. */
const SHORT: Record<string, string> = {
	read: "Read a text file (up to 2000 lines or 50KB; use offset/limit for more), an image (jpg, png, gif, webp, bmp), or a video (mp4, mov, webm, mkv), returned with its path.",
	bash: "Run a bash command in a fresh shell in the current folder (cd does not carry over); returns stdout and stderr. Stopped after 300s unless timeout (seconds) is passed; background jobs (nohup CMD > /tmp/name.log 2>&1 &) keep running. Long output keeps 1/3 head and 2/3 tail, with the full output saved to a file.",
	edit: "Edit a file by exact text replacement; batch changes to one file in one call. Each edits[].oldText must match uniquely. Returns the changed lines.",
	delegate: 'Hand a self-contained task to another agent (not sub-agents: use subagent). Pass needed files via "files" and ask for returned files via give_files. Preserve the owner\'s wording and board task ids. For several agents, call delegate for each of them in the same message.',
	subagent: 'Run independent sub-tasks in parallel using copies of yourself (empty context, self-contained tasks; list paths first, one piece per task — never one task for the whole job). Optional "model" (provider/model) and "worktree" (isolated git checkout; remove with remove_worktree).',
	todo: "Maintain a short step list for multi-step tasks; send the full list each update (pending, in_progress, done) or empty to clear.",
	question: "Ask your owner a clarifying, confirmation, or choice question with clickable options (recommended first, optional multiSelect) instead of plain text; attach local image/video/audio paths via `media` (shared gallery) or `options[].media` (per option) instead of Markdown embeds. One call per question; end your turn to wait. Not for permissions.",
	design: 'Manage Design pane artboards (scope: "session" default, or "agent" for reusable assets). Actions: open, status, list, export (pdf/png), move, handoff, clear_pins, close.',
	canvas: 'Build and run live interactive HTML apps in the Canvas tab (read manual "canvas" for `window.pine` bridge API). Actions: list, create, write, edit, read, sync, state, patch_state, cursor, errors, run, open, close, delete.',
	open_file: "Open a workspace file in pine's side-panel viewer (Markdown renders formatted); call after writing a plan, spec, or report.",
	manual: 'Search pine\'s manual ("search": short plain words; "read": part ids in full). Search first, then read matching parts.',
};

/** Tools whose declaration is left as it is: their arguments are few, and what is said about them is short already. */
// (download: its description says which addresses this session may fetch from, which differs with the session.)
const AS_IS = ["write", "grep", "find", "ls", "download", FIND_TOOLS];

/** How many characters of an argument's description a short declaration keeps. */
const ARG_TEXT = 90;
/**
 * How many an MCP server's argument keeps that several of its tools take: that is how the server is
 * used at all (ClassCAD's `drawing`: "new" opens one, then pass its id), and it is said once for all.
 */
const SHARED_ARG_TEXT = 300;
/** How much of what a server says about using its tools (its instructions) goes with them: what Claude takes, which servers are written for. */
const SERVER_GUIDE = 2048;

/** The first sentence or two of a text, at most `max` characters. */
function lead(text: string, max: number): string {
	const flat = text.replace(/\s+/g, " ").trim();
	if (flat.length <= max) return flat;
	const sentences = flat.match(/(?:\b(?:e\.g|i\.e|etc|vs|cf)\.|[^.!?])+[.!?]+(\s|$)/gi) ?? [flat];
	let out = "";
	for (const s of sentences) {
		if (out && out.length + s.length > max) break;
		out += s;
		if (out.length >= max * 0.6) break;
	}
	out = out.trim() || flat;
	return out.length > max ? `${out.slice(0, max - 1).replace(/\s+\S*$/, "")}…` : out;
}

/**
 * A parameter schema with what a model does not need taken out, and its texts cut to a clause.
 * `texts`: "all" keeps a short description of each argument, "first" its first sentence (pine's
 * own tools: what follows may name what exists right now), "none" drops them.
 */
function leanSchema(s: any, texts: "all" | "first" | "none", depth = 0): any {
	if (!s || typeof s !== "object") return s;
	if (Array.isArray(s)) return s.map((x) => leanSchema(x, texts, depth));
	const variants = (s.anyOf ?? s.oneOf) as any[] | undefined;
	if (variants) {
		const real = variants.filter((v) => v?.type !== "null");
		const consts = real.map((v) => v?.const);
		const rest = { ...s };
		delete rest.anyOf;
		delete rest.oneOf;
		if (real.length && consts.every((c) => typeof c === "string")) return leanSchema({ ...rest, type: "string", enum: consts }, texts, depth);
		if (real.length === 1) return leanSchema({ ...rest, ...real[0] }, texts, depth);
		// An object-or-shorthand union (such as `question.options`: `{ label, description } | string`) collapses to the
		// structured object branch so strict schema adapters (Gemini/ACP) keep `properties` instead of dropping to `{}`.
		const objects = real.filter((v) => v?.type === "object" && v?.properties);
		const primitives = real.filter((v) => typeof v?.type === "string" && ["string", "number", "integer", "boolean"].includes(v.type));
		if (objects.length === 1 && objects.length + primitives.length === real.length) return leanSchema({ ...rest, ...objects[0] }, texts, depth);
	}
	const out: any = {};
	for (const [k, v] of Object.entries(s)) {
		if (["$schema", "title", "additionalProperties", "patternProperties", "examples", "minItems", "maxItems", "minLength", "maxLength"].includes(k) || k.startsWith("x-")) continue;
		if (k === "default" && (v === null || depth > 0)) continue;
		if (k === "description") {
			if (texts !== "none" && typeof v === "string" && v.trim()) out.description = texts === "first" ? lead(v.split(/(?<=[.:])\s/)[0].replace(/:$/, "."), ARG_TEXT) : lead(v, depth > 1 ? 60 : ARG_TEXT);
			continue;
		}
		if (k === "properties" && v && typeof v === "object") out.properties = Object.fromEntries(Object.entries(v as object).map(([name, p]) => [name, leanSchema(p, texts, depth + 1)]));
		else if (k === "items" || k === "anyOf" || k === "oneOf") out[k] = leanSchema(v, texts, depth + 1);
		else out[k] = v;
	}
	return out;
}

/**
 * What a server says about using its tools, as it goes with them: blank lines kept, cut at
 * `SERVER_GUIDE` characters after a paragraph or a sentence where there is one.
 */
function guideOf(text: unknown): string | undefined {
	if (typeof text !== "string") return undefined;
	const t = text.replace(/\r/g, "").replace(/\n{3,}/g, "\n\n").trim();
	if (!t) return undefined;
	if (t.length <= SERVER_GUIDE) return t;
	const head = t.slice(0, SERVER_GUIDE - 1);
	const at = Math.max(head.lastIndexOf("\n\n"), head.lastIndexOf(". ") + 1, head.lastIndexOf(".\n") + 1);
	return `${(at > SERVER_GUIDE / 2 ? head.slice(0, at) : head.replace(/\s+\S*$/, "")).trim()} …`;
}

/** What `subagent` says of "wait". The same words whatever the owner set, so that a change of the setting changes no declaration: the call does what the setting says when it runs, and its answer says what happened. */
export const SUBAGENTS_LATER = ' "wait": false returns immediately and delivers answers later as one message (owner settings may override).';

/** One declaration, short. */
export function shortTool(name: string, description: string, parameters: any): { description: string; parameters: any } {
	if (AS_IS.includes(name)) return { description, parameters };
	// A session that may put a command into the background is told how; one that may not is not told of it.
	const more = name === "bash" && parameters?.properties?.background ? " For long commands or servers, set background: true to return at once and be notified on completion." : "";
	// A session whose sub-agents can share a board is told of the pool.
	const pool = name === "subagent" && parameters?.properties?.pool ? ' Pool options: "pool" (run all tasks in one batched call), "note" (shared context), "stages" (ordered task lists), "check" (per-task reviewer retry), "verify" (final whole-result check), "ids" (board task numbers).' : "";
	const wait = name === "subagent" && parameters?.properties?.wait ? SUBAGENTS_LATER : "";
	return { description: `${SHORT[name] ?? lead(description, 200)}${more}${pool}${wait}`, parameters: leanSchema(parameters, name in SHORT ? "first" : "all") };
}

/** The order tools are declared in: see shortDeclarations. */
const FIRST = ["read", "bash", "edit", "write", "grep", "find", "ls", "download", "manual", "question", "todo", "design", "canvas", "open_file", FIND_TOOLS];
const LAST = ["pine_list", "pine_other", "pine_mcp", "pine_skills", "pine_extensions", "pine_sources", "pine_schedules", "pine_board", "subagent", "delegate", "pine_agents", "pine_settings", "pine_conversations"];

/**
 * The request as it goes to the model server: every tool's declaration short, and all of them
 * in one order. `asIs` names tools whose declaration is somebody else's to write (the families).
 *
 * The order: pi declares tools in the order they became active, which differs between
 * conversations (one that goes on from its file, one that is new) and with the order MCP
 * servers connected in. The same tools then made a different request, and a model server read
 * all of it again. Here: first what every session on a model has in the same words (the
 * built-in tools, pine's everyday ones, the MCP servers), then what differs with who is asking
 * (a sub-agent has less, the main agent more), the most widely held first.
 */
export function shortDeclarations(payload: any, asIs: Set<string> = new Set()): any {
	// A provider may declare pi's tools by other names (on a Claude subscription, Claude Code's: "Read",
	// "Bash"): pine's words for a tool are found by its own name all the same.
	const known = (name: string): string => (FIRST.includes(name.toLowerCase()) ? name.toLowerCase() : name);
	const rank = (name: string) => (FIRST.includes(known(name)) ? FIRST.indexOf(known(name)) : LAST.includes(name) ? 3000 + LAST.indexOf(name) : name.startsWith("mcp__") ? 2000 : 1000);
	return withDeclarations(
		payload,
		(d) => {
			if (asIs.has(d.name)) return undefined;
			// A strict declaration (pi sends its built-in tools that way where the provider samples to the
			// schema) keeps its schema as pi made it: the provider refuses one without
			// `additionalProperties: false` on every object, and an optional argument there is one that
			// may be null. Only its description is shortened.
			const s = shortTool(known(d.name), d.description, d.schema);
			return { description: s.description, ...(d.strict ? {} : { schema: s.parameters }) };
		},
		(a, b) => rank(a) - rank(b) || (a < b ? -1 : a > b ? 1 : 0),
	);
}

/** A tool's declaration in a request, whatever the form of the provider's API. */
export interface Declaration {
	name: string;
	description: string;
	schema: any;
	strict: boolean;
}

type Form = { read: (t: any) => Declaration | undefined; write: (t: any, d: Declaration) => any };

// The forms pi's providers declare a tool in. Each says where the name, the text and the schema are.
const CHAT: Form = {
	read: (t) => (t?.function?.name ? { name: t.function.name, description: t.function.description ?? "", schema: t.function.parameters, strict: t.function.strict === true } : undefined),
	write: (t, d) => ({ ...t, function: { ...t.function, description: d.description, parameters: d.schema, ...(t.function.strict === undefined ? {} : { strict: d.strict }) } }),
};
const MESSAGES: Form = {
	read: (t) => (t?.name && t.input_schema ? { name: t.name, description: t.description ?? "", schema: t.input_schema, strict: t.strict === true } : undefined),
	write: (t, d) => ({ ...t, description: d.description, input_schema: d.schema, ...(t.strict === undefined ? {} : { strict: d.strict }) }),
};
const RESPONSES: Form = {
	read: (t) => (t?.type === "function" && t.name && !t.function && t.parameters ? { name: t.name, description: t.description ?? "", schema: t.parameters, strict: t.strict === true } : undefined),
	write: (t, d) => ({ ...t, description: d.description, parameters: d.schema, ...(t.strict === undefined ? {} : { strict: d.strict }) }),
};
// Gemini takes a JSON schema as `parametersJsonSchema`, or its own subset as `parameters`.
const GEMINI: Form = {
	read: (t) => {
		const key = t?.parametersJsonSchema ? "parametersJsonSchema" : t?.parameters ? "parameters" : undefined;
		return t?.name && key ? { name: t.name, description: t.description ?? "", schema: t[key], strict: false } : undefined;
	},
	write: (t, d) => ({ ...t, description: d.description, [t.parametersJsonSchema ? "parametersJsonSchema" : "parameters"]: d.schema }),
};
const CONVERSE: Form = {
	read: (t) => (t?.toolSpec?.name && t.toolSpec.inputSchema?.json ? { name: t.toolSpec.name, description: t.toolSpec.description ?? "", schema: t.toolSpec.inputSchema.json, strict: t.toolSpec.strict === true } : undefined),
	write: (t, d) => ({ ...t, toolSpec: { ...t.toolSpec, description: d.description, inputSchema: { ...t.toolSpec.inputSchema, json: d.schema }, ...(t.toolSpec.strict === undefined ? {} : { strict: d.strict }) } }),
};

/**
 * A request with its tools' declarations changed and put in order, in each form pi's providers
 * send: OpenAI's chat completions and responses, Anthropic's messages (`tools`), Gemini and Vertex
 * (`config.tools[].functionDeclarations`), Bedrock's Converse (`toolConfig.tools`). `change` is
 * handed each declaration and returns what it changes, or nothing. What is no function (a provider's
 * own tool, such as a web search) keeps its place among the others, by an empty name.
 *
 * Only reading `tools` was how Gemini came to be declared a family's stand-in schema, an object
 * without properties, and to call every family with `{}`.
 */
export function withDeclarations(payload: any, change: (d: Declaration) => Partial<Declaration> | undefined, order?: (a: string, b: string) => number): any {
	if (!payload || typeof payload !== "object") return payload;
	const list = (items: any[], forms: Form[]): any[] => {
		const done = items.map((t) => {
			const form = forms.find((f) => f.read(t));
			const d = form?.read(t);
			if (!form || !d) return { name: "", t };
			const c = change(d);
			if (!c) return { name: d.name, t };
			// A schema of pine's in place of a strict one is not strict: the provider would refuse it.
			const next = { ...d, ...c, strict: c.schema !== undefined && c.schema !== d.schema ? false : d.strict };
			return { name: next.name, t: form.write(t, next) };
		});
		if (order) done.sort((a, b) => order(a.name, b.name));
		return done.map((x) => x.t);
	};
	let out = payload;
	if (Array.isArray(payload.tools)) out = { ...out, tools: list(payload.tools, [CHAT, MESSAGES, RESPONSES]) };
	if (Array.isArray(payload.config?.tools)) out = { ...out, config: { ...payload.config, tools: payload.config.tools.map((g: any) => (Array.isArray(g?.functionDeclarations) ? { ...g, functionDeclarations: list(g.functionDeclarations, [GEMINI]) } : g)) } };
	if (Array.isArray(payload.toolConfig?.tools)) out = { ...out, toolConfig: { ...payload.toolConfig, tools: list(payload.toolConfig.tools, [CONVERSE]) } };
	return out;
}

// ---- Arguments that are nearly right --------------------------------------------------------------
//
// A call that says what is meant in slightly other words is carried out, not sent back: every
// refusal for a detail costs a model call. Only what has one reading is taken that way.

/** Other names an option is given, by source type: what a model writes when it has not read the long description. */
const OTHER_NAMES: Record<string, Record<string, string>> = {
	"add_source.folder": { path: "dir", folder: "dir", directory: "dir", glob: "mask", filter: "mask", match: "mask", files: "mask" },
	"add_source.http": { address: "url", link: "url", uri: "url", interval: "every" },
	"add_source.command": { command: "run", cmd: "run", interval: "every" },
	"add_source.mqtt": { broker: "url", address: "url", topic: "topics" },
};
const SCOPES: Record<string, string> = { conversation: "local", this: "local", here: "local", session: "local", me: "agent", self: "agent", mine: "agent", all: "global", everyone: "global", everybody: "global" };
/** Tools that keep something under a name, with the argument that holds it and what joins its words. */
const NAMED: Record<string, [arg: string, joint: string]> = { add_schedule: ["name", "-"], add_source: ["name", "-"], add_route: ["name", "-"], create_agent: ["id", "-"], add_skill: ["name", "-"], add_mcp_server: ["name", "_"] };

/** The words a model uses for what a remove tool takes as "name". */
const REMOVED: Record<string, string[]> = { remove_source: ["source", "source_name"], remove_schedule: ["schedule", "schedule_name"], remove_skill: ["skill", "skill_name"], remove_mcp_server: ["server", "mcp_server", "server_name"] };

const plain = (s: string) => s.toLowerCase().replace(/[^a-z0-9]/g, "");

const PATH_ALIASES: Record<string, string> = { file_path: "path", filePath: "path", filename: "path", file: "path", absolute_path: "path" };
const DIR_ALIASES: Record<string, string> = { ...PATH_ALIASES, dir: "path", directory: "path", folder: "path" };
const EDIT_ITEM_ALIASES: Record<string, string> = { old_string: "oldText", new_string: "newText", old_str: "oldText", new_str: "newText", old: "oldText", new: "newText" };

function aliasKeys(obj: Record<string, any>, map: Record<string, string>): void {
	for (const [from, to] of Object.entries(map)) {
		if (from in obj) {
			if (!(to in obj)) obj[to] = obj[from];
			delete obj[from];
		}
	}
}

/** Normalize common coding-tool argument aliases (e.g. file_path, cmd, old_string) before validation. */
export function easeCodingArgs(name: string, raw: unknown): unknown {
	if (!raw || typeof raw !== "object" || Array.isArray(raw)) return raw;
	const args: Record<string, any> = { ...(raw as Record<string, any>) };
	if (name === "bash") {
		aliasKeys(args, { cmd: "command", script: "command", timeout_seconds: "timeout", timeoutSeconds: "timeout", timeout_sec: "timeout" });
		if (typeof args.timeout === "string" && /^\d+(\.\d+)?$/.test(args.timeout.trim())) args.timeout = Number(args.timeout.trim());
	} else if (name === "read") {
		aliasKeys(args, { ...PATH_ALIASES, start_line: "offset", line: "offset", lines: "limit", max_lines: "limit" });
		if (typeof args.offset === "string" && /^\d+$/.test(args.offset.trim())) args.offset = Number(args.offset.trim());
		if (typeof args.limit === "string" && /^\d+$/.test(args.limit.trim())) args.limit = Number(args.limit.trim());
	} else if (name === "write") {
		aliasKeys(args, { ...PATH_ALIASES, contents: "content", text: "content", data: "content" });
	} else if (name === "edit") {
		aliasKeys(args, { ...PATH_ALIASES, ...EDIT_ITEM_ALIASES });
		if (typeof args.edits === "string") {
			try {
				const parsed = JSON.parse(args.edits);
				if (Array.isArray(parsed)) args.edits = parsed;
			} catch {
				// let schema validation report malformed JSON
			}
		}
		if (Array.isArray(args.edits)) {
			args.edits = args.edits.map((item: unknown) => {
				if (!item || typeof item !== "object" || Array.isArray(item)) return item;
				const copy = { ...(item as Record<string, any>) };
				aliasKeys(copy, EDIT_ITEM_ALIASES);
				return copy;
			});
		}
	} else if (name === "grep") {
		aliasKeys(args, { ...DIR_ALIASES, query: "pattern", regex: "pattern", ignore_case: "ignoreCase" });
	} else if (name === "find") {
		aliasKeys(args, { ...DIR_ALIASES, glob: "pattern", name: "pattern" });
	} else if (name === "ls") {
		aliasKeys(args, DIR_ALIASES);
	}
	return args;
}

/** Make arguments that have one reading into what the tool takes. Changes `args` in place and returns it. */
export function ease(name: string, args: any): any {
	if (!args || typeof args !== "object") return args;
	const local = name.replace(/^mcp__[^_]+(?:_[^_]+)*?__/, "");
	if (["bash", "read", "write", "edit", "grep", "find", "ls"].includes(local)) {
		const aliased = easeCodingArgs(local, args) as Record<string, any>;
		for (const k of Object.keys(args)) if (!(k in aliased)) delete args[k];
		Object.assign(args, aliased);
	}
	if (local === "add_source") {
		if (typeof args.options === "string") {
			try {
				args.options = JSON.parse(args.options);
			} catch {
				// said as it is by the tool
			}
		}
		const other = OTHER_NAMES[`add_source.${args.type}`];
		if (other && args.options && typeof args.options === "object") {
			for (const [k, to] of Object.entries(other)) {
				if (k in args.options && !(to in args.options)) {
					args.options[to] = args.options[k];
					delete args.options[k];
				}
			}
		}
		// The type, left out, where the options say it: a folder is watched by "dir", a command by "run".
		if ((args.type === undefined || args.type === "") && args.options && typeof args.options === "object") {
			const by: Array<[string, string]> = [["dir", "folder"], ["run", "command"], ["topics", "mqtt"], ["url", "http"]];
			const fits = by.filter(([k]) => k in args.options && !(k === "url" && !/^https?:/i.test(String(args.options.url))));
			if (fits.length === 1) args.type = fits[0][1];
		}
		// Its name, left out: the last part of the folder or the host of the address, which is what an owner would call it.
		if ((args.name === undefined || args.name === "") && args.options && typeof args.options === "object") {
			const o = args.options;
			let from = "";
			if (typeof o.dir === "string") from = o.dir.replace(/\/+$/, "").split("/").pop() ?? "";
			else if (typeof o.url === "string") from = o.url.replace(/^[a-z]+:\/\//i, "").split(/[/:?]/)[0].replace(/^www\./, "");
			else if (typeof o.run === "string") from = o.run.trim().split(/\s+/)[0].split("/").pop() ?? "";
			const slug = from.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^[^a-z]+|-+$/g, "").slice(0, 40);
			if (slug) args.name = slug;
		}
		// What it reports, in a line: left out, it is said from what is watched. (A family cannot require an
		// argument of one action alone, and this is the one a model leaves out.)
		if ((args.description === undefined || args.description === "") && typeof args.type === "string") {
			const o = args.options && typeof args.options === "object" ? args.options : {};
			const what = [o.dir, o.url, o.run, o.topics, o.port].find((v) => v !== undefined && v !== "");
			args.description = `${args.type}${what === undefined ? "" : `: ${Array.isArray(what) ? what.join(", ") : String(what)}`}`.slice(0, 200);
		}
	}
	// The thing to remove named by what it is ("source": "inbox") where the tool takes "name".
	const kind = Object.hasOwn(REMOVED, local) ? REMOVED[local] : undefined;
	if (kind && (args.name === undefined || args.name === "")) {
		const k = kind.find((x) => typeof args[x] === "string" && args[x] !== "");
		if (k) {
			args.name = args[k];
			delete args[k];
		}
	}
	// A post's type under the name it had before ("kind"), which a conversation may still use.
	if (local === "board_post" && args.type === undefined && (args.kind === "task" || args.kind === "note")) {
		args.type = args.kind;
		delete args.kind;
	}
	if (local === "create_agent" && typeof args.model === "string" && /^(default|pine'?s default|)$/i.test(args.model.trim())) delete args.model;
	// A setting by the end of its name, when only one ends so.
	if (local === "set_setting" && typeof args.key === "string" && !Object.hasOwn(SETTINGS, args.key)) {
		const fits = Object.keys(SETTINGS).filter((k) => k.toLowerCase().endsWith(`.${args.key.toLowerCase()}`) || k.toLowerCase() === args.key.toLowerCase());
		if (fits.length === 1) args.key = fits[0];
	}
	// A name as the owner would say it ("Check mail") is made into the form the tool keeps ("check-mail").
	const named = Object.hasOwn(NAMED, local) ? NAMED[local] : undefined;
	if (named && typeof args[named[0]] === "string" && /[^a-z0-9_-]/.test(args[named[0]])) {
		const sep = named[1];
		const slug = args[named[0]].trim().toLowerCase().replace(/[^a-z0-9]+/g, sep).replace(new RegExp(`^[^a-z]+|\\${sep}+$`, "g"), "");
		if (slug) args[named[0]] = slug;
	}
	if (typeof args.scope === "string" && ["subscribe", "unsubscribe", "add_source", "add_schedule", "add_skill", "add_mcp_server"].includes(local) && Object.hasOwn(SCOPES, args.scope.toLowerCase())) args.scope = SCOPES[args.scope.toLowerCase()];
	return args;
}

/** Arguments made to fit a schema where the difference is one of form: a number as text, one value where a list is taken, a choice in other letters or with other joints, an object as JSON text and JSON text as an object, a key in other spelling. */
export function fit(schema: any, args: any): any {
	if (!schema || typeof schema !== "object" || !args || typeof args !== "object" || Array.isArray(args)) return args;
	const props = (schema.properties ?? {}) as Record<string, any>;
	for (const key of Object.keys(args)) {
		if (key in props) continue;
		const same = Object.keys(props).filter((p) => plain(p) === plain(key) && !(p in args));
		if (same.length === 1) {
			args[same[0]] = args[key];
			delete args[key];
		}
	}
	for (const [key, raw] of Object.entries(props)) {
		if (!(key in args)) continue;
		const variants = ((raw.anyOf ?? raw.oneOf) as any[] | undefined)?.filter((v) => v?.type !== "null");
		const s = variants?.length === 1 ? { ...raw, ...variants[0] } : raw;
		const choices: unknown[] | undefined = s.enum ?? (variants && variants.every((v) => typeof v?.const === "string") ? variants.map((v) => v.const) : undefined);
		let v = args[key];
		if (typeof v === "string") {
			const t = v.trim();
			if ((s.type === "number" || s.type === "integer") && t !== "" && Number.isFinite(Number(t))) v = Number(t);
			else if (s.type === "boolean" && /^(true|false)$/i.test(t)) v = t.toLowerCase() === "true";
			else if ((s.type === "object" || s.type === "array") && /^[[{]/.test(t)) {
				try {
					v = JSON.parse(t);
				} catch {
					// left as it is
				}
			}
			if (typeof v === "string" && choices && !choices.includes(v)) {
				// In other letters, or written together or apart: "Large" for large, "yesno" for yes_no.
				const hit = choices.filter((c) => typeof c === "string" && plain(c) === plain(t));
				if (hit.length === 1) v = hit[0];
			}
		}
		if (s.type === "array" && v !== undefined && v !== null && !Array.isArray(v)) v = [v];
		// A list where the tool takes its items in one text, separated by commas (pine's own tools do).
		if (s.type === "string" && Array.isArray(v) && v.every((x) => typeof x === "string")) v = v.join(", ");
		// JSON where the tool takes it as text (pine's own tools take a filter, state or questions so): the object as JSON.
		else if (s.type === "string" && v !== null && typeof v === "object") v = JSON.stringify(v);
		if (v === null && !(raw.anyOf ?? raw.oneOf ?? []).some((x: any) => x?.type === "null") && !(schema.required ?? []).includes(key)) {
			delete args[key];
			continue;
		}
		if (s.type === "object" && v && typeof v === "object") v = fit(s, v);
		args[key] = v;
	}
	return args;
}

/** Words of a failed call that mean "the arguments were wrong", as pi and pine's tools say it. */
const WRONG_ARGS = /^Validation failed for tool|do not fit|there is no (setting|option|source type)|is missing|must be one of|give exactly one|unknown (option|key|type)/i;

// ---- Families ----------------------------------------------------------------------------------

interface Family {
	id: string;
	name: string;
	about: string;
	/** For a server: the prefix its tools carry ("mcp__browser__"). */
	prefix?: string;
	/** For one of pine's bundled servers: which ("browser"). */
	kind?: string;
	/** For a server: what it says about using its tools as a whole (its instructions), cut to `SERVER_GUIDE`. */
	guide?: string;
	members: Tool[];
	action: Map<string, Tool>;
	/** The name of the argument that says which tool is meant: "action", or another word where a member takes "action" itself. */
	key: string;
	schema: any;
	description: string;
}

/** Names of pine's own tools and routers, so an MCP server can never take one over. */
const RESERVED_TOOL_NAMES = new Set<string>([
	...DECLARED,
	...LOOK_TOOLS,
	...SETUP_TOOLS,
	...GROUPS.flatMap(([, name, , tools]) => [name, ...tools]),
]);

/**
 * The one tool an MCP server's tools are declared as in an owner's conversation, whose actions they
 * are: named as the server's tools are, "my-notes" (tools mcp__my_notes__...) is "my_notes", and
 * "mcp_<name>" where one of pine's own tools has that name. What pine tells an agent about a server
 * names this tool: a model looks for the name it was given, and mcp__my_notes__ is in no declaration.
 */
export function serverTool(namespace: string): string {
	const plain = namespace.replace(/^mcp__/, "");
	return RESERVED_TOOL_NAMES.has(plain) ? `mcp_${plain}` : plain;
}

/**
 * How the opening words name one MCP server. A server with exposure "codemode" has no tool of its own:
 * its tools are called from a codemode script, and naming a tool it does not have sends the model looking for it.
 * A tool set to "direct" in toolExposure still gets the server its tool, so then the tool is named.
 */
export function serverLine(name: string, server: McpServerConfig, families: boolean): string {
	const ns = mcpNamespace(name);
	const direct = Object.values(server.toolExposure ?? {}).includes("direct");
	if (server.exposure === "codemode" && !direct) return `${name} (via codemode: tools.${ns}__*; use searchTools/describeNamespace)`;
	if (!families) return `${name} (${ns}__)`;
	return server.pine === "web" ? `${name} (${ns}__*)` : `${name} (tool "${serverTool(ns)}")`;
}

/**
 * The families of a session: one tool per group, the tool that gives a tool's whole text, and
 * the extension that puts them into the request. `leaf`: the session is a sub-agent, which is
 * declared what its conversation is declared (so that the model server reads on from what it
 * has kept) and is told so when it calls what is not its to do.
 */
export function families(opts: { servers: Array<{ name: string; namespace: string; kind?: string; about?: string }>; leaf?: boolean }) {
	const fams = new Map<string, Family>();
	const taken = new Set<string>(RESERVED_TOOL_NAMES);
	for (const [id, name, about] of GROUPS) fams.set(id, { id, name, about, members: [], action: new Map(), key: "action", schema: undefined, description: "" });
	for (const sv of opts.servers) {
		if (DECLARED_SERVERS.includes(sv.kind ?? "")) continue;
		const plain = sv.namespace.replace(/^mcp__/, "");
		const name = taken.has(plain) ? `mcp_${plain}` : serverTool(sv.namespace);
		taken.add(name);
		fams.set(`server:${sv.name}`, { id: `server:${sv.name}`, name, about: sv.about ?? `The MCP server ${sv.name}.`, prefix: `${sv.namespace}__`, kind: sv.kind, members: [], action: new Map(), key: "action", schema: undefined, description: "" });
	}
	const own = new Map(GROUPS.flatMap(([id, , , names]) => names.map((n) => [n, id] as const)));
	const servers = [...fams.values()].filter((f) => f.prefix);
	const familyOf = (t: Tool): Family | undefined => {
		for (const f of servers) if (t.name.startsWith(f.prefix!)) return f;
		const id = own.get(t.name);
		return id ? fams.get(id) : undefined;
	};
	const byName = new Map([...fams.values()].map((f) => [f.name, f]));
	const names = new Set(byName.keys());
	let known: Tool[] = [];
	let standalone: Tool[] = [];

	/** An argument as the family declares it: its type and choices, and a few words where they are needed. */
	const argOf = (f: Family, t: Tool, k: string, v: any): any => {
		if (CHOICES[`${t.name}.${k}`]) return { type: "string", enum: CHOICES[`${t.name}.${k}`] };
		// "One of: folder, mqtt, ..." in the tool's words is a choice here.
		const oneOf = typeof v?.description === "string" && v.type === "string" ? v.description.match(/^One of: ([\w, -]+)$/) : null;
		if (oneOf) return { type: "string", enum: oneOf[1].split(",").map((x: string) => x.trim()) };
		if (!f.prefix && k === "agent" && t.name !== "add_route" && !ARG_HINT[`${t.name}.agent`]) return { type: "string", description: "another agent's id: do it for that agent, not for yourself" };
		// Without a word a model fills it with what the owner said ("for this conversation"), which names no conversation.
		if (!f.prefix && k === "conversation") return { type: "string", description: "another conversation's name; leave out for this one" };
		// Whom something is for is one of a few, and the tools say so in words that change with the conversation.
		// Only the main agent sets things up for all agents: the choice is there for whom the tool itself names it to.
		if (!f.prefix && k === "scope") {
			const all = /global/.test(String(v?.description ?? ""));
			return { type: "string", enum: [...(t.name === "unsubscribe" ? ["local", "agent", "all"] : ["local", "agent"]), ...(all ? ["global"] : [])], description: t.name === "board_post" ? `needed for a new board with a name, whom it is for: local (this conversation only), agent (all your conversations)${all ? ", global (all agents)" : ""}` : `whom it is for; leave it out unless your owner says it is for you as an agent${all ? ", or for all agents" : ""}` };
		}
		const lean = leanSchema(v, "none", 1);
		const hint = ARG_HINT[`${t.name}.${k}`];
		return hint ? { ...lean, description: hint } : lean;
	};

	const build = (f: Family) => {
		f.action = new Map();
		// An action is called what the tool is called (for a server's tool, without the server's prefix): the
		// names the manual and the tools' own answers use.
		for (const t of f.members) f.action.set(f.prefix ? t.name.slice(f.prefix.length) : t.name, t);
		// The argument that says which tool is meant must not be one a member takes itself.
		const used = new Set(f.members.flatMap((t) => Object.keys(t.parameters?.properties ?? {})));
		const several = f.id === "lists";
		f.key = several ? "what" : (["action", "tool", "call", "which"].find((k) => !used.has(k)) ?? "action");
		const props: Record<string, any> = { [f.key]: several ? { type: "array", items: { type: "string", enum: [...f.action.keys()] } } : { type: "string", enum: [...f.action.keys()] } };
		// What is said about an argument, and by which actions: argument -> words -> actions.
		const said = new Map<string, Map<string, string[]>>();
		// The values an argument can take, and for which actions: argument -> values -> actions.
		const choices = new Map<string, Map<string, string[]>>();
		const takes = new Map<string, number>();
		// How many of a server's tools take an argument, before its words are cut to what it is worth.
		const takers = new Map<string, number>();
		for (const t of f.action.values()) for (const k of Object.keys(t.parameters?.properties ?? {})) takers.set(k, (takers.get(k) ?? 0) + 1);
		let forOthers = false;
		for (const [action, t] of f.action) {
			for (const [k, v] of Object.entries(t.parameters?.properties ?? {}) as Array<[string, any]>) {
				// (Whose conversation a call is about is said by the argument itself.)
				if ((k === "agent" || k === "conversation") && f.id !== "conversations") forOthers = true;
				const { description: own, ...now } = argOf(f, t, k, v);
				// A server's argument keeps a clause of what the server says about it: without it, a model fills an id
				// it has not been given with a word of its own. One that several tools take says more, once. (pine's own
				// servers are described by pine.)
				const description = own ?? (f.prefix && !f.kind && typeof v?.description === "string" && v.description.trim() ? lead(v.description, (takers.get(k) ?? 0) > 1 ? SHARED_ARG_TEXT : ARG_TEXT) : undefined);
				takes.set(k, (takes.get(k) ?? 0) + 1);
				const values = choices.get(k) ?? new Map<string, string[]>();
				choices.set(k, values);
				const these = Array.isArray(now.enum) ? now.enum.join(", ") : "";
				values.set(these, [...(values.get(these) ?? []), action]);
				if (description) {
					const words = said.get(k) ?? new Map<string, string[]>();
					said.set(k, words);
					words.set(description, [...(words.get(description) ?? []), action]);
				}
				const had = props[k];
				if (!had) props[k] = now;
				else if (JSON.stringify(had) !== JSON.stringify(now)) props[k] = Array.isArray(had.enum) && Array.isArray(now.enum) ? { type: "string", enum: [...new Set([...had.enum, ...now.enum])] } : {};
			}
		}
		// An argument that means one thing in every action says it once. One that two actions use differently
		// ("instructions" of a new agent, and of a change to one) says it for each: left unsaid, a model fills it
		// with too little and makes up for that with calls nobody asked for.
		for (const [k, words] of said) {
			const all = [...words];
			if (k === "scope") props[k] = { ...props[k], description: all.map(([d]) => d).sort((a, b) => b.length - a.length)[0] };
			else if (all.length === 1 && all[0][1].length === takes.get(k)) props[k] = { ...props[k], description: all[0][0] };
			else props[k] = { ...props[k], description: all.map(([d, actions]) => `${actions.join(", ")}: ${d}`).join(". ") };
		}
		// An argument that takes other values in one action than in another is declared with all of them, which is
		// all a declaration can say; which belong to which action is said in words, or a model takes one of another's.
		for (const [k, values] of choices) {
			const real = [...values].filter(([v]) => v);
			if (real.length < 2) continue;
			const which = real.map(([v, actions]) => `${actions.join(", ")}: ${v}`).join("; ");
			props[k] = { ...props[k], description: props[k]?.description ? `${props[k].description}. ${which}` : which };
		}
		f.schema = { type: "object", properties: props, required: [f.key] };
		const line = (action: string, t: Tool) => {
			const p = Object.keys(t.parameters?.properties ?? {}).filter((k) => k !== "agent" && k !== "conversation");
			const req = new Set<string>(t.parameters?.required ?? []);
			const sig = [...p.filter((k) => req.has(k)), ...p.filter((k) => !req.has(k)).map((k) => `${k}?`)].join(", ");
			return `- ${action}(${sig}): ${BRIEF[t.name] ?? (f.kind === "browser" ? BROWSER_BRIEF[t.name.slice(f.prefix!.length)] : undefined) ?? firstSentence(t.description, 100)}`;
		};
		let about = /[.!?]$/.test(f.about.trim()) ? f.about.trim() : `${f.about.trim()}.`;
		if (f.kind === "browser" && f.action.has("browser_to_chrome")) {
			about += ' Two modes in owner chats (check <pine-note> for whether Pine in Chrome is connected): Pine\'s built-in Playwright browser (localhost, dev servers, app debugging, local MCP/preview services) and Pine in Chrome via browser_to_chrome (a "pine" tab group in your owner\'s real browser with all their logins and auth — for remote sites, auth/portals, shopping, and normal browsing).';
		} else if (f.kind === "computer" && servers.some((s) => s.kind === "browser")) {
			about += " For desktop apps only — use the browser tool (and browser_to_chrome when Pine in Chrome is connected) for web pages instead of driving a browser window with computer tools.";
		}
		if (several) {
			f.description = `${about} Give "what": one of these, or several at once. When your owner asks for a change and a list ("add this, and show me what else there is"), call it in the same answer as the tool that makes the change.\n${[...f.action].map(([a, t]) => `- ${a}: ${BRIEF[t.name] ?? firstSentence(t.description, 100)}`).join("\n")}${forOthers ? '\nFor what another agent has (its sources, schedules, MCP servers, skills), give "agent": X.' : ""}`;
			return;
		}
		f.description = `${about}${f.guide ? `\n\nWhat the server says about using it:\n${f.guide}\n\n` : " "}Give "${f.key}" and the arguments of that ${f.key === "action" ? "action" : "tool"} (? marks an optional one). Two actions are two calls, which can go in one answer:\n${[...f.action].map(([a, t]) => line(a, t)).join("\n")}${forOthers ? '\nTo do one of these for another agent (your owner wants agent X to watch, to be woken, to have a skill), give "agent": X.' : ""}`;
	};

	const prepare = (f: Family) => (loadout: any) => {
		const declared = loadout.declared as Tool[];
		f.members = [];
		known = [];
		standalone = [];
		for (const t of declared) {
			if (names.has(t.name)) continue;
			const family = familyOf(t);
			if (family) known.push(t);
			else if (t.name !== FIND_TOOLS) standalone.push(t);
			if (family === f) f.members.push(t);
		}
		f.guide = f.prefix && !f.kind && f.members.length ? guideOf(loadout.getNamespace?.(f.members[0].name)?.instructions) : undefined;
		build(f);
		// A family that has nothing is not declared. (A sub-agent's request is given its conversation's declarations in agents.ts.)
		return { hiddenDeclarations: [...f.members.map((t) => t.name), ...(f.members.length ? [] : [f.name])], descriptions: { [f.name]: f.description } };
	};

	/** The list tool: every list that was asked for, one after the other, each by its own tool. */
	const lists = (f: Family) => async (id: string, p: any, signal: any, onUpdate: any, ctx: any) => {
		const asked = [p?.what, p?.action, p?.list, p?.lists].flatMap((v) => (Array.isArray(v) ? v : typeof v === "string" ? v.split(/[,\s]+/) : [])).map((x) => String(x).trim()).filter(Boolean);
		const whats = [...new Set(asked)];
		if (!whats.length) throw new Error(`${f.name} needs "what": one or several of ${[...f.action.keys()].join(", ")}.`);
		// One list, or something that is no list: as any family does it, also for an action of another family.
		if (whats.length === 1) return run(f)(id, { ...p, what: whats[0] }, signal, onUpdate, ctx);
		const parts: Array<{ what: string; text: string; failed: boolean; content: any[] }> = [];
		for (const what of whats) {
			signal?.throwIfAborted();
			try {
				const r: any = await run(f)(id, { ...p, what }, signal, onUpdate, ctx);
				parts.push({ what, failed: false, content: r?.content ?? [], text: "" });
			} catch (e) {
				signal?.throwIfAborted();
				parts.push({ what, failed: true, content: [], text: e instanceof Error ? e.message : String(e) });
			}
		}
		if (parts.every((x) => x.failed)) throw new Error(parts.map((x) => `${x.what}: ${x.text}`).join("\n\n"));
		return { content: parts.flatMap((x) => [{ type: "text", text: `## ${x.what}${x.failed ? `\n${x.text}` : ""}` }, ...x.content]), details: {} };
	};

	const run = (f: Family) => async (_id: string, p: any, signal: any, onUpdate: any, ctx: any) => {
		// ("pine_board.board_answer", "functions:board_answer": the action is what stands last.)
		const wanted = String((Array.isArray(p?.[f.key]) ? p[f.key][0] : p?.[f.key]) ?? [p?.action, p?.tool].find((x) => typeof x === "string" && f.action.has(x)) ?? "")
			.trim()
			.replace(/^[\w-]+[.:/](?=[\w-]+$)/, "");
		const normalized = plain(wanted);
		const find = (g: Family) => g.action.get(wanted) ?? [...g.action].find(([a, m]) => plain(a) === normalized || m.name === wanted || plain(m.name.replace(/^mcp__/, "")) === normalized)?.[1];
		let t = find(f);
		// An action of another family, asked of this one: a tool's answer names the action ("mcp_servers lists them")
		// and not its family. There is one tool of that name, so it is carried out, and the call is not sent back.
		if (!t && wanted) {
			const others = [...fams.values()].filter((g) => g !== f && find(g));
			if (others.length === 1) t = find(others[0]);
		}
		// The browser, called with a web address and no action: there is one thing that can mean. (Only there: for
		// pine's own families a guess could be the tool that removes something.)
		if (!t && !wanted && f.kind === "browser") {
			const given = Object.keys(p ?? {}).filter((k) => p[k] !== null && p[k] !== undefined && p[k] !== "");
			const fits = given.includes("url") ? [...f.action.values()].filter((m) => given.every((k) => k in (m.parameters?.properties ?? {})) && ((m.parameters?.required ?? []) as string[]).every((k) => given.includes(k))) : [];
			if (fits.length === 1) t = fits[0];
		}
		if (!t) throw new Error(opts.leaf ? NOT_A_SUBAGENTS : `${f.name} has no ${f.key} "${wanted}". It has: ${[...f.action.keys()].join(", ")}.`);
		const mine = Object.keys(t.parameters?.properties ?? {});
		let args: Record<string, unknown> = {};
		const stray: string[] = [];
		// Old names of arguments are taken as the new ones before anything is called a stray (`ease`, which runs again below).
		for (const [k, v] of Object.entries(ease(t.name, { ...(p ?? {}) }) ?? {})) {
			if (k === f.key || (f.id === "lists" && ["action", "list", "lists"].includes(k)) || (["action", "tool", "call", "which"].includes(k) && !mine.includes(k) && typeof v === "string" && f.action.has(v))) continue;
			if (mine.includes(k)) args[k] = v;
			// An argument of another action of the family, filled in because the declaration has it: named, not passed on.
			else if (v !== null && v !== undefined && v !== "" && !(Array.isArray(v) && !v.length)) stray.push(k);
		}
		args = ease(t.name, fit(t.parameters, args));
		const outcome = await ctx.executeTool(t.name, args, { signal, onUpdate });
		const strayNote = stray.length ? `\n[${wanted} does not take ${stray.join(", ")}: left out.]` : "";
		if (!outcome.isError) {
			if (!strayNote) return outcome.result;
			return { ...outcome.result, content: [...(outcome.result?.content ?? []), { type: "text", text: strayNote }] };
		}
		const said = (outcome.result?.content ?? []).map((c: any) => (c.type === "text" ? c.text : "")).join("\n").trim();
		// Wrong arguments: say what the tool takes, so that the next call is right. A refusal is left as it is.
		const wrongArgs = WRONG_ARGS.test(said) && !/not approved|refused|denied|not done \(/i.test(said);
		throw new Error(`${said || `${wanted} failed`}${strayNote}${wrongArgs ? `\n\nWhat ${wanted} takes, in full:\n${helpOf(t, wanted)}` : ""}`);
	};

	const tools = [...fams.values()].map((f) =>
		defineTool({
			name: f.name,
			label: f.name,
			description: f.about,
			// What the model is held to is the family's own schema, put into the request by the extension below.
			parameters: Type.Object({}, { additionalProperties: true }),
			prepareLoadout: prepare(f),
			execute: (f.id === "lists" ? lists(f) : run(f)) as any,
		}),
	);

	const list = (v: unknown): string[] => (Array.isArray(v) ? v : v === undefined || v === null || v === "" ? [] : [v]).map(String).map((x) => x.trim()).filter(Boolean);
	const details = defineTool({
		name: FIND_TOOLS,
		label: "Tool details",
		description: 'Everything about an action of one of your tools: what each argument takes, the limits, examples. For when the line in the tool\'s description is not enough. "names": actions ("add_source", "click") or a whole tool ("browser").',
		parameters: Type.Object({ names: Type.Union([Type.String(), Type.Array(Type.String())]) }),
		execute: async (_id, p) => {
			const out: string[] = [];
			const skipped: string[] = [];
			const missing: string[] = [];
			let used = 0;
			for (const n of list(p.names)) {
				const fam = [...fams.values()].find((f) => f.name === n || f.id === n || f.id === `server:${n}`);
				// (a family by its name, by pine's word for the group, or by the server's name)
				const hits = fam ? fam.members : known.filter((t) => t.name === n || plain(t.name).endsWith(plain(n)));
				if (!hits.length) hits.push(...standalone.filter((t) => t.name === n));
				if (!hits.length) missing.push(n);
				for (const t of hits) {
					const f = familyOf(t);
					const a = f ? ([...f.action].find(([, m]) => m === t)?.[0] ?? t.name) : t.name;
					const h = helpOf(t, f ? `${f.name}, ${f.key} "${a}"` : t.name, f ? { name: f.name, key: f.key, value: a, several: f.id === "lists" } : undefined);
					if (out.length && used + h.length > 16000) {
						const brief = BRIEF[t.name] ?? (f?.kind === "browser" ? BROWSER_BRIEF[t.name.slice(f.prefix!.length)] : undefined) ?? firstSentence(t.description, 100);
						skipped.push(`- ${a}: ${brief}`);
						continue;
					}
					out.push(h);
					used += h.length;
				}
			}
			if (!out.length) return { content: [{ type: "text" as const, text: `Nothing is called ${missing.join(", ") || "that"}. The actions are listed in the descriptions of your tools.` }], details: {} };
			if (skipped.length) out.push(`More actions (call find_tools with their names for full schemas):\n${skipped.join("\n")}`);
			return { content: [{ type: "text" as const, text: out.join("\n\n") }], details: {} };
		},
	});

	const extension = (pi: any) => {
		pi.on("before_provider_request", (e: any) =>
			withDeclarations(shortDeclarations(e.payload, names), (d) => {
				const f = byName.get(d.name);
				return f?.schema ? { description: f.description, schema: f.schema } : undefined;
			}),
		);
		// A call the model made of a tool that is declared by itself: eased like one through a family.
		pi.on("tool_call", (e: any) => {
			ease(e.toolName, e.input);
			return undefined;
		});
		pi.on("tool_result", (e: any) => {
			if (!e.isError || !e.toolName || e.parentToolCallId || names.has(e.toolName)) return undefined;
			const said = (e.content ?? []).map((c: any) => (c.type === "text" ? c.text : "")).join("\n");
			if (!WRONG_ARGS.test(said)) return undefined;
			const t = pi.getAllTools().find((x: any) => x.name === e.toolName);
			return t ? { content: [...e.content, { type: "text", text: `\nWhat ${e.toolName} takes, in full:\n${helpOf(t, e.toolName)}` }] } : undefined;
		});
	};
	return { tools: [...tools, details], extension, names: [...names] };
}
