# Configuration files

Reference for `pine.json`, `agent.json`, `models.json`, and `.env`. Usually changed via the main agent ([setup.md](setup.md)) or Pine app Settings rather than by hand.

Everything lives in pine's home: `~/.pine`, `$PINE_HOME`, or `--home <dir>`.

```
~/.pine/
  pine.json            global settings, routes, schedules, decisions, MCP servers, sources
  models.json          custom model servers and added provider models (pi format; hot-reloaded)
  .env                 secrets (mode 600); ${NAME} in JSON, $NAME in models.json
  auth.json            provider credentials from `pine login` (hot-reloaded)
  AGENTS.md            shared behavior rules     ┐
  TOOLS.md             shared tooling defaults   │ for all agents (agents.md)
  USER.md              owner profile             ┘
  agents/<id>/
    agent.json         per-agent settings
    workspace/         default working dir (auto-created if workspace omitted);
                       AGENTS.md, SOUL.md, TOOLS.md, MEMORY.md
    AGENTS.md          optional owner-only rules (not agent-editable)
    SYSTEM.md          optional; replaces pine's base system prompt
    settings.json      optional pi settings (overridden by pine.json + agent.json settings)
    skills/            agent-only skills
    designs/           design workspaces (design.md; cleaned by cleanup.designDays)
    conversations/     per-conversation skills and setup
    extensions/        owner-placed pi extensions
    packages/          installed pi packages (extensions.md)
    sessions/          transcripts (_tasks/ holds sub-agent and delegated logs)
  acp/                 owner-installed ACP harnesses (acp.md)
  skills/, packages/   global skills and installed pi packages
  sources/             daemon-owned copies of registered custom source types
  themes/, views/      Pine app VS Code themes (.json) and panel views (.ts/.js)
  removed/             archived agent folders kept by keep_files
  trash/<id>/          tidied workspace files held for cleanup.trashDays
  sandbox/             per-agent private homes (tmp/, caches) and sandbox profiles
  data/                SQLite DB, media, http-token, pine.log, received files, undo snapshots, pi/
                       (daemon-only; closed to agents)
```

- **Paths**: relative to `<home>` in `pine.json` and to `agents/<id>/` in `agent.json`; `~` expands in both.
- **Durations**: numeric ms or string with `ms`, `s`, `m`, `h`, `d` (e.g. `"90s"`, `"15m"`, `"2h"`, `"1d"`). Exception: `limits.warmAfterMs` takes numeric ms only.
- **Names**: sources, `sourceTypes`, `decisions`, schedules: `/^[a-z][a-z0-9_-]{0,39}$/`; agent ids: `/^[a-z0-9][a-z0-9_-]*$/`; MCP servers, webhooks: `/^[A-Za-z0-9_-]+$/`; themes, views: `/^[a-z0-9][a-z0-9._-]{0,63}$/`.
- **Validation**: run `pine check` after manual edits to check syntax, names, paths, models, sources, schedules, ACP harnesses, skills, security notes, and active worktrees.

## Secrets

Use `${NAME}` or `${NAME:-fallback}` in any string in `pine.json` or `agent.json`. Lookup checks `<home>/.env` first, then `process.env` (`PINE_HOME` and `PINE_ROOT` are injected automatically). A missing variable without a fallback fails loading.

Only pine reads `.env`; values stay out of `process.env` so agent shells and MCP servers never inherit them. Keep `.env` at mode `600` (`pine init` and pine writes enforce `0600`). Values of 8+ chars from `.env` are redacted as `[redacted]` in events, messages, boards, and logs. `http.token` (and the generated 32-char token in `data/http-token`) is always added to pine's secret list for redaction (redaction applies to values of 8+ chars).

| Entry | Purpose |
|---|---|
| `PINE_SOURCE_<NAME>[_<AGENT>]_<OPTION>` | Source secret entered via dialog (no `<AGENT>` for global sources); removed with the source or agent ([sources.md](sources.md)). |
| `PINE_MCP_<SERVER>[_<AGENT>]_<VARIABLE>` | Local MCP server secret entered via dialog; removed with the server or agent ([mcp.md](mcp.md)). |
| `PINE_MODEL_<NAME>_API_KEY` | Custom model server key (`pine model add` / `add_model_server`); removed with the server if still referenced. |
| `PINE_DECISION_<NAME>_KEY` | Key for a `url` decision model; removed with the decision model. |
| `TYPESAFE_API_KEY` | TypeSafe key for `{ "server": "typesafe" }` decision models (`pine login typesafe`, Settings > Models, or `sign_in typesafe`). Checks `.env` first, then `process.env.TYPESAFE_API_KEY`. |
| `BRAVE_API_KEY` | Brave search key (`pine login brave`, Settings > MCP servers > Web search, or `sign_in brave`). `.env` only; live. |
| `KEENABLE_API_KEY` | Keenable search key (`pine login keenable`, Settings > MCP servers > Web search, or `sign_in keenable`). `.env` only; live. |
| `GITHUB_TOKEN` | GitHub PAT for PR and CI status in opened repos (Settings or `POST /git/github/key`). `.env` only; when unset, falls back to `gh auth token --hostname github.com` in daemon memory (never written to disk or child shells). |

## pine.json

Most `defaults.*`, `limits.*`, `cleanup.*`, `security.*`, and `ui.*` settings change live via `set_setting` ([setup.md](setup.md)) or Settings (numeric ranges shown below are `set_setting` bounds; `defaults.bashTimeoutSec` and `defaults.taskTimeoutSec` require a restart). Removed keys that fail validation: non-empty `plugins`, `defaults.scope`, `security.review`, `security.reviewer`, `security.reviewTimeout`, `security.rules`.

### Core and defaults

| Key | Default | Meaning |
|---|---|---|
| `main` | unset | Main agent id (administers agents and global config). Unset: `main`, else first agent. Must exist. |
| `logLevel` | `info` | `debug`, `info`, `warn`, `error`, `silent`. Writes to stderr, or `data/pine.log` under TUI / `pine service`. |
| `dataDir` | `data` | Directory for DB, media, logs, received source files, undo snapshots, and `http-token`. |
| `defaults.model` | unset | Default `provider/model-id` for agents without `model`. First connected model sets it in a new home ([operations.md](operations.md)). |
| `defaults.thinking` | `medium` | Reasoning level: `off`, `minimal`, `low`, `medium`, `high`, `xhigh`, `max`. Ignored by non-reasoning models. |
| `defaults.mode` | unset | Default mode for owner conversations: `auto`, `safe`, `manual`, `bypass`, `plan`. Unset: `auto` for all agents. Unattended untrusted (`~u`) runs always use `safe`. |
| `defaults.judge` | unset | Goal-mode judge model (`provider/model-id`); unset uses the agent's model ([agents.md](agents.md)). |
| `defaults.checker` | unset | Swarm answer-checker model (`provider/model-id`); unset uses the agent's model. `/swarm` fails if missing ([boards.md](boards.md)). |
| `defaults.introduce` | `true` | Each agent introduces itself once in its first reply to you ([agents.md](agents.md)). |
| `defaults.replySuggestions` | `true` | Agents append a short predicted follow-up reply (`<pine-next>`) at the end of owner-facing answers (no extra model turn), shown as Tab-acceptable ghost text in the composer. |
| `defaults.chatTitles` | `true` | A conversation without a name gets a short title that sums it up, in place of the first message. Its own model writes it from the owner's first message, once: the title then stays. |
| `defaults.titleModel` | the conversation's own | Model that writes those titles, as `provider/id`. A small or local one is enough. |
| `defaults.browser` | `pine` | `"chrome"` uses your Chrome, Brave, or Edge with pine's extension in owner conversations ([mcp.md](mcp.md)). |
| `defaults.closeBrowserTabs` | `true` | Tabs agents opened in your own browser are closed when they are done, or 2 hours after the conversation went idle ([mcp.md](mcp.md)). |
| `defaults.search` | unset | Default search engine: `brave`, `keenable`, `duckduckgo`. Unset: `brave` if `BRAVE_API_KEY` set, else `keenable` if `KEENABLE_API_KEY` set, else `duckduckgo` ([mcp.md](mcp.md)). |
| `defaults.standardSkills` | `false` | Load read-only skills from `~/.agents/skills` and from `.agents/skills` and `.claude/skills` inside an opened project folder. Overridden per agent by `standardSkills`. |
| `defaults.subagentWait` | `agent` | Sub-agent wait default: `agent` (per-call `wait`), `always`, `never` (plain `tasks` returns immediately and delivers answers later; pools, `worktree`, swarms, goals, and non-owner runs still wait). Overridden by `subagents.wait`. |
| `defaults.bashTimeoutSec` | `900` | Max seconds per shell command (15 min; range 5–86400; restart required). Models cannot raise it; background commands are exempt ([coding.md](coding.md)). |
| `defaults.taskTimeoutSec` | `7200` | Max seconds a task can sit idle with no activity (no streaming, tool calls, or turn progress) before stopping (2 h; range 0–604800, `0` = off; restart required). Active tasks keep running, and waiting on sub-agents or approvals doesn't count. |
| `defaults.idleMs` | `15m` | Duration before closing an idle live session (resumes from disk later). |
| `defaults.settings` | `{}` | pi settings merged into every agent, e.g. `{ "compaction": { "reserveTokens": 8000 } }`. |

### Limits

| Key | Default | Meaning |
|---|---|---|
| `limits.maxConcurrentRuns` | `8` | Shared limit on active runs for models without a `limits.models` entry (`pine.json`: any positive integer; `set_setting`: 1–64). Waiting runs release their slot. Match `-np` on local servers. |
| `limits.maxBackgroundPerAgent` | `2` | Max concurrent unattended background event runs per agent (daemon-wide cap is `max(1, floor(maxConcurrentRuns / 2))`). |
| `limits.backgroundTimeoutSec` | `600` | Hard wall-clock cap in seconds for unattended background event runs (further capped by `taskTimeoutSec` when non-zero). |
| `limits.models` | `{}` | Per-model concurrency `{ "provider/model-id": <1..64> }`, each with its own queue. Also edited via `configure_model` (`runs`) or Settings > Models; dropped when the model or server is removed. |
| `limits.maxSubagents` | `4` | Default `subagents.maxParallel` per conversation (`pine.json`: any positive integer; `set_setting`: 1–32). |
| `limits.maxPoolTasks` | `100` | Maximum tasks per `subagent` [pool call](boards.md#sub-agent-pools) (`pine.json`: any positive integer; `set_setting`: 1–1000). |
| `limits.maxDelegationDepth` | `3` | Max depth of chained `delegate` calls. |
| `limits.maxDownloadMb` | `200` | Max download size in MB for `download` (range 1–100000). |
| `limits.maxEventHops` | `8` | Events beyond this hop count from an outside trigger are not routed. |
| `limits.maxQueuedPerAgent` | `50` | Pending task cap per agent before rejecting new tasks. |
| `limits.maxEventChars` | `20000` | Max chars for untrusted prompts/events (floor `1000`). Tasks with `trust === "owner"` (owner messages, owner-trusted events, schedules, owner-trusted delegations) get 10x (`max(maxEventChars, 1000) * 10`). |
| `limits.modelHeadersTimeoutMs` | `10m` | Duration to wait for a model server's response headers. |
| `limits.modelStreamIdleMs` | `5m` | Duration of stream silence before dropping a model response. |
| `limits.warmSlots` | `true` | Pre-warm idle llama.cpp slots with an agent's opening prompt prefix ([agents.md](agents.md)). |
| `limits.warmAfterMs` | `3000` | Idle delay before pre-warming a slot. **Numeric ms only** (not a duration string). |
| `limits.slotPages` | `6` | Conversations saved on a llama.cpp server (`--slot-save-path`) when evicted; `0` disables. |
| `limits.goalRounds` | `20` | Goal-mode turns before pausing for `/goal resume` (integer `>= 1`). |
| `limits.goalIdleRounds` | `3` | Consecutive "not met" goal turns with zero tool calls before pausing (`>= 0`; `0` disables). |
| `limits.goalJudgeTimeout` | `90s` | Duration for goal-judge response before pausing. |
| `limits.swarmRounds` | `8` | Swarm lead turns before pausing for `/swarm resume` (integer `>= 1`; [boards.md](boards.md)). |

Legacy aliases read when the matching `cleanup.*` key is unset: `limits.conversationDays` (`cleanup.conversationDays`) and `limits.eventRetentionDays` (`cleanup.eventDays`, integer `>= 1`).

### Cleanup

14 global keys under `cleanup` in `pine.json` ([cleanup.md](cleanup.md)). Unknown keys fail loading. Numeric keys must be whole numbers (`>= 1` for `eventDays`, `logMb`, and `artifactsMb`; `>= 0` for all others). The first 9 keys can be overridden per agent in `agent.json`; the last 5 are global only.

| Key | Default | Meaning |
|---|---|---|
| `cleanup.conversationDays` | `7` | Days before deleting inactive conversations (excludes main, pinned, zoned, open-tab, subscribed, scheduled). `0` = forever. |
| `cleanup.archiveDays` | `7` | Days before deleting conversations in the Archive zone. `0` = forever. |
| `cleanup.runDays` | `7` | Days to keep finished sub-agent and delegated run logs (`sessions/_tasks/`). `0` = keep with conversation. |
| `cleanup.scratchDays` | `7` | Days before deleting untouched files in sandbox `tmp/`. `0` = forever. |
| `cleanup.cacheMb` | `1024` | Max MB for an agent's private home caches (npm, pip, browser); oldest evicted first. `0` = unlimited. |
| `cleanup.trashDays` | `7` | Days tidied workspace files wait in `trash/<agent>/` before permanent deletion. `0` = delete immediately. |
| `cleanup.tidy` | `auto` | Workspace tidying: `auto` (released files unused for `idleDays`), `ask` (confirm each list), `off` (never). |
| `cleanup.idleDays` | `14` | With `tidy: "auto"`, days a released file must sit unused before removal. `0` = no wait. |
| `cleanup.receivedDays` | `7` | Days to keep received event-source files (source `keepDays` takes precedence). `0` = forever. |
| `cleanup.designDays` | `30` | Days before deleting untouched design workspaces in `agents/<id>/designs/`. `0` = forever. |
| `cleanup.eventDays` | `30` | Days of event log, tool images, and reset conversation backups to retain. Integer `>= 1` (global only). |
| `cleanup.logMb` | `10` | Max MB for `data/pine.log` before dropping the older half. Integer `>= 1` (global only). |
| `cleanup.artifactsMb` | `4096` | Max MB for staged conversation, board, and remote-share artifacts before LRU eviction. Integer `>= 1` (global only). |
| `cleanup.worktreeDays` | `7` | Days before folding abandoned unmerged worktrees (commits open changes on branch, deletes folder, keeps branch). `0` = manual (global only). |
| `cleanup.reviewDays` | `7` | Days between automatic workspace reviews run by the main agent. `0` = off (global only). |

### Security and UI

| Key | Default | Meaning |
|---|---|---|
| `security.approvalTimeout` | `5m` | Duration before an unanswered approval counts as denied (`question` calls wait indefinitely). |
| `security.unattendedApproval` | `"deny"` | Unattended background event approval handling: `"deny"` fails fast and emits `approval/blocked`; `"ask"` opens a normal approval prompt. |
| `security.askAccess` | `true` | Auto-prompt when a sandboxed call hits a blocked path or network; `false` requires explicit `request_access` ([security.md](security.md)). |
| `permissions` | `[]` | Top-level array of ordered global permission rules `[{ "action", "target", "effect": "allow" \| "ask" \| "deny" }]`. Evaluated before per-agent `permissions`; last matching rule wins ([security.md](security.md)). |
| `ui.theme` | `pmndre` | Pine app theme: filename in `themes/` without `.json` (max 2 MB; [desktop.md](desktop.md)). |
| `ui.view` | `overview` | Pine app panel view: filename in `views/` without `.ts` or `.js` (`.ts` wins over `.js`, max 1 MB), or `"off"` to hide the panel. Falls back to first valid view if `overview` is absent ([views.md](views.md)). |
| `ui.messageTimes` | `false` | `true` shows the date and time under every message in the Pine app and web client. Off, they are in the message's **More** menu. |
| `ui.phoneAlerts` | `all` | What phones get as notifications: `all`, or `important` (only permission requests, questions and errors, without finished answers and live progress). An agent with notifications muted sends none ([mobile.md](mobile.md#push-notifications)) |
| `ui.toolCalls` | `standard` | Live tool-call display in TUI, Pine app, and web client: `compact` (summary only), `standard` (summary + last 6), `extended` (summary + all). Folds to one line after the turn ([tui.md](tui.md)). |
| `providers.hidden` | `[]` | Provider ids (for example `["openrouter"]`) kept out of model pickers, `/model`, `pine model list`, and the `models` tool, even when signed in or set via an environment variable. Survives sign-out and re-sign-in; in-use models stay visible and flagged via `modelProblem`. |
| `providers.hiddenModels` | `[]` | Individual models as `provider/model` (for example `["acp-cursor/gpt-5.4"]`) kept out of the same pickers and lists. Survives sign-out and re-sign-in; in-use models stay visible and flagged via `modelProblem`. |

Legacy keys `security.taint`, `security.taintTools`, and `security.bypassWhenTainted` are accepted for config compatibility and ignored on owner chats (`security.taint` and `security.bypassWhenTainted` are removed from `set_setting`).

### HTTP, tools, and automation

| Key | Default | Meaning |
|---|---|---|
| `http` | enabled | `false` disables control API, webhooks, and CLI commands that talk to a running daemon. |
| `http.host` | `127.0.0.1` | Control API bind host (`pine check` warns on non-loopback). |
| `http.port` | `7463` | Control API bind port. |
| `http.token` | generated | Control API bearer token; written to `data/http-token` (mode 600) when unset. Always added to pine's secret list for redaction. |
| `http.hooks.<name>` | none | Webhook at `POST /hook/<name>`. Needs `secret` (Bearer or HMAC-SHA256 in `X-Hub-Signature-256` / `X-Signature`) or `"open": true`. `topic` defaults to `hook/<name>` ([events.md](events.md)). For agents, use a `webhook` source. |
| `mcp` | `{}` | Global MCP servers. Needs `command`, `url`, or `pine` (`web`, `browser`, `commands`, `computer`). Optional `agents` (default `["*"]`), `enabled`, `exposure` (`direct`, `codemode`, `deferred`, `hidden`), `toolExposure`, `description`, `timeout`, `options`, `taints`, `approve` (`never`, `tainted`, `always`), `sandboxed`, `args`, `env`, `cwd`, `headers` ([mcp.md](mcp.md)). |
| `sources` | `{}` | Global event sources. Needs `type` (built-in or `sourceTypes`) or `use` (module path), plus optional `description`, `agents`, `trust` (`untrusted` default, or `owner`), `start` (`subscribed` default, or `always`), `enabled` (`true` default), and type options ([sources.md](sources.md)). |
| `sourceTypes` | `{}` | Custom source types `{ "<name>": "<module-path>" }` (cannot shadow built-in types). `add_source_type` points to daemon copies in `sources/`. |
| `subscribe` | `[]` | Global subscriptions (list of names, `{ source, ... }` objects, or `{ "<source>": { ... } }` map). Wakes eligible agents' `main` conversation. |
| `extensions` | `[]` | Paths to owner-placed pi extensions for all agents (must exist). Installed `packages/` need no entry ([extensions.md](extensions.md)). |
| `skills` | `[]` | Extra read-only skill folders for all agents (must exist). Global `skills/` needs no entry. |
| `routes` | `[]` | Event routes; each needs `on` and one of `agent`, `call`, `ask`, `publish`, `set`, `run` ([events.md](events.md)). |
| `decisions` | `{}` | Named decision models for route `ask` checks (see Decision models). |
| `schedules` | `[]` | Global schedules; needs one of `cron`, `every`, `at`, `start: true`. With `task`, wakes every agent (`catchUp` defaults to `true` with `task`, `false` without; [events.md](events.md)). |

## agent.json

Every key is optional (`{}` is valid). Dotted keys are nested objects. Edit via `update_agent` or `pine agent update` ([setup.md](setup.md)). Removed keys that fail validation: `"sandbox": false`, `sandbox.enabled: false`, `sandbox.scope`, non-empty `plugins`.

### Identity and model

| Key | Default | Meaning |
|---|---|---|
| `description` | `""` | Fallback summary shown to other agents when `workspace/AGENTS.md` has no non-heading opening paragraph. |
| `name` | none | What the agent is called on screen in place of its id: one line of up to 40 characters with a letter, digit or emoji; no control or invisible characters, `<`, `>`, `"` or backticks. Folders, addresses, routes and commands keep the id. |
| `color` | none | Pine app avatar color (`#rrggbb`, stored lowercase). |
| `initials` | none | Pine app avatar text replacing the initial: 1–2 graphemes (letters, digits, or emoji; no whitespace/control chars; max 32 code units), kept as written. |
| `shape` | by name | Shape of the avatar in the Pine app: `pine`, `acorn`, `mushroom`, `leaf`, `owl`, `sprout`, `log`, `stone`, `mountain`, `cabin`, `cat`, `dog`, `bunny`, `bear`, `mouse`, `fox`, `frog`, `fish`, `bird`, `hedgehog`, `circle`, `triangle`, `diamond`, `squircle`, `capsule`, `hexagon`, `pebble`, `cloud`, `droplet`, `ghost`, `spark`, `pentagon`, `octopus`, `flower`. Wins over `initials`. Without either, `main` is the pine and another agent's shape goes by its name. |
| `material` | `flat` | How the avatar is drawn: `flat`, `plush`, `sticker`, `matrix`. |
| `expression` | `natural` | Its resting face: `natural`, `focus`, `curious`, `unsure`, `smile`, `surprise`, `concern`, `firm`, `drowsy`. |
| `scroll` | `top` | Pine app message scroll: `top` (moves sent message to top) or `follow` (pins to bottom). |
| `notify` | `true` | Whether Pine app and terminal UI send unfocused/background notifications when this agent finishes, fails, or needs input (`false` mutes this agent — useful for autonomous/background agents that notify via another channel or run silently; toggleable by the agent itself via `set_notifications`, [agents.md](agents.md#background-notifications)). |
| `workspace` | `agents/<id>/workspace` | Working directory. Auto-created when omitted; an explicit path must already exist. |
| `context` | `[]` | Extra instruction files loaded into the prompt (must exist). |
| `model` | from `defaults` | Agent model (`provider/model-id`). |
| `thinking` | from `defaults` | Reasoning level (`off`, `minimal`, `low`, `medium`, `high`, `xhigh`, `max`). |
| `settings` | from `defaults` | pi settings merged over `defaults.settings`; overrides `agents/<id>/settings.json`. |
| `taskTimeoutSec` | from `defaults` | Max idle seconds with no activity before stopping (`0` = off). |
| `idleMs` | from `defaults` | Duration before closing an idle live session. |

### Tools and extensions

| Key | Default | Meaning |
|---|---|---|
| `tools` | `read`, `bash`, `edit`, `write`, `grep`, `find`, `ls` | pi built-in tools enabled for owner turns (all seven by default). |
| `mcp` | `{}` | Per-agent MCP servers (overrides same-named global server). Optional `"session"` scopes to one conversation. |
| `globalMcp` | `true` | Global MCP servers inherited: `true` (all listing this agent), `false` (none), or array of server names (must exist in `pine.json`). |
| `sources` | `{}` | Per-agent event sources; optional `"session"` scopes to one conversation ([sources.md](sources.md)). |
| `subscribe` | `[]` | Subscriptions: list of names, `{ source, session?, note?, when?, debounce?, throttle?, separate?, prompt? }` entries, or object map. Defaults: `throttle` `10s` (skipped when default on interactive sources), `session` `main` (or `on-<source>` with `separate: true`). |
| `schedules` | `[]` | Per-agent schedules (`name` and `task` required, plus one of `cron`, `every`, `at`, `start: true`; optional `session`, `topic`, `payload`, `catchUp`; [events.md](events.md)). |
| `extensions` | `[]` | Extra pi extension paths (must exist). |
| `skills` | `[]` | Extra skill folders (must exist). Own `skills/` needs no entry; folders inside `workspace` are agent-editable, outside are read-only. |
| `standardSkills` | `defaults.standardSkills` (`false`) | Boolean; override whether this agent loads read-only skills from `~/.agents/skills` and from `.agents/skills` and `.claude/skills` inside an opened project folder. |
| `bashTimeoutSec` | from `defaults` | Longest shell command, in seconds. |
| `bashDeny` | `[]` | Regexes rejecting matching shell commands (convenience guard, not a boundary). |

### Working with other agents

| Key | Default | Meaning |
|---|---|---|
| `delegates` | `["*"]` | Agents it may delegate to (`*` = all except main; name main explicitly to include it; `[]` hides `delegate`). Runs at the stricter of caller and callee mode. |
| `subagents` | enabled (`maxParallel`: `limits.maxSubagents`, `mcp`: `true`, `wait`: `defaults.subagentWait`) | `true` for defaults, `false` to disable, or `{ "enabled"?, "maxParallel"?, "tools"?, "mcp"?, "wait"? }`. `maxParallel` accepts any positive integer, including a value from `"${NAME}"`. `tools` restricts which tools sub-agents can use; `mcp: false` excludes MCP servers; `wait` (`agent`, `always`, `never`) overrides `defaults.subagentWait`. |
| `publish` | `[]` | Topic patterns allowed for `publish_event` (`+` single level, trailing `#` only; empty hides tool). |
| `listen` | `[]` | Non-pine topic patterns (owner topics, `hook/<name>`) this agent's own routes may hear. Rejects `#`, `+`, or prefixes `approval`, `agent`, `pine`, `state`, `timer`, `board`, `question`, `source`, `out` ([events.md](events.md)). |
| `state.read` | `["#"]` | Shared state key patterns this agent may read. |
| `state.write` | `["agent/<id>/#"]` | Shared state key patterns this agent may write. |
| `state.inject` | `[]` | Shared state keys shown to this agent every turn. |

### Containment

| Key | Default | Meaning |
|---|---|---|
| `mode` | `defaults.mode`, else `auto` | Owner-chat mode: `auto` (owner account, unsandboxed; default for all agents), `safe` (sandboxed), `manual` (sandboxed, asks before every change/send), `bypass` (unsandboxed, skips routine/red-line prompts), `plan` (read-only). Unattended untrusted (`~u`) runs always use `safe`; pine's home stays closed in every mode ([security.md](security.md)). |
| `permissions` | `[]` | Ordered per-agent permission rules `[{ "action", "target", "effect": "allow" \| "ask" \| "deny" }]`, evaluated after global `pine.json` rules; last matching rule wins. Saved automatically by "Always allow" ([security.md](security.md)). |
| `sandbox.network` | `false` | Allow sandboxed shell commands to reach the network (local network and localhost included). |
| `sandbox.read` | `[]` | Extra readable folders inside the sandbox. |
| `sandbox.write` | `[]` | Extra writable folders inside the sandbox. |
| `sandbox.sharedTmp` | `true` | Allow `/tmp` and user temp dir inside the sandbox. |
| `sandbox.env` | `{}` | Extra shell environment variables (no secrets: agent-readable). |
| `trustWorkspace` | `false` | `true` lets pi load `.pi/extensions`, `.pi/settings.json`, and workspace skills (runs code in the daemon with owner rights). |
| `approve` | `[]` | Tool calls always requiring approval outside `bypass` (no "Always here" or "Always allow"): `"tool"` or `"tool:argument-glob"` (e.g. `"bash:*git push*"`). |
| `unattendedApproval` | inherits `security.unattendedApproval` | Per-agent override (`"deny"` or `"ask"`) for unattended background event runs hitting an approval gate. |
| `untrusted` | read-only profile | Profile for unattended `~u` runs: `{ "tools": ["read","grep","find","ls"], "mcp": [], "delegates": [], "publish": [], "stateWrite": false, "subagents": false, "board": false }`, or `false` to refuse them ([security.md](security.md)). |

Legacy keys `approveWhenTainted` and `allowWhenTainted` are accepted for config compatibility and ignored on owner chats (use `permissions` for persistent allow/ask/deny rules).

### Agent cleanup

Optional `cleanup` object overriding global settings ([cleanup.md](cleanup.md)). Accepts the 8 per-agent `CLEANUP_KEYS` (`conversationDays`, `runDays`, `scratchDays`, `cacheMb`, `trashDays`, `idleDays`, `receivedDays`, `designDays`; integers `>= 0`), `tidy` (`auto`, `ask`, `off`), plus `folders` and `protect`. Omitted keys inherit from `pine.json`; unknown keys fail loading.

| Key | Default | Meaning |
|---|---|---|
| `cleanup.folders` | `{}` | Map of workspace-relative subfolder paths (forward slashes, no `..`, not root) to retention days (`1`–`3650`), e.g. `{ "audio": 2 }`. Files unmodified that long are deleted permanently. Cannot target a protected path or skill folder. |
| `cleanup.protect` | `[]` | Workspace-relative files and folders (forward slashes, no `..`) never removed by cleanup, e.g. `["projects", "contacts.csv"]`. A protected path inside a swept folder is kept; sweeping a folder inside a protected path is rejected. |

## models.json

pi's model file, passed through by pine. Holds custom model servers and newly added models for built-in providers (built-in hosted providers sign in via `pine login` -> `auth.json`). Managed by `pine model add`, `add_model_server`, `add_model`, `configure_model`, and `remove_model` ([setup.md](setup.md)).

```json
{
  "providers": {
    "studio": {
      "name": "studio (127.0.0.1:8080)",
      "baseUrl": "http://127.0.0.1:8080/v1",
      "api": "openai-completions",
      "apiKey": "none",
      "models": [{
        "id": "deepseek-v4.1-flash", "contextWindow": 65536, "maxTokens": 8192,
        "input": ["text"], "reasoning": true,
        "cost": { "input": 0, "output": 0, "cacheRead": 0, "cacheWrite": 0 },
        "compat": { "supportsStore": false, "supportsDeveloperRole": false, "supportsReasoningEffort": true, "maxTokensField": "max_tokens" }
      }]
    }
  }
}
```

- **Naming**: `provider/model-id` (e.g. `studio/deepseek-v4.1-flash`).
- For a custom provider with `"api": "anthropic-messages"`, set `baseUrl` to the server root (e.g. `https://example.org/gateway`). Pine reads `/v1/models` under that address when listing, adding or refreshing models. The Anthropic SDK appends `/v1/messages` for chat.
- **Hot reload**: changes to `models.json`, `auth.json`, and model keys in `.env` apply on the next turn without restarting pine.
- **Fields**: `contextWindow` (`512`–`10000000`) must match per-slot context (`-c / slots`); `maxTokens` defaults to `min(8192, floor(contextWindow / 2))` and must be `< contextWindow`; add `"image"` to `input` only for vision models; `compat` suppresses fields plain llama.cpp servers reject.
- Full schema: `node_modules/@earendil-works/pi-coding-agent/docs/models-configuration.md`.

### Adding a provider model

Built-in provider lists match pine's bundled pi version. Add a newer model under that provider's name with **no provider-level `baseUrl`** (a provider-level `baseUrl` marks a custom server). `add_model` copies `api`, `baseUrl`, `compat`, and `thinkingLevelMap` onto the model from an existing pi model of that provider and reuses `auth.json`:

```json
"opencode-go": {
  "models": [{
    "id": "hy4-flash", "api": "openai-completions",
    "baseUrl": "https://opencode.ai/inference/go/openai/v1",
    "contextWindow": 1048576, "maxTokens": 65536, "input": ["text", "image"],
    "reasoning": true, "cost": { "input": 0, "output": 0, "cacheRead": 0, "cacheWrite": 0 }
  }]
}
```

Remove with `remove_model` once a newer pine ships the model natively.

### Thinking levels

Levels: `off`, `minimal`, `low`, `medium`, `high`, `xhigh`, `max`. Templates treat unknown levels as their default (often the highest), and omitting the field for `off` leaves thinking on.

For llama.cpp, `pine model add` and `add_model_server` read `chat_template_caps.reasoning_effort_levels` from `/props` and write `thinkingLevelMap` with `compat.thinkingFormat: "openai"`:

```json
"reasoning": true,
"thinkingLevelMap": { "off": "none", "minimal": "low", "low": "low", "medium": "medium" },
"compat": { "thinkingFormat": "openai", "supportsReasoningEffort": true }
```

- `off` sends `"none"` to turn thinking off; unknown levels round up to the next supported level.
- Levels above all supported levels are omitted: pi lowers `xhigh`/`max` to the highest supported level and sends `high` as-is.
- For servers that omit levels (vLLM, LM Studio), `pine model add --reasoning` enables reasoning; add `thinkingLevelMap` by hand if needed.

### Model server keys

`pine model add` and `add_model_server` store keys in `.env` as `PINE_MODEL_<NAME>_API_KEY` and write `"apiKey": "$PINE_MODEL_<NAME>_API_KEY"` in `models.json`.

- `apiKey` supports `$NAME`, `${NAME}`, `$$` (literal `$`), `$!` (literal `!`), and `!command` (run by pi; skipped when pine probes servers). No `${NAME:-fallback}`.
- Checks `<home>/.env` first, then `process.env`. Pine passes `.env` keys to pi in memory (never files or `process.env`); updates apply live.
- Missing variables disable only that provider and show under `Model notes` in `pine check`.
- Only `apiKey` resolves from `.env`; `headers` read `process.env` (`pine check` warns if a header names an `.env` key). Literal strings without `$` (like `"none"`) are sent as-is.

## Decision models

Decision models answer typed questions for event routes (`ask.model`, speaking TypeSafe's `POST /v1/systemone`; [events.md](events.md)). Agents do not run on them. Configured under `decisions` in `pine.json`:

```json
"decisions": {
  "decider": { "server": "studio", "model": "decider" },
  "jev": { "server": "typesafe" },
  "other": { "url": "http://box.tail1234.ts.net:8080", "model": "judge-7b", "key": "${PINE_DECISION_OTHER_KEY}", "local": true }
}
```

| Key | Default | Meaning |
|---|---|---|
| `server` | none | Model server name in `models.json` (address and key read fresh per request; treated as local) or `"typesafe"` (`https://api.typesafe.ai` with `TYPESAFE_API_KEY`). Mutually exclusive with `url`. |
| `model` | `jev-latest` for `typesafe`; required otherwise | Server's model name (`/^[A-Za-z0-9][A-Za-z0-9._:/-]{0,127}$/`). |
| `url` | none | Custom TypeSafe-compatible base URL (trailing `/` and `/v1` stripped; no userinfo, query, or fragment). `http://` requires a local host or `local: true`. Mutually exclusive with `server`. |
| `key` | none | API key for `url` (usually `${PINE_DECISION_<NAME>_KEY}`). Ignored for `server: "typesafe"`. |
| `local` | `false` | With `url`: marks a private-network host (e.g. Tailscale), allowing `http://` and bypassing the public-only SSRF guard. |
| `timeout` | `20s` (`typesafe`); `120s` elsewhere | Duration for one request, model loading included. |

For TypeSafe, get a key at [console.typesafe.ai](https://console.typesafe.ai) and sign in via Settings > Models > Decision models, `pine login typesafe`, or `sign_in typesafe` (writes `TYPESAFE_API_KEY` to `.env`, with fallback to `process.env.TYPESAFE_API_KEY`; `pine logout typesafe` removes it). Manage entries via Settings > Models or `add_decision_model` / `remove_decision_model`. Legacy `sources.<name>` entries with `type: "typesafe"` still load into `decisions`.
