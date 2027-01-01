# Releasing pine and its apps

For contributors. The short branch and commit-prefix rules live in [AGENTS.md](../../AGENTS.md); how a version reaches an owner is in [operations.md](operations.md).

## Versioning and branches

Work goes to `next`, the repository's default branch, and `main` is what was released. Every
push to `next` is a preview of the release it leads up to, and every push to `main` a release.
A release's version follows from the commit messages since the last one
(`scripts/version.mjs`, tested in `test/release.test.ts`):

| A commit since the last release | Raises |
|---|---|
| has `BREAKING CHANGE` in its message, or `!` before the colon of its subject (`feat!: ...`) | the major number (the minor one while pine is below 1.0.0) |
| has a subject that starts with `feat:` or `feat(scope):` | the minor number |
| anything else | the patch number |

So an ordinary push is a patch release, and the subject line is how you say that it is more.
The subject line is also what an owner reads after `pine update` ("What changed since ..."):
the package carries the subjects of its last releases (`scripts/changes.mjs` writes
`changes.json` when it is built). Write it as a sentence that says what is different for them.
To pick a version by hand, set it in `package.json`: it is used as it is while it is ahead of
what the commits call for. A commit message that contains `[skip release]` publishes nothing.
Put it on a commit that changes a file under `.github/workflows/`: the workflow's token may not mark a
release at such a commit, so the package would reach npm and the tag would be missing, and the next
release would work out the same version again and be refused by npm.

A push to `next` is published as `<the release it would be>-next.<N>` under npm's tag `next`
(`previewOf`), and as a pre-release on GitHub: `npm install -g @pmndre/pine` never gets one,
and a pine that is a preview follows that tag (`pine update`). To release what was tried,
move `main` forward to `next`:

```bash
git push origin next:main
```

Always forward and never with a merge commit: what a release changed is read from `main`'s
own line of commits (`git log --first-parent` in `scripts/build.mjs`), and a merge commit
there would stand in for all the commits it brought.

## macOS app

A release from `main` also gets the Pine app, attached to its GitHub release as a disk image
for each kind of Mac, with what the app updates itself from: the app zipped after notarisation
(`Pine-<version>-<arch>.zip`) and its Squirrel.Mac feed (`Pine-<arch>.json`, made by
`desktop/scripts/update-feed.ts`, tested in `desktop/test/update-feed.test.ts`). The jobs `app-arm64` and `app-x64` in
`release.yml` (calling `release-mac.yml`, with `app-x64` waiting for `app-arm64` so Apple Silicon builds and uploads first) both run on `macos-15-intel` to avoid GitHub's hosted macOS arm64 runner starvation while keeping the arm64 pool free for TestFlight: `desktop/scripts/pack.mjs --dmg --arch <arch>`, then Mach-O architecture checks on the bundled single-arch binaries plus Apple's own check of the signed app (`spctl` and `stapler`), then the upload. On a manual rebuild without `replace=true`, `release-mac.yml` skips the build up front when all three assets for that architecture are already on the release. The job does not start the app:
`smoke.mjs` drives its window, and a test that drives the window does not belong in a release,
where a renamed part of the page holds back the disk images of an app that runs. Run it on a
Mac of your own before a release that changed how the app is packed or its page is built
(the commands above). Signing and notarising
take five secrets in an environment `release`, which the top of `release.yml` lists; without
them the job builds nothing and says so. An app that is not signed and notarised is never
uploaded. npm does not wait for the app: a release has no disk images for the minutes Apple
takes. The app of a release can be built again by hand, without publishing anything
(`gh workflow run release.yml -f version=0.38.0`, from `main`): from that release's tag, with
the workflow as it is on `main` now, which is the way to repair a release whose macOS app job
failed. Such a run adds only what the release is missing and replaces nothing: a file that is
there already keeps its bytes, which Homebrew, winget, Scoop and the AUR pin by their hash, and
the log names each one it kept. `-f replace=true` replaces them, for when that is meant; to
replace one file only, delete it from the release first and run without it. `-f apps=android`
builds one app alone (a comma list without spaces of `mac`, `linux`, `windows`, `android`, `ios` (the TestFlight build), `play` (Google Play); empty
is all of them). The release's notes say that the Windows app is signed only when
`app-windows-sign` signed and uploaded its installers: that job adds the sentence with the link to
the code signing policy, `scripts/release.mjs` does not. The helpers need the macOS 26 SDK, so the job selects the newest Xcode on the runner.

## Linux and Windows apps

A release from `main` gets the Pine app for Linux (`app-linux`: an AppImage and a deb for x64 and
arm64, started under a virtual screen, each AppImage repacked with its update information, a `.zsync`
and its AppStream metainfo by `desktop/scripts/appimage-update.sh`, with checksums and GitHub's attestation) and for Windows
(`app-windows` packs and starts each, `app-windows-sign` has both folders and then both installers
signed through SignPath Foundation: two approvals a release at signpath.io; four secrets in the
environment `release`, listed above the job; without them the installers go out unsigned). Only pine's own
programs are signed (`desktop/signpath/`, whose README says how it is set up), and each has to say
"Pine" and the release's version: the `pack` job of `test.yml` checks that on Windows, for a push to `next`. The signing
is tried from any branch without a release (`gh workflow run release.yml --ref <branch> -f
version=0.0.1 -f signing_trial=true`): only the two Windows jobs, with the environment
`signing-trial` and SignPath's test certificate, the installers an artifact of the run. The Windows
app talks to pine in WSL as to another machine (`desktop/electron/wsl.ts`), and no runner of
GitHub's has WSL: `desktop/test/wsl.test.ts` tests it on a stand-in, and a real round trip is by
hand on a Windows computer. After `app-linux`, the job `aur` moves the AUR package
`pine-desktop-bin` to the release (`packaging/aur/pine-desktop-bin/PKGBUILD`, its version and the
two debs' checksums) and pushes it with the secret `AUR_SSH_PRIVATE_KEY` of the environment
`release`. After `app-windows-sign`, the job `winget` opens the pull request for `pmndre.Pine` at
microsoft/winget-pkgs with the secret `WINGET_TOKEN` (a classic token of abernier's with
`public_repo`); without its secret each job submits nothing and says so.

## Android APK and Google Play

A release from `main` gets the Android app too (the job `android` in `release.yml`, on the
same skeleton as `app`, on Linux): `npm run apk:release` in `mobile/`, signed with the release
key, `versionName` the release's version and `versionCode` major·1 000 000 + minor·1 000 +
patch (`mobile/scripts/version-code.ts`, tested in `mobile/test/version.test.ts`), checked with
`apksigner verify`, uploaded as `Pine-<version>.apk`. The key takes four secrets in the
environment `release`: `ANDROID_KEYSTORE` (the keystore file, as base64), `ANDROID_KEYSTORE_PASSWORD`,
`ANDROID_KEY_ALIAS` and `ANDROID_KEY_PASSWORD`. Without any of them the job builds nothing and
says so; with only some it fails. The keystore file is removed whatever happens, and none is
ever committed. Keep that key: Android installs an update only over an app signed with the
same one. The release APK packs its native libraries (Google's libwebrtc) for arm64-v8a and
armeabi-v7a alone, stripped by the NDK `mobile/android/variables.gradle` pins, and the job fails
when one still carries `.debug_info`. Before the APK is built the job runs `npm run check` and `npm test` in `mobile/`. The
smoke test is not run there (`npm run smoke`, on a computer of your own, with an emulator).

Every release from `main` puts the Android app on Google Play (the jobs `play-build` and `play` in
`release.yml`, docs/adr/0007-android-google-play.md): `play-build` runs in the environment `release`
(reusing the four `ANDROID_*` secrets without duplicating them) to build `npm run aab:release` in
`mobile/`, an App Bundle signed with the release key, which is Play's upload key (Play signs what
it hands out with its own app signing key, Play App Signing, so a Play install and an APK never
update over each other), with `playVersionCode` (the iOS build number: Play takes no versionCode
twice), checks the upload key's certificate, and keeps the bundle as a run artifact. `play` then
runs in the environment `play` with `PLAY_SERVICE_ACCOUNT` (a Google Cloud service account's JSON
key, invited in Play Console) and uploads the bundle via `mobile/scripts/play.ts` (Node's own
modules, an RS256 JWT for Google's token address and no other, the Play Developer API's edits;
tested in `mobile/test/play.test.ts` against a stand-in API) to the production track (or the track
the repository variable `PLAY_TRACK` names), with the commit subject as "What's new". A bundle
whose versionCode Play has already is no error. Without `PLAY_SERVICE_ACCOUNT`, `play-build` still
keeps the signed bundle as an artifact for manual upload in Play Console. The App Links statement
names the release key and Play's app signing key (`ANDROID_CERT_SHA256` in
`web/relay/wrangler.jsonc`), so a pairing link opens the app whichever installed it. Play refuses
a bundle whose target API level is more than a year behind the latest Android
(`targetSdkVersion` in `mobile/android/variables.gradle`).

## iOS IPA and TestFlight

A release from `main` does not get the unsigned IPA for now: the job that built it was taken out of
`release.yml` because the core's `swift test` did not pass on GitHub's `xcode-27` preview image.
The IPA is made by hand on a Mac (`npm run ipa -- <version>` in `mobile/`): not signed,
`Pine-<version>.ipa`, which whoever installs it signs with their own Apple ID (AltStore,
Sideloadly; docs/adr/0002-ios-app.md). Nothing about Apple signing is stored in the repository;
the TestFlight build's key is a secret of the environment `testflight` (below). Run `npm run check` and `npm test` in `mobile/` and `swift test` in
`mobile/ios-core/` before building it. `scripts/ipa.ts` archives for devices with code signing
off and the packages at their committed versions (`-onlyUsePackageVersionsFromResolvedFile`:
swift-collections is held where it compiles on Xcode 27), sets `CFBundleShortVersionString` to
the version (`X.Y.Z`) and `CFBundleVersion` to the iOS build number (below), and fails unless nothing inside the
IPA is signed (the vendor's signature on the embedded `OpenSSL.framework`, which libdatachannel
needs, is taken off), the app binary is arm64, and libdatachannel and OpenSSL are inside. The
smoke test is `npm run smoke:ios`, on a Mac of your own.

The iOS app goes to TestFlight, signed by the maintainer's Apple team
(docs/adr/0005-ios-testflight.md). Whose team and which bundle id are no part of the code: they
are the repository variables `IOS_TEAM_ID` and `IOS_BUNDLE_ID` (`dev.pmndre.pine` when it is not
set), so another maintainer's team takes over by changing those two variables and the three
secrets below, with no commit. The sideloaded IPA and the Android app stay `dev.pmndre.pine`. The job
`testflight` in `release.yml`, for every push to `main` and to `next` and for
`workflow_dispatch`, runs `npm run testflight` in `mobile/` (`mobile/scripts/upload.ts`). The same
script runs on the maintainer's Mac: `npm run testflight -- --version <X.Y.Z or X.Y.Z-next.N>
--key <AuthKey.p8> --key-id <id> --issuer-id <uuid> --team <team id>`. It archives the same app unsigned and
signs it at the export, automatically with the API key (`-allowProvisioningUpdates`,
`DEVELOPMENT_TEAM` and `PRODUCT_BUNDLE_IDENTIFIER` on the command line only,
never in the project, so the unsigned and simulator builds are unchanged) and Apple's
cloud-managed distribution certificate: no `.p12`, no profile, no fastlane. An archive signed
automatically would be signed for development first, and a runner's empty keychain made a new
"Apple Development: Created via API" certificate in the team's account at every run. It exports
for App Store Connect with destination `upload` and keeps the build number (`manageAppVersionAndBuildNumber` false), so
a rebuild of a tag is reported as uploaded already. Then, in the same process, it calls
`distribute()` of `mobile/scripts/testflight.ts` (Node's own modules, a JWT signed ES256; tested
in `mobile/test/testflight.test.ts` against a stand-in API), which talks to the App Store Connect
API: it waits for the build to be processed, sets "What to Test" to the release's commit
subject, and puts a release from `main` into the external group `Public` (the one with the public
link) and submits it to Beta App Review, a preview from `next` into the internal group
`Maintainers`, with no review. A build already in its group or already submitted is no error.
`testflight.ts` keeps a command line of its own, to distribute a build that was uploaded already
by hand. Signing takes four values, the key's three and the team: without any of them
`upload.ts` uploads nothing and says so; with only some it fails. The job runs in the environment `testflight`, whose deployment branches are `main` and
`next`, with three secrets: `ASC_KEY` (the content of the App Store Connect API key's `.p8` file,
role Admin, which cloud-managed signing needs; App Manager is not enough), `ASC_KEY_ID` and
`ASC_ISSUER_ID`, and is given the variables `IOS_TEAM_ID` and `IOS_BUNDLE_ID`. Its first step only
looks whether the three secrets and `IOS_TEAM_ID` exist; only the upload step is given them, and
the key is written into a temporary folder that a last step removes whatever happened. Without
any of the four the job passes and says that nothing was uploaded; with only some it fails.
npm, the Mac app and the Android app never wait for it. Before it builds, the job runs `npm run
check` and `npm test` in `mobile/`; it does not run `swift test`, for the reason above.
The environment `release` stays restricted to `main`. The public link is the repository variable
`TESTFLIGHT_LINK`: `scripts/release.mjs` puts it at the top of the notes of a release from `main`
(never of a preview), and leaves it out unless it is `https://testflight.apple.com/join/<code>`.
No address of it is written into the code or the docs.
What App Store Connect must have once, by hand: the app record for `dev.pmndre.pine`, an
external group named exactly `Public` with its public link on, an internal group named exactly
`Maintainers` (the names are `EXTERNAL_GROUP` and `INTERNAL_GROUP` in `testflight.ts`), the beta
review information, and the beta agreement accepted, without which a submission fails with
`BETA_CONTRACT_MISSING`.
The iOS build number (`CFBundleVersion`, the same for the unsigned IPA and the TestFlight build,
`iosVersion` in `mobile/scripts/version-code.ts`, tested in `mobile/test/version.test.ts`)
is Android's versionCode × 1000 + N, where N is the `N` of a preview `X.Y.Z-next.N` (1 to 998)
and 999 for the release `X.Y.Z`, so that a release sorts after all its previews and a rebuild of
a tag is the same build; Android's versionCode is unchanged. The app declares
`ITSAppUsesNonExemptEncryption` false and `UIRequiredDeviceCapabilities` arm64 in its
Info.plist, carries a privacy manifest (`mobile/ios/App/App/PrivacyInfo.xcprivacy`: UserDefaults,
reason `CA92.1`, no tracking, no collected data; an API of Apple's required-reason list that the
app comes to use is declared there too, or App Store Connect refuses the upload), and has `docs/privacy.md` as
its privacy policy ("Data Not Collected"). Signing and upload have no test without the key: they
are verified on the maintainer's Mac and by the first push to `next`. A TestFlight install and a
sideloaded one are signed by different teams and so hold different Keychain keys: the manual says
so (`docs/references/mobile.md`).

To submit an already-uploaded release build to the **App Store** (production, not TestFlight), run
the manual workflow `.github/workflows/app-store.yml` (`gh workflow run app-store.yml --ref main`,
optional `-f version=X.Y.Z`, `-f notes="…"`, `-f release_type=AFTER_APPROVAL|MANUAL`,
`-f submit=false` for draft-only). It runs `mobile/scripts/app-store.ts` in the same `testflight`
environment (no new secrets), checks that the `VALID` build exists on App Store Connect and no other
review is in flight, creates or reuses an editable iOS App Store version, attaches the build, sets
`en-US` What's New (from `notes`, or commit subjects since the currently live App Store tag when
omitted), and submits it through App Store Connect's `reviewSubmissions` API.

## Visual changelog & PR media

UI pull requests can include static captures under `## Evidence`
(`.github/pull_request_template.md`) for code review, or a uniform 16:9 demo reel generated with
`/skill:pr-reel`. To keep release galleries visually uniform, `scripts/changelog.mjs` only picks
up reels explicitly marked with `<!-- pr-reel -->` (linking a `preview.gif` thumbnail to its HD
`.mp4` video); plain static screenshots stay in the PR body for review only. Add
`<!-- changelog-ignore -->` on a reel line (or `<!-- changelog-ignore-pr -->` in the body) to opt
a reel out of release notes, `<!-- pr-reel-skip -->` to skip automated reel generation, or
`<!-- pr-reel-standalone -->` to keep a stacked PR out of chain grouping. Maintainers and trusted
collaborators can also add an optional `<!-- pr-reel-brief ... -->` key-value block (parsed via
`.agents/skills/pr-reel/scripts/parse-pr-brief.mjs`) with bounded creative hints (`surface`,
`device`, `mode`, `theme`, `audio`, `title`, `subtitle`, `focus`) without altering release-locked
art direction.

`scripts/changelog.mjs` extracts PR numbers from the commits entering a release, reads `pr-reel`
embeds from those PR bodies via `gh api` (with retries), and renders a mobile-safe inline thumbnail
strip (`<p>` with wrapped `<img width="210">`, no `<table>`). `scripts/release.mjs` prepends it
to the GitHub Release notes alongside `--generate-notes` (failures are skipped so an API hiccup
never blocks a release).

To preview or update `CHANGELOG.md` before moving `main` forward (optionally with a release reel):

```bash
npm run changelog -- --version v0.79.0
npm run changelog -- --version v0.79.0 --write \
  --reel-poster https://.../v0.79.0-reel.webp \
  --reel-video https://.../v0.79.0-reel.mp4
```

PR demo reels: the repository ships `.agents/skills/pr-reel/` (invoke `/skill:pr-reel`;
`device-reel` is pinned in `skills-lock.json` and restored on demand via `npx skills install` into
gitignored `.agents/skills/device-reel/`). `device-reel` drives the brief, look selection (including
optional Pine looks in `.agents/skills/pr-reel/looks/`), gates, and 2D (`--stage edit`) or 3D
(Blender, with `scripts/ensure-model.mjs` fetching an optional CC-BY-4.0 laptop GLB into gitignored
`.scratch/reel-assets/` with SHA-256 verification) assembly. Finished reels are published to a
GitHub Gist as an HD `.mp4` plus a clickable thumbnail (`preview.gif` or hero poster frame) wrapped
in `<!-- pr-reel --> ... <!-- /pr-reel -->` under `## Evidence`.

## npm publishing

Publishing needs no stored secret: on npmjs.com the package names this repository and
`release.yml` as a trusted publisher. A repository secret `NPM_TOKEN` is used instead if one exists.
