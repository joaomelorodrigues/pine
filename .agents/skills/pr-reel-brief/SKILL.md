---
name: pr-reel-brief
description: Draft, validate, and attach an optional `<!-- pr-reel-brief ... -->` block (or `<!-- pr-reel-skip -->` / `<!-- pr-reel-standalone -->` marker) to a pull request so the automated PR-reel watcher knows what UI beat, surface, device, theme, or intertitle to film — without running Blender, simulators, or R2 uploads. Use when a PR author wants to guide or skip the automated demo reel for their PR.
argument-hint: "[<#PR>] [creative hints, 'skip', or 'standalone']"
---

# PR Reel Brief

Lightweight companion to [`pr-reel`](../pr-reel/SKILL.md) for PR authors (`OWNER`, `MEMBER`, `COLLABORATOR`, or configured trusted logins). Adds a validated, bounded creative brief to a PR description so the autonomous `pine-social` watcher films the right feature beat when the PR merges — no Blender, simulators, or media credentials required.

## 1. Identify the PR and scope

- Resolve the target PR: use the explicit `#PR` argument if provided, otherwise inspect the current branch (`gh pr view --json number,title,body,author,authorAssociation,url,files,baseRefName,headRefName`).
- If no PR exists yet on GitHub, read `git diff --stat origin/next...HEAD` and draft a validated block the author can paste when opening the PR.
- Inspect the PR diff/files to identify the core user-facing UI interaction ("aha moment") and whether it applies to `mobile`, `tablet`, and/or `desktop`.

## 2. Choose the right marker

- **Skip reel**: if the PR has no demonstrable UI change or the author asks to skip, insert `<!-- pr-reel-skip -->`.
- **Keep stacked PR separate**: if the author wants a stacked PR filmed on its own instead of grouped with the top PR of the branch chain, insert `<!-- pr-reel-standalone -->`.
- **Guide the reel (`<!-- pr-reel-brief ... -->`)**: include **only** keys where the author has a real preference — omit everything else so `pine-social` can rotate devices, themes, and modes across the release cleanly.

| Key | Allowed values / limits | Notes |
| --- | --- | --- |
| `surface` | `mobile` \| `tablet` \| `desktop` | Target device class (`phone`/`laptop` aliases normalized) |
| `device` | Non-banned ID from `ensure-model.mjs --list` | Infers `surface`; never use `samsung-odyssey-oled-g9`, `dell-ultrasharp`, or `google-pixel-7-pro` |
| `mode` | `3d` \| `2d` | `3d` for device showcases, `2d` for tight micro-interactions / dense text |
| `theme` | Pine theme slug (e.g. `dracula`, `tokyo-night`, `github-light`) | Dark default; use light only for light-mode PRs |
| `audio` | `auto` \| `tts` \| `sfx` \| `silent` | Optional soundtrack/voice preference |
| `title` | Plain text, `<= 32` chars | Release compilation intertitle (`cardTitle`, 2–5 words) |
| `subtitle` | Plain text, `<= 55` chars | Optional release compilation subtitle (`cardSubtitle`) |
| `focus` | Plain text, `<= 240` chars | Direct visual beat to capture (start in live app at rest -> trigger core action; no setup padding) |

Release-locked visual axes (`direction`, `look`, `lighting`, `camera`, `palette`, `backdrop`) are controlled per release for compilation homogeneity and are always ignored by the parser.

Example block:

```markdown
<!-- pr-reel-brief
surface: mobile
mode: 3d
title: Voice wake word
subtitle: Hands-free activation from idle chat
focus: Start in idle chat, trigger wake word, show listening wave then transcript
-->
```

## 3. Validate locally with `parse-pr-brief.mjs`

Always validate the drafted block before editing the PR so there are zero typos, length clamps, or rejected keys:

```bash
node -e '
import { parsePrBrief } from "./.agents/skills/pr-reel/scripts/parse-pr-brief.mjs";
const res = parsePrBrief({
  number: 0,
  author: { login: process.env.PR_AUTHOR || "abernier" },
  authorAssociation: process.env.PR_ASSOC || "COLLABORATOR",
  body: process.env.BRIEF_BLOCK,
});
console.log(JSON.stringify(res, null, 2));
if (res.warnings.length > 0 || !res.trusted) process.exit(1);
'
```

Confirm `trusted === true`, `warnings` is empty, and `hints` matches what the author asked for. To inspect allowed 3D device IDs, run `node .agents/skills/pr-reel/scripts/ensure-model.mjs --list`.

## 4. Upsert into the PR description

- Fetch the current PR body (`gh pr view <N> --json body -q .body`).
- If an existing `<!-- pr-reel-brief ... -->` block is present, replace it in place; otherwise insert the validated block at the end of `## Evidence` (or append it to the body if `## Evidence` is absent).
- Preserve all existing body text, checkboxes, manual screenshots, and `<!-- pr-reel -->` embeds untouched.
- Write via `gh pr edit <N> --body-file <tmp>` and report the final parsed `hints` JSON + PR URL concisely.
