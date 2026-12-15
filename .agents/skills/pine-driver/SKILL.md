---
name: pine-driver
description: Drive and verify an isolated target Pine instance ("Pine B" — daemon, Control API, SSE, Desktop preview UI, or headless Electron via CDP) using the dev-only `src/dev/driver.ts` MCP server. Use when reproducing a Pine bug, testing a branch or worktree end-to-end (daemon, UI, hover/click/drag, P2P peers, node-pty, multi-window), or verifying a PR locally without touching `~/.pine`.
---

# Pine Driver (`src/dev/driver.ts`)

`src/dev/driver.ts` is a dev-only stdio MCP server (`pine-driver`) that spawns and drives an isolated throwaway Pine instance ("Pine B") with a scripted mock model, Control API + SSE buffer, and optional Desktop UI (`preview` or real `electron` over CDP). It is excluded from `npm run build` and never touches `~/.pine`.

Use it for local E2E verification instead of adding browser/Electron tests to `test/` (which `TESTS.md` forbids).

## 1. Connect or invoke

- **As an MCP server in Pine** (once per agent, `scope: "agent"`):
  `add_mcp_server` with `name: "pine-driver"`, `command: "node /absolute/path/to/pine/src/dev/driver.ts"`.
- **In Claude Code / Codex / other MCP clients**: `.mcp.json` at the repo root already declares `pine-driver` (`node src/dev/driver.ts`).
- **Without pre-registering MCP** (one-off verification in a sub-agent or `.scratch/` script): spawn `node src/dev/driver.ts` over stdio JSON-RPC (import `onLines` from `mcp/lib.ts`) and delete the `.scratch/` script when done.

## 2. Standard workflow

1. **Start Pine B**:
   - `start({ cwd?, agents?, pine?, mock?, ui?: "none" | "preview" | "electron", headless?: true, viewport?: { width, height, scale } })`
   - Omit `home` to get a fresh temp home with `baseline/tests/mock.mjs` (`mock/m` by default). Passing `~/.pine` is refused.
   - Pass `mock` (`{ model?: { provider?, providerName?, id?, name? }, replies?: [{ match?, flags?, text?, steps? }], defaultReply?, titles?: [{ match?, flags?, text }], defaultTitle? }`) when seeding clean UI demos/reels without `<<MOCK ...>>` directives or `SUMMARY-OK` titles appearing in the UI.
   - Pass `cwd` to point Pine B at another checkout or worktree (read-only) without leaving your current folder.
   - Pass `pine` overrides as needed (e.g. `{ peers: { enabled: true, service: "http://127.0.0.1:8787" } }`).
2. **Drive the daemon**:
   - `send({ prompt, agent?, session?, wait? })`: prompt the mock model using `<<MOCK {"steps":[{"text":"..."}]}>>` or tool-call steps (never put `>>` inside a directive). Use `wait: false` when expecting an approval or question mid-turn.
   - `events({ topic?, after?, waitMs? })`: read/wait on `/events/stream` with MQTT wildcards (`agent/+/done`, `approval/#`, `peers/#`).
   - `approve`, `answer`, `call` (any Control API `GET`/`POST`), `mock_requests`, `logs`, `status`.
3. **Drive the Desktop UI**:
   - Open at `start` or switch modes mid-run via `ui_close` -> `ui_open({ mode: "preview" | "electron", width?, height?, scale?, headless?: true })` (daemon stays running).
   - **`preview`**: Vite preview + headless Chrome for Testing (~95% of UI, fastest; `bridge.open` calls `window.open`, easy to spy via `ui_eval`).
   - **`electron`**: compiles `dist-electron/` in a temp stage dir, launches Vite + real Electron with `PINE_DESKTOP_HEADLESS=1`, isolated `PINE_DESKTOP_DATA`, `--use-mock-keychain`, and `--remote-debugging-port` (real preload IPC, `node-pty`, `WebContentsView`, multi-window).
   - **`ui_snapshot`**: ARIA YAML tree + `pages` list + recent `consoleErrors`/`pageErrors`.
   - **`ui_act`**: `click` / `dblclick` (with optional `button: "left" | "right" | "middle"`, `modifiers: ["Alt" | "Control" | "Meta" | "Shift"]`, and `steps` for smooth pointer motion), `hover`, `focus`, `fill`, `type` (optional `delayMs` per character), `press`, `select`, `drag` (pointer steps by default, or `html5: true`), `upload` (`files: [...]`), `wait_for`, `scroll` (optional `deltaX`/`deltaY`/`steps`), `reload`, `resize`. Pass `page` (0-based index from `status.ui.pages`) to target secondary Electron windows or `WebContentsView`.
   - **`ui_record_start` / `ui_record_stop`**: record the active UI page over CDP `Page.startScreencast` (works in both `preview` and `electron` modes, honoring `scale` for HiDPI 2× capture). Finalizes a constant-fps H.264 MP4 (`fps: 30` default via `ffmpeg`) at `path` and/or a numbered CFR frame sequence (`0001.png`...) at `framesDir` (ready for `device-reel` `shots/<name>/edit/`), with optional `trimStartMs`/`trimEndMs` or `discard: true`.
   - **`ui_script`**: execute a deterministic sequence of beats in one call with zero LLM round-trip latency (`steps` supporting every `ui_act` action plus `hold`/`sleep`/`wait`, `eval`, `wait_fn`, `send`, `call`, `approve`, `answer`, `screenshot`, `record_start`/`record_stop`). Pass optional `label` per step to get per-beat timings, and optional `record: { path?, framesDir?, fps?, ... }` to record the entire script cleanly from first beat to last.
   - **`ui_eval`**: measure real DOM geometry/styles (`getBoundingClientRect`, `getComputedStyle`), spy on `window.open` / `navigator.clipboard.writeText`, or exercise `window.pine.*` IPC.
   - **`ui_screenshot`**: inline PNG capture (optional `selector`, `fullPage`, `path`).
4. **Always clean up**:
   - Call `stop` (in `finally` for scripts) to shut down UI, Electron/Vite, daemon, mock server, and delete the throwaway temp home.

## 3. Guardrails

- Keep `headless: true` (default) in `electron` mode so no window steals focus on macOS.
- Do **not** click external links (`bridge.open` -> `shell.openExternal`) in real `electron` mode — that opens a tab in the owner's OS browser. Verify external link opens in `preview` mode by spying on `window.open` via `ui_eval`, and verify attributes/hover in `electron` mode without clicking.
- Spy on `navigator.clipboard.writeText` in `ui_eval` when testing "Copy ..." actions so the owner's clipboard is untouched.
- Never modify files in another worktree you are testing via `cwd`.
