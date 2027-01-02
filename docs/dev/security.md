# Security: how it works inside

For contributors. What an owner or an agent needs is in `docs/references/security.md`; this file
is not indexed by the `manual` tool. The invariants are summarized in `AGENTS.md` and spelled out
in full in `docs/dev/invariants.md`; this file says where the mechanism lives.

## Origin Trust

Pine draws its trust line at entry, not by what a conversation later reads:

- **Owner conversations** (`trust === "owner"`): never taint (`live.tainted` stays `undefined`,
  `live.taint()` is a no-op, and `outsideMark()` returns `undefined`). They stay in their chosen
  mode (`auto` by default for every agent) and never drop out of `bypass` or tighten mid-chat
  after reading a web page, email, or board. Protection comes from Hard Red Lines, source
  allowlists, and persistent permission rules.
- **Untrusted runs** (`trust === "untrusted"`, session keys carrying `~u`): started by external
  events. Always forced to `safe` mode in the OS sandbox (`live.restricted()` is true, `variant`
  is `"restricted"`), given only tools and MCP servers listed in the agent's `untrusted` profile
  (`profileFor`), and never allowed to prompt the owner.

## The gate (`coreExtension` in `src/agents.ts`)

Every tool call passes the `tool_call` handler, in this order:

1. For `bash`: outside `bypass`, `bashDeny`, the `find /` (`WHOLE_DISK`) refusal in a sandbox, the time limit capped
   at `bashTimeoutSec`, `background` refused where no conversation can be told
   (`backgroundRefused`), no shell in `safe` mode on a machine without a sandbox, and in `auto`
   (without a sandbox, outside `bypass`) `pineOwn` (`src/actions.ts`), which checks the command
   line for pine's home, pine's code, the `pine` binary, and the control port.
2. Plan mode (`live.mode() === "plan"`): anything `classify()` does not call `look` is refused
   with `PLAN_REFUSAL`.
3. `ownAsks`: in sandboxed `safe` and `manual` mode, guards writes to the agent's own memory,
   instructions, or workspace skill folders when `live.tainted` is set. Because owner chats never
   taint, this check stays inactive there; untrusted `~u` runs cannot write own files because the
   `restricted` sandbox closes them.
4. File tools: `checkPath`; where the path is outside what the conversation has and `canAsk()`,
   `seek` asks the owner (`outsidePath`, `grantPath`).
5. Shell in a sandbox (`!isOpen(live.variant())`): `named()` (`reaches` in `src/access.ts`) asks
   before the command; a `~` that means the owner's home is refused with the path written out.
6. Browser local addresses (`localTarget` in `src/net.ts`, `allowLocal`):
   - In `bypass` mode, all local/LAN/metadata/control-port targets auto-allow with zero prompts.
   - Outside `bypass`, link-local and cloud metadata hosts (`isMetadataHost`: `169.254.0.0/16`, `fe80::/10`,
     `fd00:ec2::254`, `metadata.google.internal`, `metadata.goog`, `metadata`, `instance-data`)
     and pine's control port are hard-blocked.
   - Ordered `permissions` rules are checked for `("browser:local", local.key)`: `deny` blocks outside `bypass`; `allow` passes; `ask` prompts even for loopback in `auto`.
   - Otherwise: loopback (`isLoopbackHost`: `127.0.0.1`, `localhost`, `::1`)
     auto-allows in `auto` mode; LAN and other private hosts ask once per `host:port` per
     conversation and offer `persist` to save a `browser:local` rule.
   - Loopback CDP attach (`browser_attach`, `cdpTarget` in `src/net.ts`): requires an owner
     unsandboxed (`auto`/`bypass`) session, rejects non-loopback targets, hard-blocks pine's
     control port outside `bypass`, and checks `("browser:cdp", target.key)` (`deny` blocks,
     `ask` prompts with `persist` to save a `browser:cdp` rule; otherwise auto-allows loopback).
7. App control (`appTarget` in `src/computer.ts`, `allowApp`): refused when `!live.wide()`.
   Ordered `permissions` rules are checked for `("computer", appName)` (or `"screen"` for
   whole-screen capture): `deny` blocks outside `bypass`; `allow` passes. Otherwise `bypass` allows,
   and other modes ask once per app per conversation, offering both "every app" for the
   conversation and `persist` to save a `computer` rule.
8. `classify()` gives the class, permission coordinates `(permAction, permTarget)` are computed,
   and `matchPermission()` checks global then per-agent `permissions`:
   - `mode === "bypass"`: passes unconditionally (skips `deny`, `approve`, `ask`, `critical`, `manual`).
   - Otherwise, in order:
     1. `ruleEffect === "deny"`: blocks.
     2. `ruleEffect === "allow"`: passes.
     3. `agent.approve` match or MCP server `"approve": "always"`: asks every time (no `remember`
        or `persist`).
     4. `ruleEffect === "ask"`: asks unless already remembered in this conversation.
     5. `critical` (Hard Red Lines): asks unless already remembered for that `critical:<note>`
        kind in this conversation.
     6. `readOnly` or remembered "always" (`AgentManager.allowed`): passes.
     7. `mode === "manual"` (when not already granted or answered in this call): asks.
   - A sub-agent (`profile.leaf`) is refused with `SUBAGENT_CANNOT_ASK` wherever it would ask.
   - Unattended background event runs (`unattendedApprovalBlocked`, default `"deny"`) fail fast
     and publish `approval/blocked` instead of stalling on an approval prompt (set
     `security.unattendedApproval` or `agent.unattendedApproval` to `"ask"` to prompt).
   - Approving with `persist: true` (`decision.persist`) saves `{ action, target, effect: "allow" }`
     to the agent's `agent.json` via `AgentManager.addPermissionRule()` and remembers it for the
     session.

Explicit "Always here" answers are kept in `AgentManager.allowed` by `Live.perm`, persisted in
`kv` (`allowed:<agent>:<session>`) across daemon restarts, and cleared on reset, removal, or undo
(recorded in `Marks.allowed`).

## Persistent ordered permissions (`src/permissions.ts`)

Both `pine.json` (global) and `agent.json` (per-agent) hold an optional `permissions` array of
`{ action, target, effect: "allow" | "ask" | "deny" }` rules, validated by `loadPermissions()` and
`parsePermissionRule()`.

- **Evaluation** (`matchPermission`): checks `[...cfg.permissions, ...agent.permissions]` top to
  bottom; **last matching rule wins**.
- **Coordinates**: `bash` matches the command string; `write`, `edit`, and `download` match the
  resolved path; `send` matches the source name; MCP tools match `mcp:<server>` against the
  unprefixed tool name; browser local access uses `browser:local` with `host:port`; loopback CDP
  attach uses `browser:cdp` with `host:port`; app control
  uses `computer` with the app name (or `"screen"`); other tools use the tool name and subject.
- **Matching** (`permissionGlob`, `ruleMatches`): `*` matches zero or more characters (including
  newlines), `?` matches one character. `action` is case-insensitive; `target` is case-insensitive
  for `computer`, `browser:local`, `browser:cdp`, `canvas:net`, and `send`. For `bash`, a target ending in ` *` (such as
  `git push *`) also matches the bare prefix (`git push`).
- **Approval persistence**: requests that can be saved carry `ApprovalRequest.persist`
  (`PersistOffer`: `{ action, target, label }`, with `suggestBashTarget()` building reusable shell
  patterns like `sudo <cmd> *` or `git push --force*`). Answering with `persist: true` (`p` in the
  TUI, "Always allow" in Desktop, `--persist` in `pine approve`, or `{ persist: true }` on
  `POST /approvals/:id`) saves the rule to `agent.json`, deduplicating at the end so last-match
  wins.
- **API and interfaces**: `GET /permissions` returns `{ global, agents }`; `POST /permissions`
  takes `{ scope, add: rule }` or `{ scope, remove: index }` (`scope` defaults to `"global"` or
  names an agent id). Managed via `pine permissions [allow|ask|deny <action> <target> | remove <index>] [--agent <id>]`,
  `pine approve <id> [--always] [--persist]`, and Desktop `Settings > Safety & Limits > Saved permissions`.

## Classes and Hard Red Lines (`classify` in `src/actions.ts`)

Classes: `look`, `local`, `reach`, `send`, `tell`, `own`, `critical`, `setup`.

- `LOOK_TOOLS` only read; `readOnlyCommand()` decides which shell commands only look (used for
  `plan` mode and `manual` mode).
- `delegate`, `ask_conversation`, `start_conversation`, `give_files`, and non-`always` MCP tools classify as `local`, so
  they run silently in `auto`. `send` classifies as `tell` for `toOwner` sources and `send`
  otherwise (relying on each source's own recipient or topic allowlist).
- **Hard Red Lines (`critical`)**: pause in `auto`, `safe`, and `manual` unless allowed by a
  persistent rule or already remembered for that `critical:<note>` kind in the conversation:
  - `criticalCommand()`: download-and-execute pipes (`curl|wget|fetch ... | sh/python/node/perl/ruby`),
    recursive deletes of `/` or home (`rm -rf /|~`), force pushes (`git push --force`, `-f`, or
    `+ref`, excluding `--force-with-lease`), `sudo`, `chmod`/`chown -R` on `/` or home, persistence
    hooks (`launchctl load/bootstrap/submit`, `systemctl enable`, `crontab` other than `-l`), and
    shell commands that actually modify protected host files (`writesProtectedPath()`, using
    `reaches()` and `verbs()` plus `git config --global/--system` so commit messages and search
    terms do not false-trigger).
  - File tools (`write`, `edit`, `download`): `isProtectedPath()` (`PROTECTED_HOME`,
    `PROTECTED_ANYWHERE` — shell startup files, `~/.ssh`, `~/.aws`, `~/.gnupg`, cloud and
    container credentials, LaunchAgents/systemd/autostart, `.git/config`, `.git/hooks`, `.husky`)
    and `isGitRunPath()`.
- **`SETUP_TOOLS` (`src/tools.ts`)**: confirm by their own tiers instead of the generic tool gate:
  - *Every mode (including `bypass`, only when owner input/tokens are needed)*: secret `inputs`
    dialogs and interactive `sign_in` OAuth/token prompts (`ownerPrompter`).
  - *Outside `bypass` (including `auto`)*: host-code installs/updates/removals
    (`add_extension`/`update_extension`/`remove_extension`, `add_source_type`/`remove_source_type`),
    `sign_out`, `remove_agent`, shortening `cleanup` retention, `clean_workspace` ask/early sweeps,
    shared `board_remove`, local-command `add_mcp_server` (runs host code), `add_route` with
    `run_command` or `trust: "owner"`, `add_source` with `own` (trust elevation), widening
    `set_setting` (`checked.wider`), `update_agent` setting `mode: "bypass"`, and `cleanup` with
    `trashDays: 0`.
  - *Sandboxed modes only (`routineAsks()`: `safe` and `manual`)*: routine sources, remote MCP
    servers without secrets, schedules, skills, creating or renaming agents, non-widening settings,
    plain routes, model servers and models, and conversation or group management.

## Levels and variants (`src/security.ts`, `src/config.ts`)

- `Level` is `manual | safe | auto | bypass`; `plan` lies on top (`AgentConfig.level`).
- Every agent (main and non-main) defaults to `auto` for owner conversations unless `defaults.mode`
  or per-agent `mode` says otherwise.
- `levelOf()` maps an unchosen `safe` to `auto` on machines without a sandbox; an explicit `safe`
  stays `safe` (and gets no shell without a sandbox).
- `effectiveLevel()` forces every untrusted (`~u`) run to `safe`. Owner conversations follow
  `stricter(sessionLevel, live.cap)` directly; `bypass` never pauses.
- `live.variant()` picks `"bypass"` when `effectiveLevel() === "bypass"`, `"open"` when
  `live.wide()` (`auto` in owner chats), `"restricted"` for untrusted (`~u`) runs, and `"normal"`
  for sandboxed owner chats (`safe`/`manual`).
- `shellEnv()` builds a child's environment from an allow-list; without a sandbox it is the
  owner's own, minus the daemon's variables and names matching `SECRET_NAME`. On macOS it sets
  `CFFIXED_USER_HOME` and `CLANG_MODULE_CACHE_PATH` to the private home.

## The sandbox

- `sandboxArgv()` is the only place that names `sandbox-exec` or `bwrap`; `helperArgv()` is the
  sandbox for helpers that touch bytes from anywhere (no network, write only where named).
- macOS: `sandboxProfile()` starts from deny-all and allows the roots (`Roots`). Each command's
  profile carries its own text in `with message`, so `Denials` (`src/access.ts`) can read the
  system log (`log stream`, kept running only while commands run, plus `idleMs`) and ask the owner
  after the fact; a mark denial after each command tells "nothing reported" from "not yet read".
  The GPU and neural engine are opened by IOKit user client class and mach name.
- Linux: `bwrapArgs()` binds `/` read-only, puts a tmpfs over the owner's home and pine's home and
  binds the agent's roots back, gives a `/dev` and `/proc` of its own, `--unshare-net` without the
  network, `--unshare-pid`, `--unshare-ipc`, `--die-with-parent`, `--new-session`, and drops
  capabilities (`POWERLESS`). Without the network a seccomp filter (a BPF program passed on fd 9)
  refuses `socket(AF_UNIX)`; sockets in `/run` are covered with `/dev/null`.
- What a mount cannot forbid (a file that does not exist yet) the `Guard` removes after the
  command in the `restricted` variant on Linux: `protectedNow()` looks `DEPTH` (6) levels deep,
  skipping `SKIP` (node_modules, dist, build, target, ...), up to `MAX_DIRS` (20 000) folders;
  `cutShort` makes the file tools refuse. That is why a background command in a restricted run,
  and `follow` of the `command` source, are refused on Linux.
- The file tools run their I/O inside the sandbox (`src/sandbox-fs.ts`), so a path check is only
  an early, clear error. Never add a tool that reads or writes a model-chosen path in the daemon.
- `pine init` on Linux (`src/sandbox-setup.ts`) installs bubblewrap, writes
  `/etc/apparmor.d/bwrap` and loads it:

  ```
  abi <abi/4.0>,
  include <tunables/global>

  profile bwrap /usr/bin/bwrap flags=(unconfined) {
    userns,
  }
  ```

  An existing file is only loaded again. Setting `kernel.apparmor_restrict_unprivileged_userns=0`
  would allow namespaces for every program; pine does not do that. The container flags in the
  reference were each found necessary by leaving it out.

## Writing on the owner's behalf

- The editor's save (`writeText`, `putInto`) and the file tree's changes (`changeFiles`, `inFolder`)
  run a fixed shell script per change behind `helperArgv([folder])`, writing beside the target and
  moving over it; never `fs` on a path an agent can influence.
- Undo (`src/snapshots.ts`, `src/undo.ts`) and worktrees (`src/worktrees.ts`) run git through the
  `git()` helper of `src/workspace-view.ts`: `GIT_CONFIG_GLOBAL` neutral, `info/attributes` turns
  filters off, filters and merge drivers replaced (`neutral`), `gitRights` from pine's record.

## Tests

`test/security.test.ts`, `test/permissions.test.ts`, `test/access.test.ts` (with
`security.askAccess` on and a stand-in for the log), `test/actions.test.ts`,
`desktop/test/page/permissions.test.ts`, and the sandbox tests skip themselves where
`sandboxAvailable()` is false. A new security property needs a test that fails without the code
that provides it.
