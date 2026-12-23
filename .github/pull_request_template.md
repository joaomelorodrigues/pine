## Summary

<!-- Short description of what changed and why. Include a compact diagram, tree, or diff sketch when it makes control flow or boundaries clearer. -->

## Evidence

> [!WARNING]
> **Not verified end-to-end yet.**
> - Try locally: `.agents/skills/pine-try/bin/pine-try <branch>`
> - Agent proof: `/skill:verify-e2e` (or prompt: `Verify this PR end-to-end in .scratch/ per TESTS.md, replace this warning in ## Evidence, and delete the scratch script.`)

<!--
Replace the warning above with what you verified in real execution (manual check, smoke run, or
`/skill:verify-e2e`), or remove it for non-behavioral changes. When leaving it on a draft PR,
substitute `<branch>` (or adapt/omit the `Try locally` line for non-Desktop changes).
- Visual (UI changes — desktop, mobile, web, TUI): follow `desktop/DESIGN.md` (and
  `desktop/AGENTS.md#shared-conversation-surfaces` for conversation UI), update Storybook stories,
  and check `pmndre` + `github-light` at 360×780 and 1280×820. Attach clean captures on fixture
  state (e.g. `### Visual evidence` via `pr-evidence`) or a 16:9 demo reel via `/skill:pr-reel`.
  Note `no-visual-change` if UI files changed only in non-visual logic. GitHub Releases and
  `npm run changelog` only include `pr-reel`-marked reels (see `docs/dev/releasing.md` for
  `changelog-ignore` / `changelog-ignore-pr`); static captures stay in the PR for review only.
- Checks: commands run and results (e.g. `npm run check`, `npm test`, `npm run desktop:test`).
-->

## Merge Danger

- **Door:** <!-- Two-way (easy to revert) or One-way (hard to reverse, e.g. schema/data/protocol change) -->
- **Blast Radius:** <!-- Low / Medium / High — one line on scope and potential impact -->
