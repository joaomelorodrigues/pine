# Agents

Multi-agent boards and swarms are in [boards.md](boards.md).

An agent is a folder under `agents/` in pine's home. Its folder name is its id: lowercase letters, digits, `-` and `_`, starting with a letter or digit (`create_agent` requires a leading letter and 2–31 characters).

```
agents/gonzo/
  agent.json     settings (configuration.md); {} is enough
  workspace/     working folder and self-managed instruction files:
    AGENTS.md      purpose and how it works
    SOUL.md        character and tone
    TOOLS.md       tool defaults on top of global TOOLS.md
    MEMORY.md      facts and decisions that outlive a conversation
  sessions/      conversation histories (<session>/ and _tasks/<task-id>/)
  skills/        agent-scoped managed skills, one folder each
  conversations/ conversation-scoped setup (sources, MCP, skills, schedules); made on demand
  designs/       Design pane workspaces (<workspace>/); made on demand (design.md)
  packages/      installed pi extension packages for this agent (extensions.md)
  extensions/    optional loose pi extensions placed by hand (extensions.md)
  AGENTS.md      optional owner rules the agent cannot edit
  SYSTEM.md      optional base prompt replacing pine's built-in base prompt
```

## Creating and meeting an agent

Ask the main agent to create, change, rename or remove an agent (`create_agent`, `update_agent`, `rename_agent`, `remove_agent`). In `auto`, pine asks before removing an agent or switching one to `bypass`, including through a reset ([setup.md](setup.md#agents)). By hand: create `agents/<id>/agent.json` (`{}`) and `workspace/AGENTS.md`, run `pine check`, and restart.

When `create_agent` runs, it writes `workspace/AGENTS.md` from `instructions` and copies `SOUL.md`, `TOOLS.md` and `MEMORY.md` from `examples/home/agents/main/workspace/` (empty stubs in new homes). Older homes that still contain pine's former placeholder text in those files or in the global `AGENTS.md`, `TOOLS.md` or `USER.md` are treated as empty and omitted from prompts.

**First message.** The first time you message a new agent (including the main agent), it introduces itself in two or three sentences before answering. Events, delegated tasks and sub-agents do not trigger or consume this introduction, and no agent starts a conversation on its own.

| Key | Default | Meaning |
|---|---|---|
| `defaults.introduce` | `true` | Set `false` in `pine.json` (or via `set_setting`) to skip agent self-introductions |

The main conversation's welcome text is UI-only and never sent to the model ([desktop.md](desktop.md)).

## Instruction files

An agent edits its four top-level workspace files (`AGENTS.md`, `SOUL.md`, `TOOLS.md`, `MEMORY.md`) itself as you guide it. `agents/<id>/AGENTS.md` holds owner-only rules the agent cannot modify. `MEMORY.md` is sent whole, so pine reminds the agent to trim it past 6,000 characters. When an agent updates any workspace instruction file during an owner turn (or when `main` updates shared `AGENTS.md`, `TOOLS.md`, or `USER.md`), the UI shows an inline diff card below the reply. You can edit, undo, or restore the change right there, or jump to the full file in the Agent panel or Settings. To edit another agent's files, ask the main agent (`update_agent` with `instructions`, `soul`, or `tooling`). Untrusted `~u` runs cannot write any of these files ([security.md](security.md)).

### Shared files for all agents

Three files in pine's home apply to every agent; only you and the main agent edit them. An agent's own `AGENTS.md` and `TOOLS.md` load after the global ones and win on conflicts.

| File | Scope | What goes in it |
|---|---|---|
| `AGENTS.md` (pine home) | All agents | Shared behaviour and traits ("Answer in English.") |
| `TOOLS.md` (pine home) | All agents | Shared tool defaults and setup notes ("Search with ripgrep.") |
| `USER.md` (pine home) | All agents | Facts about you (name, role, preferences) |

When you tell the main agent a preference: a general tool default goes into global `TOOLS.md` ("for you alone" -> its own `workspace/TOOLS.md`; "for agent X" -> `update_agent`); behaviour "for all agents" goes into global `AGENTS.md`, otherwise its own `workspace/AGENTS.md`. Other agents always write into their own workspace files.

## Workspaces

Set `workspace` in `agent.json` to point an agent at a specific directory (often a repo):

```json
{ "workspace": "~/dev/house" }
```

In `safe` and `manual` mode, shell and file tools stay inside that folder plus `sandbox/<id>/` (mapped as `~` in the sandboxed shell). In `auto` and `bypass` mode, tools reach your whole account ([security.md](security.md)). Agents cannot open each other's workspaces; they exchange copies through `delegate`, `ask_conversation` and `give_files`. Two agents configured with the same `workspace` path can overwrite each other's files.

To work in a different folder for one conversation, open that folder for the session (`pine <folder>` or the UI bar); its `AGENTS.md` or `CLAUDE.md` loads too ([coding.md](coding.md)).

## What an agent sees

1. pine's base prompt (or `agents/<id>/SYSTEM.md` if present).
2. Instruction files in the exact order below (missing or untouched template files are skipped).
3. Skill index (name + description, one line per skill).
4. `<pine>` block: agent id and connected MCP servers.
5. `<pine-note>` ahead of a message when state changed beyond the clock: time, mode, model, delegate roster, opened folder, network access, running programs, open `todo` items, shared browser, long `MEMORY.md` warning, `state.inject` facts, unread skill warnings, a previous turn stopped by `taskTimeoutSec`, and outside-content mark. External text cannot spoof `<pine-note>` tags.

| File | Location | Role |
|---|---|---|
| `SYSTEM.md` | `agents/<id>/` | Optional owner file; replaces pine's base prompt |
| `AGENTS.md` | pine's home | Rules for all agents |
| `AGENTS.md` | `agents/<id>/` | Owner-only rules for this agent |
| `AGENTS.md` | workspace | Agent's own purpose and instructions |
| `CLAUDE.md` | workspace | Optional; loaded alongside workspace `AGENTS.md` |
| `SOUL.md` | workspace | Agent's character and tone |
| `TOOLS.md` | pine's home | Tool defaults for all agents |
| `TOOLS.md` | workspace | Agent's own tool defaults |
| `USER.md` | pine's home | Facts about you |
| `MEMORY.md` | workspace | Agent's long-term memory |
| `AGENTS.md`, `CLAUDE.md` | opened folder | Project instructions for this conversation ([coding.md](coding.md)) |
| `context` files | paths in `agent.json` | Extra owner-configured instruction files |
| `SKILL.md` | skill folders | Only name and description in prompt; body read on demand |

No other files (`IDENTITY.md`, `HEARTBEAT.md`, etc.) are auto-loaded. Instruction files and skills in `~` or parent folders above the workspace are ignored. In owner conversations, instruction files open the conversation as a fixed prefix; later additions arrive in `<pine-note>`.

**Rich output.** `![caption](path)` with a workspace file renders images/video or plays audio (`wav`, `mp3`, `m4a`, `ogg`, `flac`) — download web images first and never play audio via shell ([desktop.md](desktop.md)). `<details><summary>…</summary>…</details>` folds long blocks ([tui.md](tui.md)).

### Tool families

In owner conversations, pine groups less frequent tools into **families** to cut prompt token overhead. Standalone tools stay top-level: `read`, `bash`, `edit`, `write`, `grep`, `find`, `ls`, `download`, `delegate`, `subagent`, `todo`, `question`, `design`, `open_file`, `manual`, `find_tools`, plus the bundled web tools (`mcp__web__search`, `mcp__web__fetch`).

Each family takes a selector key and that action's arguments. Most families use `action`; `pine_list` uses `what` (accepting a list of names), and any family whose members already take an `action` parameter — including `browser` (because of `browser_tabs`) — uses `tool` (falling back to `call` or `which`).

| Family | Key | Actions |
|---|---|---|
| `pine_list` | `what` | All agents: `sources`, `schedules`, `mcp_servers`, `skills`, `models`, `peers`, `routes`, `conversations`, `boards`. Main agent also gets `agents`, `settings`, `extensions`, `storage`. |
| `pine_sources` | `action` | `subscribe`, `unsubscribe`, `add_source`, `send`, `read_source`, `remove_source`, `publish_event`; main agent also gets `add_source_type`, `remove_source_type`. |
| `pine_schedules` | `action` | `add_schedule`, `remove_schedule`. |
| `pine_mcp` | `action` | `add_mcp_server`, `remove_mcp_server`, `list_mcp_resources`, `list_mcp_resource_templates`, `read_mcp_resource`; main agent also gets `sign_in_mcp_server`. |
| `pine_skills` | `action` | `add_skill`, `remove_skill`. |
| `pine_extensions` | `action` | Main agent only: `add_extension`, `update_extension`, `remove_extension`. |
| `pine_agents` | `action` | Main agent only: `create_agent`, `update_agent`, `rename_agent`, `remove_agent`, `workspace_files`, `clean_workspace`. |
| `pine_settings` | `action` | All agents: `add_route`, `remove_route` (own routes). Main agent also gets `set_setting`, `add_decision_model`, `remove_decision_model`, `add_model_server`, `remove_model_server`, `add_model`, `configure_model`, `remove_model`, `sign_in`, `sign_out`. |
| `pine_board` | `action` | `board_read`, `board_post`, `board_claim`, `board_progress`, `board_done`, `board_answer`, `board_remove` ([boards.md](boards.md)). |
| `pine_other` | `action` | `request_access`, `give_files`, `cleanup`, `release_files`, `set_notifications`, `stop_program`, `remove_worktree`, `state_get`, `state_set`, `events`. |
| `pine_conversations` | `action` | All agents: `read_conversation`, `start_conversation`, `ask_conversation`. Main agent also gets `set_conversation`, `remove_conversation`. |
| `browser` (and other MCP servers) | `tool` / `action` | One family per MCP server, named after the server (`mcp_<name>` if reserved). `browser` uses `tool` (e.g. `tool: "browser_navigate"`). |

This manual refers to actions by their own names: `add_source` means `pine_sources` with `action: "add_source"`; `sources` means `pine_list` with `what: ["sources"]`; `mcp__browser__browser_navigate` means `browser` with `tool: "browser_navigate"`.

Approvals, `approve`/`deny` lists and plan mode evaluate the underlying tool name. Invalid arguments return the action's full schema and description. Untrusted runs declare only their profile's tools individually.

| Tool | Purpose |
|---|---|
| `find_tools` | Owner conversations only. `names`: action names or a family name; returns full parameter schemas, limits and examples. |

### The manual tool

Available in all owner runs (omitted in untrusted runs). Indexes this manual by heading and by table rows whose first column is backticked, plus registered local source types.

| Call | Returns |
|---|---|
| `manual` with `search` | Top matching sections/rows with ids and matching lines (up to 6 queries at once, with synonym expansion). |
| `manual` with `read` | Full text of up to 8 ids; long parts paginate (`id@2`, `id@3`). |
| `manual` with neither | Table of contents of all parts. |

In a shell, `pine manual <words>` and `pine manual --read <id>` run the same lookup (without installation-specific source types).

## Sessions

| Session value | Behaviour |
|---|---|
| omitted / `main` | The agent's permanent `main` conversation |
| `<name>` | A separate named conversation (`tg-123456`, `case-okapi`) |
| `new` | A one-off session for that single task |

Display names (`/rename` or Rename in the app) accept arbitrary UTF-8 ("Login fix 🔐", "修复登录") while keeping a filesystem-safe key on disk; either finds the conversation. Routes select sessions via `session`, CLI via `--session`. Untrusted runs use a separate `<session>~u` twin so they never read or append to your conversation.

`pine reset <agent> [session]` (or `/reset`) archives the session directory as `.reset-<timestamp>` (kept for `cleanup.eventDays`, default `30`), drops finished tasks from `pine tasks`, runs any queued tasks fresh, and ends conversation-scoped subscriptions.

**Automatic expiry.** Named conversations (yours, delegation threads, route sessions) are removed after `cleanup.conversationDays` (default `7`; override per agent, `0` disables) of inactivity, **unless** the conversation is:
- `main`, pinned (`/pin`), open in a UI tab, or in a custom zone;
- subscribed to a source, attached to its own schedule, or targeted by a route's `session`;
- running a goal (`active` or `paused`) or a swarm (`active`, `waiting`, or `paused`).

Conversation-scoped sources, MCP servers, skills and schedules are deleted with the conversation ([cleanup.md](cleanup.md)).

### Per-conversation model, reasoning and mode

Each conversation can override its agent's default model, reasoning level and mode independently. In the Pine app use the composer controls; in the terminal UI or via the control API:

| Command / Endpoint | Effect | Persistence |
|---|---|---|
| `/model [provider/id\|default]` · `POST /agents/<id>/model` | Switch model for this conversation (`null` / `default` resets) | Persists across restarts |
| `/reasoning [off\|minimal\|low\|medium\|high\|xhigh\|max\|default]` · `POST /agents/<id>/thinking` | Switch reasoning level for this conversation | Persists across restarts |
| `/mode [auto\|safe\|manual\|bypass\|plan\|default]` · `POST /agents/<id>/mode` | Switch mode for this conversation (`anyway: true` keeps `bypass` while tainted) | `auto`, `safe`, `manual` persist; `bypass` and `plan` reset on daemon restart (`plan` keeps the underlying persisted level) |

Untrusted (`~u`) runs ignore per-conversation overrides and use the agent's defaults (`safe` level).

### Compaction

Long conversations compact automatically when context fills up, or manually via `/compact` or `POST /agents/<id>/compact` `{ session? }`. Compaction waits its turn like a message; pine stores the redacted summary (`tokensBefore`, optional `tokensAfter`, `summary`) on the compaction task, shows it inline in the Pine app and terminal UI, and serves it via `GET /tasks/<id>/transcript`.

### A message while the agent works

A new message sent to a busy conversation steers into the active run so the agent reads it at its next step and addresses it first. Messages queue instead when: the reply goes elsewhere (e.g. Telegram during other work), a route sets `"whenBusy": "queue"`, or you send with `alt+enter` in the terminal UI. An unread steered message runs as the next task.

In the Pine app, steered messages display "not read yet" or "read HH:MM". Until read, **send now** interrupts the active step, **edit** pulls the message back into the composer, and **cancel** drops it (queued messages also offer **edit** and **cancel**). API equivalents: `POST /tasks/<id>/now` and `POST /tasks/<id>/withdraw` ([api.md](api.md)).

### Asking the owner

| Tool | Behaviour |
|---|---|
| `question` | One question per call (optional `header` ≤ 12 chars, optional shared reference `media` array of local image/video/audio paths, ≥2 `options` with labels, optional descriptions, and optional local `media` paths, `multiSelect`). Returns immediately; the agent ends its turn or continues independent work. |

You answer with your next normal message (which settles all open questions in that conversation), by picking an option in the app, or individually via `POST /questions/<id>/answer` and `POST /questions/<id>/cancel` ([api.md](api.md#questions)). Open questions stay open across turns started by schedules, events, or other conversations until you settle them. A turn that calls `question` blocks a goal and puts a swarm into `waiting`.

## Zones

Zones organize conversations across agents into collapsible wells at the top of the sidebar. Pine ships with two built-in zones and supports custom zones:

- **Pinned** (`pinned`): hidden at rest when empty and revealed as a drop target during drags. Pinned conversations never expire from inactivity. By default they stay in the main list too; enable **Only show in zone** in its menu (or use **Only show in zones** in the sidebar's global `≡` menu) to hide them below.
- **Archive** (`archive`): hidden at rest when empty or when **Hide → Archive** is checked in the sidebar's `≡` menu, and always revealed as a translucent Archive drop well (green check icon, green drag-over ring) during drags. When shown and populated, Archive appears as a subdued gray well with a green check icon; its conversations stay hidden from the main list and are deleted automatically after `cleanup.archiveDays` (default `7`; `0` keeps them forever, configurable globally or per agent in **Settings > Storage > Cleanup rules**).
- **Custom zones**: hidden at rest when empty, revealed as drop targets during drags. Cross-agent, mutually exclusive with Pinned and Archive, and never expire from inactivity while in a zone. Default to **Only show in zone** (configurable independently per zone, or toggled across all zones at once via the tri-state **Only show in zones** master option in the sidebar's `≡` menu), support optional section colors, and can be renamed inline on double-click or from their menu. **Removing a zone leaves its conversations intact.**

Zones follow **Global defaults** out of the box (mirroring the sidebar's global view, rails, and alignment) and adhere to sidebar search. Open any zone's `⋯` menu (or right-click its header) for per-zone **Group by**, **Sort by**, **Show**, **Layout**, and **Global defaults** (checked by default, greying out those four presentation options; uncheck it to customize that zone on its own), alongside an independent **Only show in zone** (omitted on Archive), rename, color, remove, or empty Archive. Reorder zones (including Pinned and Archive) by dragging their headers or pressing `Alt+↑`/`Alt+↓`.

| Interface | Operations |
|---|---|
| Pine app | Drag onto Pinned, Archive, a custom zone, or `+ New zone` (creates a new zone on drop); right-click **Archive** or **Move to Zone**; reorder headers by drag or `Alt+↑`/`Alt+↓`; double-click to rename, or open `⋯` / right-click for per-zone **Group by**, **Sort by**, **Show**, **Layout**, **Global defaults**, **Only show in zone**, rename, color, remove, or empty Archive; use **Only show in zones** and **Hide** (**Archive**, **Ephemeral**, and custom pattern rules) in the sidebar's `≡` menu ([desktop.md](desktop.md)) |
| Control API | `GET /zones`, `POST /zones`, `POST /agents/<id>/pin` ([api.md](api.md)) |

## Branching a conversation

Fork a conversation from any of your completed messages (or the end) to explore an alternative path independently. Agents cannot branch.

| Interface | How |
|---|---|
| Pine app | **Branch from here** on a message, or **Branch** in the conversation menu (`…into a worktree` for a fresh worktree) |
| Terminal UI | `/branch` (pick a message), `/branch <name>` (from end); add `--worktree` (`-w`) |
| Control API | `POST /agents/<id>/branch` `{ session, at?, to?, worktree? }` ([api.md](api.md)) |

Unnamed branches become `<session>-branch`, `<session>-branch-2`, etc. With `worktree`, the branch runs on git branch `pine/<name>` in its own worktree ([coding.md](coding.md)).

- **Copied:** history up to `at`, task records and tool media, frozen instruction prefix, opened folder, per-conversation `model`, `thinking` and persisted `mode`, remapped bookmarks, and branch back-reference.
- **Not copied:** tool/path/network grants, ephemeral modes (`bypass`/`plan`), conversation-scoped setup (sources, MCP servers, skills, schedules), goal, swarm, pin, or `/undo` file snapshots (`/undo` only covers the branch's own turns).
- **Refused on:** working conversations, pending/running messages, `~u` sessions, or stricter-mode (`~`) threads.

## Moving a conversation to another agent

Hand an existing conversation to another agent; owner-only (no agent tool).

| Interface | How |
|---|---|
| Pine app | Drag onto another agent in the sidebar or **Move to Agent** (supports multi-select; confirms first) ([desktop.md](desktop.md)) |
| Control API | `POST /agents/<id>/move` `{ session, to }` ([api.md](api.md)) |

Moving copies the conversation to the target agent and removes the original. Moving `main` generates a fresh key (`s<timestamp>`); colliding keys get `-2`, `-3`, etc.

- **Copied:** full history (including tool outputs), task records and tool media, opened folder (if the target agent may work there; otherwise target's workspace), per-conversation `model` and `thinking` (when different from target defaults), remapped bookmarks, display name, and pin.
- **Not copied:** per-conversation `mode`, grants, frozen instruction prefix (target loads its own instructions), conversation-scoped setup (sources, MCP servers, skills, schedules — removed with the original), goal, swarm, or `/undo` history.
- **Refused on:** working or pending conversations, conversations in a worktree (merge or discard first), `~u` sessions, or stricter-mode (`~`) threads.

## Handing work to another agent

| Tool / Key | Default / Notes |
|---|---|
| `delegate` | `delegate(agent, task, wait?, thread?, worktree?, files?)` — sends a self-contained task to another agent. Multiple calls in one turn run in parallel. |
| `delegates` | `["*"]` in `agent.json`: all agents except the `main` agent (for `main`, all other agents). Name `main` explicitly to allow delegating to it; `[]` removes `delegate`. |
| `limits.maxDelegationDepth` | `3` — maximum call chain depth. Agents already waiting up the chain cannot be called again. |

- **Threads:** omit `thread` for a fresh run (on the conversation's board when in a swarm); pass `thread: "<any text>"` to continue a named thread with that agent.
- **Async (`wait: false`):** returns immediately; the answer arrives later as a message (also when a daemon restart cut the task off).
- **Worktrees (`worktree`):** `true` or `"<name>"` (owner conversations with a folder; incompatible with `thread`) runs in a dedicated sub-task worktree. Worktrees with edits or a moved `HEAD` stay open with no auto-commit (manage via `remove_worktree`). When the task ends, pine removes a new, untouched worktree only if it can verify that the base already includes its commit. Works with `wait: false` (the answer carries the worktree status, including after a daemon restart).
- **Mode:** the target runs in the stricter of its mode and the caller's (`manual` < `safe` < `auto` < `bypass`). A `thread` held to a stricter mode runs in `<thread>~<mode>`, which is read/removed like any session and continued only via `delegate` with the same `thread`.
- **Roster blurb:** callers see the first non-heading paragraph of the target's `workspace/AGENTS.md` (up to 240 characters; falls back to `description` in `agent.json`).

### Files between agents

Workspaces are mutually isolated; pine copies files across boundaries on demand:

| Tool | Direction and destination |
|---|---|
| `delegate` / `start_conversation` / `ask_conversation` (`files`) | Caller -> receiver: copies land in receiver's `inbox/from-<caller>-<stamp>/`. Omit `files` when calling another conversation of the same agent. |
| `give_files` (`files`) | In a direct owner conversation, registers local files **or folders** zero-copy on disk as deliverable cards under the turn and in **Files → Shared data** (no size cap, no duplicate copy). During a delegated or cross-agent `start_conversation` / `ask_conversation` task, copies land in caller's `inbox/from-<agent>-<stamp>/`. In shared rooms / A2A tasks, stages immutable file artifacts for remote participants. |

Limits: max **20 files** per call, **20 MB** per file, **60 MB** total; files only (no directories). Filenames matching instruction files (`AGENTS.md`, `AGENTS.override.md`, `CLAUDE.md`, `SYSTEM.md`, `SKILL.md`, `SOUL.md`, `TOOLS.md`, `MEMORY.md`, `USER.md`) are renamed `copy-of-<name>`. Copies are independent of originals. Untrusted runs and sub-agents cannot send or return files.

## Talking to another conversation

Owner conversations (not sub-agents or untrusted runs) can inspect, start, or message conversations of the same agent or any agent in `delegates` (all agents for `main`).

| Tool | Family | Purpose |
|---|---|---|
| `conversations` | `pine_list` | List reachable conversations with name, key, tab/pin/zone/archived/working status, folder or worktree, and expiry. |
| `read_conversation` | `pine_conversations` | Read messages and answers without waking the target (`last`: default `10`, max `30`; `before`: paginate backwards). Shows tool names/subjects, not tool outputs. |
| `start_conversation` | `pine_conversations` | `start_conversation(name, message, agent?, wait?, files?)` — starts a new, persistent conversation with its first message and returns its reply. Runs in that agent's default workspace, stays in its conversation list (reachable later via `ask_conversation` and `read_conversation`), and does not open a UI tab. Refuses names that already exist. |
| `ask_conversation` | `pine_conversations` | `ask_conversation(name, message, agent?, wait?, files?)` — sends a self-contained message into an existing conversation. Runs with that conversation's history, folder/worktree, model, grants and tools; queues behind active work instead of interrupting. Refuses names that do not exist. |

- **Live UI & follow-ups:** the caller shows a collapsible child line while waiting; the target shows the incoming message (`from <thread>`) and reply in its history (and appears in the sidebar list immediately). Both threads keep the full exchange, so follow-up calls with `ask_conversation` continue naturally. `wait: false` returns immediately and delivers the answer later.
- **Files:** same-agent conversations share a workspace (name paths directly; `files` is rejected). Cross-agent calls copy files via `files` and `give_files`.
- **When to use what:**
  - `start_conversation`: start a **new** persistent conversation (yours or a delegate's) with an opening message — stays in the conversation list, does not open a UI tab, and refuses existing names.
  - `ask_conversation`: send a message to an **existing** thread holding its own history, folder/worktree, model, and grants — refuses missing names.
  - `read_conversation`: peek at an existing conversation without waking it.
  - `set_conversation` (`main` agent only): manage UI tabs on the owner's screen (including opening an empty tab for the owner to write in), pins, and renames ([setup.md](setup.md#conversations-and-tabs)).
  - `subagent`: throwaway parallel copies of yourself in the same workspace (no conversation kept in the list).
  - `delegate`: a fresh one-off task for another agent, or a mode-clamped private `thread-` inheriting your folder and board.
  - `pine_board`: multi-worker task queues with dependencies ([boards.md](boards.md)).
- **Safeguards:**
  - **Names, duplicates & cleanup:** `start_conversation` refuses reserved names (`main`, `new`, names containing `~`) and any name already used by an existing conversation or open tab. Neither `start_conversation` nor `ask_conversation` sets a folder, worktree, or goal; unpinned conversations started by agents expire under `cleanup.conversationDays`.
  - **Deadlocks & depth:** wait cycles (`A` -> `B` -> `A`) are rejected immediately (reply directly or use `wait: false`). Chains stop at `limits.maxDelegationDepth` (`3`). Self-messaging is rejected.
  - **Mode boundaries:** a stricter-mode caller (`manual` or `safe`, including a conversation with a stricter per-conversation mode override) cannot start or message a wider-mode conversation (`auto` or `bypass`); use `read_conversation` or `delegate` instead.
  - **Restricted sessions:** `~u` sessions and stricter-mode (`~`) threads cannot be messaged.
- **Conversation references:** when you attach a conversation reference to a message (desktop composer or `references` in `POST /agents/<id>/prompt`), pine sends only the pointer (not the transcript) and grants that specific conversation read-only `read_conversation` access to that specific target conversation — even across agents not in `delegates`. The grant does not widen `start_conversation` or `ask_conversation`, does not carry to other conversations, persists across restarts, and is revoked when either conversation is removed. `~u` (incognito) and self-references are rejected.

## Sub-agents

`subagent` starts parallel copies of the current agent with empty histories in the same workspace. Sub-agents cannot delegate or spawn further sub-agents, and return only their final answer.

| Argument / Key | Default / Notes |
|---|---|
| `tasks` | Array of self-contained tasks (one per sub-agent; name paths and required output). |
| `model` | Optional `provider/model` override (owner runs only; list via `models`). |
| `thinking` | Optional `off`, `minimal`, `low`, `medium`, `high`, `xhigh`, `max` (default: agent's level; owner runs only). |
| `worktree` | `true`, `"<name>"` (1 task), or `["n1", ...]` (1 per task): creates or re-enters open sub-task worktrees. Works with `pool`, `note`, `check`, `verify`, `stages` (`check` runs in the task's worktree). Edited worktrees and those with a moved `HEAD` stay open without auto-commit. Manage with `remove_worktree` ([coding.md](coding.md)). |
| `wait` | `false` returns immediately and delivers all answers later as one message (owner runs only; ≤ `subagents.maxParallel` tasks; not with `worktree`, pools, goals or swarms; survives daemon restart). Overridden by `subagents.wait` / `defaults.subagentWait` (`agent`, `always`, `never`; default `agent`). |
| `pool` | `true` (or > `subagents.maxParallel` tasks): runs up to `limits.maxPoolTasks` (`100`) tasks through the conversation's board ([boards.md](boards.md)). |
| `note` | Shared instructions posted once to the board for all tasks (implies pool). |
| `stages` | List of task lists; each stage runs after the previous completes and receives its results (implies pool). |
| `check` | Per-task verifier sub-agent (`PASS`/`FAIL`; retries once on failure; implies pool). |
| `verify` | Final whole-job verifier sub-agent that did none of the work (implies pool). |
| `ids` | Existing board task numbers to settle in place (implies pool). |
| `subagents.maxParallel` | Parallel cap per agent (positive integer); defaults to `limits.maxSubagents` (`4`). |

**Permissions & transcripts.** Sub-agents inherit their conversation's grants and never prompt you — any step needing approval fails and tells the parent what to allow. In `manual` mode they can only read unless a tool was allowed "always". They inherit the agent's MCP servers (unless `subagents.mcp: false`) and tools (or `subagents.tools`), and borrow their waiting parent's model slot. Untrusted runs get sub-agents only when their `untrusted` profile allows them (always on the agent's own model). Inspect any sub-agent via `/task <id>`, `pine task <id>`, or `GET /tasks/<id>/transcript`; session files live under `agents/<id>/sessions/_tasks/<task-id>/`.

## Swarms and goal mode

`/swarm <task>` turns the agent into a coordinator working through sub-agents on the conversation's board, with a final check ([boards.md](boards.md)).

**Goal mode** keeps an agent working across turns (**rounds**) until a toolless **judge** call returns `MET`, `CONTINUE`, `WAIT` (only when a live schedule, background command, or async task is armed on the conversation), or `BLOCKED` (with a one-line reason shown to you, never fed back to the agent). Owner-only — no agent tool exists; API: `POST /agents/<id>/goal` ([api.md](api.md)).

| Command / Key | Default / Behaviour |
|---|---|
| `/goal <objective>` | Starts (or replaces) a goal (≤ 2,000 chars; put long specs in a file). |
| `/goal` | Shows current goal, round and last verdict. |
| `/goal pause` | Stops scheduling further rounds (`esc` aborts a running round). |
| `/goal resume` | Continues after pause, block, round limit (grants another `limits.goalRounds`), or premature `MET`. |
| `/goal clear` | Removes the goal. |
| `limits.goalRounds` | `20` — max rounds before stopping with `limit`. |
| `limits.goalIdleRounds` | `3` — consecutive non-`MET` rounds with zero tool calls before pausing (`0` disables). |
| `limits.goalJudgeTimeout` | `90s` — timeout for each judge call. |
| `defaults.judge` | Judge model (`provider/id`); falls back to conversation model, then agent model. Set a separate model on 1-slot llama.cpp servers to avoid evicting the conversation. |

**Stop conditions:** `MET` or `BLOCKED` stops the goal; `WAIT` parks the goal in `waiting` (without burning a round) until a scheduled turn, background command exit, or async sub-agent/delegation reply completes and is re-judged (if the last wakeup is removed or paused, the goal pauses instead of stranding); a turn calling `question` stops as `blocked` without calling the judge; missing/unparseable verdict, owner message (including Telegram reply-expecting messages), round failure, manual cancel, or rename during judging pauses it; active goals resume automatically after a daemon restart (unless `plan` mode or a protected folder needing `bypass` reset); session reset or removal clears it. Mode and approvals still apply ([security.md](security.md)).

**Side questions (`/btw <question>`):** Ask a quick question about the current conversation without steering the active turn, pausing a goal or swarm, queuing behind running work, calling tools, or writing to history. Reads a bounded snapshot of the conversation plus live status (active goal/swarm, in-flight tools, running sub-tasks, background programs, and step list) in a single toolless model call. Owner-only; API: `POST /agents/<id>/btw` ([api.md](api.md)).

## Shared state

Key-value facts shared across agents and routes (values shown in `<pine-note>` are truncated to 200 chars; avoid routing untrusted input into injected keys).

| Tool / Key | Default / Behaviour |
|---|---|
| `state_get` | Read keys matching wildcards (`+`, `#`) within `state.read` (default `["#"]`). |
| `state_set` | Write JSON/text (empty deletes) within `state.write` (default `["agent/<id>/#"]`). Emits `state/<key>`. |
| `state.inject` | `[]` — key patterns injected into `<pine-note>` on each turn. |

Agents can attach own routes to readable `state/<key>` topics ([events.md](events.md)).

## Answers and silence

A task's final text goes to its reply target (if any). Answering with exactly `NO_REPLY` or `SILENT` suppresses all display and delivery. Failed tasks report `<agent> could not finish: …` to the reply target; cancelled tasks send nothing.

## Background notifications

Each agent has a `notify` setting in `agent.json` (default `true`, so existing homes keep notifications on unchanged). It controls whether the Pine app (desktop, web, mobile) and terminal UI send **background/unfocused alerts** (OS notifications and terminal bell/OSC 9) when that agent finishes a turn, fails, asks a question, or requests approval while Pine is not focused.

**When to turn them off (`notify: false`) vs. keep them on (`notify: true`):**

- **Turn off (`false`)** for autonomous or background agents that already reach the owner through their own channel (Telegram, Slack, Discord, Matrix, email, webhooks) or run quietly on schedules/events and should not double-notify or buzz Pine on every turn.
- **Keep on (`true`, default)** for interactive agents the owner chats with directly in the Pine app or terminal UI, where unfocused alerts signal that a task finished, failed, or needs input.
- **Difference from `NO_REPLY` / `SILENT`:** `NO_REPLY` and `SILENT` suppress one turn's output and delivery everywhere. Setting `notify: false` keeps conversation history, unread badges, in-app dialogs, and external channel messages working normally — it only mutes Pine's unfocused OS/terminal alerts for that agent.

| Who | How |
|---|---|
| Agent (for itself) | `set_notifications` (`pine_other`): pass `enabled: false` to mute or `enabled: true` to turn back on; omit `enabled` to check current state. Applies immediately in non-`manual` owner turns; asks confirmation in `manual` mode ([setup.md](setup.md)). |
| Main agent (for any agent) | `create_agent` (`notify: false`) or `update_agent` (`notify: false \| true`). |
| Owner | Pine app sidebar agent menu (**Mute Notifications** / **Turn On Notifications**), **Settings > Agents > [agent] > Overview > Notifications**, `pine agent add` / `pine agent update <id>` (`--no-notify` / `--notify`), Control API (`POST /agents` / `POST /agents/<id>/update`), or `"notify": false` in `agents/<id>/agent.json`. |

## Skills

A skill is a folder with a `SKILL.md` containing YAML frontmatter (`name`, `description`, optional `argument-hint`, optional `disable-model-invocation: true`) and Markdown steps, with any referenced files beside it.

**Manual invocation.** Mention `/skill:<name> [args]` or `/skill:<pack>:<name> [args]` (for extension skills) anywhere in a message — at the start or inline, including multiple skills in one prompt (expanded daemon-side in order, deduplicated, ignoring code blocks and backticks). In the app and terminal UI, `/` at the start autocompletes commands and skills, while `/` after whitespace or a newline autocompletes skills only (with in-place insertion and inline ghost hints in the app). Skills with `disable-model-invocation: true` stay hidden from the prompt list and run only via `/skill:`.

### Managed skills vs. skill folders

| Tool / Kind | Storage | Editable by agent? | Notes |
|---|---|---|---|
| `add_skill` (`name`, `description`, `instructions`, `files?`) | pine's home (`skills/<name>/`, `agents/<id>/skills/<name>/`, or `conversations/<session>/skills/<name>/`) | No (replace by re-calling `add_skill` with same `name`) | Default for stable procedures. Scope: side conversation -> local (no prompt); main conversation or "for you as an agent" -> agent (asks from side conversation in `safe`/`manual`); "for all agents" -> global (main agent only; asks in `safe`/`manual`). Always asks in `manual` mode. |
| `add_skill` (`folder`) | Subfolder inside agent's workspace, added to `skills` in `agent.json` | Yes (ordinary workspace files) | Agent-scoped only; confirms on setup in `safe`/`manual`. Rejects paths outside workspace, hidden/`node_modules` dirs, nested skill folders, or name collisions. Cannot combine `folder` with `instructions`/`files`. Untrusted `~u` runs cannot write there. |
| `remove_skill` | By `name` (deletes managed skill) or `folder` (unregisters folder; files remain) | — | Managed skills cannot overwrite/remove owner-configured `skills` entries or other scopes. |

**By hand:** drop `<name>/SKILL.md` into `~/.pine/skills/` (all agents) or `~/.pine/agents/<id>/skills/` (one agent), or list external directories under `skills` in `pine.json` / `agent.json` (read-only unless inside the agent's workspace).

**Standard skills (`defaults.standardSkills`, default `false`):** when enabled, pine also loads read-only skills from `~/.agents/skills` (supporting top-level symlinked skill directories whose targets stay outside pine's home, pine's code, and agent workspaces) and from `.agents/skills` and `.claude/skills` inside a conversation's opened project folder (intra-folder symlinks only; `.pi/extensions`, `.pi/settings.json`, and parent directories stay ignored unless `trustWorkspace: true`). Precedence on name collision: conversation local -> project folder (`.agents/skills` before `.claude/skills`) -> agent -> global -> `~/.agents/skills`. Enable globally via `defaults.standardSkills: true` (Settings > Skills) or per agent via `standardSkills` in `agent.json` / `update_agent` / `--standard-skills`.

**Limits:** `name` matches `[a-z0-9]+(-[a-z0-9]+)*`, ≤ 64 chars (`pine` reserved); `description` ≤ 1,024 chars; `instructions` ≤ 40,000 chars; copied `files` ≤ 2,000 files and ≤ 256 MB, no symlinks (`.git` and `node_modules` skipped). List via `pine skills` or the `skills` action.

### Invalid skills

pine skips any `SKILL.md` with invalid YAML frontmatter (often an unquoted colon) or missing `description`, and reports it in `<pine-note>`, `skills`, a persistent Pine app banner, `pine skills`, and `pine check`. Fixing the file takes effect on the next session start.

## pi extensions

Install pi packages via Settings > Extensions or the main agent's `pine_extensions` (`add_extension`, `update_extension`, `remove_extension`) into `<home>/packages/` (all agents) or `agents/<id>/packages/` (one agent); see [extensions.md](extensions.md). Loose files placed in `agents/<id>/extensions/` load automatically. Workspace `.pi/extensions/` is ignored unless `trustWorkspace` is enabled ([configuration.md](configuration.md)).

## Prompt cache and llama.cpp slots

In owner conversations, pine keeps tool declarations, system prompt, and opening instruction files byte-identical across turns so model servers reuse the KV cache:

- **Preserves cache:** appending lines to `MEMORY.md` or instruction files (delivered via `<pine-note>`), adding unrelated agents/schedules/MCP servers, restarting pine.
- **Invalidates cache once:** editing/removing lines in rule files (`AGENTS.md`, `SOUL.md`, `TOOLS.md`), rewriting `MEMORY.md` past 8,000 characters, changing this conversation's tools, compaction, or slot eviction.

On llama.cpp servers (`-np`), pine pins each conversation to a slot (`id_slot`), even across restarts. Give the server at least as many slots as `limits.models` (or `limits.maxConcurrentRuns`) plus one for sub-agents. The terminal UI shows `cache N%` (>90% is normal).

| Key | Default | Meaning |
|---|---|---|
| `limits.warmSlots` | `true` | Pre-fills idle empty slots with the last agent's opening prefix (`false` disables from next start) |
| `limits.warmAfterMs` | `3000` | Idle milliseconds before warming a slot |
| `limits.slotPages` | `6` | Slot save files per server (`pine-<id>-<n>.bin`; requires `--slot-save-path`; ~1 GB per 10k tokens on large models; `0` disables) |

## Checking on agents and troubleshooting

CLI monitoring: `pine status`, `pine tasks --agent <id>`, `pine task <id>`, `pine events --topic "agent/#" -f` ([commands.md](commands.md)).

| Symptom | Cause / Fix |
|---|---|
| Named conversation disappeared | Expired after `cleanup.conversationDays` (or `cleanup.archiveDays` in Archive). Pin or place conversations in a custom zone to keep them ([cleanup.md](cleanup.md)). |
| `delegate` rejects target agent | Not in `delegates`, target is `main` (excluded by `*`), or already waiting in the call chain. |
| Agent cannot access another agent's files | By design. Pass copies via `files` on `delegate` / `ask_conversation` and return copies via `give_files`. |
| `add_skill` refused | Name already exists in another scope or skill folder; pick a new name. |
| Skill missing or "skills could not be loaded" | Invalid YAML header or missing `description` in `SKILL.md`; check `pine skills`. |
| New conversations start slowly | Check prompt cache stability and `limits.warmSlots` / `limits.slotPages` above. |
