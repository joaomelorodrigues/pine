## Summary

<!-- Short description of what changed and why. Include a compact diagram, tree, or diff sketch when it makes control flow or boundaries clearer. -->

## Evidence

> [!WARNING]
> **Not verified end-to-end yet.** Run in Pine:
> ```text
> /skill:verify-e2e <branch>
> ```

<!--
Replace the warning above with what you verified in real execution (manual check, smoke run, or
`/skill:verify-e2e`), or remove it for non-behavioral changes. When leaving it on a draft PR,
substitute `<branch>`.
- Visual (UI changes — desktop, mobile, web, TUI): follow `desktop/DESIGN.md` (and
  `desktop/AGENTS.md#shared-conversation-surfaces` for conversation UI), update Storybook stories,
  and check `pmndre` + `github-light` at 360×780 and 1280×820. Attach clean captures on fixture
  state (e.g. `### Visual evidence` via `pr-evidence`) or a 16:9 demo reel via `/skill:pr-reel`.
  Note `no-visual-change` if UI files changed only in non-visual logic. GitHub Releases and
  `npm run changelog` only include `pr-reel`-marked reels (see `docs/dev/releasing.md` for
  `changelog-ignore` / `changelog-ignore-pr`); static captures stay in the PR for review only.
  To guide or skip the automated demo reel without rendering locally, run `/skill:pr-reel-brief`
  (adds a validated `<!-- pr-reel-brief ... -->` block or `<!-- pr-reel-skip -->`).
- Checks: commands run and results (e.g. `npm run check`, `npm test`, `npm run desktop:test`).
-->

## Merge Danger

- **Door:** <!-- Two-way (easy to revert) or One-way (hard to reverse, e.g. schema/data/protocol change) -->
- **Blast Radius:** <!-- Low / Medium / High — one line on scope and potential impact -->

## Model

<!-- Required: exact AI model, version, and reasoning effort used to produce this PR (e.g. `claude-opus-4-6` (effort: high), `gpt-5.4` (effort: xhigh), optionally with the harness/tool), or `none` if written without AI. -->
<!-- Optional: clickable Pine conversation link(s) (`https://<service>/#conversation=<agent>/<session>`, private to the owner) for jumping back to the session(s) that produced this PR. -->
