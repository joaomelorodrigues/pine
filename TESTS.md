# Tests

pine moves fast. Layout, visuals, wording, and UI structure change practically every commit. Tests
must survive that churn without breaking. A test that fails because a label was reworded, a panel
moved, a color shifted, a canvas animation changed, or a browser/Electron window timed out is not
protecting the product: it is a tax on every commit.

Every test must pass one check before it is written: **would this still pass if a designer rebuilt
the entire visual layout and a writer rewrote all the copy, while the underlying behavior stayed
the same?** If the answer is no, rewrite it against behavior or delete it.

## Hard Rule: No New Tests by Default (Pure Unit Tests Only)

**Agents are forbidden from writing new tests unless explicitly asked by the owner, or required for
a new Tier 1 security boundary / invariant.** This policy is self-contained and overrides any
global/personal testing or TDD skills ("commit a failing test for every bug"). Better no new test
at all than brittle or flaky tests:

- **Default to zero new tests.** Verify your changes by running the existing suite (`npm run check`,
  `npm run test:rules`, `npm test`, `npm run desktop:test`).
- **Throwaway E2E verification in `.scratch/` (encouraged, never run unprompted, never committed):**
  proofs over committed test bloat. For behavioral changes not yet verified against the running
  system, offer to run a quick throwaway `.scratch/` E2E proof right before marking a PR ready for
  review (or declaring the change ready to merge) — never launch one behind the owner's back, and
  delete the script before committing (keep `.scratch/<feature>/` specs/tickets untouched).
- **When a test IS explicitly requested (or required for a security invariant):** write very few,
  focused **pure unit tests** only — calling deterministic functions directly with no daemon, no
  subprocess, no UI, and no network. Assert **observable behaviour** (state transitions, edge cases,
  error paths, contracts), never implementation restatement (constants equal to themselves,
  tautologies).
- **No time, promises, or races.** Never write tests that depend on timers (`setTimeout`,
  `setInterval`, `Date.now`), wall-clock deadlines, sleeps, polling loops, concurrent promise races
  (`Promise.race`, interleaved async ordering), `fs.watch`, or timing-sensitive async coordination.
  To test time-dependent logic (debounce, TTL, backoff, timeouts), inject a clock or extract a pure
  function `(state, now) => nextState`.

### End-to-end verification in `.scratch/`

Instead of committing unsolicited unit, functional, or UI tests, verify behavioral changes against
the real running system when helpful — and offer a quick throwaway proof before marking a PR ready
for review (never before intermediate commits or draft PRs, and never unprompted):

- **Run against the real system:** write an ephemeral script in `.scratch/` exercising the actual
  runtime path — isolated Pine B daemon + Desktop preview/Electron via `pine-driver`, real CLI,
  real HTTP/MCP endpoint, or mobile path as applicable.
- **Cover touched user-facing flows:** use real assertions on observable outcomes, and assert
  zero console or page errors for UI changes.
- **Update PR `## Evidence`:** replace the `Not verified end-to-end yet` warning in the PR template
  with the concise list of verified scenarios and results (leave the warning if unverified; remove
  it for non-behavioral changes).
- **Delete before committing:** remove the `.scratch/` proof script once verified so zero
  throwaway code lands in git (`.scratch/` is gitignored; leave `.scratch/<feature>/` specs and
  tickets untouched).
- **Security boundaries stay committed:** Tier 1 security invariants are never replaced by
  ephemeral proofs — they remain permanently pinned hard in the committed suite.

## Hard Rule: No Browser or Electron Tests

**Anything that launches a browser, Electron window, Chromium, or Playwright is FORBIDDEN** in
unit tests, `npm test`, and CI — no exceptions:

- **No Playwright (`playwright-core`, `_electron`, `chromium`)** in `desktop/`, `web/`, or CI.
- **No Electron GUI windows** (`desktop/test/app/` does not exist).
- **No `xvfb` / virtual displays** in CI.
- **No headless Chrome** in `web/` tests or `web-preview.yml`.
- Packed-app verification (`desktop/scripts/smoke.mjs`) runs strictly headlessly in Node
  (`ELECTRON_RUN_AS_NODE=1` for native modules, bundled Node for `pine version` and daemon HTTP
  `/status`, `codesign` on macOS) — never launching a window or connecting over CDP.

## What We Test: Ground Rules and Functionality

Organize tests into two fast, pure-Node tiers, always testing at the lowest layer that holds the
contract:

| Tier | What it covers | Command | Budget (local) |
|---|---|---|---|
| **1. Ground Rules & Security** | Every security boundary (`AGENTS.md`: sandbox, taint, approvals, tool gating, path/symlink containment, SSRF/redirects, secrets, HTTP/CSRF/Origin, markdown `CLEAN` sanitization, CSP & view-frame `sandbox="allow-scripts"`, Electron `webPreferences`, SSH access/pairing/relay limits) and core daemon/storage invariants. | `npm run test:rules` | < 10 s |
| **2. Functional Contracts** | Pure unit logic across `test/`, `desktop/test/`, `web/`, `web/relay/`, `mobile/`, plus existing daemon/protocol coverage. | `npm test`, `desktop`: `npm test`, `web`: `npm test` | < 30 s root, < 15 s desktop |

### Tier 1: Ground Rules (pinned hard)

These are non-negotiable invariants. Assert them strictly and let them fail loudly:

- **Security boundaries** (`AGENTS.md`): workspace/symlink containment, sandbox confinement, tainted-turn gating, approval bypass prevention, secret redaction and non-persistence, HTTP auth/Origin/CSRF/path checks, SSRF & redirect blocking, MCP/tool collision gating, terminal escape sanitization, renderer security (`desktop/test/renderer-security.test.ts`: `CLEAN` schema, `pageCsp`/`VIEW_CSP`, `sandbox="allow-scripts"`, `nodeIntegration: false`/`contextIsolation: true`/`sandbox: true`), SSH pairing/access/relay limits.
- **Data & lifecycle integrity**: atomic config/prefs writes, SQLite store durability and cleanup, worktree isolation, undo/revert safety, daemon start/stop/restart without leaked processes or FDs.
- **Wire & storage contracts**: control API payloads, event schemas, cross-platform `/` paths in stored/API data, protocol framing and size limits.

### Tier 2: Functional Contracts (lean, pure unit tests first)

Test **what the software does**, not how it looks or phrases its output:

- **Pure logic (`test/*.test.ts`, `desktop/test/*.test.ts`, `web/test`, `web/relay/test`, `mobile/test`)**: the preferred (and default) form whenever a new test is explicitly requested. Import the module and call it directly. No daemon, no subprocess, no window, no timers.
- **Existing daemon harness tests (`test/*.test.ts`)**: use `harness()` (`test/support/harness.ts`) with an isolated temp home, in-process daemon, and scripted mock model. Do not add new async/harness integration tests unless explicitly asked by the owner.

## Forbidden

Reject or delete any test that does any of the following:

- **Unsolicited AI-generated tests.** Do not add tests for routine features, refactors, or UI changes unless explicitly requested or pinning a Tier 1 security invariant.
- **Time, timers, sleeps, polling, and promise races.** Never write tests that rely on wall-clock time, `setTimeout`/`setInterval`, `sleep()`, polling loops, `Promise.race`, concurrent async ordering/races, or `fs.watch`.
- **Browsers, Electron windows, Playwright, Chromium, or CDP.** Zero exceptions in `npm test` or CI.
- **UI, TUI, and desktop page-store tests.** No TUI rendering/walkthrough tests and no desktop page-store tests (`desktop/test/page/` was removed).
- **Visuals, canvas art, animations, translucency, and themes.** No assertions on canvas drawing details, sprites, sky colors, seasons, camera zoom, Bezier curves, theme palettes, CSS variables (`--window-opacity`, `--pane-opacity`), vibrancy material names, or visual polish.
- **Layout, DOM selectors, and UI chrome geometry.** No assertions on widths, heights, split percentages, drag zones, font sizes, margins, sidebar section ordering, lens grouping defaults, `Settings.tsx` `data-find` selectors, or incidental DOM structure/classes.
- **Walking the UI.** Never click/type through Electron or a long TUI key sequence to verify logic that belongs in a pure function.
- **Exact prose and copy assertions.** Never assert full sentences of UI copy, menu item labels, modal titles, tool explanations, notices, or error prose. Assert structured fields (`id`, `status`, `kind`, `state`, `value`, `tone`, `danger`), data the test supplied, or a short 1–3 word stable token.
- **Doc-wording & search-ranking pins.** Never pin natural-language queries to exact top-N BM25 doc rankings or Settings search rankings; prose edits will break them every commit.
- **Subprocess-per-case CLI storms or detached-daemon focus probes.** Keep CLI process tests minimal and never probe OS window focus (`GetForegroundWindow`) or spawn detached daemons just to poll them in loops.
- **Shared state across tests.** No test may depend on a daemon, file, conversation, or process left behind by an earlier test.
- **Waiting on external or host services.** No real models, public network, host clipboard, system logs, or real browsers in normal tests.

## Size and Speed Discipline

Keep the suite small enough to stay fast and maintainable:

- **Root `npm test`**: target **< 30 s** local (< 90 s on CI).
- **Root `npm run test:rules`**: target **< 10 s** local.
- **Desktop `npm test`**: target **< 15 s** local (< 45 s on CI).
- **Per-test runtime**: under **2 s** locally. Any test that needs more must document why in a comment.
- **File size**: keep test files focused and concise (aim for <= 400–500 lines).
- **Retries**: `scripts/test.mjs` re-runs up to 4 failed files alone once to catch runner CPU contention. A test that relies on retries is a bug: fix the race or remove the test.

## Cross-Platform Rules (Windows, macOS, Linux)

CI runs on Linux, macOS, and Windows. Every test must pass on all three unless the feature itself
does not exist on that OS:

- **Paths**: build expected native paths with `path.join` / `path.resolve` (and `fs.realpathSync` for `os.tmpdir()` on macOS). Where pine's API/config contract mandates `/`, assert `/` directly.
- **Line endings & case**: split with `/\r?\n/`. Never rely on case-sensitive or case-insensitive filesystems.
- **Temp & home**: always use `os.tmpdir()`, `os.homedir()`, or `harness()`. Never hardcode `/tmp`, `~`, or `$HOME`.
- **Open file handles on Windows**: close daemons, SQLite databases, servers, and child processes cleanly before deleting temp directories, and use `{ recursive: true, force: true, maxRetries: 5, retryDelay: 50 }` when removing temp folders. Use `assertPrivate` from the harness instead of raw POSIX mode checks.
- **Processes & shells**: spawn `process.execPath` with inline JS instead of `/bin/sh`, `cat`, `ls`, `sleep`, or `kill -9`. Swallow expected `EPIPE` on torn-down child stdin pipes.
- **OS-specific skips**: skip explicitly with a reason (`skip: process.platform === "win32" && "no sandbox on Windows"`). Never skip just to avoid fixing portability.

## Writing Good Assertions

```ts
// Good: pure, synchronous, deterministic unit test on logic/invariants
assert.equal(classify("bash", { command: "rm -rf /" }), "local");
assert.equal(isInside("/workspace", "/workspace/../etc/passwd"), false);

// Bad: timers, sleep, promise races, browser/DOM scraping, or prose/layout checks
await sleep(500);
await Promise.race([pendingTurn, delay(200)]);
assert.match(bannerText, /^Are you sure you want to let main run this command\?$/);
```

- Every new security fix must include a focused pure-Node regression test that fails without the fix.
- When a CI failure comes from harmless copy, layout, visual drift, or a racy timing check, delete the brittle test; never re-pin it or add retries/sleeps.
