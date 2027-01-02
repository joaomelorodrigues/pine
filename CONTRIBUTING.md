# Contributing to pine

Pull request creation on this repository is restricted to collaborators so review stays sustainable on a small team.

- **Bugs:** open an [Issue](https://github.com/pmndre/pine/issues).
- **Ideas, feature proposals, and changes:** start a [Discussion](https://github.com/pmndre/pine/discussions) (feel free to link a fork or branch there). Once we align on an approach, maintainers can promote it to an issue, invite you as a collaborator, or pull the change in.

For collaborators, the default branch is `next` — open pull requests against `next`.

## Guides (humans and coding agents)

`AGENTS.md` is the canonical contributor guide for both humans and coding agents (including Claude Code, Codex, and Pine — no `CLAUDE.md` is needed).

| Area | Read first |
|---|---|
| Core daemon & CLI (`src/`) | [AGENTS.md](AGENTS.md), [docs/dev/README.md](docs/dev/README.md) |
| Shared UI (`desktop/src/`) | [desktop/AGENTS.md](desktop/AGENTS.md), [shadcn skill](desktop/.agents/skills/shadcn/SKILL.md), [desktop/DESIGN.md](desktop/DESIGN.md) |
| Desktop Electron shell (`desktop/electron/`) | [desktop/AGENTS.md](desktop/AGENTS.md), [docs/dev/desktop.md](docs/dev/desktop.md) |
| Mobile (`mobile/`) | [mobile/AGENTS.md](mobile/AGENTS.md), [docs/dev/mobile.md](docs/dev/mobile.md) |
| Web client & relay (`web/`) | [web/AGENTS.md](web/AGENTS.md), [docs/dev/web.md](docs/dev/web.md) |
| Tests | [TESTS.md](TESTS.md) |

## Setup and checks

```sh
npm install
npm run check            # TypeScript check + icon drift check
npm test                 # Daemon unit/integration suite
npm run desktop:test     # Desktop pure-Node & renderer-security tests
```

Run `npm --prefix desktop run check` and `npm --prefix web run check` as well when touching `desktop/src/` (the same renderer page powers desktop, web, and mobile).

Optional contributor/agent skills pinned in `skills-lock.json` (`branchstat`, `device-reel`, `pr-evidence`, `ui-mockup`) can be restored on demand with `npm run skills:install`.

## UI changes (`desktop/src/`)

- **Start from stock shadcn.** Pine uses stock shadcn Base Nova on Base UI, Tailwind v4, and Lucide (never Radix). Read `desktop/.agents/skills/shadcn/SKILL.md` (and its `rules/`) plus [desktop/DESIGN.md](desktop/DESIGN.md) before writing UI.
- **Do not hand-edit `desktop/src/components/ui/`.** Add or update primitives via `npx shadcn@latest add <name>`. Use Pine's documented extensions (`HoverTooltip`, `Pulse`, `page-menu.tsx`, etc.) listed in [desktop/DESIGN.md](desktop/DESIGN.md#pine-extensions-over-stock-shadcn).
- **Keep shared conversation surfaces in sync.** Changes to messages or turns apply across `Conversation.tsx` (owner), `LiveShareTab.tsx` (P2P guest tab in desktop/mobile), and `GuestConversation.tsx` (shared web viewer/chat). See [desktop/AGENTS.md](desktop/AGENTS.md#shared-conversation-surfaces).
- **Verify in Storybook and disposable preview.** Add or update the relevant `*.stories.tsx` (`npm --prefix desktop run storybook`) and check both `pmndre` and `github-light` themes at `360×780` and `1280×820` per [Before approval](desktop/DESIGN.md#before-approval). Use fixture data, never personal conversations.

## Pull requests (collaborators)

- Target `next` and fill out [.github/pull_request_template.md](.github/pull_request_template.md), including `## Model` (exact AI model, version, and reasoning effort used, or `none` if written without AI).
- For visible UI changes, include clean before/after captures on fixture data.
- Read [TESTS.md](TESTS.md) before adding tests: keep changes focused and avoid browser/timing-race tests.
