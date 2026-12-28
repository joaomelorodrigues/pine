# Commands

CLI reference for `pine`. Install and run: [operations.md](operations.md). Control API: [api.md](api.md).

Every command accepts `--home <dir>` (default `$PINE_HOME` or `~/.pine`), except `pine --ssh`, which rejects `--home` because the remote host uses its own home.

Bare defaults: `pine` opens the terminal UI on a TTY (prints help otherwise); `pine agent`, `pine mcp`, `pine model`, and `pine acp` default to `list`; `pine chrome` shows connection status; `pine storage` shows disk usage and cleanup rules; `pine manual` lists manual parts.

## Terminal UI and remote

| Command | What it does |
|---|---|
| `pine`, `pine tui [folder]` | Opens the terminal UI; attaches to a running daemon or embeds one. With `[folder]` (or `pine .`, `pine <folder>`), opens a main-agent tab in that folder, resuming its last conversation ([coding.md](coding.md)). A folder matching a command name stays a command. |
| `pine <folder> --worktree [name]`, `pine tui <folder> --worktree [name]` | New conversation in a git worktree of `<folder>` on branch `pine/<name>` ([coding.md](coding.md#a-worktree-for-a-conversation)). Requires a folder. CLI takes `--worktree` only (`-w` is for TUI `/new` and `/branch`). |
| `pine --ssh <host> [folder] [--worktree [name]]` | Terminal UI on another machine's pine over SSH (`<host>` as passed to `ssh`, key auth or Tailscale SSH; also accepts `tui` after `<host>`). Rejects `--home` and non-TUI commands (run those via `ssh <host> pine <cmd>`). See [tui.md](tui.md#the-pine-of-another-machine). |

## Setup, models, ACP and updates

| Command | What it does |
|---|---|
| `pine init [dir] [--yes]` | Copies the example home to `[dir]` (default `--home`) without overwriting, downloads Chromium (~600 MB, once), and on Linux installs bubblewrap, the AppArmor rule (Ubuntu 24.04+), and apt browser libs (`--yes` skips the `sudo` prompt). Safe to re-run. |
| `pine login <provider> [--api-key \| --oauth]` | Signs in to a model provider (`<home>/auth.json`, mode 600; OAuth default for `anthropic`, `openai-codex`, `github-copilot`, `google-ai-ultra`, API key otherwise). Also accepts `typesafe` (decision models, [configuration.md](configuration.md)), `brave`, and `keenable` (web search keys, [mcp.md](mcp.md)). Unknown name lists all providers. |
| `pine logout <provider>` | Removes stored credentials for a provider, `typesafe`, `brave`, or `keenable`. |
| `pine model [list]` | Lists custom model servers in `models.json` and their models. |
| `pine model add <name> <address>` | Probes an OpenAI-compatible server, prompts for an API key if needed (saved in `.env`), and writes `models.json`. Flags: `--context <tokens>`, `--images \| --no-images`, `--reasoning \| --no-reasoning` ([operations.md](operations.md#with-a-model-server-of-your-own)). |
| `pine model remove <name>` | Removes a model server and its `.env` key unless an agent uses it. |
| `pine acp [list]` | Lists installed ACP programs, models (`acp-<id>/<model>`), and live usage limits when a daemon runs ([acp.md](acp.md)). |
| `pine acp available [--any]` | Lists offered ACP Registry programs (`--any`: all registry programs). |
| `pine acp add <id> [--any] [--scripts] [--local <path> [-- args...]]` | Installs from the ACP Registry (SHA-256 verified for binaries; npm scripts off unless `--scripts`) or copies a local binary outside pine's home and workspaces (`--local`; extra args after `--` override defaults and require `--local`). `--any` allows unoffered ids. |
| `pine acp login <id> [--method <id>]` | Signs in to an ACP program inside its sandbox (`--method` selects an auth method id). |
| `pine acp models <id>` | Re-probes an ACP program for its models. |
| `pine acp remove <id>` | Removes an ACP program and its sign-in. |
| `pine update [--check] [--next \| --release]` | Updates pine and fetches the matching browser. `--check` only checks; `--next` follows previews, `--release` follows releases ([operations.md](operations.md#updating)). |
| `pine version`, `pine --version` | Prints version, install kind, and preview status. Checkouts print `<tag>` or `<tag>+<commits>.g<sha>`. |
| `pine browser-install` | Downloads Playwright's Chromium build for this pine version. |
| `pine chrome [install \| remove]` | Shows Chrome/Brave/Edge extension status, or installs/removes pine's native messaging host ([mcp.md](mcp.md)). |
| `pine check` | Validates config and prints home, HTTP, MCP, ACP, browser readiness, per-agent reach/mode/tools/skills, model/skill/security notes, and (when a daemon runs) active/orphan worktrees. |
| `pine help`, `pine --help` | Prints CLI help. |

## Daemon and processes

| Command | What it does |
|---|---|
| `pine start` | Runs the daemon in the foreground until Ctrl-C or SIGTERM. |
| `pine service [--keep \| --detach-stdin]` | Attaches to or embeds this home's daemon and prints one JSON line for external UIs. `--keep` and `--detach-stdin` ignore stdin closing. See [A UI of its own](#a-ui-of-its-own). |
| `pine list [--json] [--home <dir>]` | Lists running pine daemons on this host (PID, command, home, control API address, uptime; excludes WSL and remote hosts). `--home` filters to one home. |
| `pine killall [--home <dir>]` | Stops every daemon `pine list` finds (SIGTERM, SIGKILL after 12 s; immediate on Windows). `--home` filters to one home. |
| `pine kill <pid> [--home <dir>]` | Stops one pine daemon by PID; refuses non-pine PIDs and, with `--home`, other homes' PIDs. |
| `pine dev-model [--port 7125] [--model haiku]` | Development-only OpenAI-compatible server backed by `claude -p` ([docs/dev/operations.md](../dev/operations.md)). |

## Agents

| Command | What it does |
|---|---|
| `pine agent [list]` | Prints each agent's purpose, model, reasoning, mode, reach, and holdings. |
| `pine agent add <id>` | Creates an agent (`create_agent`). Flags: `--name "Pine Bot"` (shown in place of the id), `--description "..."` (first paragraph of `AGENTS.md`), `--instructions "..." \| --instructions-file <file>`, `--model <provider/model>`, `--tools read,bash,...`, `--notify \| --no-notify`. |
| `pine agent update <id>` | Updates changed fields (`update_agent`). Flags: `--name <text\|none>` (shown in place of the id), `--color <#rrggbb\|none>`, `--initials <AB\|none>`, `--shape <name\|none>`, `--material <flat\|plush\|sticker\|matrix\|none>`, `--expression <name\|none>`, `--scroll <top\|follow\|default>`, `--notify \| --no-notify`, `--instructions ... \| --instructions-file <file>`, `--soul ... \| --soul-file <file>`, `--tooling ... \| --tooling-file <file>`, `--model <provider/model\|default>`, `--thinking <off\|minimal\|low\|medium\|high\|xhigh\|max>`, `--mode <auto\|safe\|manual\|bypass\|plan\|default>`, `--tools <list>`, `--delegates <id,id\|*>`, `--network \| --no-network`, `--read <paths>`, `--write <paths>`, `--forget <paths>`, `--listen <topics\|none>`, `--subagent-wait <agent\|always\|never\|default>`, `--cleanup '<json>'`. Offline edits work for all flags including `--model default`; setting a specific `provider/model` needs a daemon. |
| `pine agent rename <id> <new-id>` | Renames an agent and updates its folder, conversations, routes, secrets, and references. Refused while busy ([setup.md](setup.md)). |
| `pine agent remove <id> [--keep-files] [--yes]` | Removes a non-main agent and all its holdings. `--keep-files` moves its folder to `removed/`; `--yes` skips confirmation. |

## MCP, skills, extensions, schedules and manual

| Command | What it does |
|---|---|
| `pine mcp [list] [--offline]` | Lists MCP servers, scope, targets, taint/approval marks, and live state (`--offline` skips probing). |
| `pine mcp add <name> <https-url>`, `pine mcp add <name> -- <command> [args...]` | Adds a remote or local MCP server. Flags: `--agent <id>`, `--description <text>`, `--taints`, `--approve <never\|tainted\|always>`, `--exposure <direct\|codemode\|deferred\|hidden>`, `--timeout <seconds>` ([mcp.md](mcp.md)). |
| `pine mcp remove <name> [--agent <id>]` | Removes an MCP server. |
| `pine mcp login <name> [--agent <id>]`, `pine mcp logout <name> [--agent <id>]` | Browser OAuth sign-in for a remote MCP server, or token removal. |
| `pine skills` | Lists loaded skills by scope and path, plus unread `SKILL.md` files and reasons. |
| `pine extensions` | Lists installed extensions, scope, source, and load problems. |
| `pine schedules` | Lists global and per-agent schedules with target, timing, and task. |
| `pine manual [words]`, `pine manual --read <id[,id...]>` | Searches pine's manual, reads parts by id, or lists all parts when bare. |

## Running daemon

Talks to the control API (default `http://127.0.0.1:7463`, [api.md](api.md)).

| Command | What it does |
|---|---|
| `pine status` | Running tasks, live sessions (including taint), and model slots (JSON). |
| `pine agents` | Configured agents held by the daemon (JSON). |
| `pine send <agent> <text...>` | Sends an owner task and prints the answer. Flags: `--session <key>`, `--no-wait`. |
| `pine emit <topic> [json]` | Publishes an owner event (payload defaults to `null`). |
| `pine events` | Event log. Flags: `--topic <pattern>`, `--limit <n>` (default `30`), `-f \| --follow`. |
| `pine tasks` | Recent tasks. Flags: `--agent <id>`, `--status <pending\|running\|done\|failed\|cancelled>`, `--limit <n>` (default `20`). |
| `pine task <id>` | One task in full: prompt, result, error, trust, and stats. |
| `pine cancel <id>` | Cancels a pending or running task. |
| `pine state [pattern]` | Shared state entries matching an optional key pattern. |
| `pine sources` | Event sources, state (running/idle/error), subscribers, and last event. |
| `pine subscribe <agent> <source>`, `pine subscribe --global <source>` | Wakes an agent (or all eligible agents with `--global`) on source events. Flags: `--session <name> \| --fresh`, `--note <text>`, `--throttle <dur> \| --debounce <dur>`, `--when <json>`, `--separate` ([sources.md](sources.md)). |
| `pine unsubscribe <agent> <source> [--session <name>]`, `pine unsubscribe --global <source>` | Stops a subscription. |
| `pine approvals` | Open approval requests with id, agent, summary, reason, and expiry. |
| `pine approve <id> [--always] [--persist]`, `pine deny <id>` | Answers an approval (`--always` remembers for that tool in that conversation; `--persist` saves an `allow` rule to `agent.json` when offered). |
| `pine permissions [allow\|ask\|deny <action> <target> \| remove <index>] [--agent <id>]` | Lists saved global and per-agent permission rules, adds an ordered rule (`allow`, `ask`, or `deny`), or removes a rule by 0-based index (`--agent` targets one agent's `agent.json`; default is global `pine.json`). |
| `pine reset <agent> [session]` | Resets a conversation and clears its taint. |
| `pine mode <agent> [auto\|safe\|manual\|bypass\|plan]` | Shows or sets an agent's mode (`bypass` and `plan` last until restart; others persist). |
| `pine storage [tidy \| review \| clear <agent> caches\|temp\|scratch\|trash\|designs \| fold <folder> \| discard <folder>]` | Disk usage and cleanup rules; sweeps expired data (`tidy`), runs workspace review (`review`), empties one folder (`clear`; `temp` aliases `scratch`), or settles an orphan worktree (`fold`/`discard`, [cleanup.md](cleanup.md)). |
| `pine peer [list \| status \| add \| invite \| join \| update \| remove \| refresh \| stdio]` | Pair and manage Pine-to-Pine peers over WebRTC P2P, Bonjour LAN, or SSH (`add <name> --ssh <host>`, `invite`, `join <uri>`, `update`, `remove`, `refresh`, `stdio`; [peers.md](peers.md)). |

## Which commands need a daemon

| Category | Commands | Behaviour |
|---|---|---|
| Requires daemon | `status`, `agents`, `send`, `emit`, `events`, `tasks`, `task`, `cancel`, `state`, `sources`, `subscribe`, `unsubscribe`, `approvals`, `approve`, `deny`, `permissions`, `reset`, `storage`, `mode`, `peer` | Calls the control API (`127.0.0.1:7463` by default); fails if no daemon answers. |
| Uses daemon if running, else files | `agent add\|update\|rename\|remove`, `mcp add\|remove`, `mcp login`, `model add\|remove`, `login`, `logout`, `acp add\|login\|models\|remove\|list`, `check` | Applies live or queries live state (worktrees for `check`, usage limits for `acp list`) when this home's daemon answers; else works on files. Only `agent update --model <provider/model>` requires a daemon (`--model default` works offline). |
| Files only | `agent list`, `mcp list`, `mcp logout`, `model list`, `acp available`, `skills`, `extensions`, `schedules`, `chrome` | Reads or edits files directly; never calls the daemon. |
| Starts or attaches | `pine`, `pine tui`, `pine start`, `pine service` | Starts a daemon or attaches to an existing one for this home. |
| Standalone (no home/daemon) | `help`, `version`, `manual`, `init`, `update`, `browser-install`, `dev-model`, `list`, `killall`, `kill`, `pine --ssh` | No daemon needed (`update` saves channel in `<home>/data/update-channel` if a home exists; `list`/`killall`/`kill` inspect OS processes; `--ssh` runs `pine service` remotely). |

## A UI of its own

External UIs run `pine service` to locate or start a daemon and get one JSON line on stdout:

```json
{"base":"http://127.0.0.1:7463","token":"...","mode":"embedded daemon","started":true,"home":"/Users/you/.pine","version":"0.80.0"}
```

| Finds | Behaviour |
|---|---|
| This home's daemon running | Prints `"mode": "attached"`, `"started": false`, exits `0`. |
| Port free | Embeds a daemon (plus `claude -p` for `dev/` models: `"mode": "embedded daemon + claude -p"`), logs to `data/pine.log`, stays running. |
| Another home on port, no home, or bad config | Prints `{"error": "..."}`, exits `1`. |

An embedded daemon stops on `SIGINT`, `SIGTERM`, or non-TTY stdin EOF (spawn with a piped stdin so it exits with the caller). Pass `--keep` or `--detach-stdin` to ignore stdin closing.
