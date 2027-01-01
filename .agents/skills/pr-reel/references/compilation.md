# Release Compilation, `@pmndre/brand` Directions & Palette Reference

Brand title cards, N:M art directions and shared looks, wallpaper strategies, perceptual HCT palette derivation, transitions, and MP4 chapters for [`pr-reel`](../SKILL.md).

---

## 1. Default boundary & card pacing

Individual PR reels stay **title-free** (product UI from frame 0 for immediate hooks on GitHub PRs, `preview.gif`, Pine *What's new*, X thread replies, and clean composability without double cards).

Add brand title cards at **release compilation** time via `.agents/skills/pr-reel/scripts/compile-release.mjs`, `scripts/social-post.mjs --compile-titles`, or `"compile": { "titles": true, ... }` in a social plan JSON.

- **Readable title-card dwell time (transition-compensated):** cross-fades (`~0.42 s` each side) consume `~0.84 s` of every intertitle. By default (`--card-sec auto`), `compile-release.mjs` sizes each feature card adaptively from headline word count (`clamp(0.7 + words / 3.5, 1.9, 3.6) + 2 * transitionSec`, roughly `2.7–4.4 s` total) and holds intro/outro at `2.8 s` (`~2.4 s` fully opaque after a single fade). Pass `--card-sec <n>` only for an explicit fixed override (`0` skips cards).
- **Editorial intertitle copy budget (`cardTitle` + optional `cardSubtitle`):** raw PR titles often exceed the Swiss intertitle grid (`--t2`, 2–3 lines). Record a concise lowercase `cardTitle` (**2–5 words, <= 32 chars**, e.g. `dtcg tokens & theme modes`) and an optional one-line `cardSubtitle` (**<= 55 chars**, rendered in `.sub`) in `pr-reels-state.json` when shipping each PR reel. `preview-next-compilation.mjs`, `compile-release.mjs`, and `social-post.mjs` prefer `cardTitle` / `cardSubtitle` / `cardKicker` over the raw PR title, while `@pmndre/brand/cards/feature.html` applies an automatic typography fit safeguard (`__cardFitReady`) so long fallback titles shrink cleanly inside the title-safe box instead of overflowing.

---

## 2. `@pmndre/brand` consumption & N:M Directions <-> Looks

`pmndre/pine` carries **no duplicated brand snapshot**. `.agents/skills/pr-reel/scripts/brand.mjs` loads `@pmndre/brand/index.mjs` directly from:

1. Explicit `--brand-dir <path>` or `PINE_BRAND_DIR`
2. Sibling local checkout (`../brand` or `~/code/pmndre/brand`)
3. On-demand shallow cache (`~/.cache/pmndre-brand`, cloned once from `https://github.com/pmndre/brand.git`)

Pine owns only its video compilation presets and optional Cycles bridge under `.agents/skills/pr-reel/templates/cards/` (`formats.json` and `render-card.py`, which dynamically imports `studio.py` from `@pmndre/brand` when a direction supplies one). All generic HTML/CSS title card templates (`intro.html`, `feature.html`, `outro.html`, `card-base.css`) live in `@pmndre/brand/cards/` (`CARDS_DIR`) alongside `tokens/pine.css`, `fonts/`, `logos/`, and `directions/*/cards.css`.

### N:M model

- **Directions** (`@pmndre/brand/directions/<slug>/`, listed via `resolve-da.mjs --list`) define visual grammar, render pipeline (`direction.json`, `cards.css`, optional `studio.py`), default `wallpaper.source`, and compatible `looks` + `defaultLook`.
- **Shared looks** (`@pmndre/brand/looks/<slug>/`, listed via `resolve-da.mjs --list-looks`) define finish, polarity, default palette, material, curated `lighting.allowedProfiles`, wallpaper tone (`look.json`), and the `device-reel` `REEL_LOOKS` file (`<slug>.md`).
- **Palette default vs opt-in:** `/pr-reel` defaults to canonical `--palette pmndre` (keeping Poimandre brand colors intact across releases), while opt-in `--palette <slug>` / `--from-media` / `--seed` overrides via `derive-palette.mjs` remain available to tint both CSS and Cycles (`studio.py`) cards.
- **Per-release locking:** `direction` is release-scoped in `check-variety.mjs` (`lockedByRelease.direction`, cooldown `0` across releases). Recording `"direction"` + `"look"` on a release's first PR reel locks subsequent PR reels in that release, and `compile-release.mjs --history reel-performance.json --tag <vX.Y.Z>` inherits both automatically.

### End-to-end `resolve-da.mjs` workflow

```bash
# 1. Inspect canonical directions and shared looks from @pmndre/brand
node .agents/skills/pr-reel/scripts/resolve-da.mjs --list
node .agents/skills/pr-reel/scripts/resolve-da.mjs --list-looks

# 2. Apply engine + look + desktop wallpaper to brief.json and wire REEL_LOOKS + PINE_DA_*
node .agents/skills/pr-reel/scripts/resolve-da.mjs --direction swiss-flat --look basalt --apply-brief reel/<slug>/brief.json
node .agents/skills/pr-reel/scripts/resolve-da.mjs --direction swiss-flat --look basalt \
  --render-wallpaper reel/<slug>/assets/wallpaper.png --wallpaper-source auto --width 2560 --height 1600
eval "$(node .agents/skills/pr-reel/scripts/resolve-da.mjs --direction swiss-flat --look basalt --env)"
reel-brief-check reel/<slug>/brief.json

# 3. Compile release video with the same direction + look (shorthand `swiss-flat/basalt` also supported)
node .agents/skills/pr-reel/scripts/compile-release.mjs \
  --direction swiss-flat --look basalt --direction-mode full --out compiled.mp4 ...
```

**Wallpaper sources (`--wallpaper-source`):** Defaults to the active direction's `reel.wallpaper.source` (or `auto`). Options: `auto` (`--wallpaper-dir` library -> `studio.py` generator -> OS system wallpapers -> solid), `system` (OS wallpapers matched by look/palette color & polarity, skipping `Solid Colors/` and thumbnails), `generate` (opt-in `studio.py` render), `library` (`--wallpaper-dir`), `solid`.

```mermaid
block-beta
  columns 3

  block:ideation:3
    columns 3
    i1["1. Ideation (dotagents/visual-ideation)"]
    i2["Diverge in real-world context"]
    i3["Converge 2+1 + Pine Design pins"]
  end

  space down1<["lock direction + look"]>(down) space

  block:brand:3
    columns 3
    b0["2. @pmndre/brand (single source of truth)"]
    b1["directions/<slug>/\ndirection.json, cards.css, studio.py"]
    b2["looks/<slug>/\nlook.json, <slug>.md (REEL_LOOKS)"]
  end

  down2<["resolve-da.mjs"]>(down) space down3<["brand.mjs -> index.mjs"]>(down)

  block:scene3d:2
    columns 2
    s1["3a. 3D Shots (device-reel + Blender)"]
    s2["brief.json + studio.py\n+ wallpaper (auto/generate/system/library/solid)"]
  end

  block:cards2d:1
    columns 1
    c1["3b. Pine Cards & Compile\ntemplates/cards/{html,render-card.py}\ncompile-release.mjs (full Cycles / soft CSS)"]
  end

  space down4<["ffmpeg + chapters + @pmndre/brand SFX"]>(down) space

  block:publish:3
    columns 3
    p1["4. Delivery (social-post.mjs)"]
    p2["X / LinkedIn / YouTube"]
    p3["PR reel + Release compilation"]
  end
```

---

## 3. Pine card templates, polarity & video formats

- **Brand assets, card layouts & dynamic SVG logos:** Consumed directly at runtime from `@pmndre/brand` (`cards/{intro,feature,outro}.html`, `cards/card-base.css`, `tokens/pine.json`, `logos/pine-mark-*.svg` on the canonical `800×800` grid injected into `data-brand-logo` slots, `fonts/`, `directions/*/direction.json`, optional `studio.py`) — Pine passes only product copy/params (`logo=pine-mark`, `url=pine.pmnd.re`, release tag, feature titles) without duplicating brand HTML, CSS, tokens, or SVGs.
- **Dark & Light polarity (`--theme auto|dark|light`):** In `auto`, fixed-polarity directions win first; otherwise polarity contrast (double inversion) picks against measured studio backdrop luminance: bright studio `Y >= 128` -> `dark` cards, dark studio `Y < 128` -> `light` cards, static `pmndre` baseline -> `dark`.
- **Video typography & safe areas:** Type scales off the short side `S = min(W, H)` with a `>= 0.035 x S` floor so labels stay readable on mobile feeds. Safe boxes: `90%` on `16:9`, `6%` margins on `1:1` / `4:5`, and vertical organic box (`top 11.5%`, `bottom 22%`, `left 6%`, `right 12%`) on `9:16`.
- **Supported formats (`--format`):** `auto` (matches first input clip via `ffprobe`), `16:9` (`1280x720`), `16:9-hd` (`1920x1080`), `16:9-4k` (`3840x2160`), `16:10` (`1440x900`), `4:3` (`1440x1080`), `21:9` (`1680x720`), `1:1` (`1080x1080` / `720x720`), `4:5` (`1080x1350`), `9:16` (`1080x1920` / `720x1280`), or any arbitrary `WxH`.

---

## 4. Declined release palette & HCT harmony (`derive-palette.mjs`)

Powered by `abernier/material-theme-builder` & Google MCU (`QuantizerCelebi` + two-pass `Score.score` + `Hct` + `Blend.harmonize`), aligned with `pmndre/pine`'s historical MTB setup (`4a63623` / `5d55393~1`: `colorMatch: false`, studio-aligned `neutral` within `<= 12 deg` HCT of the wall `seed` + `neutralVariant`, `blend: false` semantic `customColors` `warn`/`info`/`plan`, `contrast: 0.25` for WCAG AA/AAA across Dark & Light, `--bg = surface-container-low` Dark, `--line = surface-container-high` Dark / `surface-container-highest` Light).

### Perceptual HCT harmony modes (`--harmony`)

- `auto`: `C < 10` achromatic studios -> `aligned`; `10 <= C < 42` mineral/plaster studios -> `expressive` (studio-anchored ground + M3 `H+240 deg` counterpoint accent, preventing monochrome wash-out); `C >= 42` saturated studios -> `analogous` (`+30 deg`).
- Explicit overrides: `aligned`, `analogous`, `expressive`, `split-complementary`, `complementary`, `complementary-full`, `triadic`.

### Deterministic seed cascade (`--palette auto`)

1. Explicit `--seed` (`--secondary` / `--neutral` / `--neutral-variant` / `--tertiary`)
2. Explicit `--palette <slug>` (8 canonical studio palettes, `pmndre` static baseline, or `pmndre-mtb`)
3. Explicit `--look <slug>`
4. Explicit repeatable `--from-media <path>` — pooled MCU `QuantizerCelebi` + two-pass `Score.score` over the outer 12% peripheral studio border with tone gating (`Y in [110, 235]`) and `C < 5` pale-plaster guard against MCU's `#4285f4` fallback
5. Release history (`--history reel-performance.json` matching `--tag`)
6. Input release clips' peripheral studio borders (pooled MCU fallback)
7. Static `pmndre` baseline

---

## 5. Brand-aligned transitions (`--transition`)

Zero glows, blurs, or bounces:

| Preset | Default duration | Effect |
| --- | --- | --- |
| `fade` | `0.42s` *(default)* | Quiet optical cross-fade |
| `dip` | `0.42s` | Dip through dark/light ground (`fadeblack`/`fadewhite`, zero text-over-bezel ghosting) |
| `pixel` | `0.42s` | Square-block pixel dissolve echoing Pine's `240x240` pixel wordmark |
| `wipe` | `0.36s` | Razor-straight horizontal Swiss rule wipe (`wipeleft`) |
| `cover` | `0.36s` | Flat editorial plate slide (`coverleft`) |
| `cut` | `0s` | Dry brutalist hard cut (`concat`) |

---

## 6. CLI options & standalone example

| Option (`compile-release.mjs`) | `social-post.mjs` flag | Default | Values / Notes |
| --- | --- | --- | --- |
| `--theme` | `--compile-theme` | `auto` | `auto` (fixed-polarity DA first, else polarity contrast) \| `dark` \| `light` |
| `--direction` | `--compile-direction` | `swiss-flat` (implicit) | `@pmndre/brand` slug (`swiss-flat` or `swiss-flat/basalt`), or local dir / `.css` (alias `--da`; list with `--list-directions`) |
| `--direction-mode` | `--compile-direction-mode` | `full` | `full` (Pine Cycles `render-card.py` + `@pmndre/brand` `studio.py` + enforce DA polarity/palette/transition) \| `soft` (CSS `cards.css` only; alias `--da-mode`) |
| `--look` | `--compile-look` | DA `defaultLook` or inferred | Shared look slug from `@pmndre/brand/looks/` compatible with `--direction` (`basalt`, `alabaster`, `slate`, `paper`; list with `--list-looks`) or custom look slug |
| `--format` | `--compile-format` | `auto` | `auto`, preset (`16:9`, `9:16`, `1:1`, `4:5`, ...), or `WxH` |
| `--palette` | `--compile-palette` | `pmndre` | `pmndre` (default: canonical brand colors), `auto`, `pmndre-mtb`, or opt-in studio palette slug |
| `--harmony` | `--compile-harmony` | `auto` | `auto` \| `aligned` \| `analogous` \| `expressive` \| `split-complementary` \| `complementary` \| `complementary-full` \| `triadic` |
| `--seed` | `--compile-seed` | inferred | `#rrggbb` seed (+ optional `--secondary`, `--neutral`, `--neutral-variant`, `--tertiary`) |
| `--history` | `--compile-history` | — | Path to `reel-performance.json` (used with `--tag` for `auto`) |
| `--from-media` | `plan.compile.fromMedia` | clips fallback | Repeatable image/MP4 path(s) for pooled MCU extraction |
| `--scheme` | `--compile-scheme` | `tonalSpot` | `tonalSpot` (`neutral` for `cool-concrete`), `fidelity`, `content`, `expressive`, `vibrant`, `monochrome` |
| `--contrast` | `--compile-contrast` | `0.25` | `-1.0..1.0` (`0.25` for WCAG AA+ on video cards; `0` for desktop-app parity) |
| `--color-match` | `--compile-color-match` | `false` | Off by default per `4a63623` (enabling switches to M3 `content`, dividing neutral chroma by 8) |
| `--brand-mode` | `--compile-brand-mode` | `harmonized` | `harmonized` (release-tinted accent) \| `locked` (`#5de4c7` / `#00765e`) |
| `--transition` | `--compile-transition` | DA default or `fade` | `fade` \| `dip` \| `pixel` \| `wipe` \| `cover` \| `cut` |
| `--transition-sec` | `--compile-transition-sec` | preset (`0.42`/`0.36`/`0`) | Duration in seconds (`--fade` alias) |
| `--fps` | `--fps` | `60` | Constant output framerate |
| `--brand-dir` | `PINE_BRAND_DIR` | auto-resolved | Explicit local `pmndre/brand` checkout override |

```bash
node .agents/skills/pr-reel/scripts/compile-release.mjs \
  --out release-v0.98.0.mp4 \
  --tag v0.98.0 \
  --direction swiss-flat \
  --look basalt \
  --direction-mode full \
  --format auto \
  --history reel-performance.json \
  --manifest clips.json
```

---

## 7. MP4 chapters & clickable timestamps (`{{CHAPTERS}}`)

`compile-release.mjs` embeds standard MP4 chapter metadata via `;FFMETADATA1` (`-map_chapters`):

- Chapter 1 always starts at `0:00` covering Intro + Feature 1 (never a `< 10s` standalone intro chapter, which would disable YouTube chapters).
- Chapters 2..N start at each feature's intertitle card using exact `xfade`-adjusted offsets.
- Returns `chapters`, `chaptersText`, and `youtubeChaptersEligible` (`>= 3` chapters, each `>= 10s`).
- Include `{{CHAPTERS}}` in LinkedIn or X copy inside the social plan JSON: `scripts/social-post.mjs` expands it automatically, keeping X clickable timestamps whenever they fit within the 280 weighted-char budget and stripping the placeholder cleanly otherwise. YouTube descriptions use `chaptersText` directly for native seek-bar chapters.

---

## 8. Rolling pre-release compilation preview (`preview-next-compilation.mjs`)

Preview the full upcoming release compilation (intro, feature intertitles, transitions, audio, and chapters) **before** cutting a stable release — and reuse that exact `1080p60` MP4 (or `16:9-4k` Lanczos upscale for YouTube VP9/AV1) at release time via `scripts/social-post.mjs --compiled-video` (zero double compilation).

### Priority rules (P0 oldest pending release > P1 preview > P2a compilation preview > P2b max upgrade > P3 final compilation)

1. **Ship oldest pending release first, then preview-first drain (`P0 -> P1 -> P2a -> P2b -> P3`):**
   - **P0** (oldest queued tag in `release-social-state.json.pendingReleases`, anti-starvation): pass `--social-state release-social-state.json` to `preview-next-compilation.mjs --list-pending-upgrades` and check `pendingReleasePriority`. While `state.lastSha` has not reached the oldest pending tag `<tag>` (`action: "drain-release-prs"`), cap commit triage to `lastSha..<tag>`. Once `state.lastSha` covers `<tag>`, finish all remaining `quality: "preview"` -> `quality: "max"` (`1080p60`) upgrades in `<tag>` (`action: "upgrade-max"`) and trigger social publication (`action: "publish-release"`) **before** starting any post-`<tag>` PRs on `origin/next`. Never preempt an active `pendingReleases` max upgrade when new post-release PRs merge.
   - **P1** (new unreleased PRs on `origin/next` once `pendingReleases` is empty): capture `1080p60`+, render fast `1080p30` Cycles 16-sample + GPU OIDN preview (`quality: "preview"`), publish immediately.
   - **P2a** (idle, fast & preemptible): as soon as P1 is drained and `preview-next-compilation.mjs --list-pending-upgrades --meta previews/next-compilation.mp4.meta.json --social-state release-social-state.json` reports `nextAction: "compile-preview"`, assemble a fast `720p30` compilation preview (`--allow-preview`, defaults to `16:9` `1280x720 @ 30 fps`, `--da-samples 16`) and publish it into `01-next.md` clearly labeled `preview (N P2 upgrades pending)`. Never reused at release time (`--check-reuse` rejects any `quality: "preview"` compilation or clip).
   - **P2b** (idle, preemptible for `next-draft` & frame-resumable): once the preview compilation is current (`nextAction: "upgrade-max"`), upgrade unreleased `quality: "preview"` reels one at a time to full `1080p60` Cycles 24–32 samples + GPU OIDN (`quality: "max"`). Mid-queue `preview -> max` upgrades do not trigger redundant preview recompilations.
   - **P3** (idle, preemptible): once P1 is drained and every unreleased reel is `quality: "max"` (`nextAction: "compile-final"`), run `preview-next-compilation.mjs` without `--allow-preview` (`16:9-hd` `1920x1080 @ 60 fps`) to overwrite the preview with the release-ready `max` compilation.
2. **Immediate preemption:** `preview-next-compilation.mjs` runs its Blender/ffmpeg worker in a detached process group recorded in `--lock <path>` (kept strictly separate from the PR-reel lock and release hard-gate). Whenever a new eligible PR lands (or a release starts), cancel any in-flight compilation immediately:
   ```bash
   node .agents/skills/pr-reel/scripts/preview-next-compilation.mjs --cancel --lock next-compilation.lock
   ```
   Cancellation sends `SIGTERM` (then `SIGKILL`) to the worker's process group, cleans its temp directory, and removes the lockfile in under two seconds.

### Compile, publish preview & verify release reuse

```bash
# 0. Inspect idle nextAction ("compile-preview" | "upgrade-max" | "compile-final" | "idle")
node .agents/skills/pr-reel/scripts/preview-next-compilation.mjs \
  --list-pending-upgrades \
  --meta previews/next-compilation.mp4.meta.json \
  --state pr-reels-state.json \
  --perf-db reel-performance.json \
  --repo-dir .

# 1a. P2a fast 720p30 preview compilation (when P1 is idle and P2b upgrades remain)
node .agents/skills/pr-reel/scripts/preview-next-compilation.mjs \
  --allow-preview \
  --state pr-reels-state.json \
  --perf-db reel-performance.json \
  --repo-dir . \
  --out previews/next-compilation.mp4 \
  --lock next-compilation.lock

# 1b. P3 final 1080p60 release-ready compilation (once all unreleased reels are quality=max)
node .agents/skills/pr-reel/scripts/preview-next-compilation.mjs \
  --state pr-reels-state.json \
  --perf-db reel-performance.json \
  --repo-dir . \
  --out previews/next-compilation.mp4 \
  --lock next-compilation.lock

# 2. Generate canonical 01-next.md preview block (clickable GIF -> 1080p60 MP4 + chapters)
node .agents/skills/pr-reel/scripts/preview-next-compilation.mjs \
  --markdown \
  --meta previews/next-compilation.mp4.meta.json \
  --gif-url "<raw-gif-url>" \
  --mp4-url "<raw-mp4-url>" \
  --gist-url "<rolling-preview-gist-url>"

# 3. At release time: verify exact match (tag, PR order, direction/look, clip fingerprints)
node .agents/skills/pr-reel/scripts/preview-next-compilation.mjs \
  --check-reuse \
  --meta previews/next-compilation.mp4.meta.json \
  --tag v0.99.0 \
  --prs 574,571 \
  --direction swiss-flat/basalt \
  --palette pmndre \
  --format 16:9-hd \
  --fps 60 \
  --state pr-reels-state.json
```

If `--check-reuse` exits `0`, pass `--compiled-video previews/next-compilation.mp4` directly to `scripts/social-post.mjs` (which loads `previews/next-compilation.mp4.chapters.json` natively). Any tag change, PR addition/removal, direction change, or clip refilm invalidates the fingerprint and falls back to a fresh compile.

