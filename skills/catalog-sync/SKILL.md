---
name: catalog-sync
description: "Pull upstream updates (agent-assisted 3-way merge) or push reusable local improvements back as an upstream PR for a catalog-installed Pine agent using origin.json and origin-base/. Use when checking for updates, merging upstream catalog changes, or contributing local agent improvements back to a catalog repository."
argument-hint: "[status|pull|push] [agent-id]"
---

# Catalog Sync

Keep a catalog-installed Pine agent aligned with its upstream repository in both directions without losing local customizations or leaking personal data.

Use the `catalog_sync` tool (in `pine_other`). Never try to read `origin.json` or `origin-base/` directly inside Pine's home directory.

## 1. Status

Inspect what changed locally vs upstream since installation:

1. Call `catalog_sync` with `op: "status"`, `refresh: true` (pass `agent: "<id>"` if you are `main` checking another agent).
2. Summarize cleanly for the owner:
   - Origin (`catalog`, `plugin`, `source`, current `commit` vs `upstreamCommit`).
   - File states: `upstream-only` (clean pull), `local-only` (push candidate), `both-modified` (3-way merge needed), `added-upstream`, `deleted-upstream`.
   - Any `untrackedWorkspaceFiles` that look like reusable runbooks or scripts (never `MEMORY.md`).

## 2. Pull (update from upstream)

Apply upstream updates while preserving the owner's local edits:

1. Call `catalog_sync` with `op: "status"`, `refresh: true`, `diff: true`.
2. If `upToDate` is true and no upstream diffs exist, tell the owner and stop.
3. For every `both-modified` file, call `catalog_sync` with `op: "status"`, `contents: true`, `files: [...]` to read `baseContent`, `localContent`, and `upstreamContent`.
4. Draft a clean 3-way merge for each changed file:
   - Keep the owner's local preferences, wording, and customizations.
   - Fold in upstream fixes, new sections, and template improvements.
   - Note any metadata changes (`agent-template.json`, `mcp.json`, `skills/`). Remember automations remain disabled unless the owner explicitly enables them.
5. **Mandatory owner approval**: show the exact proposed diffs (or concise per-file summary + full diffs) and wait for explicit owner approval before editing any workspace file.
6. After approval:
   - Apply the approved edits to workspace files (`edit`/`write`).
   - Call `catalog_sync` with `op: "advance_base"` (add `syncSkills: true` if `skills/` changed upstream) so `origin.json` and `origin-base/` advance to the new upstream commit.

## 3. Push (contribute local improvements upstream as a PR)

Turn reusable local improvements into a clean, secret-free PR on the upstream catalog repository:

1. Call `catalog_sync` with `op: "status"`, `diff: true` to inspect `base -> local` changes.
2. **Classify every hunk before staging or editing any repo**:
   - **Include**: generic bug fixes, workflow improvements, clearer instructions, reusable skills/runbooks.
   - **Exclude (always keep local-only)**: `MEMORY.md`, `.env`, tokens/secrets, personal handles/emails/paths/machines/devices, private repo or project specifics.
   - **Templatize**: replace local values with `${ENV_VAR}` placeholders matching `agent-template.json`'s `requiredEnv` (update `requiredEnv` if introducing a new placeholder).
3. Stage and validate:
   - To generate a clean, normalized, secret-scanned bundle copy inside your workspace, call `catalog_sync` with `op: "stage_upstream"`, `outDir: "<workspace-dir>"`, `files: [...]` (or edit the staged files to remove personal hunks before copying into the repo).
   - Clone or open a clean branch of the upstream catalog repository (`origin.source`; fork first if you lack push access).
   - Apply only the generalized, approved changes under the agent's folder in the catalog repo.
4. Run all checks before proposing the PR:
   - Verify zero secrets, tokens, personal handles, absolute home paths, or `MEMORY.md` appear in `git diff`.
   - If the catalog repo provides a validator (e.g. `node scripts/validate.mjs`), run it and confirm zero errors.
   - Run `pine agent validate <agent-dir>` if available in PATH.
5. **Mandatory owner approval**: present the exact `git diff`, branch name, and proposed PR title/body, and wait for explicit owner confirmation before running `git push` or `gh pr create`.
