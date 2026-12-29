# Working on pine

pine is an event-driven multi-agent daemon on top of the pi coding agent SDK. Read
[docs/SKILL.md](docs/SKILL.md) for the owner/agent manual index and
[docs/dev/README.md](docs/dev/README.md) for contributor internals; this file has the commands,
layout, invariants summary and style rules you need on every change.

Node runs TypeScript directly in a checkout (only the npm package in `build/` is compiled, and
macOS/Windows helpers build on first use; code naming pine's own module files at runtime uses
`EXT` from `src/config.ts`):
- Erasable TypeScript syntax only: no `enum`, no `namespace`, no constructor parameter properties.
- Relative imports carry the `.ts` extension; use `import type` for types.

## Commands

| Command | What it does |
|---|---|
| `npm test` | All daemon tests against the scripted model server (~10–30 s). Run after every change. |
| `npm run test:rules` | Tier 1 security & ground-rule tests (< 10 s). |
| `npm run check` | Type check (`tsc --noEmit`) + icon/logo drift check (`npm run icons:check`). |
| `npm run icons` | Regenerate all Desktop, Android, iOS, and extension icons/splashes from `scripts/icons.mjs` (single source of truth). |
| `npm run build` | Build the npm package into `build/` (compiled JS + docs + examples). |
| `npm run test:live` | End-to-end via `claude -p`, real browser, and macOS app-control/`system` helpers. Run after changing prompts, tool descriptions, `src/dev/claude-model.ts`, `mcp/browser.ts`, `mcp/computer.ts`, `mcp/computer.swift`, `extension/`, or `mcp/chrome.ts`. |
| `npm run baseline` | 59 pi SDK checks in `baseline/`. Run after upgrading pi. |
| `node src/cli.ts <cmd>` | Run the CLI without installing. |
| `node src/dev/driver.ts` | Dev-only stdio MCP server (`pine-driver`) to drive an isolated target Pine (daemon + `preview` / headless `electron` UI). See `.agents/skills/pine-driver/SKILL.md`. |
| `.agents/skills/pine-try/bin/pine-try [ref\|#PR]` | Prepare and launch Electron + daemon for any git ref or PR against a CoW clone of `~/.pine`. See `.agents/skills/pine-try/SKILL.md`. |
| `npm run desktop` / `npm run desktop:test` | Build & open the Electron app / run `desktop/` pure-Node unit tests. See [desktop/AGENTS.md](desktop/AGENTS.md) for `dev`, `test:unit`, `dev:preview`, `storybook`, `desktop:pack`, and headless `smoke.mjs`. |
| `mobile/` | Bridge, Kotlin/Swift core, APK/AAB/IPA, emulator/simulator smoke, Play & TestFlight. See [mobile/AGENTS.md](mobile/AGENTS.md). |
| `web/` & `web/relay/` | Browser client, Cloudflare Worker relay/meeting service, and `wrangler` smoke/previews. See [web/AGENTS.md](web/AGENTS.md). |
| `node scripts/release.mjs --dry-run` | Check next version and package without publishing. See [docs/dev/releasing.md](docs/dev/releasing.md). |
| `npm run changelog` | Preview (or `--write` to update `CHANGELOG.md`) visual release notes from merged PR screenshots. See [docs/dev/releasing.md](docs/dev/releasing.md). |

## Before editing a subsystem, read

| Area you are changing | Read first |
|---|---|
| `desktop/src/` (UI page & components) | [desktop/AGENTS.md](desktop/AGENTS.md), `desktop/.agents/skills/shadcn/SKILL.md` (+ its `rules/`), `desktop/DESIGN.md` |
| `desktop/electron/`, `desktop/electron/access/` | [desktop/AGENTS.md](desktop/AGENTS.md), [docs/dev/desktop.md](docs/dev/desktop.md), [docs/dev/invariants.md](docs/dev/invariants.md) (Rules 8, 10, 14) |
| `mobile/` | [mobile/AGENTS.md](mobile/AGENTS.md), [docs/dev/mobile.md](docs/dev/mobile.md), [docs/dev/invariants.md](docs/dev/invariants.md) (Rule 10) |
| `web/`, `web/relay/` | [web/AGENTS.md](web/AGENTS.md), [docs/dev/web.md](docs/dev/web.md), [docs/dev/invariants.md](docs/dev/invariants.md) (Rule 10) |
| Security, sandbox, gate, approvals, actions | [docs/dev/security.md](docs/dev/security.md), [docs/dev/invariants.md](docs/dev/invariants.md) (Rules 1–6, 11–18) |
| `src/sources/`, `src/watching.ts` | [docs/dev/source-types.md](docs/dev/source-types.md), [docs/dev/invariants.md](docs/dev/invariants.md) (Rule 7) |
| `mcp/browser.ts`, `mcp/chrome.ts`, `extension/` | [docs/dev/chrome.md](docs/dev/chrome.md), [docs/dev/invariants.md](docs/dev/invariants.md) (Rule 8) |
| `mcp/computer.*`, `src/computer.ts` | [docs/dev/computer.md](docs/dev/computer.md), [docs/dev/invariants.md](docs/dev/invariants.md) (Rule 13) |
| `src/acp.ts`, `src/acp-install.ts`, `mcp/acp-bridge.ts` | [docs/dev/acp.md](docs/dev/acp.md), [docs/dev/invariants.md](docs/dev/invariants.md) (Rule 18) |
| `src/boards.ts`, `src/swarm.ts`, `src/catalogue.ts`, `src/slots.ts` | [docs/dev/boards.md](docs/dev/boards.md), [docs/dev/agents.md](docs/dev/agents.md), [docs/dev/invariants.md](docs/dev/invariants.md) (Rules 3, 14) |
| `src/worktrees.ts`, `src/undo.ts`, `src/snapshots.ts`, `src/programs.ts`, `src/cleanup.ts` | [docs/dev/coding.md](docs/dev/coding.md), [docs/dev/invariants.md](docs/dev/invariants.md) (Rules 11, 12, 17) |
| `src/tui/` | [docs/dev/tui.md](docs/dev/tui.md), [docs/dev/invariants.md](docs/dev/invariants.md) (Rules 9, 10) |
| Tests or CI workflows / releases | [TESTS.md](TESTS.md), [docs/dev/testing.md](docs/dev/testing.md), [docs/dev/releasing.md](docs/dev/releasing.md) |

## Layout

```
src/
  cli.ts              CLI entry; the only file that calls process.exit
  pine.ts             startPine(): wires daemon and returns handle with stop()
  config.ts           loads/validates pine.json, agent.json, .env; all defaults live here
  store.ts            SQLite: event log (Bus), shared state (State), private Kv, tasks
  agents.ts           AgentManager: task queue, pi sessions, conversations, coreExtension gate, download, contextNote
  tools.ts            agent tools: delegate, subagent/workPool, boards, lists, setup, admin, cleanup, manual
  admin.ts            main-agent admin: checkAgentChange, SETTINGS, checkRoute, eraseAgent, renameAgent
  agent-admin.ts      create_agent validation and folder creation
  security.ts         sandbox profiles (sandboxArgv, helperArgv), levelOf, path checks, approvals, redaction, audit
  sandbox-linux.ts    bubblewrap mounts + post-command Guard
  sandbox-setup.ts    Linux pine init: bubblewrap, AppArmor rule, browser libs
  sandbox-fs.ts       read/write/edit/grep/find/ls inside the sandbox (or directly without one)
  access.ts           out-of-sandbox access detection (reaches, macOS Denials) for owner prompts
  actions.ts          classify() action classes, Hard Red Lines, protected paths, pineOwn unsandboxed shell net
  permissions.ts      persistent ordered permission rules (matchPermission, permissionGlob, PersistOffer)
  sources.ts          event sources & subscriptions (lazy start, subscription -> route)
  source-types.ts     source type declaration (summary, schema, plan)
  sources/            built-in source types (SOURCE_TYPES in config.ts) + system helpers (system.swift/.cs/-linux.ts)
  watching.ts         shared polling/diff/selector/cap helpers for source types
  mime.ts             e-mail parser for mail and smtp sources
  router.ts           event routes: filter, debounce, set / publish / call / agent
  timers.ts           cron/interval/one-off/start scheduler + periodic cleanup chore
  boards.ts           shared task/note boards for sub-agents and multi-agent work
  goals.ts            /goal mode objective, judge and continuation prompts
  swarm.ts            /swarm lead loop and board-driven checker sub-agent
  hatch.ts            one-time agent self-introduction (INTRODUCE)
  handover.ts         copying files between agents (delegate files / give_files)
  cleanup.ts          age/cap/trash/review sweeps and boxed helper deletions
  skills.ts           managed skills and workspace skill folders
  extensions.ts       pi extensions/packages installed under <home>/packages and agents/<id>/packages
  models.ts           pi model runtime, "$NAME" .env key interpolation, local model server discovery
  login.ts            pine login (pi auth flows in <home>/auth.json)
  acp.ts              ACP provider (acp-<id>): sandboxed external agent harnesses + MCP bridge
  acp-install.ts      ACP registry install/remove/sign-in (OFFERED)
  mcp-config.ts       MCP server config & pi mcp OAuth login
  catalogue.ts        tool families, short declarations (withDeclarations), arg easing, find_tools
  slots.ts            llama.cpp slot booking (SlotBook), idle warming, slot paging
  limiter.ts          prioritized model concurrency slots
  http.ts             control API and webhooks
  owner.ts            owner control-API mutations (reuses tool check/apply logic without prompts)
  service.ts          ensureDaemon / pine service
  remote.ts           SSH and WSL (connectWsl) remote daemon tunnel (Node built-ins only)
  peers.ts            Pine-to-Pine PeerManager: identity, invites, rosters, remote delegate, direct chats
  peer-protocol.ts    Ed25519 mutual auth, length-prefixed framing, RPC multiplexer, SAS derivation
  peer-pairing.ts     single-use pine://peer# invites, LAN SAS/refusal throttle, rate limits, matching
  peer-transport.ts   WebRTC P2P (/meet/), Bonjour LAN (_pine-peer._tcp), and direct SSH stdio transports
  workspace-view.ts   code pane: sandboxed git, listings, putInto/inFolder owner edits, homeWrite
  snapshots.ts        git-tree folder snapshots under data/snapshots for undo
  worktrees.ts        conversation/task git worktrees (.pine/worktrees/<name>)
  undo.ts             /undo and /redo turn history & pi session rewind
  programs.ts         daemon-tracked left-running and background shell commands
  background.ts       background & terminal-Run notice formatting
  computer.ts         app control session gating (computerSession) and appTarget
  chrome.ts           owner's Chrome/Brave/Edge native messaging registration & extension copy
  browser-view.ts     control-API bridge to a conversation's bundled browser door
  browser-build.ts    checks whether Playwright's browser binary is installed
  open-link.ts        sandbox-bin/open handler (checked http(s) URLs only)
  net.ts              SSRF/private-range address guard (publicOnlyAgent, localTarget) and fetchToFile
  notices.ts          unified startup notices/prompts across all UIs (GET /notices)
  themes.ts           VS Code color themes in <home>/themes
  theme-colors.ts     theme -> pine hex color roles (Node-free; shared with Storybook)
  views.ts            panel views in <home>/views, seeding built-ins & views/AGENTS.md guide
  view-kit.ts         pine/view runtime/types for sandboxed view frames (Node/DOM-free)
  canvas.ts           interactive HTML Canvas playground schema, op validation, starter HTML, and `<pine-note>` formatting
  canvas-store.ts     SQLite-backed per-conversation Canvas store, live cursors/presence, error capture, and `run` RPC
  manual.ts           BM25 search over docs/SKILL.md and docs/references/ + SYNONYMS
  env-file.ts         .env secret read/write/remove
  update.ts           pine update (git or npm)
  prebuilt.ts         locator for prebuilt helpers shipped in the Pine app
  csharp.ts           Windows C# 5 helper compiler (csc.exe)
  tui/                terminal UI client (app, client, run, code-pane, undo, theme, highlight, picture, levels, welcome, voice)
  types.ts, util.ts   shared types, topics, templates, filters, durations, foldsIn, logger
  dev/claude-model.ts dev-only OpenAI-compatible server backed by claude -p
  dev/driver.ts       dev-only stdio MCP server (pine-driver) driving an isolated Pine daemon + preview/Electron UI
mcp/                  bundled MCP servers (web, browser, commands, computer, lib) + acp-bridge, chrome host, render, computer helpers
extension/            Manifest V3 browser extension for Chrome/Brave/Edge (plain JS, no build)
sandbox-bin/          sandboxed open/xdg-open shims forwarding http(s) links to pine
examples/home/        files copied by pine init
test/                 node:test suite; support/harness.ts builds a temp home + daemon
baseline/             pi SDK behaviour checks and scripted mock model server (baseline/tests/mock.mjs)
docs/                 SKILL.md + references/ (indexed by manual tool); dev/ (contributors only, unindexed); adr/
desktop/              Electron app (see desktop/AGENTS.md)
mobile/               Capacitor Android & iOS app (see mobile/AGENTS.md)
web/                  Browser client + Cloudflare Worker relay/meeting service (see web/AGENTS.md)
```

## What agents know about pine

An agent gets a short system prompt and searches `docs/` via `manual` (`src/manual.ts`), split by
heading and by table rows whose first cell is a backticked name:
- What an agent needs to use a feature goes in `docs/references/` (keep it short: what is, not history) — not in `BASE_PROMPT`/`SHORT_PROMPT`.
- Contributor internals (builds, packing, signing, tests, releases, code names) go in `docs/dev/`, which `manual` does not index.
- Named items (keys, tools, commands, options) get a table row with the name in backticks in column 1.
- Add alternate phrasings to `SYNONYMS` in `src/manual.ts`, and add a plain-language lookup test in `test/manual.test.ts`.
- New built-in source types are updated in three places: `SOURCE_TYPES` in `src/config.ts` (everyday types also in `EVERYDAY_TYPES`), the `add_source` line in `BRIEF` (`src/catalogue.ts`), and `docs/references/source-types.md`.

## Rules that keep it safe

These are invariants. A change that breaks one needs a test proving it is still safe. **Read the
full rule in [docs/dev/invariants.md](docs/dev/invariants.md) before changing any of these
boundaries.**

1. **Nothing an agent writes is executed or trusted by the daemon** ([Rule 1](docs/dev/invariants.md#rule-1-nothing-an-agent-can-write-is-ever-executed-or-trusted-by-the-daemon)).
   Config changes go only through setup/admin tools (`src/tools.ts`, `src/admin.ts`), validated and
   confirmed by tier (routine setup runs silently in `auto`/`bypass`; host code, trust elevation,
   secrets, and destructive actions confirm); `eraseAgent` and `renameAgent` own every per-agent
   artifact (`test/admin.test.ts`). Own-route scope is governed solely by `ownListens`
   (`test/agent-routes.test.ts`). Workspace instruction files (`WORKSPACE_FILES`, `SHARED_FILES`)
   and workspace skill folders (`Roots.ownDirs`, `test/skills.test.ts`) are text-only and closed to
   untrusted `~u` runs.
2. **Mode decides sandbox; OS enforces file access, not path checks** ([Rule 2](docs/dev/invariants.md#rule-2-the-mode-says-whether-there-is-a-sandbox-and-where-there-is-one-the-os-enforces-file-access-not-a-path-check)).
   `Level` (`safe`/`manual` sandboxed; `auto`/`bypass` unsandboxed in owner turns only; all agents
   default to `auto` for interactive owner chats while outside runs are always `safe`). All
   sandboxed shell/file tools go through `sandboxArgv()` (`sandbox-exec` / `bwrap`); helpers through
   `helperArgv()`. Never read/write model-chosen paths in the daemon process. Only `Roots.sources`
   (`received()`) is read-only under `data/`; `sandbox-bin/open` opens checked `http(s)` URLs only
   (`test/open-link.test.ts`).
3. **Trust comes from entry point, never content** ([Rule 3](docs/dev/invariants.md#rule-3-trust-comes-from-where-an-event-entered-never-from-what-it-says)).
   Origin Trust: owner conversations (`trust: "owner"`, from paired Telegram, authenticated control
   API, and schedules) never taint; unattended external runs (`trust: "untrusted"`, `~u`) stay
   strictly sandboxed with zero prompts, and children inherit weaker trust. Goals (`src/goals.ts`)
   and swarms (`src/swarm.ts`) are owner-only control-API controls whose continuation prompts
   contain only owner words + pine boilerplate, never model/judge/board text.
4. **Untrusted runs get capabilities by registration** ([Rule 4](docs/dev/invariants.md#rule-4-untrusted-runs-get-their-capabilities-by-registration)).
   Unlisted tools/MCP servers are never registered; session keys get `~u`; app control and
   `subagent` `model`/`thinking` are never exposed.
5. **Every tool call passes `tool_call` in `coreExtension()` and has a class** ([Rule 5](docs/dev/invariants.md#rule-5-every-tool-call-passes-tool_call-in-coreextension-and-has-a-class)).
   `classify()` in `src/actions.ts` assigns every tool's class (`look`, `local`, `reach`, `send`,
   `tell`, `own`, `critical`, `setup`) and `matchPermission()` (`src/permissions.ts`) evaluates
   persistent ordered `allow`/`ask`/`deny` rules (global then agent, last match wins). Hard Red
   Lines (`criticalCommand()`) pause in `auto`. No reviewer model. Sub-agents fail with
   `SUBAGENT_CANNOT_ASK` wherever an owner prompt would occur.
6. **Secrets stay in `.env`** ([Rule 6](docs/dev/invariants.md#rule-6-secrets-stay-in-env)).
   Never export `.env` secrets to `process.env`; use `shellEnv()`, `source.secret()`, and approval
   `inputs` (`ApprovalDecision.values`) so secrets bypass conversations. Remote MCP `headers` attach
   only to that server's calls and exact URLs it returned in the same conversation (never on
   redirects or tainting servers).
7. **A source that sends decides where to** ([Rule 7](docs/dev/invariants.md#rule-7-a-source-that-sends-decides-where-to)).
   Recipient/topic checks live in the source type itself (never prompts/routes/`send`). Watchers
   (`mail`, `slack`, `matrix`, `discord`, `zulip`) are never `talks`/`toOwner`; `read_source` checks
   listening scope; `add_source_type` and `extensions` (`test/extensions.test.ts`) are
   main-agent-only, confirmed outside `bypass`, and run daemon-owned copies.
8. **Web access never reaches the local network** ([Rule 8](docs/dev/invariants.md#rule-8-web-access-never-reaches-the-local-network)).
   `publicOnlyAgent`, browser guard proxy + `ALWAYS_BLOCKED` + `NO_WAY_AROUND`; outside `bypass`,
   cloud metadata IPs (`isMetadataHost`) and pine's control port are hard-blocked;
   loopback auto-allows in `auto`/`bypass` and LAN targets require owner approval or a
   `browser:local` rule (skipped in `bypass`). Embedded desktop browser tabs, view door, `http` `render`, and Chrome
   extension (`test/chrome.test.ts`) preserve isolation and owner-hand guards.
9. **The terminal UI shows where a link goes** ([Rule 9](docs/dev/invariants.md#rule-9-the-terminal-ui-shows-where-a-link-goes)).
   Keep markdown hyperlinks off so link URLs print visibly; `Linked` only linkifies printed `http(s)`.
10. **Every UI (TUI, desktop, preview, mobile, web) is only a client** ([Rule 10](docs/dev/invariants.md#rule-10-the-terminal-ui-is-only-a-client)).
    All mutations go through the control API (`src/owner.ts`); rendered pages hold neither daemon
    tokens nor private keys. Desktop overrides Streamdown's `CLEAN`/link/image and sandboxes views
    with `allow-scripts` only (`desktop/test/renderer-security.test.ts`), and guards terminal Run. Mobile
    keeps SSH/WebRTC/keys/token native; web runs the page in an opaque-origin `allow-scripts`-only
    iframe; relay enforces public-only SSH (`loopback.test.ts`); browser access accepts only paired
    Ed25519 keys, exact `remoteCommand()`, and loopback daemon channels.
11. **Only the owner opens a folder, worktree, or undo, and looking runs nothing** ([Rule 11](docs/dev/invariants.md#rule-11-only-the-owner-opens-a-folder-for-a-conversation-and-looking-at-one-runs-nothing)).
    `setFolder`, worktrees, undo/redo, and UI file writes (`putInto`/`inFolder`/`homeWrite`) are
    control-API-only (no agent tools). All git calls use `git()` behind `helperArgv()` with repo
    config/filters/hooks disabled; UI writes run behind `helperArgv([folder])`, never daemon `fs`
    (`test/owner.test.ts`).
12. **Left-running and background programs are daemon-tracked** ([Rule 12](docs/dev/invariants.md#rule-12-what-an-agent-left-running-is-found-by-the-daemon-not-reported-by-the-agent)).
    Process groups are recorded in daemon-only files; `stop_program` only kills tracked groups;
    `background` is refused for outside runs and on Linux after outside content.
13. **App control acts only in the named, owner-approved app** ([Rule 13](docs/dev/invariants.md#rule-13-app-control-acts-in-the-app-that-was-named-and-the-owner-said-yes-to-that-app)).
    Checked against persistent `computer` rules (`src/permissions.ts`), otherwise asked once per app
    per conversation (`appTarget`, with `"Always allow"` persist); `mcp/computer.ts` enforces
    ownership and refuses pine's own host/app (`answersHere`, `PINE_APP`).
14. **Boards preserve run trust, and claims never outlive a run** ([Rule 14](docs/dev/invariants.md#rule-14-a-board-is-no-way-around-the-outside-content-mark-and-nothing-on-it-stays-taken)).
    Every board read/note/result passed to a model goes through `shown()`; untrusted runs keep their
    trust mark across board hops; claims release when runs end or restart; views receive metadata
    only, never task text (`test/boards.test.ts`, `desktop/test/view-state.test.ts`).
15. **Files cross between agents only as pine-made copies** ([Rule 15](docs/dev/invariants.md#rule-15-a-file-gets-from-one-agent-to-another-only-as-a-copy-that-pine-makes)).
    `Roots.others` stays closed (`grantable` refuses); `src/handover.ts` reads in giver's sandbox
    and writes in receiver's restricted sandbox (`inbox/from-.../`, renaming instruction filenames;
    `test/handover.test.ts`).
16. **Moving a conversation between agents is owner-only copy + remove** ([Rule 16](docs/dev/invariants.md#rule-16-a-conversation-goes-from-one-agent-to-another-only-by-the-owners-hand-as-a-copy-and-a-removal)).
    `moveSession` carries transcript + taint mark, never grants/`keep:`/frozen instruction prefixes
    (`test/move.test.ts`).
17. **Automated cleanup follows age/location rules; workspace files need agent release** ([Rule 17](docs/dev/invariants.md#rule-17-pine-removes-by-rule-only-where-a-file-lies-and-how-old-it-is-say-so-and-a-file-in-a-workspace-only-when-its-agent-released-it)).
    Shortening retention asks the owner; protected paths are never removed; deletions in writable
    folders go through `boxed` (`helperArgv`); workspace tidying checks `release_files` +
    conversation consensus + `clean_workspace` + `idleDays` and moves to `.trash` (`test/cleanup.test.ts`).
18. **ACP harnesses are owner-installed and act only through pine** ([Rule 18](docs/dev/invariants.md#rule-18-an-acp-program-is-the-owners-choice-and-it-acts-only-through-pine)).
    Installed only via owner hand (`pine acp` / control API) into `<home>/acp/<id>/`, always
    sandboxed (`harnessRoots`), no FS/terminal offered, loopback bridge rejects `Origin`
    (`test/acp.test.ts`).
19. **Pine-to-Pine peers are mutually authenticated by Ed25519 and never elevate trust** ([Rule 19](docs/dev/invariants.md#rule-19-pine-to-pine-peers-are-mutually-authenticated-by-ed25519-and-never-elevate-trust)).
    Mutual Ed25519 challenge-response (`data/peers/identity.json`, zero bearer tokens on wire);
    owner-only pairing/revocation; single-use `#`-fragment invites + ADR 0005 LAN SAS; incoming
    `untrusted` runs stay `~u` with rate limits/approvals/sandboxed `handover.ts`; local
    `delegates: ["*"]` never leaks remotely (`test/peers-security.test.ts`).

## pi behaviours pine depends on

Re-check with `npm run baseline` and `npm test` after upgrading pi.

| pi behaviour | Pine mitigation |
|---|---|
| SDK sessions trust project by default | `SettingsManager.create(..., { projectTrusted: agent.trustWorkspace })` in `agents.ts` |
| Silent stream after headers hangs | `installModelTimeouts()` in `pine.ts` |
| `session.dispose()` leaves MCP servers running | Dispose through `AgentSessionRuntime` |
| Global `mcp.json` / session dirs in `~/.pi` | `PI_CODING_AGENT_DIR` -> `data/pi`; `registerMcpServer()` per session; explicit `sessionDir` |
| `bash` has no default timeout & kills on timeout | Gate caps `input.timeout` at `bashTimeoutSec`; `background` runs via `Programs.start` |
| `session.reload()` restarts MCP servers (drops browser) | Owner turns use `steady()` without reload; outside runs reload on mtime change |
| `AGENTS.md` / skills discovered in parent dirs / `~` | `agentsFilesOverride` (`instructionFiles()`) and `skillsOverride` restrict locations |
| `streamSimple` `onPayload` only runs if provider calls it | `src/acp.ts` keys by `sessionId` and calls `onPayload({ tools })` (no `messages`, so `steady`/`slotted` return early while `catalogue.ts` resolves families) |
| `prompt()` resolves on model error | `execute()` inspects last assistant message |
| `branch()` moves in memory only | `rewind()` in `undo.ts` appends `pine-undo` on closed session |
| Session writes via stored `sessionDir`/`sessionFile` | `renameNow` in `agents.ts` updates both (`test/rename-busy.test.ts`) |
| `SessionManager.continueRecent(cwd, sessionDir)` filters by header `cwd` | `continueSession()` in `agents.ts` opens the newest file with `SessionManager.open(..., cwd)` (`test/worktrees.test.ts`) |
| `tools: [...]` hides extension tools | Use `excludeTools` for built-ins instead |
| Provider-specific tool declaration shapes | `withDeclarations()` in `src/catalogue.ts` handles OpenAI/Anthropic/Gemini/Bedrock (`test/catalogue.test.ts`) |
| Default system prompt describes pi CLI | `systemPromptOverride` supplies `BASE_PROMPT`/`SHORT_PROMPT` |
| Runtime model list overlay from `pi.dev` | `PI_OFFLINE` in `startPine`; owner adds new models via `add_model` (`test/models.test.ts`) |
| `defaultModelPerProvider` not exported | `piDefaults()` in `src/models.ts` reads `core/model-resolver.js` with first-model fallback (`test/hatch.test.ts`) |

## Releases

Work lands on `next` (previews: `<next-version>-next.<N>` under npm tag `next`); `main` is
released by fast-forwarding only (`git push origin next:main` — never a merge commit, since
`scripts/build.mjs` reads `git log --first-parent`).

- `feat!:` or `BREAKING CHANGE` bumps major (minor below 1.0.0); `feat:` bumps minor; anything else bumps patch.
- Write commit subjects as clear owner-facing sentences (`pine update` prints them from `changes.json`).
- PR bodies follow [.github/pull_request_template.md](.github/pull_request_template.md) (`Summary`, `Evidence`, `Merge Danger`, `Model`), which overrides any generic PR skill. Always fill `## Model` with the exact model, version, and reasoning effort used (or `none` if hand-written), and when working from Pine include the clickable conversation link(s) from `<pine-note>` (plus any referenced conversations that contributed) so the owner can jump back to them.
- UI PRs include clean captures under `## Evidence` (e.g. `### Visual evidence` via `pr-evidence`) for review, or run `/skill:pr-reel` for a short 2D or 3D demo reel (`<!-- pr-reel -->`, via pinned `device-reel`). `scripts/release.mjs` and `npm run changelog` only include `pr-reel`-marked demos in GitHub Release notes and `CHANGELOG.md` (add `<!-- changelog-ignore -->` on a reel line to opt it out).
- Branch size breakdowns are posted and updated automatically on every PR by [.github/workflows/branchstat.yml](.github/workflows/branchstat.yml) (using `branchstat` pinned in `skills-lock.json`); if a PR introduces a new generated, config, or test directory that shows up misclassified under `Per module`, refresh `branchstat.json` with `/branchstat init`.
- Include `[skip release]` on commits touching `.github/workflows/` (workflow token cannot tag them).
- For macOS/Linux/Windows/Android/Play/iOS/TestFlight signing, secrets, rebuilds, and npm trusted publishing, see [docs/dev/releasing.md](docs/dev/releasing.md).

## Tests

**Read [TESTS.md](TESTS.md) before touching any test.** `TESTS.md` is the sole test policy for this
repo and overrides any global or personal testing/TDD skills. See [docs/dev/testing.md](docs/dev/testing.md)
for existing harness stand-ins and test-only env vars.

- **Do not write new tests unless explicitly asked by the owner, or required for a new security invariant (Tier 1).** Default to zero new tests and verify changes by running the existing suite (`npm run check`, `npm run test:rules`, `npm test`, `npm run desktop:test`).
- **Throwaway E2E verification in `.scratch/` (encouraged, never run unprompted, never committed):** instead of committing unsolicited tests, offer `/skill:verify-e2e` (`.agents/skills/verify-e2e/SKILL.md`) before marking a PR ready for review (never before intermediate commits or draft PRs, never behind the owner's back). On unverified draft PRs, keep the PR template's `Not verified end-to-end yet` warning with `<branch>` filled in; `/skill:verify-e2e` replaces it with the summary and deletes the scratch script (keep `.scratch/<feature>/` untouched).
- **Pure unit tests only when adding tests.** Keep them tiny, deterministic, and synchronous against pure functions asserting observable behaviour (not implementation restatement). **Never write tests that rely on wall-clock time, timers, sleeps, polling loops, concurrent promise races, `fs.watch`, or timing-sensitive async coordination** — inject time/state as arguments instead.
- **Never write browser, Electron window, Playwright, TUI, desktop page-store, visual, layout, or exact-copy tests.**
- When editing an existing daemon test, use `harness()` (`test/support/harness.ts`) with port 0, temp folders, and `baseline/tests/mock.mjs` (`<<MOCK {"steps":[...]}>>`, `@@REF:name@@`; never put `>>` inside a directive), and skip OS-specific tests with an explicit reason (`skip: process.platform === "win32" && "..."`), never silently.
- Every new security invariant needs a focused regression test that fails without the code providing it.

## Style

- Plain TypeScript, tabs, no framework (except `desktop/src/`). Prefer one clear function over a single-use abstraction. Comments explain *why*, not *what*; errors say what to do next.
- Prompt/tool/refusal text is written for small local models: short, concrete, no jargon.
- **Prompt cache stability**: never put turn-varying values (clocks, counters, dynamic agent/source lists) into system prompts or tool descriptions — put them in `contextNote()` (`<pine-note>`). With families (`short()`), `steady()` freezes opening instruction files (`kv prefix:`) and `slots.ts` books/warms/pages llama.cpp slots (`test/agents.test.ts`, `test/catalogue.test.ts`).
- **Startup notices**: add to `Notices.open()` (`src/notices.ts`), fixed text + daemon values only, never per-UI dialogs.
- **Bounded disk**: anything pine persists on disk gets a cleanup rule (`AgentManager.tidy` or source `keepDays`), an entry in `storage()`, and a row in `docs/references/cleanup.md`.
- **Conversation-scoped permissions**: store under `Live.perm` (`"agent:session"`) in `AgentManager.grants`/`.allowed`, never on a session object.
- **Safe daemon writes**: write on an agent's behalf through `sandboxExec`/`helperArgv`, never raw `fs` on an agent-chosen path.
- **Voice (`src/tui/voice.ts`)**: on-device only, control-char cleaned, never auto-sent.
- **UI links & media**: never auto-fetch URLs from answers; serve only intended media endpoints.
- **Sources**: only `emit`, never run agents directly; watchers pass structured fields (`RouteConfig.whole`), only `talks` arrives as bare text.
- **Gate order**: lives solely in `coreExtension` (`src/agents.ts`) — `bash` pre-checks (outside `bypass`: `bashDeny`, `pineOwn`; timeout) -> plan mode -> sandbox/path/browser/computer gates (skipped/auto-allowed in `bypass`) -> `bypass` passes -> `matchPermission()` (`deny` -> `allow`) -> `approve` list -> `ask` -> Hard Red Lines (`critical`) -> read-only / remembered "always" -> `manual`.
- **Docs in step**: update `docs/references/` with behaviour changes, and register new reference files in `docs/SKILL.md` and `README.md`.

## Agent skills

For the engineering skills of `mattpocock-skills` (`to-spec`, `to-tickets`, `implement-spec`,
`triage` and the others), if you use them.

### Issue tracker

Local markdown: specs and tickets are files under `.scratch/<feature>/`, which is gitignored, so
each contributor's stay on their machine. See `docs/agents/issue-tracker.md`.

### Triage labels

The five default roles, each label equal to its name, written as a `Status:` line. See
`docs/agents/triage-labels.md`.

### Domain docs

Single-context: one `GLOSSARY.md` and `docs/adr/` at the root, made when a term or a decision
is first settled. See `docs/agents/domain.md`.
