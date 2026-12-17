---
name: pine-mockup
description: Build hi-fidelity exploratory Mobile + Desktop UI mockups of Pine Desktop features (via pinned ui-mockup) using real desktop/src components and Pine's Design canvas. Use when designing or mocking up a new Pine UI feature before implementation.
---

# Pine UI Mockup

Pine-specific adapter for [`ui-mockup`](../ui-mockup/SKILL.md): how to mount real `desktop/src/` components without a live daemon, type-check temporary entrypoints, and frame captures in Pine's Design canvas.

All generic mockup rules — rendering real app chrome, Mobile + Desktop side by side, self-contained `127.0.0.1` capture with cleanup `trap`, CDP viewport emulation (`Emulation.setDeviceMetricsOverride`), mandatory DOM verification gate, and cleanup — belong to `ui-mockup`. Follow `ui-mockup/SKILL.md` verbatim.

## 1. Restore and load `ui-mockup`

Restore the pinned `ui-mockup` skill from `skills-lock.json` if it is not installed locally yet (gitignored so it stays out of git):

```bash
[ -d .agents/skills/ui-mockup ] || npx --yes skills install --frozen-lockfile -a universal -a claude-code
```

Read `.agents/skills/ui-mockup/SKILL.md` and follow its workflow.

## 2. Pine Desktop real-app entrypoints and seeding

Mount temporary files inside `desktop/` (for example `desktop/mockup-<slug>.html` + `desktop/src/mockup-<slug>.tsx`) served by `desktop/`'s Vite dev server (`npx vite --host 127.0.0.1 --port <port> --strictPort`), and delete them when done:

- **Bridge stub (required before importing `model.ts`)**: copy the `window.pine` Proxy stub from `desktop/.storybook/preview.tsx` into an inline `<script>` in the HTML head.
- **App shell**: import real `Sidebar` and `TitleBar` from `desktop/src/App.tsx`, wrapped in `TooltipProvider` + `SidebarProvider` inside `bg-muted`, with `<html class="dark">` and `import "./index.css"`.
- **Store seeding**: follow `desktop/src/App.stories.tsx` (`store.agents`, `store.conversations` as `Map<string, Conversation[]>`, `store.tabs`, `store.dock = group(...)`, `store.focus`, `store.service`, `store.platform`, `store.titled = true`).
- **Settings screens**: derive the navigation groups directly from `NAV_GROUPS` and `LABELS` in `desktop/src/settings-index.ts`, and build pages with `Page`, `Section`, `SettingsRows`, and `FLUSH_LIST` from `desktop/src/settings-parts.tsx`.
- **Chat and approvals**: render the real `Conversation` component (`desktop/src/Conversation.tsx`) following `desktop/src/Conversation.stories.tsx` — set `tab.loaded = true`, append items via `tab.add(...)`, register pending approvals via `tab.approvals.set(req.id, tab.add({ t: "approval", req, state: "open" }))`, and expand with `tab.dockOpen = req.id`.
- **Type-check before capture**: run `(cd desktop && npm run check)` to catch store/prop mismatches before launching headless Chrome.

## 3. Design canvas and implementation hand-off

- Place Mobile + Desktop captures side by side in HTML artboards in Pine's Design workspace (`design` tool) and export at `scale: 2`.
- Style the HTML artboard wrapper via `:root` custom properties (or import `pmndre/brand`'s W3C DTCG 2025.10 `tokens/pine.{dark,light}.tokens.json` in Pine Design's **Tokens** tab for live theming and Figma Variables export) instead of hardcoded colors; keep the X-Ray diff overlay on its own orthogonal colors.
- Mockups are exploratory only: when implementing the feature, follow `desktop/AGENTS.md` and rationalize every control, spacing, and token against `desktop/DESIGN.md`.
