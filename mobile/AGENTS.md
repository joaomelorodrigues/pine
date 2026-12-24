# Working on pine's mobile app (Android & iOS)

Capacitor wrapper around the desktop page (`desktop/src/`) connecting to another machine's pine over SSH or a paired desktop's access host over WebRTC — no daemon runs on the phone.

Run `npm install` in `mobile/` once (and in `desktop/` for `access-host.ts` tests). Gradle commands need `ANDROID_HOME` (default `~/Library/Android/sdk`) and JDK 21+ (`JAVA_HOME`, default Android Studio's JBR). iOS builds/smoke need Xcode 27 with an iOS simulator runtime (Apple silicon only for `swift test`).

## Commands

| Command | What it does |
|---|---|
| `npm test` / `npm run check` | Mobile bridge, config, both page builds (Android & iOS), versionCode, and Play/TestFlight upload scripts under `node:test`, plus type check against `desktop/src/bridge.ts`. Run after changing `mobile/src/`, `desktop/src/bridge.ts`, or what the page reads from it. |
| `npm run test:core` | Kotlin core (`core/`) on the JVM against Apache MINA sshd, stand-in daemon, and `test/support/access-host.ts` (libdatachannel JVM). Run after changing `core/`, `cases/`, `src/remote.ts`, or `desktop/electron/access/`. |
| `swift test` (in `ios-core/`) | Swift core on macOS against real OpenSSH `sshd`, `cases/`, and `access-host.ts` (Apple silicon only). Run after changing `ios-core/`, `cases/`, `src/remote.ts`, or `desktop/electron/access/`. |
| `npm run apk` / `apk:release` / `aab:release` / `play` | Debug APK, release APK (signed if `ANDROID_KEYSTORE_*` set), Play App Bundle, and Play Developer API upload (`scripts/play.ts`). |
| `npm run smoke` | End-to-end Android emulator test (headless, real `pine service` + TLS-fronted access host; `--transport-only` / `--pairing-only`). Only test of `PinePlugin.kt` WebView hardening and Google's `libwebrtc`. Run before releasing `mobile/` or Capacitor changes. |
| `npm run ipa -- <version>` | Unsigned arm64 IPA (`ios/App/output/Pine-<version>.ipa`, OpenSSL signature stripped). Run `npm run check`, `npm test`, and `swift test` first. |
| `npm run smoke:ios` / `ios:run` | End-to-end iOS simulator test (`AppTests/SmokeTests.swift`; `--pairing-only` for pairing alone), or open in Simulator by hand. Tests `PineViewController.swift`/`PinePlugin.swift` hardening, `pine-media:`, pairing, and Keychain. |
| `npm run testflight` | Archive unsigned, export/sign automatically with App Store Connect API key (Admin role), upload, and distribute via `scripts/testflight.ts`. |

## Layout

- `src/` — `mobile-bridge.ts` (`Bridge`), `plugin.ts`, `install.ts`, `main.ts`; `vite.config.ts` builds `desktop/src` (`vite build` for Android, `--mode ios` for iOS).
- `core/` — Pure Kotlin SSH + WebRTC core (`Peer.kt`, `WebRtc.kt`, `Pairing.kt`, `Paired.kt`, `Media.kt`; no Android deps).
- `android/` — Capacitor app (`PinePlugin.kt`, `LibWebRtc.kt`, `androidTest/LibWebRtcTest.kt`).
- `ios-core/` — Pure Swift core on `swift-nio-ssh` + libdatachannel (`Peer.swift`, `PeerRemote.swift`, `Pairing.swift`, `Paired.swift`, `SecretStore`).
- `ios/` — Capacitor iOS app (`PinePlugin.swift`, `PineViewController.swift`, `MediaScheme.swift`, `SceneDelegate.swift`, `AppTests/`).
- `android/wear/`, `ios/App/PineWatch/` — The watch apps; they ask the phone's app (`WatchService.kt`, `WatchLink.swift`), which allows only what `WatchDesk` in both cores lists.
- `cases/` — Shared JSON test cases replayed by both cores (and `pair-links.json` by the page) + remote command checked by `test/mobile-remote.test.ts`.
- `test/support/access-host.ts` — Runs the Pine app's access host under Node for core tests and smoke runs.
- `scripts/` — `gradle.mjs`, `version-code.ts` (`iosVersion` / `playVersionCode`), `smoke.mjs`, `smoke-ios.mjs`, `ipa.ts`, `upload.ts`, `testflight.ts`, `play.ts`.

## Further reading

- [docs/dev/mobile.md](../docs/dev/mobile.md) — Building, testing, and releasing Android & iOS.
- [docs/dev/invariants.md](../docs/dev/invariants.md) — Rule 10 (native token/key isolation, WebView/WebKit hardening, pairing link rules, host key verification).
- [docs/dev/testing.md](../docs/dev/testing.md) — Core, emulator, and simulator test details.
- [docs/dev/releasing.md](../docs/dev/releasing.md) — Release signing, Play, IPA, and TestFlight.
- [docs/references/mobile.md](../docs/references/mobile.md) — Owner-facing docs; ADRs `0001`, `0002`, `0004`, `0005`, `0007`.
