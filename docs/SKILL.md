---
name: pine
description: Run, configure and extend pine, the event-driven multi-agent daemon built on the pi coding agent SDK. Use when setting up agents, subscribing them to event sources (Telegram, folders, MQTT, webhooks, web addresses, feeds, mail, chat services, cameras and other devices, the computer itself), scheduling work, adding MCP servers and skills, routing events, delegating between agents, sub-agents and swarms on a board, using the Pine app (computer, phone or browser), reviewing the defences against prompt injection, or changing pine's code.
---

# Introduction

pine (PI neural engine) is a single-process daemon that hosts pi agent sessions and a SQLite event log. Sources and schedules turn outside changes and the clock into events; subscriptions, schedules, and routes turn events into work. Agents reply, run tools, delegate tasks, share boards, and publish events.

Core facts:

1. **Home directory (`~/.pine`)**: `pine.json` (daemon config, sources, routes, schedules, global MCP), `models.json` (local/custom model servers), `auth.json` (provider OAuth/keys), `acp.json` (ACP harnesses), `.env` (secrets), shared prompt files (`AGENTS.md`, `TOOLS.md`, `USER.md`), `agents/<id>/` (`agent.json`, `workspace/`, `designs/`, `skills/`, `packages/`), `data/` (`pine.db`, logs, snapshots, sessions), plus `skills/`, `packages/`, `acp/`, `views/`, `themes/`, `sources/`, and `sandbox/`.
2. **Per-agent instructions**: Each agent keeps `AGENTS.md`, `SOUL.md`, `TOOLS.md`, and `MEMORY.md` in `agents/<id>/workspace/`. Only the main agent edits pine's home-level `AGENTS.md`, `TOOLS.md`, and `USER.md` ([references/agents.md](references/agents.md)).
3. **Origin decides trust**: Owner conversations run under the agent's mode and never taint. Outside events run in isolated `~u` sessions using the agent's sandboxed `untrusted` profile with zero prompts ([references/security.md](references/security.md)).

## Which file to read

### Start here

| Chapter | What it holds |
|---|---|
| [How pine works](references/overview.md) | Events, tasks, agents, conversations, trust |
| [Install and run](references/operations.md) | Requirements, install, first start, models, updating, service, Docker, troubleshooting |

### Where you talk to pine

| Chapter | What it holds |
|---|---|
| [The Pine app](references/desktop.md) | Desktop app: window, tabs, code panel, settings, Manual tab, browser access |
| [Design](references/design.md) | Per-agent design workspaces and multi-frame canvas for HTML artboards and images |
| [Canvas](references/canvas.md) | Live interactive HTML playground (`window.pine` state, presence, cursors, and shared-session co-op) |
| [Views for the Pine app](references/views.md) | Custom TypeScript scripts that render pine inside the app's view panel |
| [The terminal UI](references/tui.md) | Tabs, slash commands, keys, modes, approvals, inline media, dictation |
| [The phone app](references/mobile.md) | Android, iPhone, and iPad over SSH or QR pairing; App Store, TestFlight, APK |
| [Privacy policy of the phone app](privacy.md) | No data collected; what stays on the device |
| [The web client](references/web.md) | pine in any browser; SSH relay and QR meeting service |

### Agents

| Chapter | What it holds |
|---|---|
| [Agents](references/agents.md) | Workspace files, persona, conversations, delegation, sub-agents, `/goal`, skills |
| [Extensions](references/extensions.md) | pi extensions and packages: installing, updating, removing, storage |
| [Teams of agents: boards and swarms](references/boards.md) | Shared task/note boards, distributed room boards, `@board` mentions, and `/swarm` |
| [Pine-to-Pine peers](references/peers.md) | Pair other pines over WebRTC P2P, Bonjour LAN, or SSH; remote `delegate` (`<agent>@<peer>`), direct peer chat, live shared rooms, and owner-peer reverse A2A |
| [Working on code](references/coding.md) | Folders, git worktrees, code pane, left-running programs, `/undo` |
| [Cleanup and storage](references/cleanup.md) | Retention rules, disk usage, workspace tidying, idle worktrees |
| [Agent Client Protocol](references/acp.md) | Vendor agent CLIs (Antigravity, Gemini CLI, Claude Code, Codex, OpenCode) as models |
| [MCP servers, web search and the browser](references/mcp.md) | Adding MCP servers; web search, page fetch, browser shortcuts and gestures, your own Chrome/Brave/Edge |
| [Operating apps on the computer](references/computer.md) | Window controls, screenshots, mouse and keyboard input, gestures and Blender examples on macOS, Windows and Linux X11 |
| [iOS simulators and Android emulators](references/simulator.md) | Boot, view, and drive local iOS simulators (macOS) and Android emulators or USB/Wi-Fi phones inside the Code pane |

### Reacting to the world

| Chapter | What it holds |
|---|---|
| [Event sources and subscriptions](references/sources.md) | Watching, subscribing, sending, reading through a source, secrets, trust |
| [Source types](references/source-types.md) | All 22 built-in source types, options, events, and custom types |
| [Schedules and routes](references/events.md) | Scheduled tasks; event routes, topics, typed decision models, webhooks |
| [Recipe: a page as an agent's control panel](references/interfaces.md) | Control-panel web page wired to an agent |

### Setting pine up

| Chapter | What it holds |
|---|---|
| [Setup by asking an agent](references/setup.md) | Setup tools, scopes, confirmation rules |
| [Configuration files](references/configuration.md) | Every key in `pine.json`, `agent.json`, `models.json`, and `.env` |
| [Security and its limits](references/security.md) | Sandbox, modes, approvals, origin trust, known limits |

### Reference

| Chapter | What it holds |
|---|---|
| [Commands](references/commands.md) | Every `pine` CLI command |
| [Control API](references/api.md) | HTTP API for scripts and UIs |
| [Technology](references/stack.md) | Runtime, system programs, OS helpers, test coverage |

To work on pine's own codebase, read [AGENTS.md](../AGENTS.md) and [docs/dev](dev/README.md).

## If you are an agent running inside pine

Search `manual` before answering questions about pine or claiming something is impossible, then read the matching part.

**Tool families**: Direct tools are `read`, `bash`, `edit`, `write`, `grep`, `find`, `ls`, `delegate`, `subagent`, `todo`, `question`, `design`, `canvas`, `open_file`, `manual`, `download`, `find_tools`, plus the bundled `web` MCP tools. Other tools are grouped into families (`pine_list`, `pine_sources`, `pine_schedules`, `pine_mcp`, `pine_skills`, `pine_extensions`, `pine_agents`, `pine_settings`, `pine_board`, `pine_other`, `pine_conversations`, and one tool per MCP server). Call a grouped tool with `action: "<name>"` — for example, `pine_sources` with `action: "add_source"`. Use `find_tools` to inspect full arguments and examples ([references/agents.md](references/agents.md)).

**Configuration rules**:
- Use setup tools, never edit pine's config files directly (pine's home is closed to agents).
- `pine_list` (`what: [...]`) lists configured state. All agents (owner turns): `sources`, `schedules`, `mcp_servers`, `skills`, `models`, `peers`, `routes` (own routes), `conversations`, `boards`. Main agent also gets `agents`, `settings`, `extensions`, `storage`, and sees all routes.
- Omitting `scope` applies to the current conversation (or the agent if already in its `main` conversation). Only pass `agent` or `global` when the owner explicitly asks.
- For features with no agent tool (control API config, ACP installs, raw `.env` entries), tell the owner the exact config or `pine` command to run.
- Never retry after `"Not approved"`; report what was proposed and why. Never ask for secrets in chat: omit them so pine prompts the owner directly.

### Tools for all agents

Available in owner conversations (sub-agents omit setup, delegation, and conversation-management tools):

| Tool | Use | Read |
|---|---|---|
| `sources`, `add_source`, `remove_source`, `subscribe`, `unsubscribe`, `send`, `read_source`, `publish_event` | Watch outside events, subscribe/unsubscribe, send or read through a source, or publish on allowed topics | [sources.md](references/sources.md) |
| `schedules`, `add_schedule`, `remove_schedule` | Run a task on `cron`, `every`, `at`, `in`, or `start: true` (each pine startup) | [events.md](references/events.md) |
| `routes`, `add_route`, `remove_route` | Event rules without waking an agent; non-main agents manage routes for their own sources/allowed topics | [events.md](references/events.md) |
| `mcp_servers`, `add_mcp_server`, `remove_mcp_server` | Connect/remove a remote (`url`) or local (`command`) MCP server; owner confirms | [mcp.md](references/mcp.md) |
| `skills`, `add_skill`, `remove_skill` | Store a managed procedure or register a workspace skill folder | [agents.md](references/agents.md) |
| `conversations`, `read_conversation`, `ask_conversation` | List, read, or message your own conversations and those of agents you can delegate to (main sees all) | [agents.md](references/agents.md) |
| `delegate`, `give_files` | Hand a task or file copies to another agent | [agents.md](references/agents.md) |
| `subagent` | Run parallel tasks in clean contexts; batches form a board work pool | [boards.md](references/boards.md) |
| `boards`, `board_read`, `board_post`, `board_claim`, `board_progress`, `board_done`, `board_answer`, `board_remove` | Coordinate shared tasks and notes on a board | [boards.md](references/boards.md) |
| `state_get`, `state_set` | Read or write small shared state values | [agents.md](references/agents.md) |
| `events` | Read recent visible events from pine's event log (`topic`, `after`, `trace`, `limit`) | [events.md](references/events.md) |
| `design` | Open, inspect, export (PDF/PNG), or clear pins on HTML artboards and images in `agents/<id>/designs/` | [design.md](references/design.md) |
| `canvas` | Build and operate live interactive HTML playgrounds shared across owner, guests, and room agents (`window.pine`) | [canvas.md](references/canvas.md) |
| `download` | Fetch a public `https` URL byte-for-byte into your workspace | [mcp.md](references/mcp.md) |
| `stop_program` | Stop any process group left running in this conversation (dev server or `background: true` command); omit `id` to list running programs | [coding.md](references/coding.md) |
| `remove_worktree` | List (omit `name`) or remove sub-task git worktrees owned by this conversation | [coding.md](references/coding.md) |
| `request_access` | Ask the owner for a folder outside your sandbox or shell network access | [security.md](references/security.md) |
| `cleanup`, `release_files` | Change retention/protection rules or run cleanup now; mark workspace files safe to tidy (deletes nothing) | [cleanup.md](references/cleanup.md) |
| `question`, `todo` | Ask the owner a clickable option question (text, shared reference `media`, or per-option local image/video/audio `options[].media`); maintain a visible step list sent whole each update | [setup.md](references/setup.md) |
| `models`, `manual`, `find_tools` | List models, search/read pine docs, inspect full tool schemas | [agents.md](references/agents.md) |
| `mcp__computer__` | Operate desktop apps with `computer` (owner turns, unsandboxed agents only). Use `app_snapshot` for controls, `app_screenshot` for coordinates and `app_input` for combined gestures | [computer.md](references/computer.md) |
| `/goal`, `/swarm` | Owner-only slash commands: loop until judged met, or lead sub-agents on a board | [agents.md](references/agents.md) |

### Main-agent-only tools

Other agents direct the owner to the main agent for these:

| Tool | Use | Read |
|---|---|---|
| `agents`, `create_agent`, `update_agent`, `rename_agent`, `remove_agent` | Create, edit, rename, or permanently delete agents (with their folders) | [setup.md](references/setup.md) |
| `settings`, `set_setting` | Read or change pine's global settings and defaults | [setup.md](references/setup.md) |
| `add_model_server`, `remove_model_server`, `add_model`, `configure_model`, `remove_model` | Manage local/custom OpenAI-compatible model servers and their models | [operations.md](references/operations.md) |
| `sign_in`, `sign_out` | Sign in/out of model providers (OAuth or API key), web search keys (`brave`, `keenable`), and TypeSafe (`typesafe` for Jev) | [setup.md](references/setup.md) |
| `sign_in_mcp_server` | Run OAuth sign-in for a remote MCP server | [mcp.md](references/mcp.md) |
| `add_decision_model`, `remove_decision_model` | Configure typed-question decision models for routes | [events.md](references/events.md) |
| `extensions`, `add_extension`, `update_extension`, `remove_extension` | Install, update, or remove pi extensions/packages (npm, git, or workspace path) | [extensions.md](references/extensions.md) |
| `add_source_type`, `remove_source_type` | Add or remove custom event source types | [sources.md](references/sources.md) |
| `set_conversation`, `remove_conversation` | Pin, open/close tabs, rename, or delete any agent's conversations | [agents.md](references/agents.md) |
| `storage`, `workspace_files`, `clean_workspace` | Check disk usage and tidy an agent's workspace together with that agent | [cleanup.md](references/cleanup.md) |

## The shortest working setup

```bash
npm install -g @pmndre/pine
pine init
pine
```

`pine init` creates `~/.pine` with the main agent (`main`) and three bundled MCP servers (`web`, `browser`, and `computer`), downloads Chromium for browser tools, and on Linux sets up the `bwrap` sandbox. Then connect a model:
- Provider account or API key: `pine login <provider>` (e.g. `anthropic`, `openai-codex`, `github-copilot`, `google-ai-ultra`).
- Vendor agent CLI over ACP (owner-only; no agent tool installs ACP programs): `pine acp add <id>` then `pine acp login <id>` (`antigravity-acp`, `gemini`, `claude-acp`, `codex-acp`, `opencode`, `cursor`; [references/acp.md](references/acp.md)).
- Local/OpenAI-compatible server: `pine model add <name> <url>` ([references/operations.md](references/operations.md)).

To connect Telegram, ask `main` to watch Telegram, enter the bot token in pine's dialog, message the bot, and enter the six-digit pairing code ([references/source-types.md](references/source-types.md)). To add a specialist agent, ask `main` to create one ([references/agents.md](references/agents.md)).

## Vocabulary

| Term | Meaning |
|---|---|
| event | A log record in `data/pine.db`: `topic`, `payload`, `source`, `trust`, `cause` |
| topic | Slash-separated name matched with `+` (one segment) and `#` (remaining segments) |
| source | Reports outside events; runs when enabled and subscribed, named by a route (`source/<key>/...`), or `"start": "always"` |
| subscription | A conversation (or global rule) woken by a source's events |
| route | A rule in `pine.json` that reacts to matching topics (set state, call a model, ask a decision model, run a script, publish, or wake an agent) |
| decision model | A fast classifier queried by routes with typed yes/no, choice, or score questions |
| schedule | A task triggered by `cron`, `every`, `at`, `in`, or `start: true` |
| task | One queued or running turn for one agent |
| session | A conversation with history; `new` starts an empty one-off conversation per event |
| sub-agent | A clean-context copy of an agent running one task |
| board | Shared tasks and notes for a multi-agent or sub-agent job |
| goal, swarm | `/goal`: loops until a judge confirms completion. `/swarm`: lead agent coordinates sub-agents on a board |
| owner | Authenticated operator (UI, paired Telegram, control API, schedules); all other input is untrusted |
| untrusted (`~u`) | Isolated sandboxed session started by an outside event, using the agent's `untrusted` profile with zero prompts |
| approval | Owner confirmation for a single tool call |
| mode | Sandbox and approval policy: `safe`, `auto`, `manual`, `bypass`, plus `plan` overlay |
| extension | A pi extension or package loaded into pine sessions |
