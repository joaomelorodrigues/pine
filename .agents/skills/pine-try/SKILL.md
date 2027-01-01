---
name: pine-try
description: "Prepare, launch, and drive Pine Electron + matching daemon for any git ref or PR number against a copy-on-write clone of ~/.pine (default origin/next)."
argument-hint: "[<ref|#PR>] [--no-fetch] [--home <dir>]"
---

# Launch and drive Pine Electron on any git ref or PR (cloned `~/.pine`)

`.agents/skills/pine-try/bin/pine-try` resolves a git ref or PR number in this repository, updates a cached worktree at `~/.cache/pine-try/worktree`, rebuilds `desktop/` only when the commit changed, and launches Electron + daemon against an isolated copy-on-write clone of `~/.pine`.

**Safety:** only run against trusted refs (e.g. `origin/next`, your own branches or reviewed PRs) — cloning `~/.pine` gives the launched instance access to its cloned config/secrets.

## Launch flow

When the user invokes this skill with an optional ref (default: `origin/next`; accepts a branch, tag, SHA, `#123`, `pr/123`, or bare PR number) and optional flags (`--no-fetch`, `--home <dir>`):

1. Run `.agents/skills/pine-try/bin/pine-try --prepare "<ref>"` (always quote `"<ref>"` so `#` is not treated as a shell comment; omit `"<ref>"` when none is given, and forward `--no-fetch` if requested) via `bash`. This resolves/fetches the ref, updates `~/.cache/pine-try/worktree`, installs deps only when lockfiles changed, and builds `desktop/` only when the commit changed — without touching `~/.pine`.
2. Do NOT run `--launch` yourself when running inside Pine: cloning `~/.pine` requires the owner's terminal (Pine's sandbox blocks agents from reading `~/.pine`).
3. Reply concisely with the prepared commit SHA/title and a single `bash` code block so the Pine app shows the **Run** button (forward `--home <dir>` if the user passed one):

```bash
.agents/skills/pine-try/bin/pine-try --launch
```

4. **Never hand the owner manual UI steps** ("open panel X -> import Y -> paste this prompt"). If the owner wants to see or test a feature/demo inside `pine-try`, ask *only* for `--launch` above and say in one line that you will prepare everything as soon as the window starts.

## Driving the running `pine-try` instance

As soon as Pine reports that `--launch` is running (do **not** reply `NO_REPLY` when demo setup or a prompt is pending), take over automatically via `--status` and `--api` (both authenticate against the clone's own token in memory without printing secrets and verify `/status` so the live `~/.pine` daemon is never touched):

```bash
# Wait up to 30s for the cloned daemon and print { home, dataDir, url, ... }
.agents/skills/pine-try/bin/pine-try --status --wait 30

# Find the active agent/session in the owner's pine-try window
.agents/skills/pine-try/bin/pine-try --api GET /ui/tabs

# Complete 100% of setup (catalogs, files, model override, Design pane state)
.agents/skills/pine-try/bin/pine-try --api POST /agents/<id>/design '{"session":"<session>","open":true,"scope":"agent","workspace":"<slug>"}'
```

- **Static state / verification:** finish the entire flow automatically (including `POST /agents/<id>/prompt`).
- **Live / transient visual to observe in real time** (e.g. streaming animation, transitions): finish 100% of the upstream setup automatically so zero manual clicks remain, then leave only a **single trigger** (either one ready-to-click `bash` block calling `pine-try --api POST /agents/<id>/prompt '{"session":"<session>","prompt":"...","wait":false}'` or a one-word confirmation) so the owner starts playback once they are looking at the `pine-try` window. When that prompt invokes agent UI tools (`design`, `open_file`), the window opens the side panel automatically over SSE.
