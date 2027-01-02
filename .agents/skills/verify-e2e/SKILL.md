---
name: verify-e2e
description: Verify the current branch or a PR end-to-end in a throwaway `.scratch/` proof against the real running system (daemon, CLI, HTTP/MCP, Desktop preview/Electron via `pine-driver`, web, or mobile), capture visual evidence via `pr-evidence` by default when UI changes are visible, update the PR `## Evidence` section to replace the `Not verified end-to-end yet` warning, and delete the scratch script. Use when the owner asks to verify a branch or PR end-to-end before marking it ready or merging.
argument-hint: "[<ref|#PR>] [--no-visual|--visual] [--no-pr] [--runtime <preview|electron|daemon|web|mobile>] [--keep]"
---

# End-to-End Verification (`.scratch/`)

Run a throwaway end-to-end proof for the current branch (or a specified `<ref|#PR>`) against the real running system, without committing new browser, Electron, or E2E tests (see `TESTS.md`).

Only run when explicitly asked by the owner or invoked via `/skill:verify-e2e` — never launch an E2E proof unprompted or behind the owner's back.

## Options

All flags are optional and may appear in any order alongside `<ref|#PR>`:

| Option | Effect |
|---|---|
| `<ref|#PR>` | Target a branch, commit ref, or `#PR` instead of `HEAD`. |
| `--no-visual` | Skip `/skill:pr-evidence` captures even when UI files changed. |
| `--visual` | Force running/refreshing `/skill:pr-evidence` even if the PR already has captures. |
| `--no-pr` | Local-only verification: do not touch the PR `## Evidence` section. |
| `--runtime <mode>` | Force the runtime (`preview`, `electron`, `daemon`, `web`, or `mobile`) instead of auto-detecting from the diff. |
| `--keep` | Keep `.scratch/verify-e2e-<slug>.mts` after the run for iteration/debugging (still gitignored, never committed; spawned processes and temp homes are still cleaned up). |

## 1. Inspect scope and build the Surface Matrix

- Check the diff against `origin/next` (`git diff --stat origin/next...HEAD`, or `git diff --stat origin/next...<ref>` / `gh pr view <ref|#PR>` + `gh pr diff` when a branch or PR is passed).
- If the diff is non-behavioral (docs, comments, config, or workflow metadata only): skip running a script, remove the `Not verified end-to-end yet.` warning from the PR's `## Evidence` if present (unless `--no-pr`), and report `no-runtime-change`.
- Otherwise, enumerate the **entire touched surface** into a checkable **Surface Matrix** before writing the proof:
  - **Entry points & routes**: every new or modified HTTP endpoint, RPC method, CLI subcommand, MCP tool, and Electron/preview proxy path (`desktop/electron/daemon.ts`, `src/http.ts`).
  - **UI components & every caller**: `grep` every mount site of each modified component or prop (e.g. `Conversation`, `LiveShareTab`, `GuestConversation`, `CatalogsTab`, `CodePanel`, `Settings`) so every caller is accounted for, not just the primary screen.
  - **Trust, role, and source branches**: every distinct mode the diff branches on (`owner` vs `untrusted`, `viewer` vs `chat`, `peer` vs `share`, `local` vs `remote`, `auto` vs `safe`).
  - **Thresholds & fail-closed paths**: every size/wire threshold (e.g. inline vs chunked), range/content-type guard, revocation/cleanup path, and error boundary introduced or modified.

## 2. Pick the real runtime path

If `--runtime <mode>` is passed, use that runtime directly. Otherwise choose the lowest real runtime that exercises the full touched path:

| Area changed | Runtime (`--runtime`) | How to verify |
|---|---|---|
| Desktop UI (`desktop/src/`, `desktop/electron/`) | `preview` / `electron` | [`pine-driver`](../pine-driver/SKILL.md): `preview` mode for renderer/store/UI flows; headless `electron` mode when preload IPC, `node-pty`, `WebContentsView`, or multi-window behavior is involved. Assert zero `consoleErrors` and `pageErrors`. |
| Daemon / CLI / HTTP / MCP (`src/`, `mcp/`) | `daemon` | Isolated throwaway Pine B via `pine-driver` (`ui: "none"`), or `node src/cli.ts` / Control API against a fresh temp `PINE_HOME`. |
| Web / Relay (`web/`, `web/relay/`) | `web` | Real Vite preview / `wrangler` local runtime + headless Chrome for Testing or HTTP/WebSocket checks. |
| Mobile (`mobile/`) | `mobile` | Headless iOS Simulator / Android Emulator (never physical devices unless explicitly asked). |

## 3. Run the throwaway proof (full-surface bar)

- Write an ephemeral script under `.scratch/verify-e2e-<slug>.mts` (or drive `pine-driver` MCP tools directly if already connected).
- **Completion criterion:** every row in the Surface Matrix must be exercised with a real assertion on observable outcomes (state, DOM/ARIA behavior, HTTP status/headers/hashes, events, files) — splitting into multiple phases/topologies inside the proof when needed (e.g. untrusted guest + owner-peer + every UI caller). Only omit a matrix row if it is genuinely impossible in the available runtime, and record that row as an explicit exclusion with a one-line reason; never silently stop after the primary happy path.
- For UI proofs, assert zero `consoleErrors` and zero `pageErrors` across every visited surface.
- Follow [`pine-driver`](../pine-driver/SKILL.md) guardrails: keep `headless: true`, never touch `~/.pine`, never click real external links in Electron, and spy on `navigator.clipboard.writeText` for clipboard actions.
- Always clean up spawned daemons, browsers, Electron processes, and temp homes in a `finally` block.

## 4. Delete the scratch script

- Once the proof passes, delete `.scratch/verify-e2e-<slug>.mts` (and any temporary files it created) immediately — unless `--keep` was passed, in which case keep `.scratch/verify-e2e-<slug>.mts` on disk (still remove temporary runtime artifacts).
- Leave `.scratch/<feature>/` specs and tickets untouched.
- Never commit anything from `.scratch/` and never add unsolicited tests to `test/` or `desktop/test/`.

## 5. Capture visual evidence (UI changes)

- `--no-visual`: skip `/skill:pr-evidence` completely (do not write `no-visual-change` unless the diff truly has no visible effect; note `skipped (--no-visual)` in the report).
- `--visual`: run `/skill:pr-evidence` even if the PR already has captures, refreshing stale captures on the PR (unless `--no-pr`).
- Default (neither flag): when the diff touches visible UI (`desktop/src/`, `web/`, `mobile/`) and the PR's `## Evidence` does not already include captures (`### Visual evidence` / images), `<!-- pr-reel -->`, or `no-visual-change`, run `/skill:pr-evidence` by default (lighter and faster than `/skill:pr-reel`; restore pinned `pr-evidence` via `npm run skills:install` if absent).
- If UI files changed without any visible effect (types, validation, or telemetry only), record `no-visual-change` with a one-line reason instead.
- Never run `/skill:pr-reel` automatically — only when explicitly requested.

## 6. Update PR `## Evidence`

- If `--no-pr` was passed, skip this step.
- Check whether an open PR exists for the current branch (`gh pr view --json number,body` or the passed `#PR`).
- If present, update the PR body (`gh pr edit`) to replace the `> [!WARNING]` `Not verified end-to-end yet.` block with a concise bullet list of the verified Surface Matrix rows, runtime mode used, results, and any explicit exclusions with reason, keeping existing checks and visual evidence intact.

## 7. Report

Reply concisely with:
- Runtime path used (`pine-driver` `preview`/`electron`, CLI, HTTP, mobile, etc.).
- Surface Matrix coverage: rows verified (including `0 console/page errors` for UI) and any explicitly excluded rows with one-line reasons.
- Visual evidence attached (or `no-visual-change` / already present / `skipped (--no-visual)`) when UI was touched.
- Confirmation that temporary scratch/harness files were deleted (or kept at `.scratch/verify-e2e-<slug>.mts` with `--keep`) and PR `## Evidence` updated (or skipped with `--no-pr`).
