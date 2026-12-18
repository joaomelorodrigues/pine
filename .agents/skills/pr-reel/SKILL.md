---
name: pr-reel
description: Record a short demo reel of a Pine feature (2D or 3D via pinned device-reel) for a pull request description and release changelog. Use when a contributor asks for a PR demo video, mini-reel, or animated showcase of a UI change.
argument-hint: "--pr <N> [--direction <slug|slug/look|path>] [--look <slug>] [--direction-mode <full|soft>] [--wallpaper-source <auto|generate|system|library|solid>] [--wallpaper-dir <dir>] [--resolution <3840x2160|1920x1080|1280x720>] [--fps <60|30>] [--audio <auto|none|capture|sfx|capture+sfx>] [--mode <3d|2d>] [--device <id>] [--theme <name>]"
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

- **3D & 2D mix, frame rate (`--fps`), audio (`--audio`), & pacing:** Use both **3D** (Blender with a curated device model from the catalog below) and crisp **2D** (`reel-assemble --stage edit`) to keep PR galleries and feeds varied. Prefer crisp **3D** (~2/3 of reels, with subtle, restrained screen reflections that never obscure the UI) for multi-pane desktop showcases, layouts, mobile/tablet, or full workflows, and reserve **2D** (~1/3 of reels) for tight micro-interactions, dense text/hovercards, or tooltips where 3D adds no value. Accept `--resolution <WxH>` (defaulting to native **4K `3840x2160`** so YouTube serves high-bitrate VP9/AV1), `--fps <n>` defaulting to **`60`** across capture (`--fps 60`), `brief.json` (`delivery.fps`), `cuts.json`, Blender (`scene.render.fps`), and `scripts/social-post.mjs` compilation so short GPU/CSS transitions (150–400 ms) play smoothly (lower rates like `--fps 30` remain supported when explicitly requested), and `--audio <auto|none|capture|sfx|capture+sfx>` (default `auto`): whenever a PR involves sound (voice/TTS, audio feedback) or benefits from subtle tactile cues (keyboard typing, taps, UI clicks, toggles, scroll morphs), capture the real app/TTS audio output (`-16 LUFS`) and/or render the UI SFX stem directly from **`pmndre/brand`** (`tokens/pine.json` `sound`, `sound/pine-sound.mjs` CLI/API, or `sound/wav/*.wav` — e.g. `node "$PINE_BRAND_DIR/sound/pine-sound.mjs" --timeline events.json --out sfx.wav`), never hand-rolling ad-hoc per-reel `make_sfx.mjs` generators or auto-gaining limiters (`ffmpeg alimiter` `level=true`) on SFX-only stems. `pmndre/brand` enforces Pine's muted, damped, low-pitched felt timbre (`<= 850 Hz` 4th-order Butterworth LPF, `-22 dBFS` peak inside `[-24, -20] dBFS`, raised-cosine attack `>= 4 ms`, zero sharp/bright/metallic clicks). Mix to AAC 48 kHz stereo (never overpowering speech); `compile-release.mjs` automatically preserves audio streams across multi-PR release videos whenever any included reel carries audio. Match duration to complexity: `6–10 s` for single-beat demos, and **`11–13 s`** for multi-step workflows (e.g. prompt -> tool call -> pane reveal -> edit -> preview -> save) so every beat reads comfortably without rushing.
- **UI/feature-first tight framing (the star is the app/feature, NOT the device or room):** Frame close enough that the active UI feature, panel, popover, or dialog fills **~75–90%+ of the frame** and reads effortlessly even on a small mobile feed. One bezel edge/corner plus a thin sliver of OS chrome and studio backdrop is plenty of 3D hardware context — **never pull back to show the whole device, 3–4 bezel edges, monitor stand, keyboard, or large studio walls** at the expense of UI size.
- **Devices, per-release `mobile / tablet / desktop` mix (start with `mobile`), & variety:** Match where the feature lives — Desktop, Mobile (`mobile/`), Web (`web/`), or TUI — and across the reels of each release, actively balance all three device classes (**mobile**, **tablet**, **desktop**) rather than defaulting cross-platform UI features to desktop. **Start every release on a mobile device** (`iphone-17-pro`, `galaxy-s25-ultra`, `galaxy-z-fold-7`, `galaxy-z-flip-7`) whenever the first PR runs on mobile/responsive UI (only start on desktop if the first PR is strictly desktop-only, e.g. Electron terminal or macOS HUD, then take `mobile` on the very next compatible PR), and cover **tablet** (`ipad-pro-13-m4`, `galaxy-tab-s8-ultra`) and **desktop** (`macbook-pro-16`, `dell-xps-laptop`, `lenovo-thinkpad-t14`, `apple-studio-display`, `apple-pro-display-xdr`) across the rest of the release while rotating models, brands (Apple, Samsung, Lenovo, Dell), and form factors. Avoid ultrawide monitors (`samsung-odyssey-oled-g9`, `dell-ultrasharp`) and retired phones (`google-pixel-7-pro`).
- **Per-release studio backdrop & chromatic palette (intra-release homogeneity, inter-release rotation):** All PR reels targeting the **same release** share one consistent studio backdrop (`palette`, `look`, `surface`, `lighting`, `backdrop` — a textured mid-light architectural room `Y ~ 150–195` contrasting cleanly with dark UIs) so release galleries, *What's new* bento cards, and compiled social videos feel visually homogeneous. When a **new release** begins, switch to a **genuinely distinct chromatic `palette` family** (rotating across warm, cool, and mineral hue families: `warm-ochre`, `nordic-blue`, `sage-mineral`, `dusty-rose`, `teal-ceramic`, `lavender-stone`, `olive-brass`, `cool-concrete` — never two consecutive releases in the same hue wedge such as ochre followed by travertine) plus fresh studio slugs that clear the **per-release cooldown** (avoid washed-out or high-glare looks such as `slate-atelier`). To make Pine's own `looks/` folder discoverable by `reel-looks`, either register it once (`reel-config add looks <repo>/.agents/skills/pr-reel/looks`) or copy the chosen `.md` into `<film>/looks/`.
- **Pine UI theme:** Prefer dark themes by default (`tokyo-night`, `catppuccin-mocha`, `dracula`, `nord`, `gruvbox-dark`, `rose-pine`, `kanagawa`, `one-dark-pro`), using light themes only when a PR specifically showcases light-mode styling, and vary themes across consecutive PRs.
- **Generic anti-repetition cooldown & per-release device-mix gate:** Before locking a brief, pass the target release tag (`--release <vX.Y.Z>`) to `node .agents/skills/pr-reel/scripts/check-variety.mjs --history <state-or-perf.json> --release <vX.Y.Z> --show` to inspect `lockedByRelease` (studio backdrop + `palette` already chosen for this release — reuse it!), `availablePalettes` (canonical chromatic families off cooldown), `releaseDeviceMix` (counts across `mobile`/`tablet`/`desktop`, missing classes, and `recommendedNext` starting with `mobile`), and `blockedByParam` (blocked values across prior releases for `palette`/`look`/`surface`/`lighting`/`backdrop` and across prior reels for `device`, `brand`, `formFactor`, `theme`, `mode`, `cameraMove`, or any custom key), then validate with `--release <vX.Y.Z> --surfaces <supported-classes> --candidate '<json>'` (e.g. `--surfaces mobile,tablet,desktop` for cross-platform UI PRs or `--surfaces desktop` for Electron-only PRs; exits non-zero on any violation). Retired reels (`status: "retired"`) are automatically excluded so they never lock a release palette, skew `releaseDeviceMix`, or block cooldowns; when re-filming an existing unreleased PR `#<N>` at a follow-up commit, pass `--ignore-pr <N>` so `#<N>` does not collide with its own previous entry. Defaults: `palette` cooldown **4 releases** (automatically inferred from studio slugs when absent, and required for release-scoped studio candidates), `look` cooldown **6 releases** (`surface`/`lighting`/`backdrop` **3 releases**, locked within the same release), `device` 4 reels, `theme` 4 reels, `brand` 2 reels, `formFactor` 1 reel (alternates laptop/display without blocking desktop PRs), `polarity` allows unlimited dark themes (caps consecutive light themes at 2), `mode` never 2 consecutive `2d`, and **cooldown 3 automatically for every other parameter**.

## 3. Pine app-launch and capture recipe

- **Desktop (driven by [`pine-driver`](../pine-driver/SKILL.md)):** Copy `templates/capture.ts` into `<film>/capture.ts` and adapt the seeded threads, theme, UI mode, viewport/scale, and `ui_script` beats to the brief (or drive shots directly through the `pine-driver` MCP tools).
  - `templates/capture.ts` spawns `src/dev/driver.ts` over stdio MCP so throwaway daemon homes, scripted mock models (`start({ mock: { model, replies, titles } })`), and UI lifecycle/cleanup are handled in one place — never touch the contributor's real `~/.pine` home or Chrome profile.
  - Choose `--ui preview` (default: Vite preview + headless Chrome for Testing at 2× DPI) for fast general UI captures, or **`--ui electron`** (real headless Electron with `PINE_DESKTOP_HEADLESS=1` over CDP — zero window/focus steal on macOS) whenever the PR touches Electron-only surfaces (`node-pty` integrated terminal, `WebContentsView`, native preload IPC, multi-window). Pass `--headed` (or `PINE_REEL_HEADED=1`) only when debugging a capture locally.
  - Record each shot deterministically at `--fps` (default **`60`**) via `ui_script` with `record: { path, framesDir, fps: FPS }` (CDP `Page.startScreencast` -> constant-FPS H.264 `.mp4` + exact CFR `shots/<name>/edit/0001.png...` frames ready for `device-reel`), avoiding LLM round-trip jitter or wall-clock screenshot loops. When a custom CDP capture script uses `Page.captureScreenshot` directly (e.g. for custom OS chrome compositing or fine-grained wheel/hover beats), **never rely on wall-clock sleeps between screenshots** — a single high-DPI `Page.captureScreenshot` takes ~150–250 ms and silently swallows 200–360 ms CSS/Web animations in 1 frame. Instead, enable CDP `Animation.enable` + `Animation.setPlaybackRate({ playbackRate: 0 })` after initial load/settle, advance all running/pending time-based animations (`document.getAnimations({ subtree: true })`, strictly skipping progress-based `ScrollTimeline`/`ViewTimeline` animations via `if (a.timeline !== document.timeline) continue` so Pine's scroll-fade timelines do not throw `TypeError`) by `1000 / FPS` ms per frame (calling `a.finish()` once `currentTime >= endTime`), await one `requestAnimationFrame` before each screenshot, and assert numerically that intermediate transition frames were captured.
  - Seed realistic repositories, sidebar zones (`POST /zones`), and formatted mock replies/titles via `start({ mock })` (never `Echo:`, `SUMMARY-OK`, `<<MOCK ...>>`, placeholder stubs, startup onboarding welcome messages, or leaked temp paths like `/private/var/folders/...` / `pine-reel-projects-...` in visible text or `<input>`/`<textarea>` `placeholder`/`value` attributes).
  - **Authentic OS chrome & native surfaces (never hand-drawn/invented):** keep Pine framed with real OS context rather than dropping OS chrome to fullscreen. On the host OS (e.g. macOS on a Mac), extract real 256×256 PNG app icons directly from installed `.icns` bundles via `sips`, use real system wallpapers (`/System/Library/Desktop Pictures/`), and capture real background windows in an isolated throwaway browser profile (dismissing consent/watch-history interstitials; never capture personal messaging/accounts without replacing 100% of interior content) — never hand-draw rough/cartoonish Docks, widgets, or mock desktop apps in HTML/SVG. **Never invent or inject fake HTML/SVG OS dialogs, native share sheets, system pickers, or third-party vendor icons** (e.g. mocked Quick Share / AirDrop / Slack / Mail / Messages sheets) to simulate an OS API that Chromium headless does not render. When a PR demonstrates a native OS surface, capture it on the real simulator, emulator, or host OS below — or, if staying in `preview.ts`, show only real Pine UI surfaces (buttons, context menus, split dropdowns) without faking what appears after the OS takes over.
- **iOS & iPadOS Simulator (preferred for iPhone, iPad, OS notification prompts, & native Apple sheets like `UIActivityViewController`):**
  - Always verify and target the **latest available stable iOS/iPadOS runtime** and newest phone/tablet device model (`xcrun simctl list runtimes available` / `xcrun simctl list devices available`, e.g. latest `iPhone` Pro for phone reels and `iPad Pro 13-inch` for `ipad-pro-13-m4` tablet reels) so Pine is always showcased on the newest Apple OS generation. Boot a dedicated throwaway simulator headlessly by explicit `<udid>` (`xcrun simctl boot "$UDID" && xcrun simctl bootstatus "$UDID" -b`, e.g. `Pine smoke` or a dedicated reel simulator — never launch `Simulator.app` GUI and never use a personal simulator). Set dark/light appearance (`xcrun simctl ui "$UDID" appearance dark`) and clean up the status bar (`xcrun simctl status_bar "$UDID" override --time 9:41 --batteryState charged --batteryLevel 100 --wifiBars 3 --cellularBars 4`).
  - Build and drive against a throwaway local daemon (`mobile/scripts/smoke-ios.mjs` pattern: throwaway `PINE_HOME` + `baseline/tests/mock.mjs` + `SmokeMachineKt` loopback on `127.0.0.1`, or `npm --prefix mobile run ios`). Allow a few seconds after `bootstatus -b` on fresh boots for `UserNotificationsServer` warmup before testing notification permission flows. Hosted `AppTests` (`SmokeTests.swift` pattern) can evaluate JS inside `vc.webView` as genuine user gestures (triggering OS permission dialogs without stealing focus), whereas tapping a SpringBoard OS alert (`Allow` / `Don't Allow`) headlessly requires an XCUITest (`XCUIApplication(bundleIdentifier: "com.apple.springboard")`).
  - Record via `xcrun simctl io "$UDID" recordVideo --codec=h264 --force <shot>.mp4` spawned directly from Node `child_process.spawn(...)` (never backgrounded with `&` in a non-interactive bash script — POSIX sets `SIGINT` to `SIG_IGN` on background jobs, hanging until timeout and locking the simulator with `Host recording is already in progress` until `simctl shutdown`) and stop with `rec.kill("SIGINT")`. Normalize the VFR MP4 to constant `--fps` (default `60`, `ffmpeg -i <shot>.mp4 -vf fps=<fps> ...`) before Blender, map it onto a matching Apple phone/tablet 3D device model, and always run `xcrun simctl shutdown "$UDID"` in `finally`.
- **Android Emulator (preferred for Android phones, foldables, & tablets, Live Updates, & native intents like `ChooserActivity` / `FileProvider` / notification settings):**
  - Always verify and target the **latest available stable Android system image** (`sdkmanager --list`, e.g. `android-37.2;google_apis_playstore_ps16k;arm64-v8a` — install the newest stable image and create a modern phone or tablet AVD if only an older AVD exists, mapping tablet captures onto `galaxy-tab-s8-ultra`) so Pine is always showcased on cutting-edge Android.
  - Build the debug APK (`npm --prefix mobile run apk`, and run `git checkout -- mobile/android/capacitor.settings.gradle` if `cap sync` dirties it). Note that in debug builds without a local `google-services.json`, `firebaseReady === false` hides FCM-gated UI unless a throwaway debug harness initializes `FirebaseApp` (reverted before leaving the repo clean), while native settings intents (`ACTION_APP_NOTIFICATION_PROMOTION_SETTINGS`) and `PineNotifier.showLiveUpdate` (`Notification.ProgressStyle`) work directly.
  - Launch the newest stable headless throwaway AVD (`emulator -avd <latest-avd> -port 5554 -no-window -no-audio -no-boot-anim -gpu swiftshader_indirect -no-snapshot-save`), and **always pass `-s emulator-5554`** (`ANDROID_SERIAL=emulator-5554`) to every `adb` command so any connected physical phone is never touched.
  - Install and launch `dev.pmndre.pine` (`adb -s emulator-5554 install -r ... && adb -s emulator-5554 shell am start -W -n dev.pmndre.pine/.MainActivity`), connect via `SmokeMachineKt` (`10.0.2.2`), drive the WebView via `adb -s emulator-5554 forward tcp:<port> localabstract:webview_devtools_remote_<pid>` + CDP and native Android UI via `uiautomator dump` + `input tap`/`swipe`, and record via `adb -s emulator-5554 shell screenrecord --bit-rate 16000000 /sdcard/reel.mp4` (`pkill -2 screenrecord`, wait ~1 s, `adb -s emulator-5554 pull /sdcard/reel.mp4 <shot>.mp4`, then normalize VFR→CFR `--fps` default `60` via `ffmpeg -vf fps=<fps>` before Blender). Always stop only `emulator-5554` (`adb -s emulator-5554 emu kill`) in cleanup.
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

1. **Inspect `sheet.jpg` AND at least 2 full-resolution (`3840x2160` or target `--resolution`) frames extracted directly from `<slug>.mp4`** (tiny contact-sheet tiles hide glare and text defects):
   - **No blank / all-black / all-white / uniform studio frames** — verify the device is actually in frame and facing the camera (not showing the back casing or an empty backdrop).
   - **No distracting screen glare or washed-out contrast** — subtle glass reflection is fine, but reject and adjust lighting/shader if any reflection band or milky veil washes out contrast or hurts screencast legibility (especially on dark themes).
   - **UI/feature fills the frame (~75–90%+) with anchored hardware context** — reject any distant wide shot where hardware bezels/chassis or studio room consume >25–30% of the frame or shrink the UI text, AND reject any tight close-up that collapses into a raw frameless 2D crop with zero bezel edge or studio backdrop strip; keep at least one bezel edge/corner + thin studio sliver (~8–12%) + OS chrome anchored in every shot.
   - **Upright, unmirrored, legible UI text** — read real words on screen across every shot (first, middle, and last frame) to catch flipped UVs (`v` inverted), mirrored text, clipped modals/tooltips, or heavy aspect-ratio stretching.
   - **Clean, realistic UI & authentic OS chrome** — every beat of the PR change is visible and sharp, with zero personal data, placeholder stubs, startup onboarding banners, or leaked temp paths (`/private/var/folders/...`, `/tmp/pine-reel-home-...`). Reject visibly fake or hand-drawn OS chrome (cartoonish Dock/taskbar icons, invented widgets, or mock desktop apps on a host OS where real capture is available) AND **reject any invented HTML/SVG OS dialogs, mocked native share sheets, or fabricated third-party vendor pickers** (Slack/Mail/Messages/Quick Share/AirDrop overlays not captured from a real OS, simulator, or emulator).
2. **Basic technical sanity (`ffprobe` + size):**
   - Confirm target `--resolution` (default **`3840x2160`**), target `--fps` (default **`60 fps`**), expected duration (`6–10 s` for single-beat demos, `11–13 s` for multi-step workflows), audio track (`AAC 48 kHz stereo` without clipping when `--audio` is active, or silent when `--audio none`), non-trivial bitrate/file size (an unusually tiny MP4 like `< 300 KB` for a 3D reel is a strong red flag for frozen or uniform/blank frames), and genuine mid-transition motion on animated UI features (no snapped/missing transitions).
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
5. **Log to the reels gallery (when maintaining a shared gallery Gist/index)**: organize the Gist as multiple files with zero-padded rank prefixes so GitHub Gist's ascending ASCII sort displays true reverse-chronological order top-to-bottom — a file-only `00-README.md` general index (renders first, containing ONLY the reverse-chronological `## Releases` table `| File | Release | Direction | Reels | Date | Social |` linking `#file-01-next-md`, each `#file-02-vX-Y-Z-md`, the release's locked art direction slug or `swiss-flat`, and release-level X/LinkedIn posts — no `PRs` column and no `All PRs` list), `01-next.md` for unreleased PRs on `origin/next` (right after `00-README.md`), then `02-<latestTag>.md`, `03-<prevTag>.md`, ... (re-indexed atomically via native Gist `filename` renames on each new release so the newest release is always `02-`, with H1 `# [<tag>](https://github.com/pmndre/pine/releases/tag/<tag>) (YYYY-MM-DD)` and `# next (unreleased)` on `01-next.md`) — updated together in a single atomic Gist PATCH. Inside `01-next.md` and each `<NN>-<tag>.md`, keep entries in reverse chronological order directly under the H1 and per-file collapsible `<details><summary>Table of contents (K PRs)</summary>` (no filler intro paragraph, `← Gallery index` back-link, or duplicate release social links) using GFM task-list checkboxes (`- [x]` released / `- [ ]` unreleased, hiding `<li>` bullets so there is no double-dot collision). Format each PR entry video-first with zero redundant `Date`/`Release`/`PR`/`HD MP4` bullets:
   - Linked heading `## [PR #<N>](https://github.com/pmndre/pine/pull/<N>) — <title>` with zero emojis (GitHub renders a native PR hovercard and preserves uniform anchor slugs `heading.toLowerCase().replace(/[^\p{L}\p{N}_ -]/gu, "").replace(/ /g, "-")` -> `#pr-<N>--...` when moving from `01-next.md` into `02-<tag>.md`).
   - Clickable preview GIF -> HD MP4 embed immediately under the heading (GitHub Gist strips `<video>` tags and renders raw `.mp4` URLs as plain text links; clicking the preview opens the HD MP4 directly, making a separate `- HD MP4:` line obsolete).
   - Blockquote with em-dash citation for the X post copy (stripping any redundant trailing PR URL) and social links: `> <1-sentence lowercase English description>` followed by `>` and `> — [X](<x-url>) · [LinkedIn](<linkedin-url>)` (or `> — X draft` beforehand, preserving existing social links on re-renders).
   - Compact 2-column Markdown parameter table (`| Parameter | Value |`) preserving `Date` (only in `01-next.md`), `Author`/`Authors` (linking `[@<login>](https://github.com/<login>)`, excluding bots/AI co-authors), `Gist` (short-id link), `Prompt` (concise beat-by-beat English scenario passed to drive `/pr-reel`), `Direction` (`direction`, `direction-mode`), `Mode` (`mode`, `engine`, `samples`, `--no-raytracing`), `Device` (`device`, `brand`, `form-factor`), `Theme` (`theme`, `polarity`), `Wallpaper` (`wallpaper-source`, `wallpaper` — `"full screen"` on phone/tablet app-only shots, or resolved OS/generated wallpaper on desktop/home), `Studio` (`palette`, `look`, `surface`, `lighting`, `backdrop`), `Camera` (`camera-move`), and `Output` (`resolution`, `fps`, `duration`), followed directly by a fenced `bash` code block holding the complete `/pr-reel --pr <N> --direction <slug> --direction-mode <full|soft> --wallpaper-source <source> --mode ...` command (1-click copy button on GitHub — never pass `--release` to `/pr-reel`, since a PR reel is created independently before any release tag is known; `--release` belongs only to `check-variety.mjs`).
   - **Dependency boundary**: this gallery Gist is strictly human-facing (linked from `REELS_GALLERY_URL` in `scripts/changelog.mjs`); Pine's *What's new* (`src/releases.ts`) never parses it and depends exclusively on `<!-- pr-reel -->` PR embeds and each PR's individual media Gist (`preview.gif` + `.mp4`).
   - Omit `<details>` on clean 1-shot reels (1 published version, no notable review round-trip); when `>= 2` versions exist, append to `<details><summary>Versions & review round-trips (N versions)</summary>` preserving every prior version (`v1`, `v2`, ...) with UTC timestamp, immutable raw MP4 link, file size, and QA reviewer sub-agent verdicts / owner critiques (or `<details><summary>Review round-trips</summary>` when a 1-version reel had a notable pre-render QA fix or post-release critique, without duplicating the `v1` MP4 link).

## 7. Intra-release reconciliation (upcoming release only)

When multiple PRs land on `origin/next` within the **same upcoming unreleased cycle** (`<latest-stable-tag>..origin/next` — **never touch PRs already shipped in past stable releases**), keep reels accurate before the release is tagged:

- **Retire** an earlier unreleased reel `#A` when a later PR `#B` in the same cycle reverts `#A`, removes its feature/UI, or completely replaces/contradicts its UX:
  - Remove the `<!-- pr-reel --> ... <!-- /pr-reel -->` block from PR `#A`'s body and leave `<!-- pr-reel-retired: #<B> (<short reason>) -->` (`scripts/changelog.mjs` also ignores any PR containing `<!-- pr-reel-retired ... -->`), keeping manual screenshots intact.
  - Remove `#A` from `01-next.md` (and refresh `00-README.md`'s `next` reel count), and mark `#A` as `status: "retired"` in state / performance history so `check-variety.mjs` excludes it from cooldowns and release locks.
- **Refilm** an earlier unreleased reel `#A` when a later follow-up PR `#B` visibly changes `#A`'s UI, copy, layout, ordering, or behavior while `#A` remains the canonical feature PR:
  - Checkout `#B`'s merge commit (`--detach`), pass `--ignore-pr <A>` to `check-variety.mjs` while keeping the release's locked studio backdrop/palette, push the updated MP4 + thumbnail as a new commit on `#A`'s existing Gist, replace the `<!-- pr-reel -->` URLs on PR `#A`, and update `#A` in place in `01-next.md` with a new `v2+` row inside `<details><summary>Versions & review round-trips (N versions)</summary>` noting `Refilmed at #<B>`.

## 8. Release compilation with Pine brand title cards (optional)

**Default boundary:** individual PR reels stay **title-free** (product UI from frame 0 for immediate visual hooks on GitHub PRs, `preview.gif`, Pine *What's new*, X thread replies, and clean composability without double cards). Add brand title cards at **release compilation** time via `.agents/skills/pr-reel/scripts/compile-release.mjs` (or pass `--compile-titles` to `scripts/social-post.mjs` / set `"compile": { "titles": true, ... }` in the social plan JSON):

- **Pine brand system (`pmndre/brand`)**: subtractive avant-garde minimalism — zero headers/footers/decorative icons, zero color gradients, 100% intact square-pixel `240/40` `PINE` wordmark (`3280×800`, zero vertical clipping) on Intro and the canonical **Pine** solid chevron mark (`M560 0H280V240H560V520H800V0H560Z`, distinct from the `pmndre` 4-shape pixel `P` mark) on Outro + negative space, 1px Swiss guides & razor hairline rules, `Archivo` variable + `JetBrains Mono` typography, and **Dark & Light** modes (`--theme auto|dark|light`, defaulting to `auto` via polarity contrast / double inversion: bright studio `Y >= 128` -> `dark` cards matching the dominant dark app UI, dark studio `Y < 128` -> `light` cards matching light app UI, static `pmndre` baseline -> `dark`).
- **Declined release palette & SOTA HCT harmony (`derive-palette.mjs`)**: powered by `abernier/material-theme-builder` & Google MCU (`QuantizerCelebi` + two-pass `Score.score` + `Hct` + `Blend.harmonize`), aligned with `pmndre/pine`'s historical MTB setup (`4a63623` / `5d55393~1`: `colorMatch: false`, studio-aligned `neutral` within `<= 12°` HCT of the wall `seed` + `neutralVariant`, `blend: false` semantic `customColors` `warn`/`info`/`plan`, `contrast: 0.25` for WCAG AA/AAA across Dark & Light, `--bg = surface-container-low` Dark, `--line = surface-container-high` Dark / `surface-container-highest` Light). Supports 7 perceptual HCT color-harmony modes (`--harmony auto|aligned|analogous|expressive|split-complementary|complementary|complementary-full|triadic`): in `auto`, `C < 10` achromatic studios stay `aligned`, `10 <= C < 42` mineral/plaster studios use `expressive` (studio-anchored ground + M3 `H+240°` counterpoint accent, avoiding monochrome wash-out), and `C >= 42` saturated studios use `analogous` (`+30°`). Title cards automatically infer the release's `seed` / `neutral` / `neutralVariant` via a deterministic cascade (`--palette auto`):
  1. Explicit `--seed` (`--secondary` / `--neutral` / `--neutral-variant` / `--tertiary`)
  2. Explicit `--palette <slug>` (one of the 8 canonical studio palettes, `pmndre` static baseline, or `pmndre-mtb` historical MTB config)
  3. Explicit `--look <slug>`
  4. Explicit repeatable `--from-media <path>` — SOTA Google Material Color Utilities (`QuantizerCelebi` + two-pass `Score.score` + `Hct` + `Blend.harmonize`) pooled equally across all images/clips over the outer 12% peripheral studio border with tone gating (`Y ∈ [110, 235]`) and `C < 5` pale-plaster guard against MCU's `#4285f4` fallback
  5. Release history (`--history reel-performance.json` matching `--tag`)
  6. All input release clips' peripheral studio borders (pooled MCU auto fallback)
  7. Static `pmndre` baseline
- **Brand-aligned transitions (`--transition`)**: curated flat/architectural transitions aligned with `pmndre/brand` (zero glows, blurs, or cheesy bounces):
  - `fade` (`0.42s`, **default**): quiet optical cross-fade
  - `dip` (`0.42s`): dip through dark/light ground (`fadeblack`/`fadewhite`, zero text-over-bezel ghosting)
  - `pixel` (`0.42s`): square-block pixel dissolve echoing Pine's `240×240` pixel wordmark
  - `wipe` (`0.36s`): razor-straight horizontal Swiss rule wipe (`wipeleft`)
  - `cover` (`0.36s`): flat editorial plate slide (`coverleft`)
  - `cut` (`0s`): dry brutalist hard cut (`concat`)
- **SOTA video typography & safe areas**: all type scales off the short side `S = min(W, H)` with a `>= 0.035 × S` floor (`>= 25px @ 720p`, `>= 38px @ 1080p`) so every label stays legible on mobile feeds; `90%` title-safe box on `16:9`, `6%` margins on `1:1` / `4:5`, and universal vertical organic box (`top 11.5%`, `bottom 22%`, `left 6%`, `right 12%`) on `9:16`.
- **All `pr-reel` / `device-reel` video formats supported**: `--format auto` (matches input reel dimensions via `ffprobe`), `16:9` (`1280×720`), `16:9-hd` (`1920×1080`), `16:9-4k` (`3840×2160`), `16:10` (`1440×900`), `4:3` (`1440×1080`), `21:9` (`1680×720`), `1:1` (`1080×1080` / `720×720`), `4:5` (`1080×1350`), `9:16` (`1080×1920` / `720×1280`), or any arbitrary `WxH`.
- **Parameters & defaults (`compile-release.mjs` / `social-post.mjs --compile-*`)**:

| Option (`compile-release.mjs`) | `social-post.mjs` flag | Default | Values / Notes |
| --- | --- | --- | --- |
| `--theme` | `--compile-theme` | `auto` | `auto` (honors fixed-polarity `--da` first, else polarity contrast: bright studio `Y >= 128` -> `dark`, dark studio `Y < 128` -> `light`, baseline -> `dark`) \| `dark` \| `light` |
| `--direction` | `--compile-direction` | `swiss-flat` (implicit) | Art direction slug from `pmndre/brand/directions/` or offline snapshot (`swiss-flat`, `sculptural`, or shorthand `sculptural/alabaster`), or a local directory / `.css` path (alias `--da`; inspect with `--list-directions`) |
| `--direction-mode` | `--compile-direction-mode` | `full` | `full` (dynamic Blender Cycles `render-card.py` when present + enforce DA polarity/palette/transition) \| `soft` (fast CSS `cards.css` only, keep auto palette/polarity; alias `--da-mode`) |
| `--format` | `--compile-format` | `auto` | `auto`, preset (`16:9`, `9:16`, `1:1`, `4:5`, ...), or `WxH` |
| `--palette` | `--compile-palette` | `auto` | `auto`, `pmndre` (baseline), `pmndre-mtb`, or canonical studio slug |
| `--harmony` | `--compile-harmony` | `auto` | `auto` (`expressive` for mineral studios `10<=C<42`, `aligned` for `C<10`, `analogous` for `C>=42`) \| `aligned` \| `analogous` \| `expressive` \| `split-complementary` \| `complementary` \| `complementary-full` \| `triadic` |
| `--seed` | `--compile-seed` | inferred | `#rrggbb` dominant studio seed (optional `--secondary`, `--neutral`, `--neutral-variant`, `--tertiary`) |
| `--look` | `--compile-look` | DA `defaultLook` or inferred | Shared look slug from `pmndre/brand/looks/` compatible with `--direction` (`basalt`, `alabaster`, `slate`, `paper`; inspect with `--list-looks`) or custom studio look slug |
| `--history` | `--compile-history` | — | Path to `reel-performance.json` (used with `--tag` for `auto`) |
| `--from-media` | `plan.compile.fromMedia` | all clips fallback | Repeatable image/MP4 path(s) for pooled MCU `QuantizerCelebi` + `Score` extraction |
| `--scheme` | `--compile-scheme` | `tonalSpot` | `tonalSpot` (`neutral` for `cool-concrete`), `fidelity`, `content`, `expressive`, `vibrant`, `monochrome` |
| `--contrast` | `--compile-contrast` | `0.25` | `-1.0`..`1.0` (`0.25` guarantees WCAG AA+ on video cards; `0` for desktop-app parity) |
| `--color-match` | `--compile-color-match` | `false` | Off by default per `4a63623` (enabling switches to M3 `content`, dividing neutral chroma by 8) |
| `--brand-mode` | `--compile-brand-mode` | `harmonized` | `harmonized` (release-tinted accent) \| `locked` (`#5de4c7` / `#00765e`) |
| `--transition` | `--compile-transition` | DA default or `fade` | `fade` \| `dip` \| `pixel` \| `wipe` \| `cover` \| `cut` |
| `--transition-sec` | `--compile-transition-sec` | preset (`0.42` / `0.36` / `0`) | Transition duration in seconds (`--fade` kept as alias) |
| `--fps` | `--fps` | `60` | Constant output framerate |

- **MP4 chapters & clickable timestamps (X / LinkedIn / YouTube)**: `compile-release.mjs` automatically embeds standard MP4 chapter metadata via `;FFMETADATA1` (`-map_chapters`) where Chapter 1 starts at `0:00` covering Intro + Feature 1 (never a `< 10s` standalone intro chapter, which would disable YouTube chapters) and Chapters 2..N start at each feature's intertitle card using exact `xfade`-adjusted offsets, returning `chapters`, `chaptersText`, and `youtubeChaptersEligible` (`>= 3` chapters, each `>= 10s`). Include `{{CHAPTERS}}` in LinkedIn or X copy inside the social plan JSON (`scripts/social-post.mjs` expands it automatically, keeping X clickable timestamps whenever they fit within the 280 weighted-char budget and stripping the placeholder cleanly otherwise; YouTube descriptions use `chaptersText` directly for native seek-bar chapters).
- **Standalone CLI example**:

```bash
node .agents/skills/pr-reel/scripts/compile-release.mjs \
  --out release-v0.97.0.mp4 \
  --tag v0.97.0 \
  --theme auto \
  --format auto \
  --palette auto \
  --harmony auto \
  --history reel-performance.json \
  --transition fade \
  --manifest clips.json
```

Pass `--brand-dir /path/to/pmndre/brand` (or `PINE_BRAND_DIR`) to pull live `tokens/pine.css`, `fonts/`, `directions/<slug>/`, and `looks/<slug>/` from a local `pmndre/brand` checkout; otherwise the synced offline snapshot under `.agents/skills/pr-reel/templates/cards/` (`directions/` + `looks/`) is used automatically.

- **Per-release art direction locking**: `direction` is release-scoped in `check-variety.mjs` (`lockedByRelease.direction` — cooldown `0` across releases so you can keep a brand direction across consecutive releases while rotating looks). Recording `"direction": "<slug>"` + `"look": "<slug>"` on the first PR reel of a release locks subsequent PR reels targeting that release, and `compile-release.mjs --history reel-performance.json --tag <vX.Y.Z>` automatically inherits both when omitted.
- **N:M Art Directions & Shared Looks (`--direction <slug|slug/look|path>` + `--look <slug>`, `--direction-mode full|soft`)**: Directions (`pmndre/brand/directions/<slug>/`: `swiss-flat`, `sculptural`) define the visual grammar and render pipeline (`direction.json`, `cards.css`, optional Cycles `studio.py` + `render-card.py`) and list compatible `looks` + `defaultLook`. Shared looks (`pmndre/brand/looks/<slug>/`: `basalt`, `alabaster`, `slate`, `paper`) define the finish (`look.json` polarity/palette/material/light/wallpaper + `<slug>.md` for `REEL_LOOKS`). One direction accepts multiple looks, and one look can be shared across multiple directions.
  - Apply a direction + look end-to-end from one command (e.g. straight out of `visual-ideation`):

```bash
# 1. Inspect available directions and shared looks
node .agents/skills/pr-reel/scripts/resolve-da.mjs --list
node .agents/skills/pr-reel/scripts/resolve-da.mjs --list-looks

# 2. Apply engine (eevee/cycles) + look + desktop wallpaper to the 3D brief and wire REEL_LOOKS + PINE_DA_STUDIO_MODULE + PINE_DA_LOOK_JSON
node .agents/skills/pr-reel/scripts/resolve-da.mjs --direction sculptural --look basalt --apply-brief reel/<slug>/brief.json
# Wallpaper strategy: --wallpaper-source auto|generate|system|library|solid (default from direction.json)
node .agents/skills/pr-reel/scripts/resolve-da.mjs --direction sculptural --look basalt --render-wallpaper reel/<slug>/assets/wallpaper.png --wallpaper-source auto --width 2560 --height 1600
eval "$(node .agents/skills/pr-reel/scripts/resolve-da.mjs --direction sculptural --look basalt --env)"
reel-brief-check reel/<slug>/brief.json

# 3. Compile release video with the same direction + look (shorthand `sculptural/basalt` or `--direction sculptural --look basalt`)
node .agents/skills/pr-reel/scripts/compile-release.mjs --direction sculptural --look basalt --direction-mode full --out compiled.mp4 ...
```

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
    columns 4
    b0["2. Brand N:M Registry (pmndre/brand)"]
    b1["directions/<slug>/\ndirection.json, studio.py, render-card.py"]
    b2["looks/<slug>/\nlook.json, <slug>.md (REEL_LOOKS)"]
    b3["1 DA -> N looks\n1 Look -> N DAs"]
  end

  down2<["resolve-da.mjs"]>(down) space down3<["--direction + --look"]>(down)

  block:scene3d:2
    columns 2
    s1["3a. 3D Shots (device-reel + Blender)"]
    s2["brief.json engine/look + studio.py\n+ wallpaper (generate/system/library/solid)"]
  end

  block:cards2d:1
    columns 1
    c1["3b. Release Compile\ncompile-release.mjs\nCycles full or CSS soft + xfade"]
  end

  space down4<["ffmpeg + chapters + SFX"]>(down) space

  block:publish:3
    columns 3
    p1["4. Delivery (social-post.mjs)"]
    p2["X / LinkedIn / YouTube"]
    p3["PR reel + Release compilation"]
  end
```

For PR-reel UI/keyboard SFX, consume the same `pmndre/brand` repository (`sound/pine-sound.mjs` and `sound/wav/*.wav`, generated from `tokens/pine.json` `"sound"`):

```bash
node "${PINE_BRAND_DIR:-$HOME/code/pmndre/brand}/sound/pine-sound.mjs" \
  --timeline events.json \
  --out sfx.wav
```

