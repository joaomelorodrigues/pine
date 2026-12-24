# The Android and iOS app: building, testing, releasing

For contributors. What an owner needs is in [references/mobile.md](../references/mobile.md); why
the app is built so is in [ADR 0001](../adr/0001-mobile-app.md), [ADR 0002](../adr/0002-ios-app.md),
[ADR 0004](../adr/0004-browser-access.md), [ADR 0005](../adr/0005-pairing-from-nearby-devices.md)
and [ADR 0007](../adr/0007-android-google-play.md).

The app lies in `mobile/`: Capacitor around the page of `desktop/`, the same page on both systems.
The native part (`PinePlugin.kt` on Android, `PinePlugin.swift` on iOS, on the cores in
`mobile/core` and `mobile/ios-core`) holds the token and the phone's key and makes every call for
the page. The direct connection to a paired computer is Google's libwebrtc on Android and
libdatachannel on iOS, never in the page. Computers on the network are found with `NsdManager`
(Android) and `NWBrowser` (iOS), `_pine._tcp` with TXT `v=1`.

Run everything in `mobile/` (`npm install` there once).

## Android

Needs the Android SDK (`ANDROID_HOME`, default `~/Library/Android/sdk`) and a JDK of 21 or later
(`JAVA_HOME`, default Android Studio's on a Mac).

| Command | What it does |
|---|---|
| `npm run apk` | A debug APK, in `android/app/build/outputs/apk/debug/` |
| `npm run apk:release` | A release APK. Signed when `ANDROID_KEYSTORE_FILE`, `ANDROID_KEYSTORE_PASSWORD`, `ANDROID_KEY_ALIAS` and `ANDROID_KEY_PASSWORD` name a key, unsigned otherwise. `PINE_VERSION` and `PINE_VERSION_CODE` set its version |
| `npm run aab:release` | A release App Bundle for Google Play, in `android/app/build/outputs/bundle/release/`, signed and versioned by the same variables as the APK. Play's versionCode is `node scripts/version-code.ts --play <version>` |
| `npm run play` | Uploads an App Bundle to Google Play (`scripts/play.ts`; see "In a release") |
| `npm run test:core` | The Kotlin core on the JVM, against an SSH server in the test and a stand-in daemon, and for a paired computer against the Pine app's real access host (pairing, calls, reconnection, refusals, several megabytes each way). That part needs Node and `npm install` in `desktop/` |
| `npm run smoke` | Builds, installs on an emulator without a window and drives the app against a test machine of its own. The one test of the WebView's hardening (no permission, no window, no file access, no navigation away), Share, the back button, the return from the background, and the system bars in dark and light (`bars-dark.png`, `bars-light.png`). It pairs end to end with the real access host: first libwebrtc alone (`LibWebRtcTest`: pairs, connects, sends 2, 4 and 6 MiB each way), then the app by a pasted link and by an App Link while running and at start, with a malformed link and an `http` service refused. `--transport-only` runs the libwebrtc test alone, `--pairing-only` that and the pairing. A cold emulator on a busy computer may say its own apps are not responding: the run answers Wait and fails only when the app itself is not responding. Run it before a release that changes `mobile/` or upgrades Capacitor |

The app takes `https` meeting services only, and the smoke's access host is on this computer. So
the run puts a TLS front with a certificate authority of its own before it, which only the debug
build trusts (network security config under `debug-overrides`, from `-PpineSmokeAuthority`;
without it, an authority whose private key was thrown away). A release build has neither. Android
verifies an App Link only against the service on the web, so the run marks the link verified by
hand (`pm set-app-links`) and opens it as a camera would.

Attaching a photo through the system's file chooser is not driven by the smoke run: check it by
hand before such a release.

## iOS

Needs a Mac with Xcode 27 and, for the simulator, an iOS simulator runtime (Xcode > Settings >
Components).

| Command | What it does |
|---|---|
| `npm run sync:ios` | Builds the page for iOS (WebKit, media on `pine-media:`) and copies it into `ios/` |
| `npm run ios` | A debug build for the simulator, not signed, in `ios/DerivedData` |
| `npm run ios:run` | Builds the app and opens it in the Simulator app |
| `npm run ipa` | The IPA of a release or a preview, not signed, in `ios/App/output/Pine-<version>.ipa` (`npm run ipa -- 0.38.0`, or a preview's `0.38.0-next.4`, whose file keeps the full version; 0.0.0 without a version). Fails unless nothing inside is signed and every binary is arm64 |
| `npm run testflight` | The same app signed by the maintainer's Apple team, uploaded to App Store Connect and put on TestFlight (`scripts/upload.ts`; see "In a release") |
| `npm run smoke:ios` | A simulator of its own without a window, the app and a test inside it, driven against a test machine on the Mac's loopback. The one test of the web view's hardening on iOS (the page's policy, no camera, microphone or motion, no file access, the media scheme and its ranges, no window, no navigation away), the safe area with and without the keyboard, a fingerprint within the screen's width, the return from the background, the status bar in dark and light, and the key kept across a relaunch. It pairs end to end with the real access host by a pasted link and a `pine:` address, with a malformed address and an `http` service refused, behind a TLS front whose authority it adds to that simulator alone (`simctl keychain add-root-cert`). `--pairing-only` runs the pairing alone. Run it before a release that changes `mobile/` or upgrades Capacitor |
| `swift test` (in `ios-core/`) | The Swift core on the Mac, against an OpenSSH `sshd` of the test's own and a stand-in daemon, and against the real access host (Node and `npm install` in `desktop/`). Apple silicon only: libdatachannel has no Intel slice for macOS |

What App Store Connect reads from the app is in `ios/App/App/`: `Info.plist` says that it uses
only exempt encryption (`ITSAppUsesNonExemptEncryption`, false: SSH and TLS with standard
algorithms) and needs arm64, which every device with iOS 17 has; `PrivacyInfo.xcprivacy`, its
privacy manifest, declares UserDefaults (reason `CA92.1`), no tracking and no data types. A change
that makes the app use another API of Apple's required-reason list declares it there too, or App
Store Connect refuses the upload.

### The app on the simulator against your own pine

Turn on Remote Login (System Settings > General > Sharing), run `npm run ios:run`, add the
simulator's key (Settings > Environments) to your `~/.ssh/authorized_keys`, and add the machine as
`you@127.0.0.1`. The simulator shares the Mac's network and loopback, and iOS does not ask about
the local network there. `ios:run` signs the build to run locally (no account needed): the
Keychain refuses an app that is not signed at all.

## The watch apps

Both are clients of the phone's app, never of the daemon. The watch sends one JSON request (`op`:
`home`, `brand`, `chats`, `chat`, `send`, `decide`, `answer`), and `WatchDesk` in both cores (`Watch.kt`,
`Watch.swift`) is the closed list of what that may become; `cases/watch.json` holds the two equal.

| Part | Wear OS | Apple Watch |
|---|---|---|
| App | `android/wear/` (Compose), an APK of its own | `ios/App/PineWatch/` (SwiftUI), embedded in the iPhone app |
| Transport | Data Layer `sendRequest` to `/pine/ask`, the phone found by the capability `pine_phone` | `WCSession.sendMessageData` |
| Phone side | `WatchService.kt` | `WatchLink.swift` |

The phone side uses the open app's `Pines`, or opens one of its own while the app is closed and lets
go of it after the last request. `npm run apk` and `apk:release` also build
`android/wear/build/outputs/apk/`; `PINE_APP_ID` and the signing key must be the phone's. Building
the iPhone app needs the watchOS platform in Xcode (`xcodebuild -downloadPlatform watchOS`).

## What the tests do not cover

The direct connection's libraries are proven on the JVM and the Mac (the cores' suites), on the
emulator and on the simulator. Not tried yet: a real phone, an Android phone with 16 KB memory
pages, cellular networks, AltStore and Sideloadly installing the IPA that carries libdatachannel,
the iOS app started cold by a `pine:` address, and finding a computer on a real network
(`NsdManager`, `NWBrowser`): the suites test reading the announcement and pairing without a code,
not the looking. Try these by hand before a release that changes that path.

## In a release

The Release workflow (`.github/workflows/release.yml`, job `android`) builds the release APK for
every release from `main` and attaches it as `Pine-<version>.apk`: `versionName` the release's
version, `versionCode` major × 1 000 000 + minor × 1 000 + patch. It takes the key from four
secrets of the environment `release`; without them it builds no APK and says so. The release APK
carries libwebrtc for arm64-v8a and armeabi-v7a only, and the job fails when a native library kept
its debug symbols. A debug APK carries all four ABIs, for emulators.

To build a release's APK again: `gh workflow run release.yml -f version=0.38.0 -f apps=android`
from `main`.

The release does not build the IPA for now: the core's `swift test` did not pass on GitHub's
Xcode 27 image. On a Mac with Xcode 27, run `npm test` in `mobile/` and `swift test` in
`mobile/ios-core/`, then `npm run ipa -- <version>`. Its build number is the TestFlight build's
(below). The IPA carries libdatachannel and OpenSSL as a framework; the script takes the vendor's
signature off that framework, so that nothing in the IPA is signed before the owner signs it.

The job `testflight` runs `npm run testflight` (`scripts/upload.ts`), which builds the app signed
by the maintainer's Apple team and uploads it to App Store Connect, for every release from `main`
and every preview from `next` (docs/adr/0005-ios-testflight.md):

| Channel | Where the build goes |
|---|---|
| A release from `main` | The external TestFlight group `Public`, the one with the public link, and Apple's Beta App Review |
| A preview from `next` | The internal group `Maintainers`, the maintainer's own devices, with no review |

Its "What to Test" is the release's commit subject. Before it builds, the job checks and tests
`mobile/` (not `swift test`, for the reason above), with a released Xcode, never a beta, which App
Store Connect refuses. It takes the App Store Connect API key from the environment `testflight`
(a key with the Admin role, which cloud-managed signing needs), and the signing team and the
bundle id from the repository variables `IOS_TEAM_ID` and `IOS_BUNDLE_ID` (`dev.pmndre.pine` when
it is not set): neither is in the code, so another maintainer's team takes over by changing those
two variables and the three secrets, with no commit. The sideloaded IPA and the Android app stay
`dev.pmndre.pine`. Without the key and the team the job uploads nothing and says so (with only
some of them it fails), and the rest of the release is unaffected. After the upload, in the same
run, `scripts/testflight.ts` puts the build into its group through the App Store Connect API. The
maintainer can run the same on a Mac: `npm run testflight -- --version <X.Y.Z or X.Y.Z-next.N>
--key <AuthKey.p8> --key-id <id> --issuer-id <uuid> --team <team id>` (`--bundle-id` for another
bundle id). It needs, once, in App Store Connect: an external group named exactly `Public` with
its public link on, an internal group named exactly `Maintainers`, and the beta agreement accepted
(without it a review submission fails with `BETA_CONTRACT_MISSING`).

The unsigned IPA and the TestFlight build carry the release's version as
`CFBundleShortVersionString` (`X.Y.Z`) and the same build number (`CFBundleVersion`): Android's
`versionCode` × 1000, plus `N` for a preview `X.Y.Z-next.N` and 999 for the release, so that a
release comes after all its previews. To build the TestFlight build of a release again, run the
workflow by hand from `main` with that release's version; `npm run testflight` keeps the build
number it was given, so a build App Store Connect already has is reported as uploaded already.

The job `play` puts the Android app on Google Play, for every release from `main` and every preview
from `next` (docs/adr/0007-android-google-play.md): `npm run aab:release` builds an App Bundle
signed with pine's release key, which is Play's upload key, and `scripts/play.ts` uploads it
through the Google Play Developer API with a service account's JSON key:

| Channel | Where the bundle goes |
|---|---|
| A release from `main` | The production track, or the track the repository variable `PLAY_TRACK` names, completed, after Google's review |
| A preview from `next` | The internal track, the maintainer's own phones |

Its "What's new" is the release's commit subject, cut to Play's 500 characters. The bundle's
versionCode is `playVersionCode` of `scripts/version-code.ts`, the iOS build number, so that every
preview and every release is a number of its own on Play; the APK keeps `versionCode`. Play signs
what it hands out with its own app signing key (Play App Signing), so a Play install and an APK
install never update over each other.

The job takes, from the environment `play` (restricted to `main` and `next`), the four
`ANDROID_*` secrets of the release key, the same as in `release`, and `PLAY_SERVICE_ACCOUNT`, the
service account's JSON key. With the four alone it builds the bundle and keeps it with the run as
an artifact, uploading nothing: Play takes an app's first bundle only by hand in Play Console. With
none it builds nothing, with only some it fails. A bundle whose versionCode Play has already is
reported and not uploaded again. An app that was never published takes only a draft release, which
the script says; where Play Console's managed publishing is on, the edit is committed without being
sent for review, and the change is sent in Play Console. By hand:
`gh workflow run release.yml -f version=<X.Y.Z> -f apps=play` from `main`, or
`npm run play -- --aab <file> --version <version> --channel <latest|next> --notes <text> --key <JSON key>`.

What Play Console needs once, by hand: the app record for `dev.pmndre.pine` (free), its store
listing, the App content declarations (privacy policy `docs/privacy.md`, Data safety: no data
collected or shared, no ads, the content rating questionnaire, target audience), the first bundle
uploaded with Play App Signing on, and the service account invited (Users and permissions) with
the permissions to release to testing tracks and to production. The service account belongs to a
Google Cloud project with the Google Play Android Developer API turned on.

The App Links statement that lets a scanned link open the Android app is served by the meeting
service with the keys `ANDROID_CERT_SHA256` names: the release key and Play's app signing key
([dev/web.md](web.md), "Deploying it").
