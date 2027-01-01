# Working on pine's desktop app

Before you change or review anything under `src/`, read the shadcn skill
(`.agents/skills/shadcn/SKILL.md` and every file in its `rules/`), then [DESIGN.md](DESIGN.md).
The skill explains shadcn. **DESIGN.md is the single source of truth for Pine's shared renderer.**

Name the matching control and context before you edit. For a visible change, follow
[Before approval](DESIGN.md#before-approval) and include the comparison in the review. If a story,
an audit or a nearby screen disagrees, follow the guide and flag the mismatch. Record an approved
exception in `DESIGN.md`, not here.

@.agents/skills/shadcn/SKILL.md
@DESIGN.md

Run `npm install` in `desktop/` once before running scripts directly in `desktop/` (root `npm run desktop`, `desktop:test`, and `desktop:pack` run it automatically when `desktop/node_modules` is missing).

## Commands

| Command | What it does |
|---|---|
| `npm run desktop` (root) / `npm run dev` (here) | Build and open the Electron app (`dev` reloads on edit). On macOS, launches a locally signed `Pine` copy (`scripts/dev-electron.mjs`, cached in `node_modules/.cache/pine-dev`). |
| `npm run check` | Type check (`tsc --noEmit`). |
| `npm test` / `npm run test:unit` | Pure-Node unit and renderer-security tests (`test/*.test.ts`). No build, no Electron window, no browser (~5 s). Run after changing `desktop/`, `src/http.ts`, or `src/owner.ts`. |
| `npm run dev:preview` / `dev:preview:home` | Use `dev:preview` for UI review. It runs a throwaway pine in a normal browser. `dev:preview:home` uses the owner's `~/.pine`, not a fixture. |
| `npm run storybook` | Component stories at port 6006 (`*.stories.tsx`; toolbar covers themes + 360/1280 widths). For visible UI changes under `src/`, add or update the story that exercises the part, including its host story when needed. |
| `npm run desktop:pack` (root) + `node desktop/scripts/smoke.mjs` | Pack `Pine.app` / unpacked folder (`--dist` for AppImage/deb/NSIS) and run headless bundle verification (`node-pty`, `node-datachannel`, bundled Node & daemon, `codesign`). No Electron window, no Playwright. |

## Layout

- `electron/` — Main process (window, daemon token, `pine service`, `pine` CLI installer, updates, terminal PTY, embedded `WebContentsView` browser host; thin Remote Access proxy to daemon-hosted `src/access/`).
- `src/` — Renderer page (React, Tailwind v4, shadcn on Base UI, Streamdown for markdown, lucide icons, `usehooks-ts`).
- `test/` — `*.test.ts` (main/pure & renderer security unit tests). Read root [TESTS.md](../TESTS.md) first: do not add new tests unless explicitly asked or for a security boundary; no Electron window, browser, UI, or timing/promise-race tests.
- `scripts/` — Build, test, preview, pack, smoke, update feed.

When adding a daemon media or download route, register it in three places: daemon handler (`src/http.ts`), main-process allowlist (`electron/daemon.ts` `MEDIA` / `DOWNLOAD`), and renderer URL factory (`src/lib/media-urls.ts`, re-exported via `src/api.ts`). `test/daemon.test.ts` enforces `media.*` <-> `MEDIA` parity.

## Shared conversation surfaces

Features that touch messages, turns, or transcript controls must check all three conversation renderers (and daemon-side `src/shares.ts` / `src/remote-shares.ts` when state syncs over P2P shares):

| Surface | File | Role |
|---|---|---|
| Owner conversation | `src/Conversation.tsx` | Primary desktop, web, and mobile conversation view |
| Live P2P guest tab | `src/LiveShareTab.tsx` | Shared conversation hosted on another Pine (`viewer` or `chat` mode inside Pine) |
| Web guest view | `src/GuestConversation.tsx` | Sandboxed web share iframe (`viewer` or `chat` mode in the browser client) |

## Further reading

- [docs/dev/desktop.md](../docs/dev/desktop.md) — Packing, signing, updates, layout, page drawing, stories.
- [docs/dev/invariants.md](../docs/dev/invariants.md) — Rule 8 (embedded browser), Rule 10 (renderer isolation, Streamdown `CLEAN`/links/images, `view-frame` sandbox, terminal Run button, preview bridge, browser access), Rule 14 (views & boards).
- [docs/dev/testing.md](../docs/dev/testing.md) — Test harnesses, stand-ins, and test-only env vars.
- [docs/references/desktop.md](../docs/references/desktop.md) — Owner-facing docs.
