# Pine Capture, 3D Models & Audio Reference

Detailed capture recipes, hardware model rules, and audio/SFX rules for [`pr-reel`](../SKILL.md).

---

## 1. Desktop capture (`pine-driver`)

Copy `templates/capture.ts` into `<film>/capture.ts` and adapt the seeded threads, theme, UI mode, viewport/scale, and `ui_script` beats to the brief (or drive shots directly through `pine-driver` MCP tools; see [`pine-driver`](../../pine-driver/SKILL.md)).

### Isolation & UI modes

- `templates/capture.ts` spawns `src/dev/driver.ts` over stdio MCP so throwaway daemon homes, scripted mock models (`start({ mock: { model, replies, titles } })`), and cleanup are handled automatically. Never touch the contributor's real `~/.pine` home or Chrome profile.
- **`--ui preview` (default):** Vite preview + headless Chrome for Testing at 2x DPI. Fast for general UI captures.
- **`--ui electron`:** Real headless Electron (`PINE_DESKTOP_HEADLESS=1` over CDP — zero window/focus steal on macOS). Required whenever the PR touches Electron-only surfaces (`node-pty` integrated terminal, `WebContentsView`, native preload IPC, multi-window).
- Pass `--headed` (or `PINE_REEL_HEADED=1`) only when debugging a capture locally.

### Deterministic frame capture & animation stepping

- Record shots at `--fps` (default **`60`**) via `ui_script` with `record: { path, framesDir, fps: FPS }` (CDP `Page.startScreencast` -> constant-FPS H.264 `.mp4` + exact CFR `shots/<name>/edit/0001.png...` frames), avoiding LLM round-trip jitter or wall-clock screenshot loops.
- When a custom CDP capture script uses `Page.captureScreenshot` directly (for custom OS chrome compositing or fine-grained wheel/hover beats), **never rely on wall-clock sleeps between screenshots** — one high-DPI `Page.captureScreenshot` takes ~150-250 ms and silently swallows 200-360 ms CSS/Web animations in 1 frame. Instead:
  1. After initial load/settle, enable CDP `Animation.enable` and `Animation.setPlaybackRate({ playbackRate: 0 })`.
  2. Advance all running/pending time-based animations (`document.getAnimations({ subtree: true })`) by `1000 / FPS` ms per frame, strictly skipping progress-based `ScrollTimeline`/`ViewTimeline` animations (`if (a.timeline !== document.timeline) continue` so Pine's scroll-fade timelines do not throw `TypeError`), and call `a.finish()` once `currentTime >= endTime`.
  3. Await one `requestAnimationFrame` before each screenshot and assert numerically that intermediate transition frames were captured.

### Content hygiene & authentic OS chrome

- Seed realistic repositories, sidebar zones (`POST /zones`), and formatted mock replies/titles via `start({ mock })`.
- Never show `Echo:`, `SUMMARY-OK`, `<<MOCK ...>>`, placeholder stubs, startup onboarding welcome messages, or leaked temp paths (`/private/var/folders/...`, `pine-reel-projects-...`, `/tmp/pine-reel-home-...`) in visible text or `<input>`/`<textarea>` `placeholder`/`value` attributes.
- **Authentic OS chrome only (never hand-drawn or invented):**
  - Keep Pine framed with real OS context rather than dropping OS chrome to fullscreen.
  - On macOS, extract real 256x256 PNG app icons directly from installed `.icns` bundles via `sips`, use real system wallpapers (`/System/Library/Desktop Pictures/`), and capture real background windows in an isolated throwaway browser profile (dismissing consent/watch-history interstitials; never capture personal messaging/accounts without replacing 100% of interior content).
  - Never hand-draw rough/cartoonish Docks, widgets, or mock desktop apps in HTML/SVG.
  - **Never invent or inject fake HTML/SVG OS dialogs, native share sheets, system pickers, or third-party vendor icons** (mocked Quick Share, AirDrop, Slack, Mail, Messages) to simulate an OS API Chromium headless does not render. Either capture the real surface on simulator/emulator/host OS below, or stay within real Pine UI surfaces (buttons, context menus, split dropdowns).

---

## 2. iOS & iPadOS Simulator

Preferred for iPhone, iPad, OS notification prompts, and native Apple sheets (`UIActivityViewController`).

1. **Target the newest available stable runtime & device:**
   - Check `xcrun simctl list runtimes available` and `xcrun simctl list devices available` (e.g. latest `iPhone` Pro for phone reels, `iPad Pro 13-inch` for `ipad-pro-13-m4` tablet reels).
2. **Boot headlessly by explicit `<udid>`:**
   - Use a dedicated throwaway simulator (`xcrun simctl boot "$UDID" && xcrun simctl bootstatus "$UDID" -b`, e.g. `Pine smoke`). Never launch `Simulator.app` GUI and never use a personal simulator.
   - Set appearance (`xcrun simctl ui "$UDID" appearance dark`) and clean the status bar:
     ```bash
     xcrun simctl status_bar "$UDID" override \
       --time 9:41 --batteryState charged --batteryLevel 100 \
       --wifiBars 3 --cellularBars 4
     ```
3. **Build & drive against throwaway daemon:**
   - Follow `mobile/scripts/smoke-ios.mjs` (throwaway `PINE_HOME` + `baseline/tests/mock.mjs` + `SmokeMachineKt` loopback on `127.0.0.1`, or `npm --prefix mobile run ios`).
   - Allow a few seconds after `bootstatus -b` on fresh boots for `UserNotificationsServer` warmup before testing notification permission flows.
   - Hosted `AppTests` (`SmokeTests.swift` pattern) can evaluate JS inside `vc.webView` as genuine user gestures (triggering OS permission dialogs without stealing focus). Tapping a SpringBoard OS alert (`Allow` / `Don't Allow`) headlessly requires an XCUITest (`XCUIApplication(bundleIdentifier: "com.apple.springboard")`).
4. **Record & normalize:**
   - Spawn `xcrun simctl io "$UDID" recordVideo --codec=h264 --force <shot>.mp4` directly from Node `child_process.spawn(...)` — **never** background with `&` in a non-interactive bash script (POSIX sets `SIGINT` to `SIG_IGN` on background jobs, hanging until timeout and locking the simulator with `Host recording is already in progress` until `simctl shutdown`).
   - Stop recording with `rec.kill("SIGINT")`.
   - Normalize VFR -> CFR `--fps` (default `60`) via `ffmpeg -i <shot>.mp4 -vf fps=<fps> ...` before Blender, and map onto a matching Apple phone/tablet 3D device model.
   - Always run `xcrun simctl shutdown "$UDID"` in `finally`.

---

## 3. Android Emulator

Preferred for Android phones, foldables, tablets, Live Updates, and native intents (`ChooserActivity`, `FileProvider`, notification settings).

1. **Target the latest stable Android system image:**
   - Check `sdkmanager --list` (e.g. `android-37.2;google_apis_playstore_ps16k;arm64-v8a`). Install the newest stable image and create a modern phone or tablet AVD if only an older AVD exists (map tablet captures onto `galaxy-tab-s8-ultra`).
2. **Build the debug APK:**
   - Run `npm --prefix mobile run apk` (and `git checkout -- mobile/android/capacitor.settings.gradle` if `cap sync` dirties it).
   - Note: without a local `google-services.json`, `firebaseReady === false` hides FCM-gated UI unless a throwaway debug harness initializes `FirebaseApp` (revert before leaving the repo clean). Native settings intents (`ACTION_APP_NOTIFICATION_PROMOTION_SETTINGS`) and `PineNotifier.showLiveUpdate` (`Notification.ProgressStyle`) work directly.
3. **Launch headlessly & isolate serial:**
   - Start AVD:
     ```bash
     emulator -avd <latest-avd> -port 5554 \
       -no-window -no-audio -no-boot-anim -gpu swiftshader_indirect -no-snapshot-save
     ```
   - **Always pass `-s emulator-5554`** (`ANDROID_SERIAL=emulator-5554`) to every `adb` command so any connected physical phone is never touched.
   - Never record from a connected physical phone unless explicitly asked (and never expose personal apps, notifications, contacts, or accounts in share sheets or launchers).
4. **Install, drive, record & cleanup:**
   - Install & launch: `adb -s emulator-5554 install -r ... && adb -s emulator-5554 shell am start -W -n dev.pmndre.pine/.MainActivity`.
   - Connect via `SmokeMachineKt` (`10.0.2.2`), drive the WebView over `adb -s emulator-5554 forward tcp:<port> localabstract:webview_devtools_remote_<pid>` + CDP, and drive native Android UI via `uiautomator dump` + `input tap`/`swipe`.
   - Before seeding messages on a fresh daemon home, open a clean conversation tab (`/new <slug>`) and assert the DOM contains no temp paths (`10.0.2.2` / `/var/folders`) so Pine's first-run onboarding banner never leaks into the frame. When driving `DictationStrip` voice fixtures, emit `SoundBars` band heights in the native `0..255` integer range (`BANDS = 24`).
   - Record via the **host** emulator recorder (never guest `adb shell screenrecord`, which silently downscales and pillarboxes 20:9 Pixel displays to `720x1280` with black left/right gutters):
     ```bash
     adb -s emulator-5554 emu screenrecord start --fps 60 --bit-rate 16M --time-limit 25 /tmp/reel.webm
     # ... run scenario ...
     adb -s emulator-5554 emu screenrecord stop
     ```
     Verify native pixel dimensions (`1280x2856` on `Pixel_9_Pro_API_37.2`) with `ffprobe`, normalize VFR -> CFR `--fps` (default `60`) via `ffmpeg -vf fps=<fps>`, and assert screen-texture aspect-ratio parity (`<= 4%` error) before Blender.
   - **Headless `-no-window` 4 Hz vsync stall & true-60fps hybrid recipe:** On macOS, running the Android emulator with `-no-window` leaves SurfaceFlinger/Choreographer without an attached display vsync, throttling live motion to ~4 fps (25–35 consecutive duplicate frames during `am start` or live animations). For smooth 60 fps Android reels (app-launch springs, `<SoundBars />` waveforms, scrolling), pair real emulator reference stills (`1280x2856` home screen + real Demo Mode status bar `y=0..155` and gesture bar `y=2784..2855`, checked for zero duplicate status icons and clean top-bezel clearance) with deterministic 60 fps Playwright capture of the real live Pine mobile UI (`DriverClient`, `427x876 @ 3x DPR`, submitting `/new <slug>` via the Send button since `Enter` inserts a newline on mobile viewports, and disabling CSS `transition` on animated meters). **Never inject OS status/nav bars as `position: fixed; top: 0` DOM overlays inside Playwright** — portaled mobile drawers like `Sidebar` override `data-slot="sheet-content"` with `data-slot="sidebar" data-mobile="true"` and silently render underneath the fake status bar, hiding `<SidebarHeader>` and `ActivityRow`. Always capture the inner `427x876` WebView untouched and batch-composite the real OS bars outside Playwright with `ffmpeg` (`-framerate <fps>` before `-loop 1`, `vstack=inputs=3:shortest=1`, and explicit `-frames:v <N>` — omitting `shortest=1` with `-loop 1` loops infinitely), animate Material 3 launch at 60 fps (`26–28` frames, S-curve + dark backdrop scrim + scale-compensated corner radius), and assert SHA-256 frame-diff fluidity (`effective fps >= 55`, `maxStillGap <= 1`) on every motion window before Blender.
   - Always stop only `emulator-5554` (`adb -s emulator-5554 emu kill`) in cleanup.

---

## 4. Web & TUI

Capture from the real client on a throwaway daemon home using the same privacy, isolation, and constant-FPS rules above.

---

## 5. 3D device models (`ensure-model.mjs`)

Fetch any SHA-256-verified `.glb` from Pine's multi-brand catalog (15 devices: laptops, displays, phones, foldables, and tablets across Apple, Samsung, Google, Lenovo, and Dell) once into gitignored `.scratch/reel-assets/` (or override via `PINE_REEL_DEVICE_GLB` / `PINE_REEL_LAPTOP_GLB` / `--model`):

```bash
node .agents/skills/pr-reel/scripts/ensure-model.mjs --list
node .agents/skills/pr-reel/scripts/ensure-model.mjs --device <id>   # default: macbook-pro-16
```

- Copy the printed `credit` object into `<film>/brief.json`'s `credits`.
- Bind captured footage using the returned `screenMaterial` / `screenMesh` (and `outerScreenMaterial` for foldables).
- **Glare-safe screen wiring:** Wire every device screen through `device-reel`'s `configure_screen_material(mat_or_obj, lighting_info)` alongside the active `lighting` profile (`studio.setup_world_and_light(..., lighting_profile=...)` / `reel.lighting.apply_lighting_profile(...)`) so dark UIs stay crisp without milky glare bands.
- **Licensing:** Models flagged `nonCommercial: true` (`CC-BY-NC` / `CC-BY-NC-SA`) are fine for open-source PR/release demos; stick to `nonCommercial: false` models for commercial promotional assets.
- Build Blender scenes directly from `brief.json` and the chosen look `.md` per `device-reel` steps 5-6.

---

## 6. Audio & UI SFX (`--audio`)

`--audio <auto|none|capture|sfx|capture+sfx>` (default `auto`):

- Whenever a PR involves sound (voice/TTS, audio feedback) or benefits from subtle tactile cues (keyboard typing, taps, UI clicks, toggles, scroll morphs), capture the real app/TTS audio output (`-16 LUFS`) and/or render the UI SFX stem directly from **`@pmndre/brand`**:

```bash
node "${PINE_BRAND_DIR:-$HOME/code/pmndre/brand}/sound/pine-sound.mjs" \
  --timeline events.json \
  --out sfx.wav
```

- **Natural spoken voice (Supertonic 3, never robotic OS `say`):** Whenever a reel needs synthesized speech (wake phrases like `"Hey Pine"`, dictated commands, or Read Aloud playback), synthesize it offline at 44.1 kHz via **`sherpa-onnx-node` + Pine's installed Supertonic 3 neural voice pack** (`~/Library/Application Support/Pine/voices/supertonic-3`, `numSteps: 8–10`, `speed: 1.04`, spelling acronyms like `"mac O S"` for character-level accuracy) and normalize to `-16 LUFS`. Do **not** use robotic OS TTS (`macOS say`, `espeak`) when Supertonic 3 is available locally.

- **Never** hand-roll ad-hoc per-reel `make_sfx.mjs` generators or apply auto-gaining limiters (`ffmpeg alimiter` `level=true`) on SFX-only stems.
- `@pmndre/brand` (`tokens/pine.json` `"sound"`, `sound/pine-sound.mjs`, `sound/wav/*.wav`) is the single source of truth for Pine's muted felt audio timbre and calibration.
- Mix to **AAC 48 kHz stereo** (never overpowering speech). `compile-release.mjs` preserves audio tracks automatically across multi-PR compilations whenever any clip carries audio.
