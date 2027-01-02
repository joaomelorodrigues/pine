# Security and its limits

pine runs models that read external text and run commands. No model reliably separates instructions from data, so pine enforces boundaries by **origin trust**, **agent mode**, **OS sandboxing**, and **saved permission rules** rather than relying on a model to refuse.

## Origin trust

Trust comes from where a run started, not what text it reads later.

- **Owner conversations** (`trust: "owner"`): chats from the terminal UI, Pine app, paired Telegram, authenticated control API, and schedules. Owner conversations never taint. Reading a web page, local file, or external message during your own conversation doesn't restrict later actions in that chat.
- **Untrusted runs** (`trust: "untrusted"`): unattended runs triggered by external events (webhooks, strangers' messages, untrusted event sources). They run in isolated `<session>~u` sessions, always stay OS-sandboxed (`safe` / restricted variant), receive only the capabilities listed in the agent's `untrusted` profile, and never prompt for approval.

## Modes

Each agent has a mode for owner conversations. All agents (main and non-main) default to `auto` unless `defaults.mode` in `pine.json` or `mode` in `agent.json` sets another mode. Unattended `~u` runs always use `safe` regardless of the agent's mode.

| Mode | Sandbox | Prompts |
|---|---|---|
| `auto` | Off (full user account and network; default for all agents) | Hard Red Lines, high-risk setup/admin confirms, LAN browser hosts, per-app `computer` control, explicit `permissions` `ask` rules, and `approve` lists |
| `safe` | On (agent folders only) | Same as `auto`, plus out-of-sandbox access (`request_access`), loopback browser hosts, and non-local or agent-wide setup |
| `manual` | On (where the OS has one) | Every mutating, outbound, or setup action unless allowed "Always here" or via a saved permission rule, plus out-of-sandbox access |
| `bypass` | Off | None: zero permission dialogs and no path, folder, `pineOwn`, browser-local, cloud-metadata, control-port, `bashDeny`, or `permissions` `deny` restrictions (only `question` prompts and secret-token `inputs` / interactive sign-in flows prompt you) |
| `plan` | Same as underlying mode | None: non-`look` actions are refused without asking |

### Action matrix

| Action | `bypass` | `auto` | `safe` | `manual` | `plan` |
|---|---|---|---|---|---|
| Read-only calls (`read`, `grep`, `find`, `ls`, read-only shell/MCP, web search/fetch) | runs | runs | runs | runs | runs |
| Workspace/project edits, `AGENTS.md`/memory/skills edits, `delegate`, `ask_conversation`, `start_conversation`, `send` (within source allowlists), added MCP servers | runs | runs | runs | asks | refused |
| Reversible git/file commands (`git reset --hard`, `git clean -f`, `git checkout -- .`, `git restore .`, `git push --force-with-lease`) | runs | runs | runs (in sandbox) | asks | refused |
| Editing files outside workspace (`~/...`), shell network access (`curl`, `git push`) | runs | runs | asks once per path / net | asks | refused |
| Hard Red Lines (`curl \| sh`, `rm -rf /\|~`, `git push --force`/`-f`/`+ref`, `sudo`, `chmod`/`chown -R /\|~`, persistence hooks, writes to `~/.ssh`, `~/.aws`, `.git/config`, `.git/hooks`, shell rc) | runs | asks | asks | asks | refused |
| Routine setup/admin (`create_agent`, `rename_agent`, schedules, skills, remote MCP without secrets, routine `update_agent`/`set_setting`) | runs | runs | asks (non-local/global) | asks | refused |
| High-risk confirms (host code, trust elevation, secrets dialogs, `remove_agent`, retention shortening, shared `board_remove`) | runs (only secret `inputs` / sign-in token prompts ask) | asks | asks | asks | refused |
| Bundled browser loopback (`127.0.0.1`, `localhost`, `::1`) | runs | runs (unless `ask`/`deny` rule) | asks once per `host:port` | asks once per `host:port` | refused |
| Bundled browser LAN / private hosts (`.local`, `.internal`, RFC1918) | runs | asks once per `host:port` | asks once per `host:port` | asks once per `host:port` | refused |
| Cloud metadata IPs (`169.254.169.254`, `fe80::/10`, `fd00:ec2::254`, `metadata.google.internal`) and pine's control port | runs | blocked | blocked | blocked | blocked |
| App control (`computer` MCP server) | runs | asks once per app/screen | unavailable | unavailable | look runs (after yes), act refused |
| Matching `permissions` `deny` rule | runs | blocked | blocked | blocked | blocked |
| Matching `permissions` `ask` rule, `agent.approve`, or MCP `approve: "always"` | runs | asks | asks | asks | asks if `look`, else refused |

### Setting the mode

| Where | Scope | Persistence |
|---|---|---|
| `agent.json` (`mode`) / `pine.json` (`defaults.mode`) | Agent / all agents | Persistent config |
| `pine mode <agent> <mode>` | Agent default | `auto`/`safe`/`manual` saved to `agent.json`; `bypass`/`plan` until daemon restart |
| TUI `/mode` or `shift+tab` | Current conversation only | `auto`/`safe`/`manual` saved per conversation in daemon KV (`mode:<agent>:<session>`, not `agent.json`); `bypass`/`plan` until restart |

**Sub-agents** inherit their conversation's grants, "Always here" answers, and folder, and never prompt: any call that would ask fails with a refusal telling the parent conversation to ask. **Delegated** tasks run with the target agent's permissions capped by the caller's mode where stricter ([agents.md](agents.md)).

### Plan mode

Only calls classified as `look` run; everything else is refused without prompting. `look` includes `read`, `grep`, `find`, `ls`, read-only shell commands (no redirects other than `/dev/null` or fd duplication, no subshells, background `&`, or mutating flags like `find -delete`, `git diff --output`), web search/fetch, MCP tools with `readOnlyHint: true`, list/inspection tools (`manual`, `state_get`, `events`, `sources`, `read_source`, `schedules`, `mcp_servers`, `skills`, `models`, `agents`, `settings`, `routes`, `conversations`, `read_conversation`, `boards`, `board_read`, `extensions`, `storage`, `workspace_files` without `ask`, `cleanup` without mutating args, `remove_worktree` without `name`), `question`, `todo`, `stop_program`, unnamed conversation-board writes (`board_post`/`claim`/`done`/`answer`), `design` (except `export`), `open_file`, and `computer` look tools (after app/screen approval). Outside runs also obey `plan`. Plan mode isn't a security boundary: shell classification is lexical, MCP `readOnlyHint` is server-declared, and the sandbox stays at the underlying mode.

### Hard Red Lines vs reversible commands

In `auto` mode, shell and file calls pause only for **Hard Red Lines** (`critical` actions), irreversible host-wide operations, or writes to account credentials and startup hooks. Reversible project commands such as `git reset --hard`, `git clean -f`, `git checkout -- .`, `git restore .`, and `git push --force-with-lease` run without pausing in `auto`.

| Hard Red Line | What triggers it |
|---|---|
| `curl \| sh` | Piping `curl`, `wget`, or `fetch` into `sh`/`bash`/`zsh`/`dash`/`ksh`, or piping `curl`/`wget` into `python`, `node`, `perl`, or `ruby` |
| `rm -rf /` / `rm -rf ~` | Recursive `rm` targeting `/`, `~`, `$HOME`, `/Users/<name>`, `/home/<name>`, or a drive root |
| `git push --force` | `git push` with `--force`, `-f`, or `+ref` (`--force-with-lease` is allowed without pausing) |
| `sudo` | Running a command with administrator privileges |
| `chmod -R` / `chown -R` | Recursive permission or ownership changes on `/` or `~` / `$HOME` |
| Persistence hooks | `launchctl load`/`bootstrap`/`submit`, `systemctl enable`, or editing `crontab` (`crontab -l` doesn't trigger) |
| Protected files | Actual writes (via `write`, `edit`, `download`, shell redirect/mutator, `sed -i`, `perl -i`, `dd of=`, `ssh-keygen`, or `git config --global/--system`) to `~/.zshrc`, `~/.bashrc`, `~/.profile`, `~/.config/fish`, `~/.ssh`, `~/.gnupg`, `~/.aws`, `~/.azure`, `~/.kube`, `~/.config/gcloud`, `~/.docker/config.json`, `~/.netrc`, `~/.npmrc`, `~/.yarnrc`, `~/.pypirc`, `~/.gitconfig`, `Library/LaunchAgents`, `~/.config/systemd`, `~/.config/autostart`, `.git/hooks`, `.git/config`, `.husky`, PowerShell profiles, or Windows Startup |

Protected paths trigger only on actual writes. Reading `~/.ssh/config` or mentioning `.zshrc` in a commit message or search pattern doesn't prompt.

### Routine setup vs high-risk confirms

In `auto` mode, routine setup and administration run without pausing: `create_agent`, `rename_agent`, routine `update_agent` and `set_setting` edits, `add_schedule`/`remove_schedule`, `add_skill`/`remove_skill`, `subscribe`/`unsubscribe`, remote `add_mcp_server` without secrets, `add_source` without secrets or `own: true`, `add_route` without `run_command` or `trust: "owner"`, `add_model_server`/`add_model`/`configure_model`/`remove_model`, `add_decision_model` (no key), `remove_decision_model`, `remove_route`, `remove_source`, `remove_mcp_server`, `set_conversation`/`remove_conversation`, and `cleanup` `now`/`remove` when `trashDays > 0`. In `safe` and `manual`, non-local or agent-wide setup still confirms.

High-risk setup and admin actions split into two tiers:

| Tier | Tools and actions |
|---|---|
| **Always prompts (including `bypass`, only to collect secrets/answers)** | Secret `inputs` dialogs (`add_source`, `add_mcp_server`, `add_decision_model`, `add_model_server`, keyed `sign_in`), interactive `sign_in` OAuth/token prompts, and the `question` tool |
| **Confirms in `auto`, `safe`, and `manual` (skipped in `bypass`)** | Host-code installs/updates/removals (`add_extension`, `update_extension`, `remove_extension`, `add_source_type`, `remove_source_type`), `sign_out`, `remove_agent`, `cleanup` shortening retention or dropping protection, `clean_workspace` (`tidy: "ask"`, `ask: true`, or `days < idleDays`), shared `board_remove` (`agent`/`global` boards), local-command `add_mcp_server` (`command`), `add_route` with `run_command` or `trust: "owner"`, `add_source` with `own: true`, widening `set_setting` (e.g. `defaults.mode` to `bypass`/`auto`, `defaults.browser` to `chrome`), `update_agent` setting `mode: "bypass"`, `cleanup` `remove` when `trashDays: 0`, Hard Red Lines (`critical`), LAN browser hosts, per-app `computer` control, explicit `permissions` `ask` rules, `agent.approve`, and MCP `approve: "always"` |

### Bypass mode

In `bypass` mode, owner conversations have **zero permission dialogs** and skip all path, folder, `pineOwn`, `bashDeny`, browser-local, cloud-metadata, control-port, and `permissions` `deny` blocks—including opening and editing pine's own code (`PINE_ROOT`), pine's home (`~/.pine`), and other agents' workspaces. Only prompts that genuinely need input from you (`question` tool and secret-token `inputs` / interactive sign-in flows) still appear. Unattended external (`~u`) runs stay strictly locked in `safe` mode regardless of the agent's mode.

## Saved permissions

Persistent ordered permission rules live in the `permissions` array of `pine.json` (global) and `agent.json` (per-agent). Each rule is an object:

```json
{ "action": "bash", "target": "git push --force*", "effect": "allow" }
```

Pine evaluates global rules top to bottom, then the agent's rules top to bottom. **The last matching rule wins.**

- `allow` skips prompting for matching calls (outside `bypass`, can't override Pine home, Pine code, Pine's control port, or cloud metadata hard-blocks).
- `ask` prompts you even in `auto` mode (respecting "Always here" within that conversation; skipped in `bypass`).
- `deny` blocks matching calls in `auto`, `safe`, `manual`, and `plan` (skipped in `bypass`).

| `action` | What `target` matches (`*` = any chars, `?` = one char) |
|---|---|
| `bash` | Shell command string (case-sensitive; trailing ` *` also matches the bare command, so `"git push *"` matches both `"git push"` and `"git push origin main"`) |
| `browser:local` | Local, LAN, or private-resolving DNS `host:port` (case-insensitive, e.g. `"192.168.1.10:8080"`, `"localhost:3000"`, `"dashboard.example-tailnet.ts.net:443"`, `"*.ts.net:443"`) |
| `browser:login` | `"<host> as <username>"` a login of your vault may be used for (e.g. `"github.com as joe"`) |
| `browser:cdp` | Loopback CDP attach `host:port` for `browser_attach` (case-insensitive, e.g. `"127.0.0.1:9222"`, `"localhost:9222"`, `"*"`) |
| `canvas:net` | Canvas `pine.fetch` destination `host:port` (case-insensitive, e.g. `"192.168.1.10:8006"`, `"api.github.com:443"`) |
| `canvas:secret` | Canvas `.env` secret header pair `SECRET_NAME@host:port` (e.g. `"PROXMOX_TOKEN@192.168.1.10:8006"`) |
| `canvas:exec` | Canvas `pine.exec` shell command string (e.g. `"docker ps *"`) |
| `canvas:fs` | Canvas `pine.fs` operation and path `read:<path>` or `write:<path>` |
| `computer` | App name or `"screen"` (case-insensitive, e.g. `"Safari"`, `"screen"`) |
| `send` | Event source name (case-insensitive) |
| `mcp:<server>` | MCP tool name suffix or `"*"` |
| `write`, `edit`, `download` | Resolved file path glob |
| `*` | Any action |

**Saving rules from prompts ("Always allow")**: Approval prompts offer **Always allow** (`p` in TUI, button in the Pine app, `pine approve <id> --persist`, or `POST /approvals/<id>` with `{ "allow": true, "persist": true }`) whenever the request carries a reusable rule (`persist`). Choosing it appends `{ action, target, effect: "allow" }` to that agent's `agent.json`. Calls triggered by `agent.approve` or MCP `approve: "always"` don't offer "Always here" or "Always allow".

**Managing rules**: Use `pine permissions [allow|ask|deny <action> <target> | remove <index>] [--agent <id>]` ([commands.md](commands.md)), `GET`/`POST /permissions` ([api.md](api.md)), Desktop **Settings > Safety & Limits > Saved permissions**, or edit `permissions` in `pine.json` / `agent.json`.

## Action classes and gate order

Every tool call passes through `coreExtension()` (`src/agents.ts`) and is classified into one of eight `ActionClass` values (`src/actions.ts`). No reviewer model is used.

| Class | Meaning | Examples |
|---|---|---|
| `look` | Read-only; never prompts unless matched by `approve` or `permissions` `ask`/`deny` | `read`, `grep`, `find`, `ls`, read-only `bash`, `readOnlyHint` MCP, inspection tools, `question`, `todo`, `open_file`, `stop_program`, conversation's own board |
| `local` | Mutates inside agent folders, opened folder, or internal Pine boundaries | `write`/`edit` in workspace/sandboxHome/folder, sandboxed `bash` without network, `download` from reachable origin, `design` `export`, `delegate`, `ask_conversation`, `start_conversation`, `give_files`, named-board writes, `board_remove`, `remove_worktree` with `name`, un-watched MCP/app acts |
| `reach` | Acts beyond agent folders | Unsandboxed/networked `bash`, `write`/`edit` outside own folders, `download` needing network |
| `send` | Sends data through an event source (guarded by source allowlists) | Non-owner `send`, `publish_event` |
| `tell` | `send` through an owner-only source (`toOwner`, e.g. paired Telegram) | Runs without asking unless matched by `approve` or `permissions` |
| `own` | Modifies agent's own persistent prompt/skills | `write`/`edit`/`bash` touching `MEMORY.md`, `AGENTS.md`, `SOUL.md`, `TOOLS.md`, shared files (main), own skill folders; `add_skill` |
| `critical` | Hard Red Lines: irreversible host-wide commands or writes to keys/hooks/startup files | `curl \| sh`, `rm -rf /\|~`, `git push --force`/`-f`/`+ref`, `sudo`, `chmod`/`chown -R /\|~`, `launchctl load`/`systemctl enable`/`crontab`, actual writes to protected home paths, `.git/hooks`, `.git/config`, `.husky`, unsandboxed mutating `bash` naming pine's code |
| `setup` | Modifies pine config or requests access; tool handles its own confirmation | `request_access`, `subscribe`, `unsubscribe`, `cleanup` (mutating), `workspace_files` (`ask: true`), `clean_workspace`, `add_*`/`remove_*`/`update_*`/`set_*`/`sign_*` |

### Exact `tool_call` gate order

1. **`bash` pre-checks**: outside `bypass`, `bashDeny` regex match; `find /` whole-disk walk in sandbox; cap `timeout` at `bashTimeoutSec`; `background: true` checks (refused for untrusted runs, max 8 per conversation); no shell in `safe` without an OS sandbox; outside `bypass`, `pineOwn` check for unsandboxed `bash` (blocks pine home except read-only `received`/ACP output folders, writes to pine code, invoking `pine`/`pine.js`, or targeting pine's control port).
2. **`plan` mode**: `classify()` runs first; anything other than `look` is blocked without asking.
3. **Path checks and automatic access prompts** (`safe`, `manual`, `auto`; skipped in `bypass`):
   - File tools run `checkPath`; if blocked only because the path is outside sandbox roots and `security.askAccess` is on, pine prompts via `request_access` before the call.
   - Sandboxed `bash` scans named paths (`reaches`) before running when `security.askAccess` is on; prompts for out-of-sandbox paths and reminds the agent when `~`/`$HOME` meant the owner's home instead of `sandbox/<id>/`.
4. **Bundled `browser` local-address & CDP attach gates**: outside `bypass`, hard-blocks cloud metadata IPs and pine's control port and checks `browser:local` `permissions` rules (`deny` blocks, `allow` skips prompting) for local targets and explicitly matched private-resolving hostnames; auto-allows loopback (`127.0.0.1`, `localhost`, `::1`) in `auto` unless a rule sets `ask`/`deny`; prompts once per `host:port` for LAN/private hosts and `ask`-matched private DNS hostnames outside `bypass` (offering "Always allow"). For `browser_attach`, requires an owner `auto`/`bypass` chat, validates loopback-only CDP endpoints (`cdpTarget`), hard-blocks pine's control port outside `bypass`, and checks `browser:cdp` `permissions` rules (`deny` blocks, `ask` prompts with "Always allow"). In `bypass`, auto-allows local and CDP targets without blocking or prompting.
5. **Bundled `computer` app-control gate**: requires unsandboxed mode (`auto`/`bypass`); outside `bypass`, checks `computer` `permissions` rules (`deny` blocks, `allow` skips prompting) and prompts once per named app or `"screen"`, with "Always allow" to persist and "Always here" for all apps in the conversation. In `bypass`, auto-allows every app and screen capture.
6. **Classification and permission-rule gate**: in `bypass`, skips immediately; otherwise evaluates global then agent `permissions` rules (`deny` blocks) -> `allow` rule skips -> `agent.approve` glob or MCP `approve: "always"` always asks (no "Always here" or "Always allow") -> `ask` rule asks -> `critical` (Hard Red Lines) asks unless remembered for that critical reason -> `readOnly` or remembered "Always here" skips -> `manual` asks (unless just granted in step 3 or 4).

### Automatic access prompts (`request_access`)

When `security.askAccess` is `true` (default; Desktop: **Settings > Safety & Limits** -> *Ask when an agent needs more*), pine prompts automatically in `safe` and `manual` when a file tool or shell command needs a path outside sandbox roots, or (on macOS, via sandbox denial logs; on Linux, via failure stderr heuristics) when a command fails on an unnamed path or missing network. Grants last for the conversation (and its sub-agents) until reset or restart; denials last for the current turn. Pine home, pine code, and other agents' workspaces are never grantable. Untrusted runs never prompt.

## Security settings

Configure under `"security"` and `"permissions"` in `pine.json` (or in Desktop **Settings > Safety & Limits**), and per-agent `permissions`, `approve`, `unattendedApproval`, `untrusted`, and `sandbox` in `agent.json`.

| Key | Default | Meaning |
|---|---|---|
| `security.approvalTimeout` | `5m` | Time before an unanswered approval becomes Deny. Answering one approval refreshes the timeout for sibling approvals of the same turn/agent. |
| `security.unattendedApproval` | `"deny"` | When an unattended background event run hits an unapproved gate, fail fast and emit `approval/blocked` instead of stalling the conversation (`"ask"` prompts normally). |
| `security.askAccess` | `true` | Auto-prompt when sandboxed file/shell calls need paths or network outside the sandbox. |
| `permissions` | `[]` | Ordered `{ action, target, effect }` rules in `pine.json` (global) and `agent.json` (per-agent); last match wins. |
| `agent.approve` | `[]` | Tool/argument globs (`"bash:*git push*"`, `"send:telegram"`, `"mcp__cal__delete_*"`) that always prompt outside `bypass` (no "Always here" or "Always allow" option). |
| `agent.unattendedApproval` | inherits `security.unattendedApproval` | Per-agent override (`"deny"` or `"ask"`) for unattended background event approvals. |
| `agent.untrusted` | read-only profile | Capability allowlist for unattended `~u` runs triggered by external events, or `false` to refuse them. |

Legacy keys `security.taint`, `security.taintTools`, `security.bypassWhenTainted`, `agent.approveWhenTainted`, and `agent.allowWhenTainted` are accepted for config compatibility and ignored on owner chats (`security.taint` and `security.bypassWhenTainted` are not in `set_setting`; use `permissions` for persistent allow/ask/deny rules).

## Layers of defence

### 1. Entry points and authentication

| Surface | Guard |
|---|---|
| Telegram | Paired account or `allow` user IDs only; others ignored silently. |
| Control API | Loopback (`127.0.0.1`) by default; Bearer token in `data/http-token` (mode `600`) on all routes except `GET /health` and webhooks. Rejects `Origin`, `Sec-Fetch-Site`, and unexpected `Host` (blocks browser CSRF/DNS rebinding). Body cap 1 MB (64 MB for prompt/file uploads). |
| Webhooks | Per-hook Bearer/HMAC secret unless `open: true`; 120 req/min rate limit; fixed topic; rejects browser `Origin`/`Sec-Fetch-Site` (allows tunnels via skipped `Host` check). |
| Remote / browser access | Off by default; paired Ed25519 device keys approved locally ([desktop.md](desktop.md)). |
| Event sources | Inactive unless subscribed (or `start: "always"`). Events are `untrusted` unless marked `trust: "owner"`. |

### 2. Origin trust and untrusted profile

Events carry `trust: "owner"` only from paired/allowed Telegram, authenticated control API, schedules, `trust: "owner"` sources/routes, or `publish_event` from an owner conversation. Everything else is `untrusted`.

An untrusted-triggered task runs in a separate `<session>~u` session, always OS-sandboxed (`safe` / restricted variant), with only the `untrusted` profile registered:
- **Default**: built-in `read`, `grep`, `find`, `ls` only; no shell, no writes, no MCP, no delegation, no `publish_event`, no state writes, no sub-agents, no boards, no setup/`request_access`/`question`/`todo`/`manual`/`download`, no background commands, no goals/swarms, no app control, no visible browser, zero prompts.
- **Customizable** per agent: `"untrusted": { "tools": [...], "mcp": [...], "delegates": [...], "publish": [...], "stateWrite": true, "subagents": true, "board": true }` or `"untrusted": false` to refuse all untrusted tasks. Downstream tasks stay `untrusted`.
- **Subscribed conversations**: events from a source subscribed to an owner conversation enter that conversation framed as data; use `separate: true` on the subscription to isolate external events into a `~u` run.

### 3. OS sandbox (macOS, Linux, Windows)

`safe`, `manual`, and all untrusted `~u` runs execute both shell commands and file tools (`read`, `write`, `edit`, `grep`, `find`, `ls`) inside the OS sandbox. `auto` and `bypass` run unsandboxed in owner turns; daemon checks (`checkPath`, `pineOwn`) guard pine home, other agents' workspaces, and pine code (a lexical net, bypassable via scripts/variables).

| Capability | Sandboxed (`safe`/`manual`/`untrusted`) | Unsandboxed (`auto`/`bypass`) |
|---|---|---|
| Read | Workspace, `agents/<id>/designs`, private home (`sandbox/<id>/`), skills, `docs/`, `sandbox-bin/`, `received` source dirs (`data/sources/<name>/`), read-only ACP output dirs, system outside `~` | Whole user account except pine home (other than own folders, `received`, ACP outputs) and other agents' workspaces |
| Write | Workspace, `designs`, private home, temp (and shared `AGENTS.md`/`TOOLS.md`/`USER.md` for main; opened folder if any) | Whole user account except pine home, pine code, and other agents' workspaces |
| Environment | Minimal (`PATH`, `LANG`, `HOME=sandbox/<id>/`, `TMPDIR`, `GIT_CONFIG_GLOBAL`, `PINE_AGENT`) + `sandbox.env`; no daemon secrets | Owner's `HOME` and env minus `PI_*`/`PINE_*` and credential-like names (`KEY`, `TOKEN`, `SECRET`, `PASSWORD`, `CREDENTIAL`, `AUTH`; keeps `SSH_AUTH_SOCK`) + `sandbox.env` |
| Network & IPC | Off unless `sandbox.network: true` or granted; no signals/inspection of host processes, no keychain/clipboard/AppleScript/session bus/SSH agent/container daemon | Full host network, processes, and apps |

**Platform specifics:**

| Aspect | macOS (`sandbox-exec`) | Linux (`bwrap`) | Windows |
|---|---|---|---|
| Mechanism | Seatbelt profile; GPU/Neural Engine allowed for local compute | Mount/PID/IPC/net namespaces + `--cap-drop ALL` + seccomp `AF_UNIX` filter when network is off (blocks 32-bit syscalls) | **No native OS sandbox** (AppContainer can't run Git's bash/git). Use **pine in WSL** (`Settings > Pair`) for `safe` mode |
| Home / pine home | Denied | Empty read-only `--tmpfs` with own paths bind-mounted | Daemon `checkPath`/`pineOwn` only; explicit `safe` and untrusted runs get no `bash`; `command` sources disabled |
| Restricted instruction/git-hook protection | Denied at any depth by profile regex | Existing files mounted RO; post-command `Guard` removes newly created ones up to depth 6 / 20,000 dirs (past cap, file tools refuse writes) | Case-folded daemon checks (`realish` resolves short names); PowerShell profiles and Startup folder are `critical` paths; `pine check` audits NTFS ACLs via `icacls` |
| Sockets with network granted | IP allowed; Unix sockets blocked outside own writable dirs (excludes `/tmp`) | `/run/user`, `/tmp/.X11-unix`, `/tmp/.ICE-unix`, and `/run` sockets closed; sockets in `/tmp` reachable | Full host access |
| Background commands | Allowed (persist past command) | Sandboxed processes die with command | Allowed (unsandboxed) |

**Linux setup**: `pine init` installs `bwrap`, writes `/etc/apparmor.d/bwrap` on Ubuntu 24.04+ when unprivileged userns are restricted, and installs Playwright browser libs. In containers (Docker/Podman), `bwrap` needs `--cap-add SYS_ADMIN --cap-add NET_ADMIN --security-opt seccomp=unconfined --security-opt apparmor=unconfined` (plus `--security-opt systempaths=unconfined` if non-root). Systemd units with `RestrictNamespaces=` or `PrivateUsers=` disable `bwrap`. Without a working sandbox, explicit `safe` and untrusted runs lose `bash`, and `command` sources don't run.

**Opened folders & worktrees**: Only the owner opens folders/worktrees (never pine home, pine code, or another agent's workspace). Worktrees grant writes only to the worktree, shared git objects/index/HEAD, and `refs/heads/pine/*`; `.worktreeinclude` directories are mounted read-only; `.git/config`, hooks, other branches, and `.pine/worktrees` stay closed; pine's own git calls disable hooks/filters/merge drivers; `remove_worktree` removes only the caller's own open sub-task worktrees. Editor/file-tree writes run via a folder-scoped `helperArgv()` sandbox (refused without a sandbox).

**MCP servers & `trustWorkspace`**: Owner-added local MCP servers run unsandboxed unless `sandboxed: true`; agent-added servers (`add_mcp_server`) always run `sandboxed: true`. `trustWorkspace` stays `false` by default (never executes workspace `.pi/extensions`).

### 4. Browser network boundaries

The bundled browser blocks private and local addresses by default through its guard proxy, with four rules:

- **Loopback auto-allow**: `127.0.0.1`, `localhost`, and `::1` open without prompting in `auto` mode unless a `browser:local` rule sets `ask` or `deny`. In `safe` and `manual`, loopback prompts once per `host:port`.
- **LAN and local hosts**: Non-loopback private IPs and `.local`/`.internal` hosts prompt once per `host:port` outside `bypass`, offering **Always allow** to save a `browser:local` rule.
- **Private-resolving DNS hostnames**: Hostnames like `*.ts.net`, `*.home.arpa`, or intranet DNS stay blocked by default, but can be permitted per `host:port` (or domain glob) via an explicit `browser:local` rule (`allow` or `ask`) or by opening the URL directly in the Pine app's browser bar. Catch-all wildcards (`*`, `*:*`, `*:443`) never match public-looking hostnames. The guard proxy still resolves DNS first for every allowed hostname, rejects any resolved IP that points to cloud metadata, pine's control port, or loopback (unless the hostname itself is loopback), and connects to the vetted IP directly to prevent DNS rebinding.
- **Cloud metadata and control-port hard-block**: Outside `bypass`, link-local and cloud metadata endpoints (`169.254.169.254`, `169.254.0.0/16`, `fe80::/10`, `fd00:ec2::254`, `metadata.google.internal`, `metadata.goog`, `metadata`, `instance-data`) and pine's control port stay blocked even with `allowPrivate`.
- **Loopback CDP attach (`browser_attach`)**: Available only in owner `auto`/`bypass` chats (never `safe`/`manual` or untrusted `~u` runs). Accepts loopback endpoints only (`127.0.0.1`, `localhost`, `::1`), refuses pine's own ports, and honors `browser:cdp` `permissions` rules (`allow`/`ask`/`deny`).

### 5. Approvals

For a shell command the request shows what the agent says it is for (marked as the agent's own words), a few words of pine's on what it sees in the command (deletes files, publishes to Git, installs software), and the command. Both only explain: they decide nothing, and what a script does inside is not seen.

Approvals are delivered with structured facts via TUI/Desktop dialogs (batched per turn), Telegram buttons (one per request; agent-owned bots show only their own), or CLI (`pine approvals`, `pine approve <id> [--always] [--persist]`, `pine deny <id>`).

- **Allow once** (`a`/`y`): approves this call (or the scoped grant when the dialog says so, e.g. a folder or app for this conversation).
- **Always here** (`s`, `--always`): remembers for this tool, MCP server, or critical-action reason in this conversation (survives daemon restarts; cleared on reset, removal, or `/undo`; never offered for `agent.approve` or MCP `approve: "always"`).
- **Always allow** (`p`, `--persist`, `persist: true`): saves a persistent `allow` rule to the agent's `agent.json` (offered whenever `req.persist` is set).
- **Deny** (`d`/`n`): refuses this call.

## Other boundaries

- **Downloads (`download`)**: Writes byte-for-byte through the sandbox (cap `limits.maxDownloadMb`, default `200`). Unavailable to untrusted runs. Fetches an agent's remote MCP origins without asking (no cross-origin redirects; server `headers` attach only to exact URLs that server returned in the same conversation, never on redirects or `taints: true` servers). With `web`/`browser`, fetches public `https` honoring `web` `allowHosts`/`denyHosts`/`allowPrivate`. Otherwise requires network access and public `https` only (blocks private/local IPs via `publicOnlyAgent` at connect time).
- **Media & sandbox links**: Web images in answers load only on click; workspace media routes verify content type and real path (no symlink escapes) behind auth; media decodes offline; tool images expire with `cleanup.eventDays` (`data/media/tool`, mode `600`). Sandboxed `open`/`xdg-open` (`sandbox-bin/`) forwards checked `http(s)` URLs to the owner's browser and asks in `manual` mode.
- **Event sources & source types**: Listening types (`ftp`, `smtp`, `syslog`, `webhook`) receive only; outbound types enforce connect-time public-only DNS unless confirmed `local: true`; sending types (`telegram`, `mail`, `slack`, `matrix`, `discord`, `zulip`, `mqtt`) enforce their own recipient/channel/topic allowlists; `command` sources always run sandboxed with no network (no `follow` on Linux; disabled without sandbox); `http` with `render` uses pine's guarded browser without tools/cookies/tokens; `read_source` checks listening scope; status lines repeat only a number or single word. Custom `sourceTypes`/`use` run unsandboxed in the daemon from a daemon-owned snapshot, require main-agent confirmation every time, and are listed by `pine check`.
- **Reserved topics**: No agent or route can publish to pine's reserved topics: `approval/#`, `agent/#`, `pine/#`, `state/#`, `timer/#`, `board/#`, `question/#`.
- **Skills**: Managed skills live read-only in pine's home (written only by `add_skill`, symlinks refused). In `safe` and `manual`, `add_skill` confirms for `global` scope, for `agent` scope from a side conversation, or in `manual` mode.
- **Secrets**: Stored in `.env` and interpolated into config, never exported to `process.env`. Values of 8+ chars (plus bot/control tokens) are replaced with `[redacted]` in events, logs, and outgoing messages. Secret prompts collect input directly via approval `inputs` so models never see them.
- **Cleanup**: Rule-based deletions run inside folder-scoped `helperArgv()` sandboxes; workspace tidying requires agent release (`release_files`), conversation consensus, main-agent `clean_workspace`, and `idleDays` ([cleanup.md](cleanup.md)).
- **Autonomous work**: Schedules count as owner turns (`add_schedule` confirms in `safe`/`manual` for `global` or side-chat `agent` scope). `/goal` and `/swarm` are owner-only control-API loops whose continuation prompts contain only owner words + pine boilerplate, capped by `limits.goalRounds` / `limits.swarmRounds`. Background commands (`background: true`) run in the conversation's sandbox (owner turns only, max 8) and are daemon-tracked. `/undo` is owner-only, restores from daemon-owned `data/snapshots` without running repo hooks or following symlinks, and never widens grants.
- **Pine-to-Pine peers**: Every peer connection completes a mutual Ed25519 challenge-response (`data/peers/identity.json`, mode `600`); daemon bearer tokens never cross the wire. Pairing, permissions, and revocation are owner-only (`pine peer`, **Settings > Pair**, `/peers/*`). Single-use invites (`pine://peer#...`) keep the 128-bit secret in the URL fragment, expire in 10 min, and verify in constant time; Bonjour LAN discovery advertises only `Pine <shortId>` with a 4-digit SAS toast (1 s inert **Allow**, 3-refusal 10-min auto-pause). Incoming `untrusted` requests run in `~u` sandbox with `agent.untrusted`, rolling hourly rate limits, and optional entry approval (`approval: "ask"`); `files` handovers use `handover.ts` only when `files: true` on both sides. Outgoing `delegate("<agent>@<peer>")` classifies as `send` (and taints on return) for `untrusted` peers or `tell` for `owner` peers, and `delegates: ["*"]` stays strictly local for non-main agents ([peers.md](peers.md)).

## Recommended agent split

If you want tighter isolation for web-browsing or event-watching agents, split roles across agents:

| Agent | Has | Lacks |
|---|---|---|
| `main` | Owner chats, `auto` mode, delegation | Web/browser tools (optional) |
| `scout` | `web`/`browser`, `safe` mode | Private files, `delegates: []`, shared state |
| Specialists | Own repo and scoped MCP servers | Web tools, shell network |
| Watchers | Untrusted event sources (`separate: true` / `~u`), narrow `state.write` | Shell, network |

## Unsolved limits

| Limit | Impact & mitigation |
|---|---|
| Exfiltration over allowed channels | An agent holding private data + web access can leak data via URL parameters. Split roles or put web-reading agents in `safe` mode. |
| Unsandboxed modes (`auto`/`bypass`) | `pineOwn` and Hard Red Line patterns are lexical nets and miss scripts or variables. Put agents handling hostile inputs in `safe` mode; reserve `bypass` for watched tasks. |
| Prompt injection in owner chats | Owner chats don't taint, so hostile web/file text you ask an agent to read runs with that agent's mode. Use a `safe`-mode agent or `permissions` `deny`/`ask` rules when reading untrusted sources. |
| External model servers & ACP harnesses | Remote operators see prompts (use `https`). ACP harnesses run sandboxed from your files/pine home, but have network access and an opaque internal loop ([acp.md](acp.md)). |
| Extensions, custom source types, unsandboxed MCP | Run with daemon/user rights outside any sandbox; add `permissions` `ask` rules or set `approve: "always"` on sensitive MCP servers. |
| Shell network (`sandbox.network`) | Reaches internet, LAN, localhost ports, and (on Linux) `/tmp` sockets. Prefer `web` or `commands` MCP servers. |
| App control & signed-in/own browser | Act with your real apps/logins; Chrome/Brave/Edge extension bypasses pine's local-network browser guard. Restrict to watched tasks. |
| OS kernel / local accounts / Linux depth | Sandbox relies on the OS kernel; local users who can read pine's home own everything (keep mode `700`); Linux `Guard` stops at depth 6 and removes new instruction files only after command exit. |

## Security audit (`pine check`)

Run `pine check` to verify configuration hygiene. It reports:
- Readable permissions on `.env`, `auth.json`, `models.json`, `pine.json` (want `600` / owner-only `icacls`) and pine home (want `700` / owner-only `icacls`).
- Missing OS sandbox, agents falling back to `auto`, agents in `bypass`, `sandbox.network` with `bash` in sandboxed modes, `trustWorkspace: true`, workspace containing pine home, and `untrusted` profiles with `bash`/`write`/`edit`.
- Installed extensions, custom `sourceTypes` / source `use` modules, non-loopback `http.host`, secretless HTTP hooks, `open: true` webhooks, `syslog` without `allow`, `trust: "owner"` on non-Telegram sources or routes, and misconfigured decision models.
