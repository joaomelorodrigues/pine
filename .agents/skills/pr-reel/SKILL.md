---
name: pr-reel
description: Record a short demo reel of a Pine feature (2D or 3D via pinned device-reel) for a pull request description and release changelog. Use when a contributor asks for a PR demo video, mini-reel, or animated showcase of a UI change.
argument-hint: "--pr <N> [--direction <slug|slug/look|path>] [--look <slug>] [--lighting <slug>] [--camera <slug>] [--direction-mode <full|soft>] [--wallpaper-source <auto|generate|system|library|solid>] [--wallpaper-dir <dir>] [--resolution <3840x2160|1920x1080|1280x720>] [--fps <60|30>] [--audio <auto|none|capture|sfx|capture+sfx>] [--mode <3d|2d>] [--device <id>] [--theme <name>]"
---

# Pine PR Reel

Pine-specific adapter for [`device-reel`](../device-reel/SKILL.md): captures Pine on throwaway state, consumes canonical brand directions/looks/audio from `@pmndre/brand`, and attaches finished reels to pull requests via `<!-- pr-reel -->` markers for `scripts/changelog.mjs`.

All film mechanics — brief (`brief.json`), look resolution (`reel-looks`), human gates, legibility checks, rendering (`reel-render-shot`), and assembly (`reel-assemble`) — belong to `device-reel`. Follow `device-reel/SKILL.md` verbatim rather than overriding its workflow.

## Responsibility boundary

| Layer | Owner | Owns |
| --- | --- | --- |
| Brand primitives | [`pmndre/brand`](https://github.com/pmndre/brand) (`@pmndre/brand`) | Logos, fonts, CSS tokens, SFX kit, N:M `directions/` (`direction.json`, `cards.css`, `studio.py`), shared `looks/` (`look.json`, `<slug>.md`), ESM API (`index.mjs`) |
| Pine video adapter | `.agents/skills/pr-reel/` | Capture harnesses, 3D model catalog, anti-repetition variety gate, Pine card templates (`intro/feature/outro.html`, `render-card.py`), `compile-release.mjs`, `resolve-da.mjs`, PR/gallery conventions |
| Film engine | `.agents/skills/device-reel/` | Brief checks, Blender shot rendering, contact sheets, and ffmpeg assembly |

`scripts/brand.mjs` resolves `@pmndre/brand` automatically with zero duplicated snapshots in `pmndre/pine`: `--brand-dir` -> `PINE_BRAND_DIR` -> sibling `../brand` / `~/code/pmndre/brand` -> on-demand shallow cache `~/.cache/pmndre-brand`.

## 1. Setup `device-reel`

Restore the pinned `device-reel` skill from `skills-lock.json` if it is not installed locally (gitignored):

```bash
[ -d .agents/skills/device-reel ] || npx --yes skills install --frozen-lockfile -a universal -a claude-code
```

Work inside `<repo>/reel/<slug>/` (gitignored by `/reel/`). `device-reel` commands live in `.agents/skills/device-reel/bin/` (`reel-doctor`, `reel-config`, `reel-looks`, `reel-brief-check`, `reel-contact-sheet`, `reel-render-shot`, `reel-assemble`).

## 2. Brief & variety rules

Choose mode, devices, direction/look, and theme to fit the feature rather than repeating one template:

- **3D vs 2D mix:** ~2/3 crisp **3D** (multi-pane desktop, layouts, mobile/tablet, full workflows) and ~1/3 **2D** (`reel-assemble --stage edit` for tight micro-interactions, dense text/hovercards, tooltips).
- **Output defaults:** `--resolution 3840x2160` (4K for high-bitrate YouTube VP9/AV1), `--fps 60` end-to-end (capture, `brief.json`, `cuts.json`, Blender, compilation), `--audio auto` (real app/TTS audio and/or `@pmndre/brand` SFX). Duration: `6-10 s` single-beat, `11-13 s` multi-step workflows.
- **UI-first tight framing:** Active UI fills **~75-90%+** of the frame so text reads on mobile feeds. Keep one bezel edge/corner + thin studio sliver (~8-12%) + real OS chrome — never pull back to show the full chassis, stand, keyboard, or large walls.
- **Per-release device mix (start with `mobile`):** Balance `mobile`, `tablet`, and `desktop` across each release rather than defaulting cross-platform UI to desktop. Start every release on a phone (`iphone-17-pro`, `galaxy-s25-ultra`, `galaxy-z-fold-7`, `galaxy-z-flip-7`) unless the first PR is strictly desktop-only (then take `mobile` on the next compatible PR), and cover tablets (`ipad-pro-13-m4`, `galaxy-tab-s8-ultra`) and desktops (`macbook-pro-16`, `dell-xps-laptop`, `lenovo-thinkpad-t14`, `apple-studio-display`, `apple-pro-display-xdr`) while rotating brands and form factors. Avoid ultrawides (`samsung-odyssey-oled-g9`, `dell-ultrasharp`) and retired phones (`google-pixel-7-pro`).
- **Per-release direction, studio, lighting & camera lock:** All PR reels targeting the same release share one locked `direction`, canonical brand palette (`palette: "pmndre"` by default — Poimandre brand colors, exempt from cross-release cooldown; opt-in chromatic families `warm-ochre`, `nordic-blue`, `sage-mineral`, `dusty-rose`, `teal-ceramic`, `lavender-stone`, `olive-brass`, `cool-concrete` and `--from-media` / `--seed` remain available for manual experiments), studio backdrop (`look`, `surface`, `backdrop` — chosen `@pmndre/brand` look), canonical studio lighting profile (`lighting` — one of `layered-gradient-scrim`, `darkfield-rim-hero`, `swiss-industrial-tabletop`, `architectural-chiaroscuro`, `north-window-editorial`), and iconic camera+lens optical profile (`camera` — one of `alexa35-master-macro`, `hasselblad-xcd-120-macro`, `leica-apo-75`, `cooke-s4-vision3`). Record `"palette"`, `"lighting"`, and `"camera"` as release-locked fields in `pr-reels-state.json` and `brief.json`: wire `"lighting"` through `studio.setup_world_and_light(..., lighting_profile=...)` / `reel.lighting.apply_lighting_profile(...)` alongside `configure_screen_material` (for glare-safe dark-UI screens), and wire `"camera"` through `apply_camera_profile` in `reel.camera.py` + `reel-assemble --camera <slug>` (pure physical optics/film finish; `cameraMove` stays per-reel). On a new release, keep `"palette": "pmndre"` by default and rotate to an off-cooldown `lighting` profile compatible with the look (`@pmndre/brand` `look.lighting.allowedProfiles`, falling back by polarity: dark `basalt`/`slate` disallows `swiss-industrial-tabletop`, light `alabaster`/`paper` disallows `darkfield-rim-hero`) and an off-cooldown `camera` profile.
- **Pine UI theme:** Prefer dark themes (`tokyo-night`, `catppuccin-mocha`, `dracula`, `nord`, `gruvbox-dark`, `rose-pine`, `kanagawa`, `one-dark-pro`), varying across consecutive PRs; use light themes only for light-mode PRs.
- **Mandatory variety gate (`check-variety.mjs`):** Before locking `brief.json`, inspect locked release state and validate your candidate:

```bash
node .agents/skills/pr-reel/scripts/check-variety.mjs \
  --history <state-or-perf.json> --release <vX.Y.Z> [--look <slug>] --show

node .agents/skills/pr-reel/scripts/check-variety.mjs \
  --history <state-or-perf.json> --release <vX.Y.Z> \
  --surfaces mobile,tablet,desktop --candidate '<json>'
```

  - Exits non-zero on any cooldown, look-compatibility, or device-mix violation.
  - Retired reels (`status: "retired"`) are excluded automatically. Pass `--ignore-pr <N>` when refilming an unreleased PR `#<N>`.
  - Default cooldowns: `direction` 0 releases (locked within same release), `palette` 0 releases for canonical `"pmndre"` / 4 releases for opt-in chromatic families (locked within same release), `look` 6 releases, `surface`/`backdrop` 3 releases, `lighting` 2 releases (locked within same release; canonical profile validated against `@pmndre/brand` `look.lighting.allowedProfiles` / look polarity; optional on historical entries), `camera` 2 releases (locked within same release; optional on historical entries), `device` 4 reels, `theme` 4 reels, `brand` 2 reels, `formFactor` 1 reel, `polarity` unlimited dark / max 2 consecutive light, `mode` never 2 consecutive `2d`, all other keys (including per-reel `cameraMove`) 3.

## 3. End-to-end workflow

1. **Resolve art direction & look** (`@pmndre/brand` N:M registry):
   ```bash
   node .agents/skills/pr-reel/scripts/resolve-da.mjs --list
   node .agents/skills/pr-reel/scripts/resolve-da.mjs --list-looks
   node .agents/skills/pr-reel/scripts/resolve-da.mjs --direction sculptural --look basalt --apply-brief reel/<slug>/brief.json
   eval "$(node .agents/skills/pr-reel/scripts/resolve-da.mjs --direction sculptural --look basalt --env)"
   ```
   Full direction, wallpaper, and palette details: [references/compilation.md](references/compilation.md).

2. **Capture Pine & fetch 3D hardware model**:
   - Capture on throwaway state only (Desktop preview/Electron via `pine-driver`, headless iOS/iPadOS Simulator, headless Android Emulator, or Web/TUI) and fetch verified `.glb` models via `scripts/ensure-model.mjs`.
   - Full capture recipes, animation stepping, audio/SFX rules, and 3D shader rules: [references/capture.md](references/capture.md).

3. **Render & assemble (`device-reel`)**:
   - Follow `.agents/skills/device-reel/SKILL.md` (`reel-brief-check`, `reel-render-shot`, `reel-contact-sheet`, `reel-assemble --camera <slug>`), wiring the release's locked studio lighting profile (`brief.json` `"lighting"`, `studio.setup_world_and_light(..., lighting_profile=...)` / `reel.lighting.apply_lighting_profile(...)`, and `configure_screen_material`) and optical camera profile (`brief.json` `"camera"`, `reel.camera.py` `apply_camera_profile`).
   - Individual PR reels stay **title-free** (product UI from frame 0).

4. **Run the mandatory post-render QA gate**:
   - Inspect `sheet.jpg` plus **>= 2 full-resolution frames** extracted from the final `<slug>.mp4`, and verify `ffprobe` / size / `preview.gif < 5 MB`.
   - Full checklist: [references/qa-and-gallery.md](references/qa-and-gallery.md).

5. **Attach to the PR, update the gallery, and reconcile**:
   - Host MP4 + thumbnail on a GitHub Gist, wrap the embed in `<!-- pr-reel --> ... <!-- /pr-reel -->` under `## Screenshots`, log to the shared gallery Gist if maintained, and retire/refilm superseded unreleased reels before tagging.
   - Full embed, gallery schema, and reconciliation spec: [references/qa-and-gallery.md](references/qa-and-gallery.md).

## 4. Release compilation (title cards & chapters)

At release time, compile individual PR reels with Pine brand intro, feature intertitles, outro, declined palette, transitions, and MP4 chapters via `scripts/compile-release.mjs` (or `scripts/social-post.mjs --compile-titles`):

```bash
node .agents/skills/pr-reel/scripts/compile-release.mjs \
  --direction sculptural --look basalt --direction-mode full \
  --out release-v0.98.0.mp4 --tag v0.98.0 --manifest clips.json
```

Full flags, `@pmndre/brand` N:M registry, wallpaper strategies, HCT palette derivation, and MP4 chapters: [references/compilation.md](references/compilation.md).

## Reference files

| File | Contents |
| --- | --- |
| [references/capture.md](references/capture.md) | Desktop (`pine-driver` preview & headless Electron), headless iOS/iPadOS Simulator, headless Android Emulator, Web/TUI, 3D models (`ensure-model.mjs`), and `@pmndre/brand` audio/SFX |
| [references/qa-and-gallery.md](references/qa-and-gallery.md) | Mandatory visual & `ffprobe` QA gate, PR `## Screenshots` attachment, shared Gist gallery spec & parameter table, intra-release retire/refilm reconciliation |
| [references/compilation.md](references/compilation.md) | `compile-release.mjs` CLI & `social-post.mjs` flags, `@pmndre/brand` N:M directions/looks & `resolve-da.mjs`, wallpaper sources, `derive-palette.mjs` / HCT harmony, transitions, MP4 chapters & `{{CHAPTERS}}` |
