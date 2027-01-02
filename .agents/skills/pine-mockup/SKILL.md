---
name: pine-mockup
description: Build hi-fidelity exploratory Mobile + Desktop UI mockups of Pine Desktop features (via pinned ui-mockup) using real desktop/src components and Pine's Design canvas. Use when designing or mocking up a new Pine UI feature before implementation.
---

# Pine UI Mockup

Pine-specific adapter for [`ui-mockup`](../ui-mockup/SKILL.md): mount real `desktop/src/` components without a live daemon, type-check temporary entrypoints, capture live HTML+CSS snapshots with `xray-artboard snapshot`, and iterate in Pine's Design canvas.

All generic mockup rules — rendering real app chrome, `xray-artboard snapshot` capture, Mobile + Desktop viewports, self-contained `127.0.0.1` capture with cleanup `trap`, mandatory DOM verification gate, X-Ray diff overlay, and cleanup — belong to `ui-mockup`. Follow `ui-mockup/SKILL.md` verbatim.

## 1. Restore and load `ui-mockup`

Restore the pinned `ui-mockup` skill from `skills-lock.json` if it is not installed locally yet (gitignored so it stays out of git):

```bash
[ -d .agents/skills/ui-mockup ] || npx --yes skills install --frozen-lockfile -a universal
```

Read `.agents/skills/ui-mockup/SKILL.md` and follow its workflow.

## 2. Mount real Pine Desktop entrypoints

Read [desktop/DESIGN.md](../../../desktop/DESIGN.md) before composing screens (especially *Stock is the design*, *In-flow over modals*, and *Settings and Manual*).

Create temporary files inside `desktop/` (for example `desktop/mockup-<slug>.html` + `desktop/src/mockup-<slug>.tsx`) served by `desktop/`'s Vite dev server, and delete them when done:

- **Bridge stub (required before importing `model.ts`)**: copy the `window.pine` Proxy stub from `desktop/.storybook/preview.tsx` into an inline `<script>` in `<head>`.
- **Inline favicon**: include `<link rel="icon" href="data:," />` in `<head>` so headless Chromium does not log a `/favicon.ico` 404 against the DOM verification gate.
- **App shell and theme**: use `<html class="dark">` and `import "./index.css"`. Import real `Sidebar` and `TitleBar` from `desktop/src/App.tsx`, wrapped in `TooltipProvider` + `SidebarProvider` inside `bg-muted`.
- **Store seeding**: follow `desktop/src/App.stories.tsx` (`store.agents`, `store.conversations` as `Map<string, Conversation[]>`, `store.tabs`, `store.dock = group(...)`, `store.focus`, `store.service`, `store.platform`, `store.titled = true`).
- **Settings screens**: derive navigation groups from `NAV_GROUPS` and `LABELS` in `desktop/src/settings-index.ts`, and build pages with `Page`, `Section`, `SettingsRows`, and `FLUSH_LIST` from `desktop/src/settings-parts.tsx`.
- **Chat and approvals**: render the real `Conversation` component (`desktop/src/Conversation.tsx`) following `desktop/src/Conversation.stories.tsx` — set `tab.loaded = true`, append items via `tab.add(...)`, register pending approvals via `tab.approvals.set(req.id, tab.add({ t: "approval", req, state: "open" }))`, and expand with `tab.dockOpen = req.id`.
- **Type-check before capture**: run `(cd desktop && npm run check)` before launching Vite and headless Chrome.

## 3. Capture live HTML+CSS into a Pine Design workspace

Default output is live editable HTML+CSS produced by `xray-artboard snapshot` directly into a Pine Design workspace folder (use `design` `list` first to resolve the conversation's session-scoped workspace path, or capture to a scratch folder and copy in):

| Output file | Role in Pine Design |
|---|---|
| `theme.css` | Single shared compiled stylesheet with Pine (`--bg`, `--surface`, `--text`, `--brand`, ...) and shadcn (`--background`, `--card`, `--primary`, ...) `:root` tokens, plus optional `.light` overrides via `extraThemes` |
| `mobile.html` (`390x790`) | Thin editable Mobile artboard with `<meta name="pine-artboard">`, zero `<script>` tags, linked to `./theme.css` |
| `desktop.html` (`1200x820`) | Thin editable Desktop artboard sharing the exact same `./theme.css` |
| `xray.css` (optional) | Non-destructive X-Ray diff overlay (`new` / `modified`) generated when `xray` selectors match; toggleable via `html[data-xray-off]` |

Because `desktop/src/index.css` defaults `:root` to Pine's dark theme (`pmndre`), add an `extraThemes` block for `.light` in `spec.json` when you want a Light/Dark mode switcher in Pine Design:

```json
{
  "screens": [
    {
      "name": "settings",
      "label": "Settings",
      "url": "http://127.0.0.1:4173/mockup-settings.html",
      "waitSelector": "[data-ready='true']",
      "xray": [
        { "selector": "[data-xray-target='cta']", "kind": "new", "note": "sync" }
      ]
    }
  ],
  "extraThemes": [
    {
      "selector": ".light",
      "tokens": {
        "--bg": "#f6f8fb",
        "--surface": "#ffffff",
        "--raised": "#eef2f7",
        "--sunk": "#e6ebf2",
        "--line": "#d5dce6",
        "--text": "#171922",
        "--text-muted": "#525b70",
        "--brand": "#0d9488",
        "--on-accent": "#ffffff"
      }
    }
  ]
}
```

Start Vite and run `xray-artboard snapshot` in one shell command with `exec` + an `EXIT` trap so Vite never leaks:

```bash
(cd desktop && exec ./node_modules/.bin/vite --host 127.0.0.1 --port "$PORT" --strictPort) &
VPID=$!
trap 'kill "$VPID" 2>/dev/null || true; wait "$VPID" 2>/dev/null || true' EXIT
```

## 4. Open, iterate, and export in Pine Design

Open the captured frames side by side with the `design` tool (`action: "open"`, `workspace: "<slug>"`, `files: ["mobile.html", "desktop.html"]`):

- **0ms synchronized token and mode editing**: Pine Design reads `:root` and `.light` from `theme.css` in the **Tokens** tab. Switching `Default` / `Light` or editing any Pine/shadcn token (such as `--brand`) persists to `theme.css` and updates both Mobile and Desktop frames immediately.
- **Direct Style, Layers, and `var(--token)` binding**: select any real shadcn element on the canvas or in **Layers** to edit styles, bind CSS properties to `var(--token)` via the token picker, or import/export W3C DTCG 2025.10 tokens (`pmndre/brand`'s `tokens/pine.{dark,light}.tokens.json`).
- **DOM pins**: collect owner feedback directly on elements via Design pins, then clear resolved pins with `design` `clear_pins`.
- **2x PNG export for PRs**: export finalized frames at `scale: 2` (`design` `export`, `format: "png"`, `scale: 2`) for [`pr-evidence`](../pr-evidence/SKILL.md) under PR `## Evidence`.

## 5. Cleanup and hand-off

- Delete every temporary `desktop/mockup-*.html`, `desktop/src/mockup-*.tsx`, and `.scratch/` capture file; confirm `git status --short` is clean and no Vite or Chrome process remains running.
- Mockups are exploratory only: when implementing the feature, follow `desktop/AGENTS.md` and rationalize every control, spacing, and token against `desktop/DESIGN.md`.
