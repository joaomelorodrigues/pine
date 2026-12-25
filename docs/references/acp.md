# Agent Client Protocol (ACP)

Pine can run another vendor's CLI agent unchanged as a pine agent's model over ACP (JSON-RPC 2.0 on stdio): **Google Antigravity**, **Gemini CLI**, **Claude Code** (Claude Agent), **Codex**, **OpenCode**, and **Cursor**. The vendor program handles model turns under your own account; pine handles tools, approvals, sandboxing, events, boards, sub-agents, and conversation history. Your plan's terms govern whether this use is allowed.

## Offered programs

Program metadata comes from the ACP Registry (`https://cdn.agentclientprotocol.com/registry/v1/latest/registry.json`), fetched only on request. Program IDs match `^[a-z0-9][a-z0-9-]{0,40}$`.

| ID | Program | Vendor | Default `toolPatienceSec` | Notes |
|---|---|---|---|---|
| `antigravity-acp` | Google Antigravity | Google | `180` | Supports Google AI Pro/Ultra plans. `--local` args: `.par` -> `["--uid="]` (Linux) / `[]` (macOS); native CLI -> `["acp", "--process-per-session", "--app-data-dir", "antigravity-acp"]`. |
| `gemini` | Gemini CLI | Google | `300` | Requires a paid Gemini API key (not AI Pro/Ultra). `--local` args: `["--acp"]`. |
| `claude-acp` | Claude Agent (Claude Code) | Anthropic | `300` | Supports session resume and usage-limit reporting. |
| `codex-acp` | Codex | OpenAI | `300` | OpenAI Codex ACP adapter. |
| `opencode` | OpenCode | Anomaly | `300` | Interactive terminal login (`pine acp login opencode`). `--local` args: `["acp"]`. |
| `cursor` | Cursor | Anysphere | `60` | A Cursor account; `pine acp login cursor` prints the page to sign in on. The registry gives no checksum for it, so pine installs a version it pins with a checksum of its own, and a newer one comes with an update of pine. macOS and Linux. |

Other registry programs can be listed and installed with `--any`. Models are addressed as `acp-<id>/<model>` (or `acp-<id>/default` for the program's default) in Settings, `/model`, `pine agent update <agent> --model ...`, or `defaults.model`.

## CLI commands and flags

No agent has tools to install, sign in to, or remove ACP programs — owner-only via CLI, Settings > Models > **Coding agents (ACP)**, or the control API.

| Command | Flags | Behaviour |
|---|---|---|
| `pine acp available` | `--any` | Lists offered registry programs (or all registry programs with `--any`), version, installed version, and platform blockers. |
| `pine acp add <id>` | `--any`, `--scripts`, `--local <path> [-- <args...>]` | Installs from the registry (verifies archive `sha256`, or runs `npm install --ignore-scripts` unless `--scripts` is passed) or copies a local binary into `~/.pine/acp/<id>/<version>/`, preserving `~/.pine/acp/<id>/home/`, then probes models. |
| `pine acp login <id>` | `--method <m>` | Runs the program's sign-in inside its sandbox (`--method` picks a specific `authMethods` ID; otherwise first `terminal` method, then first method), then re-probes models. |
| `pine acp list` | — | Lists installed programs, `acp-<id>/<model>` names, `--local` source/hash/signature details, and live usage limits from the daemon. |
| `pine acp models <id>` | — | Re-probes models and updates `acp.json` (through the running daemon if reachable). |
| `pine acp remove <id>` | — | Removes the program and its `home/` credentials. Refused if any agent, `defaults.judge`, or `defaults.checker` uses `acp-<id>/*`. |

### Local binary installs (`--local`)

`pine acp add <id> --local <path> [-- <args...>]` copies a single standalone executable (not a directory or `.app` bundle) into `~/.pine/acp/<id>/<version>/`:
- Refuses files inside pine's home or any agent workspace, non-executables, and `--scripts` (registry npm only).
- Computes `sha256` and, on macOS, runs `codesign --verify --strict` (rejects invalid/tampered signatures and app bundles; allows signed, ad-hoc, and unsigned local builds).
- Probes `<binary> --version` inside a networkless sandbox (3s timeout; falls back to `local-<sha256[:12]>`).
- Uses offered `localArgs` by default, or overrides them with `-- <args...>`. Grants no sandbox access to the source folder.

## Control API

| Endpoint | Body / query | Behaviour |
|---|---|---|
| `GET /acp` | — | Installed programs, models, running state, users, local/sha256 info, limits, install progress, sign-in state, and any sandbox blocker. |
| `GET /acp/available` | `?any=1` | Lists registry programs (`any=1` includes non-offered entries). |
| `POST /acp/add` | `{ id, any?, scripts?, local?, args? }` | Installs a program and probes models. |
| `POST /acp/refresh` | `{ id }` | Stops and re-probes an installed program. |
| `POST /acp/remove` | `{ id }` | Removes an installed program and stops any running process/sign-in. |
| `POST /acp/login` | `{ id, method? }` | Starts sandboxed sign-in for UI clients (returns first `https://` URL and whether it awaits a code, or `step: "terminal"` for TTY pickers like OpenCode; output is never logged). |
| `POST /acp/login/code` | `{ id, code }` | Sends a pasted sign-in code to a waiting UI sign-in. |
| `POST /acp/login/cancel` | `{ id }` | Stops an in-progress UI sign-in. |

## Runtime, isolation, and tool bridge

- **Sandboxed in every mode**: each program runs under pine's OS sandbox (`harnessRoots`) regardless of the agent's mode. It reads its install folder, own `home/`, `sandbox-bin`, and Node prefix; writes only `~/.pine/acp/<id>/home/`; and reaches the network for its vendor API. Pine's home (`.env`, `auth.json`, `models.json`, `pine.json`, `data/`), agent workspaces, and your home folder stay closed. Credentials live in `~/.pine/acp/<id>/home/` (no macOS Keychain access), and pine never reads them.
- **Built-in tools disabled**: pine advertises `fs: false` and `terminal: false` (rejecting `fs/*` and `terminal/*` RPCs), passes `_meta` disabling built-in tools and vendor account settings/MCP/memory (`disableBuiltInTools`, `antigravity.enabledTools: []` + `eagerMcpServers: ["pine"]`, `claudeCode.options`), and sets `OPENCODE_CONFIG_CONTENT` for `opencode`/`opencode-v2` to deny `*` and allow `pine_*` (plus a per-conversation `cwds/<hash>/` directory so MCP servers do not collide across conversations).
- **MCP tool bridge**: pine exposes the conversation's declared tools over a loopback `POST`-only HTTP MCP server (`127.0.0.1`, per-session random path token + `Bearer` auth, rejecting requests with an `Origin` header), or via `mcp/acp-bridge` stdio relay if the program lacks HTTP MCP. Every tool call routes back through pi and pine's approval gate, sandbox, plan mode, and taint rules. Permission requests for the program's own tools are refused; if a program runs a tool of its own anyway, pine injects `[pine: <program> used a tool of its own, "...".]` and taints the conversation unless the tool `kind` is read/search/think/edit/delete/move/switch_mode.
- **Idle session MCP tool refresh & deferred servers**: because the bridge advertises `listChanged: false`, pine fingerprints the conversation's declared tool set. When tools change (for example, a slow MCP server finishes connecting or a server is added/removed) and the session is idle (not prompting, no held calls or pending messages), pine closes and reopens the ACP session (via `session/resume` where supported) so the program calls `tools/list` again. MCP servers set to `exposure: "deferred"` run as `direct` family routers on ACP sessions (without `tool_search`) so their tools work in the same turn.
- **Live instruction updates**: when instruction files (`AGENTS.md`, `SOUL.md`, `TOOLS.md`, `MEMORY.md`, `context` files) or dynamic system-prompt notes change during an active session, pine delivers those updates mid-session.
- **Antigravity spilled outputs & lazy tool schemas**: when an agent runs on an `antigravity*` program, Antigravity writes oversized tool outputs to `~/.pine/acp/<id>/home/.gemini/<id|antigravity-cli>/brain/<sessionId>/.system_generated/` and lazy pine MCP schemas to `~/.pine/acp/<id>/home/.gemini/<id|antigravity-cli>/mcp/pine/`. Pine grants that conversation's tools read-only access (`acpRead`) to those exact directories (both sandboxed and unsandboxed) without exposing the rest of the program's home or other sessions. Everyday tools stay eager within a 30 KB budget while heavier tools load lazily through `call_mcp_tool` instead of being dropped.
- **Long tool calls**: before `toolPatienceSec` elapses (`toolPatienceSec - 30`s when `> 60`s, else `0.8 * toolPatienceSec`), pine replies that the tool is still running and delivers the eventual result in a follow-up message.
- **History and resume**: pine keeps up to 200 session pointers in `~/.pine/acp/<id>/sessions.json` for programs supporting `session/resume`. After a restart or idle stop, matching conversations resume natively; after `/undo`, branching, moving, switching models, or if resume fails, pine opens a new session with a text transcript of messages and called tool names (omitting tool results). That replay is capped to 25% of the target model's learned context window (default 96,000 chars, max 200,000), keeping any compaction summary and the newest turns on a user-turn boundary, and pointing to `read_conversation` when the session has it.
- **Process lifecycle, reasoning, images, context, and limits**:
  - One process serves all conversations/sub-agents for that program and stops after `idleMinutes` (default `15`). Where the program supports `session/close` and `session/resume`, a conversation's session closes when its agent session closes (after `idleMs`) and its next turn resumes it; a one-off run's session, or that of a conversation that is reset or removed, closes and drops its resume note. Goal judges and swarm checkers run as one-shot tool-less sessions.
  - Agent reasoning (`off` through `max`) maps to the program's `thought_level` / `thinking_level` / `reasoning_effort` option when exposed, falling back to the nearest supported level.
  - Images are forwarded only when the program advertises `promptCapabilities.image`.
  - Pine never compacts ACP conversations (registered window `100,000,000`); context occupancy, token usage, and cost come from `usage_update` and `PromptResponse.usage`.
  - Usage limits (`_claude/rateLimit`) appear in Settings > Models and `pine acp list` with reset times; Antigravity `refusal` stops report as `"quota exceeded"`.
  - Program `notice` updates log to `~/.pine/data/pine.log` (`ACP <id> in <conversation>: ...`) and stay out of replies.

## Keys of `acp.json`

`~/.pine/acp/acp.json` is managed by `pine acp` and the control API. User-editable tuning keys:

| Key | Default | Meaning |
|---|---|---|
| `idleMinutes` | `15` | Top-level: minutes without active turns before pine stops the program process. |
| `toolPatienceSec` | `180` (`300` for Gemini, Claude, Codex, OpenCode) | Per-program (`harnesses.<id>.toolPatienceSec`): seconds the program waits on an MCP tool call before pine returns a still-running placeholder. |

## Limitations and troubleshooting

- **Unsupported**: Windows outside WSL (no OS sandbox), Python `uvx` registry packages, binary registry entries missing a `sha256`, and reasoning levels on programs without a reasoning option.

| Symptom | Fix |
|---|---|
| Cursor ends at once with `EPERM ... /tmp/.cursor` | The path of pine's home is too long: Cursor then puts its socket in `/tmp`, which its sandbox closes. Use a shorter home (`~/.pine` is fine). |
| `this computer has no sandbox for it` | ACP requires a sandbox; on Linux install bubblewrap (`pine init`). |
| `Authentication required` | Sign in via Settings > Models > Coding agents (ACP) or `pine acp login <id>`, then `pine acp models <id>`. |
| `... runs on <program>. Choose another model there first.` | Switch the named agent, `defaults.judge`, or `defaults.checker` to another model before `pine acp remove`. |
| Tools missing or unexpected model fallback | Inspect `~/.pine/data/pine.log` for `ACP <id> in ...` notices (bridge failure, model fallback). |
| `[pine: <program> used a tool of its own ...]` | The program acted outside pine's bridge; the sandbox contained it, and outside-facing tools tainted the conversation. |
