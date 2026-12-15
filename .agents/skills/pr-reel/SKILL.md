---
name: pr-reel
description: Record a short demo reel of a Pine feature (2D or 3D via pinned device-reel) for a pull request description and release changelog. Use when a contributor asks for a PR demo video, mini-reel, or animated showcase of a UI change.
---

# Pine PR Reel

Pine-specific adapter for [`device-reel`](../device-reel/SKILL.md): how to capture Pine on throwaway state, optional Pine looks and assets, and how to attach the finished reel to a PR with `<!-- pr-reel -->` markers so `scripts/changelog.mjs` picks it up in GitHub Releases and `CHANGELOG.md`.

All film mechanics — brief (`brief.json`), look resolution (`reel-looks`), human gates, legibility checks, rendering (`reel-render-shot`), and assembly (`reel-assemble`) — belong to `device-reel`. Follow `device-reel/SKILL.md` verbatim rather than overriding its workflow or hardcoding a single look, device, or camera rig.

## 1. Restore and load `device-reel`

Restore the pinned `device-reel` skill from `skills-lock.json` if it is not installed locally yet (gitignored so it stays out of git):

```bash
[ -d .agents/skills/device-reel ] || npx --yes skills install --frozen-lockfile -a universal -a claude-code
```

Read `.agents/skills/device-reel/SKILL.md` and run its workflow in `<repo>/reel/<slug>/` (gitignored by `/reel/`). Its commands live in `.agents/skills/device-reel/bin/` (`reel-doctor`, `reel-config`, `reel-looks`, `reel-brief-check`, `reel-contact-sheet`, `reel-render-shot`, `reel-assemble`).

## 2. Brief choices for Pine PRs

During `device-reel`'s brief step, choose mode, devices, look, and theme to fit the feature rather than repeating one template across PRs:

- **3D & 2D mix & pacing:** Use both **3D** (Blender with a curated device model from the catalog below) and crisp **2D** (`reel-assemble --stage edit`) to keep PR galleries and feeds varied. Prefer crisp **3D** (~2/3 of reels, with subtle, restrained screen reflections that never obscure the UI) for multi-pane desktop showcases, layouts, mobile/tablet, or full workflows, and reserve **2D** (~1/3 of reels) for tight micro-interactions, dense text/hovercards, or tooltips where 3D adds no value. Match duration to complexity: `6–10 s` for single-beat demos, and **`11–13 s`** for multi-step workflows (e.g. prompt -> tool call -> pane reveal -> edit -> preview -> save) so every beat reads comfortably without rushing.
- **UI/feature-first tight framing (the star is the app/feature, NOT the device or room):** Frame close enough that the active UI feature, panel, popover, or dialog fills **~75–90%+ of the frame** and reads effortlessly even on a small mobile feed. One bezel edge/corner plus a thin sliver of OS chrome and studio backdrop is plenty of 3D hardware context — **never pull back to show the whole device, 3–4 bezel edges, monitor stand, keyboard, or large studio walls** at the expense of UI size.
- **Devices & variety:** Match where the feature lives — Desktop, Mobile (`mobile/`), Web (`web/`), or TUI — and when several devices fit the feature, actively rotate across models, brands (Apple, Samsung, Lenovo, Dell), and form factors (16:10/16:9 laptops, 16:9 displays, tablets, modern flagship phones/foldables) rather than defaulting to the same MacBook across consecutive PRs. Avoid ultrawide monitors (`samsung-odyssey-oled-g9`, `dell-ultrasharp`) and retired phones (`google-pixel-7-pro`).
- **Per-release studio backdrop & chromatic palette (intra-release homogeneity, inter-release rotation):** All PR reels targeting the **same release** share one consistent studio backdrop (`palette`, `look`, `surface`, `lighting`, `backdrop` — a textured mid-light architectural room `Y ~ 150–195` contrasting cleanly with dark UIs) so release galleries, *What's new* bento cards, and compiled social videos feel visually homogeneous. When a **new release** begins, switch to a **genuinely distinct chromatic `palette` family** (rotating across warm, cool, and mineral hue families: `warm-ochre`, `nordic-blue`, `sage-mineral`, `dusty-rose`, `teal-ceramic`, `lavender-stone`, `olive-brass`, `cool-concrete` — never two consecutive releases in the same hue wedge such as ochre followed by travertine) plus fresh studio slugs that clear the **per-release cooldown** (avoid washed-out or high-glare looks such as `slate-atelier`). To make Pine's own `looks/` folder discoverable by `reel-looks`, either register it once (`reel-config add looks <repo>/.agents/skills/pr-reel/looks`) or copy the chosen `.md` into `<film>/looks/`.
- **Pine UI theme:** Prefer dark themes by default (`tokyo-night`, `catppuccin-mocha`, `dracula`, `nord`, `gruvbox-dark`, `rose-pine`, `kanagawa`, `one-dark-pro`), using light themes only when a PR specifically showcases light-mode styling, and vary themes across consecutive PRs.
- **Generic anti-repetition cooldown (per-release backdrop & palette + per-reel variety):** Before locking a brief, pass the target release tag (`--release <vX.Y.Z>`) to `node .agents/skills/pr-reel/scripts/check-variety.mjs --history <state-or-perf.json> --release <vX.Y.Z> --show` to inspect `lockedByRelease` (studio backdrop + `palette` already chosen for this release — reuse it!), `availablePalettes` (canonical chromatic families off cooldown), and `blockedByParam` (blocked values across prior releases for `palette`/`look`/`surface`/`lighting`/`backdrop` and across prior reels for `device`, `brand`, `formFactor`, `theme`, `mode`, `cameraMove`, or any custom key), then validate with `--release <vX.Y.Z> --candidate '<json>'` (exits non-zero on any violation). Defaults: `palette` cooldown **4 releases** (automatically inferred from studio slugs when absent, and required for release-scoped studio candidates), `look` cooldown **6 releases** (`surface`/`lighting`/`backdrop` **3 releases**, locked within the same release), `device` 4 reels, `theme` 4 reels, `brand` 2 reels, `formFactor` 1 reel (alternates laptop/display without blocking desktop PRs), `polarity` allows unlimited dark themes (caps consecutive light themes at 2), `mode` never 2 consecutive `2d`, and **cooldown 3 automatically for every other parameter**.

## 3. Pine app-launch and capture recipe

- **Desktop (driven by [`pine-driver`](../pine-driver/SKILL.md)):** Copy `templates/capture.ts` into `<film>/capture.ts` and adapt the seeded threads, theme, UI mode, viewport/scale, and `ui_script` beats to the brief (or drive shots directly through the `pine-driver` MCP tools).
  - `templates/capture.ts` spawns `src/dev/driver.ts` over stdio MCP so throwaway daemon homes, scripted mock models (`start({ mock: { model, replies, titles } })`), and UI lifecycle/cleanup are handled in one place — never touch the contributor's real `~/.pine` home or Chrome profile.
  - Choose `--ui preview` (default: Vite preview + headless Chrome for Testing at 2× DPI) for fast general UI captures, or **`--ui electron`** (real headless Electron with `PINE_DESKTOP_HEADLESS=1` over CDP — zero window/focus steal on macOS) whenever the PR touches Electron-only surfaces (`node-pty` integrated terminal, `WebContentsView`, native preload IPC, multi-window). Pass `--headed` (or `PINE_REEL_HEADED=1`) only when debugging a capture locally.
  - Record each shot deterministically via `ui_script` with `record: { path, framesDir, fps: 30 }` (CDP `Page.startScreencast` -> constant 30 fps H.264 `.mp4` + exact CFR `shots/<name>/edit/0001.png...` frames ready for `device-reel`), avoiding LLM round-trip jitter or manual screenshot loops.
  - Seed realistic repositories, sidebar zones (`POST /zones`), and formatted mock replies/titles via `start({ mock })` (never `Echo:`, `SUMMARY-OK`, `<<MOCK ...>>`, placeholder stubs, startup onboarding welcome messages, or leaked temp paths like `/private/var/folders/...` / `pine-reel-projects-...` in visible text or `<input>`/`<textarea>` `placeholder`/`value` attributes).
  - **Authentic OS chrome & native surfaces (never hand-drawn/invented):** keep Pine framed with real OS context rather than dropping OS chrome to fullscreen. On the host OS (e.g. macOS on a Mac), extract real 256×256 PNG app icons directly from installed `.icns` bundles via `sips`, use real system wallpapers (`/System/Library/Desktop Pictures/`), and capture real background windows in an isolated throwaway browser profile (dismissing consent/watch-history interstitials; never capture personal messaging/accounts without replacing 100% of interior content) — never hand-draw rough/cartoonish Docks, widgets, or mock desktop apps in HTML/SVG. **Never invent or inject fake HTML/SVG OS dialogs, native share sheets, system pickers, or third-party vendor icons** (e.g. mocked Quick Share / AirDrop / Slack / Mail / Messages sheets) to simulate an OS API that Chromium headless does not render. When a PR demonstrates a native OS surface, capture it on the real simulator, emulator, or host OS below — or, if staying in `preview.ts`, show only real Pine UI surfaces (buttons, context menus, split dropdowns) without faking what appears after the OS takes over.
- **iOS Simulator (preferred for iOS/iPadOS & native Apple sheets like `UIActivityViewController`):**
  - Build and launch the simulator app against a throwaway local daemon (`mobile/scripts/smoke-ios.mjs` pattern: throwaway `PINE_HOME` + `baseline/tests/mock.mjs`, or `npm --prefix mobile run ios`) on a dedicated throwaway simulator (e.g. `xcrun simctl boot "Pine smoke"` — never a personal simulator).
  - Clean up the status bar (`xcrun simctl status_bar booted override --time 9:41 --batteryState charged --batteryLevel 100 --wifiBars 3 --cellularBars 4`), drive the scripted scenario, and record straight to MP4 via `xcrun simctl io booted recordVideo --codec=h264 --force <shot>.mp4` (stop with `SIGINT` to finalize cleanly).
  - Map the captured portrait/landscape `.mp4` directly onto a matching Apple phone/tablet 3D device model in Blender.
- **Android Emulator (preferred for Android & native intents like `ChooserActivity` / `FileProvider` share sheets):**
  - Build the debug APK (`npm --prefix mobile run apk`, and run `git checkout -- mobile/android/capacitor.settings.gradle` if `cap sync` dirties it).
  - Launch a headless throwaway AVD (`emulator -avd Medium_Phone_API_36.1 -port 5554 -no-window -no-audio -no-boot-anim -no-snapshot-save`), and **always pass `-s emulator-5554`** (`ANDROID_SERIAL=emulator-5554`) to every `adb` command so any connected physical phone is never touched.
  - Install and launch `dev.pmndre.pine` (`adb -s emulator-5554 install -r ... && adb -s emulator-5554 shell am start -W -n dev.pmndre.pine/.MainActivity`), drive the WebView via `adb -s emulator-5554 forward tcp:<port> localabstract:webview_devtools_remote_<pid>` + CDP against a throwaway daemon, and record via `adb -s emulator-5554 shell screenrecord --bit-rate 16000000 /sdcard/reel.mp4` (stop with `SIGINT`, wait ~1 s, then `adb -s emulator-5554 pull /sdcard/reel.mp4 <shot>.mp4`). Always stop only `emulator-5554` (`adb -s emulator-5554 emu kill`) in cleanup.
  - Never record from a connected physical phone unless the contributor explicitly asks for it (and never expose personal apps, notifications, contacts, or accounts in system share sheets or launchers).
- **Web / TUI:** Capture from the real client on a throwaway daemon home using the same privacy and isolation rules.

## 4. Optional 3D device models

If a 3D brief calls for a device model and the contributor has not supplied a local `.glb`, fetch any SHA-256-verified model from Pine's multi-brand catalog (14 devices: laptops, displays, phones, foldables, and tablets across Apple, Samsung, Google, Lenovo, and Dell) once into gitignored `.scratch/reel-assets/` (or override via `PINE_REEL_DEVICE_GLB` / `PINE_REEL_LAPTOP_GLB` / `--model`):

```bash
node .agents/skills/pr-reel/scripts/ensure-model.mjs --list
node .agents/skills/pr-reel/scripts/ensure-model.mjs --device <id>   # defaults to macbook-pro-16
```

Copy the printed `credit` object into `<film>/brief.json`'s `credits`, and use the returned `screenMaterial` / `screenMesh` (and `outerScreenMaterial` for foldables) to bind the captured footage cleanly in Blender. Keep screen reflections subtle and restrained (`Emission Strength = 1` with low `Specular IOR Level ~0.05–0.12`, `Coat Weight <= 0.1`, studio lights angled away from the screen normal, and disable heavy reflective glass overlays) so 3D screens stay natural without casting a milky glare band over the UI. Models flagged `nonCommercial: true` (`CC-BY-NC` / `CC-BY-NC-SA`) are suitable for open-source PR/release demos; stick to `nonCommercial: false` models for commercial promotional assets. Build Blender scenes directly from the brief and the chosen look `.md` per `device-reel` steps 5–6.

## 5. Mandatory post-render video QA gate (before publishing)

Never publish a Gist or edit a PR until the **final assembled `<slug>.mp4`** (not just pre-render test stills) passes all visual and technical sanity checks:

1. **Inspect `sheet.jpg` AND at least 2 full-resolution (`1280x720`) frames extracted directly from `<slug>.mp4`** (tiny contact-sheet tiles hide glare and text defects):
   - **No blank / all-black / all-white / uniform studio frames** — verify the device is actually in frame and facing the camera (not showing the back casing or an empty backdrop).
   - **No distracting screen glare or washed-out contrast** — subtle glass reflection is fine, but reject and adjust lighting/shader if any reflection band or milky veil washes out contrast or hurts screencast legibility (especially on dark themes).
   - **UI/feature fills the frame (~75–90%+) with anchored hardware context** — reject any distant wide shot where hardware bezels/chassis or studio room consume >25–30% of the frame or shrink the UI text, AND reject any tight close-up that collapses into a raw frameless 2D crop with zero bezel edge or studio backdrop strip; keep at least one bezel edge/corner + thin studio sliver (~8–12%) + OS chrome anchored in every shot.
   - **Upright, unmirrored, legible UI text** — read real words on screen across every shot (first, middle, and last frame) to catch flipped UVs (`v` inverted), mirrored text, clipped modals/tooltips, or heavy aspect-ratio stretching.
   - **Clean, realistic UI & authentic OS chrome** — every beat of the PR change is visible and sharp, with zero personal data, placeholder stubs, startup onboarding banners, or leaked temp paths (`/private/var/folders/...`, `/tmp/pine-reel-home-...`). Reject visibly fake or hand-drawn OS chrome (cartoonish Dock/taskbar icons, invented widgets, or mock desktop apps on a host OS where real capture is available) AND **reject any invented HTML/SVG OS dialogs, mocked native share sheets, or fabricated third-party vendor pickers** (Slack/Mail/Messages/Quick Share/AirDrop overlays not captured from a real OS, simulator, or emulator).
2. **Basic technical sanity (`ffprobe` + size):**
   - Confirm `1280x720`, `30 fps`, expected duration (`6–10 s` for single-beat demos, `11–13 s` for multi-step workflows), silent, and non-trivial bitrate/file size (an unusually tiny MP4 like `< 300 KB` for a 3D reel is a strong red flag for frozen or uniform/blank frames).
   - Confirm animated `preview.gif` is `< 5 MB` (GitHub Camo limit).

If any check fails, fix the orientation, UVs, framing, or capture and re-render before publishing.

## 6. Attach to the PR (`## Screenshots`)

After `device-reel` finishes and `sheet.jpg` passes local review:

1. **Choose the PR thumbnail** (shown at `210px` wide in GitHub Releases and `CHANGELOG.md` via `scripts/changelog.mjs`). Ask the contributor if not already specified, defaulting to whichever reads best for the PR:
   - a compact 16:9 animated `preview.gif` (kept under GitHub Camo's 5 MB limit) when motion tells the story:
     ```bash
     ffmpeg -y -v error -i <slug>.mp4 \
       -vf "fps=10,scale=420:-1:flags=lanczos,split[s0][s1];[s0]palettegen=max_colors=128:stats_mode=diff[p];[s1][p]paletteuse=dither=bayer:bayer_scale=3" \
       -loop 0 preview.gif
     ```
   - or a single crisp hero frame (`poster.png` / `.jpg`) when one frame communicates the UI more clearly.
   - Reserve `sheet.jpg` for internal cut review unless the contributor asks for it (its tiles shrink to ~70px in the release gallery).
2. **Host** `<slug>.mp4` and the chosen thumbnail on a GitHub Gist (`gh gist create` + `git push` of the binary files) to obtain immutable raw commit URLs — unless the contributor prefers local files for manual GitHub drag-and-drop.
3. **Update the PR body** under `## Screenshots` (or `## Evidence`) via `gh pr edit`, wrapped in `<!-- pr-reel --> ... <!-- /pr-reel -->` so `scripts/changelog.mjs` picks up only `pr-reel` demos in GitHub Releases and `CHANGELOG.md` — verify both URLs start with `https://` (never `undefined` or empty) right after editing:

```markdown
<!-- pr-reel -->
[![<short description> — click to watch HD MP4](https://gist.githubusercontent.com/<user>/<id>/raw/<sha>/<thumbnail>)](https://gist.githubusercontent.com/<user>/<id>/raw/<sha>/<slug>.mp4)
<!-- /pr-reel -->
```

4. **Deliver** the local MP4 path, PR link, asset credits from `brief.json`, and — if useful and not skipped — a 1-sentence lowercase builder-to-builder English X post draft.
5. **Log to the reels gallery (when maintaining a shared gallery Gist/index)**: organize the Gist as multiple files with zero-padded rank prefixes so GitHub Gist's ascending ASCII sort displays true reverse-chronological order top-to-bottom — a file-only `00-README.md` general index (renders first, containing ONLY the reverse-chronological `## Releases` table `| File | Release | Reels | Date | Social |` linking `#file-01-next-md`, each `#file-02-vX-Y-Z-md`, and release-level X/LinkedIn posts — no `PRs` column and no `All PRs` list), `01-next.md` for unreleased PRs on `origin/next` (right after `00-README.md`), then `02-<latestTag>.md`, `03-<prevTag>.md`, ... (re-indexed atomically via native Gist `filename` renames on each new release so the newest release is always `02-`, with H1 `# [<tag>](https://github.com/pmndre/pine/releases/tag/<tag>) (YYYY-MM-DD)` and `# next (unreleased)` on `01-next.md`) — updated together in a single atomic Gist PATCH. Inside `01-next.md` and each `<NN>-<tag>.md`, keep entries in reverse chronological order directly under the H1 and per-file collapsible `<details><summary>Table of contents (K PRs)</summary>` (no filler intro paragraph, `← Gallery index` back-link, or duplicate release social links) using GFM task-list checkboxes (`- [x]` released / `- [ ]` unreleased, hiding `<li>` bullets so there is no double-dot collision). Format each PR entry video-first with zero redundant `Date`/`Release`/`PR`/`HD MP4` bullets:
   - Linked heading `## [PR #<N>](https://github.com/pmndre/pine/pull/<N>) — <title>` with zero emojis (GitHub renders a native PR hovercard and preserves uniform anchor slugs `heading.toLowerCase().replace(/[^\p{L}\p{N}_ -]/gu, "").replace(/ /g, "-")` -> `#pr-<N>--...` when moving from `01-next.md` into `02-<tag>.md`).
   - Clickable preview GIF -> HD MP4 embed immediately under the heading (GitHub Gist strips `<video>` tags and renders raw `.mp4` URLs as plain text links; clicking the preview opens the HD MP4 directly, making a separate `- HD MP4:` line obsolete).
   - Blockquote with em-dash citation for the X post copy (stripping any redundant trailing PR URL) and social links: `> <1-sentence lowercase English description>` followed by `>` and `> — [X](<x-url>) · [LinkedIn](<linkedin-url>)` (or `> — X draft` beforehand, preserving existing social links on re-renders).
   - Compact 2-column Markdown parameter table (`| Parameter | Value |`) preserving `Date` (only in `01-next.md`), `Author`/`Authors` (linking `[@<login>](https://github.com/<login>)`, excluding bots/AI co-authors), `Gist` (short-id link), `Prompt` (concise beat-by-beat English scenario passed to drive `/pr-reel`), `Mode` (`mode`, `engine`, `samples`, `--no-raytracing`), `Device` (`device`, `brand`, `form-factor`), `Theme` (`theme`, `polarity`), `Studio` (`palette`, `look`, `surface`, `lighting`, `backdrop`), `Camera` (`camera-move`), and `Output` (`resolution`, `fps`, `duration`), followed directly by a fenced `bash` code block holding the complete `/pr-reel --pr <N> --mode ...` command (1-click copy button on GitHub — never pass `--release` to `/pr-reel`, since a PR reel is created independently before any release tag is known; `--release` belongs only to `check-variety.mjs`).
   - **Dependency boundary**: this gallery Gist is strictly human-facing (linked from `REELS_GALLERY_URL` in `scripts/changelog.mjs`); Pine's *What's new* (`src/releases.ts`) never parses it and depends exclusively on `<!-- pr-reel -->` PR embeds and each PR's individual media Gist (`preview.gif` + `.mp4`).
   - Omit `<details>` on clean 1-shot reels (1 published version, no notable review round-trip); when `>= 2` versions exist, append to `<details><summary>Versions & review round-trips (N versions)</summary>` preserving every prior version (`v1`, `v2`, ...) with UTC timestamp, immutable raw MP4 link, file size, and QA reviewer sub-agent verdicts / owner critiques (or `<details><summary>Review round-trips</summary>` when a 1-version reel had a notable pre-render QA fix or post-release critique, without duplicating the `v1` MP4 link).
