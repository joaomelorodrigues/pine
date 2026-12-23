---
name: pine-try
description: "Prepare and launch Pine Electron + matching daemon for any git ref or PR number against a copy-on-write clone of ~/.pine (default origin/next)."
argument-hint: "[<ref|#PR>] [--no-fetch] [--home <dir>]"
---

# Launch Pine Electron on any git ref or PR (cloned `~/.pine`)

`.agents/skills/pine-try/bin/pine-try` resolves a git ref or PR number in this repository, updates a cached worktree at `~/.cache/pine-try/worktree`, rebuilds `desktop/` only when the commit changed, and launches Electron + daemon against an isolated copy-on-write clone of `~/.pine`.

**Safety:** only run against trusted refs (e.g. `origin/next`, your own branches or reviewed PRs) — cloning `~/.pine` gives the launched instance access to its cloned config/secrets.

When the user invokes this skill with an optional ref (default: `origin/next`; accepts a branch, tag, SHA, `#123`, `pr/123`, or bare PR number) and optional flags (`--no-fetch`, `--home <dir>`):

1. Run `.agents/skills/pine-try/bin/pine-try --prepare "<ref>"` (always quote `"<ref>"` so `#` is not treated as a shell comment; omit `"<ref>"` when none is given, and forward `--no-fetch` if requested) via `bash`. This resolves/fetches the ref, updates `~/.cache/pine-try/worktree`, installs deps only when lockfiles changed, and builds `desktop/` only when the commit changed — without touching `~/.pine`.
2. Do NOT run `--launch` yourself when running inside Pine: cloning `~/.pine` requires the owner's terminal (Pine's sandbox blocks agents from reading `~/.pine`).
3. Reply concisely with the prepared commit SHA/title and a single `bash` code block so the Pine app shows the **Run** button (forward `--home <dir>` if the user passed one):

```bash
.agents/skills/pine-try/bin/pine-try --launch
```
