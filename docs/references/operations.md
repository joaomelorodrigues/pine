# Install and run

CLI reference: [commands.md](commands.md). Control API: [api.md](api.md).

## Requirements

- **OS / runtime:** macOS, Linux, or Windows; Node 24+.
- **Model:** tool-calling model via hosted provider (`pine login`), ACP CLI (`pine acp add`), or OpenAI-compatible server (`pine model add`).
- **Sandbox (`safe`/`manual` mode):** `sandbox-exec` (macOS), `bubblewrap` (Linux, installed by `pine init`), none on native Windows. Without a sandbox: unset modes default to `auto`; explicit `safe` agents and untrusted runs get no shell; `command` sources, ACP programs, code-pane git/writes, worktrees, and folder undo are disabled (`pine check` reports this; [security.md](security.md)).
- **Optional (TUI):** `xclip` or `wl-copy`/`wl-paste` (Linux clipboard); `ffmpeg` and an audio player for media ([stack.md](stack.md)).

## Install

```bash
npm install -g @pmndre/pine
```

Or install the Pine desktop app (macOS, Linux `.AppImage`/`.deb`, Windows installer), which bundles pine and Node and can add `pine` to `PATH` ([desktop.md](desktop.md)). From source: [docs/dev/operations.md](../dev/operations.md).

### On Windows

- **WSL (recommended for `safe` mode):** run `wsl --install` as administrator, restart, and add a distribution in Pine app Settings > Pair. Enable the sandbox once:
  ```powershell
  wsl --distribution Ubuntu --exec ~/.local/share/pine-app/bin/pine init
  ```
  Windows drives are under `/mnt/c`.
- **Native Windows:** requires [Git for Windows](https://git-scm.com/download/win) for agents' bash. No sandbox: agents run in `auto` or `bypass` with your rights; ACP programs, `command` sources, code-pane git/writes, worktrees, folder undo, and serial ports are unavailable.

## First start

```bash
pine init
```

Copies the example home (`main` agent with `web`, `browser`, `computer` MCP servers, empty `models.json` and `.env`, shared instruction files, themes, views) to `~/.pine` (or `[dir]`/`--home`) without overwriting existing files. Safe to re-run. Downloads Chromium (~600 MB, once).

On Linux, `pine init` also installs `bubblewrap` (`apt-get`, `dnf`, `yum`, `pacman`, `zypper`, `apk`), writes/loads `/etc/apparmor.d/bwrap` when AppArmor blocks user namespaces (Ubuntu 24.04+), and installs missing browser libs via `apt-get`, using `sudo` after one prompt (`--yes` skips).

```bash
pine
```

Starts the terminal UI ([tui.md](tui.md)) with an embedded daemon that stops on exit. For a persistent daemon: `pine check`, then `pine start` (Ctrl-C stops). Attach extra terminals with `pine`, send tasks with `pine send main "Say hello."`, and manage daemons with `pine list` / `pine killall`.

## Choosing a model

New homes have no model:

```bash
pine login opencode-go      # API key
pine login anthropic        # browser OAuth (Claude subscription)
pine login openai-codex     # browser OAuth (ChatGPT subscription)
pine login google-ai-ultra  # browser OAuth (Google AI Ultra subscription)
```

Credentials go to `<home>/auth.json` (mode `600`). OAuth is the default for `anthropic`, `openai-codex`, `github-copilot`, and `google-ai-ultra`; others default to API key (`--oauth`/`--api-key` overrides). Gemini uses `google-ai-ultra` (Google AI Ultra subscription) or `google` (Google AI Studio key). `pine login <unknown>` lists all known providers. Vendor CLIs (`antigravity-acp`, `gemini`, `claude-acp`, `codex-acp`, `opencode`, `cursor`) run via `pine acp add <id>` and `pine acp login <id>` ([acp.md](acp.md)).

The first connected model becomes the default when the configured model cannot answer (`acp-<id>/default` for ACP). Override globally via `defaults.model` in `pine.json`, per agent via `pine agent update <id> --model <provider/model>`, or per conversation via `/model`.

### With a model server of your own

For llama.cpp, vLLM, LM Studio, Ollama, or any OpenAI-compatible server:

```bash
pine model add studio http://127.0.0.1:8080
```

Probes models, context, vision, and reasoning; writes `models.json`; stores any required key in `.env`. Override flags: `--context <tokens>`, `--images | --no-images`, `--reasoning | --no-reasoning` (llama.cpp also maps thinking levels; [configuration.md](configuration.md)). Manage with `pine model list [--all]` / `pine model remove <name>` (or ask the main agent; [setup.md](setup.md)).

For llama.cpp, start with tool calls enabled:

```bash
llama-server -m /path/to/model.gguf --jinja -c 65536 -np 2 --port 8080
```

- Set `-np` (slots) to `limits.models` (or `limits.maxConcurrentRuns`, default `8`). Each slot gets `c / np` tokens.
- `--alias <name>` sets a short model id; `--slot-save-path <folder>` enables slot paging ([agents.md](agents.md)).

## Running at login

- **macOS (LaunchAgent):** edit paths in [examples/launchd/com.pine.daemon.plist](../../examples/launchd/com.pine.daemon.plist), copy to `~/Library/LaunchAgents/com.pine.daemon.plist`, load with `launchctl bootstrap gui/$(id -u) ~/Library/LaunchAgents/com.pine.daemon.plist`. Restart after updates: `launchctl kickstart -k gui/$(id -u)/com.pine.daemon`. Logs: `~/.pine/data/pine.log` (stderr) and `pine.out.log` (stdout).
- **Linux (systemd user):** edit paths in [examples/systemd/pine.service](../../examples/systemd/pine.service), copy to `~/.config/systemd/user/pine.service`, run `systemctl --user daemon-reload && systemctl --user enable --now pine` (`loginctl enable-linger $USER` keeps it running logged out). Omit `RestrictNamespaces=` and `PrivateUsers=` (breaks bubblewrap). Logs: `journalctl --user -u pine -f`.

Both run as your user; a dedicated OS user isolates agents further from personal files.

## In a container

```bash
docker run -it -v pine:/root/.pine node:24 bash
```

Inside, run `npm install -g @pmndre/pine && pine init`. The volume persists pine's home. Without extra privileges, the container is the boundary:

| Feature | Without sandbox rights | With sandbox rights |
|---|---|---|
| Owner chat with no agent or global mode set | `auto` (container files + network) | `auto` (container files + network) |
| Agent set to `safe` | File tools, no shell | Sandboxed |
| Outside-event run | No shell | Sandboxed |
| `command` source, ACP, worktrees, folder undo | Disabled | Enabled |

To enable bubblewrap inside Docker (drops most Docker isolation):

```bash
docker run -it --cap-add SYS_ADMIN --cap-add NET_ADMIN --security-opt seccomp=unconfined --security-opt apparmor=unconfined -v pine:/root/.pine node:24 bash
```

Non-root containers also need `--security-opt systempaths=unconfined`. `pine init` names any missing flag ([security.md](security.md)).

## Updating

`pine update` updates pine, fetches Chromium if its version changed, and prints release changes (`pine update --check` only checks). Behaviour by install kind (`pine version`):

| Install kind | `pine update` |
|---|---|
| `global` (`npm install -g`) | Installs newest matching version via npm |
| `checkout` | `git pull --ff-only` and `npm install --no-audit --no-fund` unless local commits/changes conflict |
| `local` (project dependency) | Prints the `npm install` command to run there |
| `app` (Pine app) | Checks for a newer release. macOS app self-updates on restart/quit; Linux/Windows apps link to the GitHub release (Linux AppImage supports delta updates via `AppImageUpdate`/Gear Lever `.zsync`; [desktop.md](desktop.md)) |

Running daemons keep the old version until restarted. Home files are untouched.

### Previews (`next` channel)

| Command | Effect |
|---|---|
| `npm install -g @pmndre/pine@next` | Install newest preview (automatically follows previews) |
| `npm install -g @pmndre/pine` | Switch back to latest release |
| `pine update --next` | Follow previews; saved in `<home>/data/update-channel` |
| `pine update --release` | Follow releases again (installed preview stays until next release) |

Checkouts follow their git branch; the Pine app ships releases only.

## Day to day

- **Logs:** `pine events -f` (or `--topic "agent/#"`); tool calls emit on `agent/<id>/tool`.
- **Tasks:** `pine task <id>` prints full detail (transcripts in `agents/<id>/sessions/<session>/*.jsonl`); `pine status` and `pine cancel <id>` stop stuck runs.
- **Config edits:** ask an agent for sources, MCP servers, schedules, agents, or instructions ([setup.md](setup.md)). After hand-editing `pine.json`/`agent.json`, run `pine check` and restart; queued tasks persist.
- **Backups:** `data/pine.db` (events, tasks) and `agents/*/sessions` (conversations).

## Coming from OpenClaw

| OpenClaw | pine |
|---|---|
| `openclaw.json` agents + `workspace-*` | One folder per agent under `agents/`, `workspace` pointing at the repo |
| Telegram `bindings` | `telegram` source subscribed to by an agent |
| `SOUL.md`, `AGENTS.md`, `TOOLS.md`, `MEMORY.md` | Same files in each workspace; shared `USER.md`, `AGENTS.md`, `TOOLS.md` in home |
| `IDENTITY.md`, `HEARTBEAT.md`, daily memory | Not read; merge into `SOUL.md`, `AGENTS.md`, or `MEMORY.md` |
| Cron jobs, heartbeat | Schedules, or `http`/`command` sources (poll without model turns) |
| `/hooks/*` mappings | `webhook` source, or `http.hooks` + route |
| Telegram extensions, skills | Event source + `send` tool; same skill format |

## Problems

| Symptom | Fix |
|---|---|
| `No pine home at ...` / missing `pine.json` | Pass `--home <dir>`, set `PINE_HOME`, or run `pine init`. |
| `no daemon answers on http://127.0.0.1:7463` | Start daemon (`pine start`) or check `http.port`; UIs reconnect once it runs. |
| `No model yet` / `model "x/y" is not defined in models.json` | Connect a model (`pine login`, `pine acp add`, `pine model add`), or fix `defaults.model` / agent `model`. |
| 401, API key, or connection error | Re-run `pine login <provider>`, or test with `curl <baseUrl>/models`. |
| Model "cannot answer" (`claude` missing) | Agent uses `dev/…` (`claude -p`); install Claude Code or pick another model. |
| Server or provider model missing from `/model` | Ask the main agent to run `add_model` ([setup.md](setup.md)), or check `Model notes` in `pine check`. |
| `pine model add`: `no model server answers` | Verify the server is listening and not blocked by firewall or VPN. |
| Task times out after minutes | Raise `limits.modelStreamIdleMs` (default `5m`) or `limits.modelHeadersTimeoutMs` (default `10m`). |
| Slow answers on tab switch / new chat | On llama.cpp, set `-np`, `--slot-save-path`, and `limits.warmSlots` ([agents.md](agents.md)). Sessions close after `idleMs` (default `15m`). |
| Browser fails: `Executable doesn't exist` | Run `pine browser-install` (or Pine app Settings > General). |
| Browser blocked on `localhost` / WebSocket tunnel error | Local addresses need per-host/port approval: serve from one port or have the agent open the other first ([mcp.md](mcp.md)). Agent-started servers also need shell network access. |
| App control missing or blocked on macOS | Needs `auto`/`bypass`, an owner conversation, and macOS, Windows, or Linux X11 (`pine check` under `apps`). On macOS, grant Accessibility and Screen & System Audio Recording to pine's host app ([computer.md](computer.md)). |
| Agent keeps asking for approval | `manual` mode (`pine mode <agent> auto`), `approve` list, saved `permissions` `ask` rules, Hard Red Lines (asked except in `bypass`), or high-risk setup / LAN browser / app-control prompts ([security.md](security.md)). |
| Unprompted `request_access` approval | Pine asks on the agent's behalf when a call needs a folder outside its sandbox or network access; your answer holds for that conversation ([security.md](security.md)). |
| `not permitted` or missing `~` path in `safe` mode | In `safe` mode `~` is `sandbox/<id>/`. Use full paths with `sandbox.read`/`sandbox.write`, or switch to `auto`. Pine's home is always closed. |
| `kill: Operation not permitted` | Use the agent's `stop_program` tool or `■ stop` in the code pane. |
| `git` identity error | Sandboxed shells have an empty home; set `git config` once through the agent. |
| Shell command needs network | Set `sandbox.network: true` or expose a bundled `commands` MCP tool. |
| Source events arrive batched/delayed | Subscriptions default to a `10s` throttle (except `talks` sources like Telegram). Use `--throttle 0s`. |
| Telegram bot does not react | Check `pine sources`, complete pairing with its code, and stop any other poller on that token. |
| Event arrives, no task starts | See [events.md](events.md) and [sources.md](sources.md). |
| Agent stops after every step | Use `/goal <objective>` ([agents.md](agents.md)). |
| Goal pauses: `gave no verdict` | Judge missed `limits.goalJudgeTimeout` (default `90s`) or format: `/goal resume`, or set `defaults.judge`. |
