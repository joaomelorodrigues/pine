# 0012: On-Device Neural TTS (Swappable Voice Packs)

Status: accepted.

## Context

[ADR 0013](0013-read-aloud-mode.md) (superseding [ADR 0010](0010-voice-mode.md)) introduced
output-only **Read Aloud** (continuous conversation playback, one-shot message bubble playback,
per-device exclusivity via `speechClaim`, and mobile lock-screen media sessions) behind a swappable
`speak` / `speakStop` / `speechSession` / `speechClaim` / `onSpeech` contract. Previously, Read
Aloud relied solely on each operating system's built-in TTS (`say` / `System.Speech` / `spd-say` on
Desktop, `android.speech.tts.TextToSpeech` on Android, `AVSpeechSynthesizer` on iOS), which sounds
robotic on many devices and varies widely across OEMs.

Shipping neural voice weights inside the Desktop app, APK, or IPA would bloat every download by
85–130+ MB, and hardcoding a single TTS weight set would lock Pine to one language-coverage / size
trade-off. Moreover, bundling `espeak-ng` (GPL-3.0) inside an MIT-licensed app distributed on the
App Store and Google Play is unacceptable.

## Decision

### 1. GPL-free `sherpa-onnx` v2.0.4 runtime on Android, iOS & Desktop

All three native apps embed `sherpa-onnx` **v2.0.4** (Apache-2.0; upstream v2.0.0 removed `espeak-ng`
and `piper-phonemize` completely, leaving the runtime 100% GPL-free):

- **Android**: `sherpa-onnx-static-link-onnxruntime-2.0.4.aar` (fetched and SHA-256-verified at
  Gradle build time, never committed to git). Its `arm64-v8a` and `armeabi-v7a` binaries statically
  link ONNX Runtime into a single 16 KB ELF-aligned `libsherpa-onnx-jni.so`, request zero extra
  Android manifest permissions, and leave no `libonnxruntime.so` symbol collision risk.
  `org.apache.commons:commons-compress` (Apache-2.0) extracts `.tar.bz2` model archives on-device.
- **iOS**: official `k2-fsa/sherpa-onnx` SwiftPM package pinned to `2.0.4` (`SherpaOnnx` static
  XCFramework + pinned `onnxruntime-ios`), paired with iOS's built-in `libbz2` (`-lbz2`) for
  `.tar.bz2` archive extraction.
- **Desktop (Electron)**: `sherpa-onnx-node@2.0.4` (N-API addon, ABI-independent across Node 24
  and Electron) with only the target platform/arch optional package unpacked in
  `app.asar.unpacked` (macOS arm64/x64, Linux x64/arm64, Windows x64/arm64), signed alongside the
  app on macOS. Loaded lazily in the Electron main process (Rule 10); if unavailable on a platform,
  `DesktopSpeaker` silently falls back to OS TTS.
- **Zero model weights in app binaries**: no neural TTS weights are bundled with the APK, IPA, or
  Electron app.

### 2. Swappable Supertonic voice catalog in Settings

Rather than coupling Pine to a single weight set, a native declarative catalog (`PineVoiceModels` on
Android/iOS, `desktop/electron/voice-models.ts` on Desktop) exposes downloadable Supertonic packs
behind a single **Speech voice** setting (`Settings > General`, directly below `Speech language`):

- **`system`** (default, 0 MB): OS on-device TTS (`say` / `System.Speech` / `spd-say` /
  `TextToSpeech` / `AVSpeechSynthesizer`). Remains the permanent, automatic fallback whenever a
  neural pack is not installed, does not cover the detected reply language, or fails at
  load/synthesis time.
- **`supertonic-3`** (*Supertonic 3 · 31 languages*, 128.8 MB download, 44.1 kHz, OpenRAIL-M):
  99M-parameter int8 model covering 31 languages (`en`, `fr`, `de`, `it`, `es`, `pt`, `nl`, `ja`,
  `ko`, and more), zero G2P.
- **`supertonic-2`** (*Supertonic 2 · Multilingual*, 84.7 MB download, 44.1 kHz, OpenRAIL-M):
  66M-parameter flow-matching int8 model (`en`, `fr`, `es`, `pt`, `ko`), **zero G2P** (native
  Unicode character frontend handling numbers, dates, and abbreviations directly).

Because Supertonic operates directly on Unicode characters without `espeak-ng`, `piper-phonemize`,
or custom per-language G2P lexicons, the catalog stays uniform, permissive, and GPL-free across all
three platforms. Adding or swapping a voice pack later requires only a new catalog entry with no
changes to `ReadAloudController`, the audio playback layer, or the Settings UI.

### 3. On-demand download, SHA-256 verification, and bounded storage

- **Catalog-only HTTPS URLs**: download URLs live exclusively in native code; the WebView/renderer
  only passes catalog pack IDs (`voiceModelDownload(id)`, `voiceModelSelect(id)`,
  `voiceModelCancel(id)`, `voiceModelDelete(id)`).
- **Integrity & extraction safety**: downloads stream to a per-download staging file
  (`<id>.staging-<uuid>/download.part`) while hashing SHA-256, verify against the pinned digest
  before extraction, reject archive path traversal (`..`, absolute paths, symlinks) and unpacked
  payload sizes above 450 MB, and swap into place atomically.
- **Bounded disk**: total installed voice packs are capped at **300 MB** in app-private storage
  (`filesDir/voice-models/` on Android, `Application Support/pine/voice-models/` excluded from
  iCloud backup on iOS, `<userData>/voices/` on Desktop). Stale partial files are pruned on
  startup, and every pack can be deleted individually from Settings (reverting to `system` if
  active).
- **100% offline synthesis**: once downloaded, no text or audio ever leaves the device.
- **One-time contextual primer**: when Read Aloud starts on `system` TTS with no neural pack
  installed, a non-blocking strip above the composer offers a one-click download of Supertonic 3
  (dismissable permanently per device).

### 4. Output-only PCM wiring behind Read Aloud (`PineSpeech` / `DesktopSpeaker`)

The renderer's output-only contract (`speak` / `speakStop` / `speechSession` / `speechClaim` /
`onSpeech`) and `ReadAloudController` (`desktop/src/read-aloud.ts`) stay unchanged:

- **Android (`PineSpeech.kt` + `PineNeuralTts.kt`)**: synthesises on a dedicated background worker
  using `OfflineTts.generateWithConfigAndCallback`. Returned Float32 samples are converted to
  PCM16, measured for 24-band spectrum (`PineSoundMeter.measurePcm16`), and streamed through
  `AudioTrack` (`USAGE_ASSISTANT` / `CONTENT_TYPE_SPEECH`) inside the active `PinePlaybackService`
  lock-screen media session. Returning `0` from the generation callback aborts in-flight synthesis
  immediately on `speakStop()` or lock-screen `remoteStop`.
- **iOS (`PineSpeech.swift` + `PineNeuralTts.swift`)**: synthesises via
  `SherpaOnnxOfflineTtsWrapper.generateWithConfig` with an abortable progress callback and plays
  Float32 PCM buffers through a unified `AVAudioEngine` + `AVAudioPlayerNode` (shared with the
  background keep-alive player) under the active `.playback` / `.spokenAudio` `AVAudioSession`
  (preserving lock-screen playback, `MPNowPlayingInfoCenter` metadata, and `MPRemoteCommandCenter`
  stop/pause controls).
- **Desktop (`desktop/electron/speech.ts`, `neural-tts.ts`, `voice-models.ts`)**: synthesises off
  the main event loop via `OfflineTts.createAsync` / `generateAsync` (abortable via `onProgress`
  returning `0`), encodes Float32 samples into a temporary `0600` PCM16 WAV file, computes real
  24-band spectrum rows via `src/tui/levels.ts` (`Meter`) emitted as `bars` events in sync with
  playback, and plays via the OS built-in audio player (`/usr/bin/afplay` on macOS,
  `paplay`/`pw-play`/`aplay` on Linux, PowerShell `System.Media.SoundPlayer` on Windows) with
  instant termination and temp-file cleanup on `speakStop()`. Falls back silently to OS TTS
  (`say` / `System.Speech` / `spd-say`) whenever `system` is selected, no matching pack is
  installed, the native runtime is unavailable, or synthesis/playback fails.
- **Language mismatch & resilience**: if the active pack does not cover a reply's detected
  language, Pine checks if another installed pack covers that language before falling back
  transparently to OS TTS. Any model load or synthesis error falls back immediately to OS TTS
  without stalling Read Aloud playback.

## Consequences

- Read Aloud on Android, iOS, and Desktop gains natural, low-latency, offline neural voices
  (Supertonic 2 & 3) with zero model weight in the app binaries, zero G2P dependencies, and zero
  GPL code.
- Switching voice packs or adding new models is isolated to Settings + the native catalog, leaving
  `ReadAloudController`, lock-screen media sessions, and cross-window `speechClaim` unchanged.
- App binaries carry only the statically linked or unpacked `sherpa-onnx` native runtime for the
  target architecture.
