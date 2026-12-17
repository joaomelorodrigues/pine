# 0012: On-Device Neural TTS (Swappable Voice Packs)

Status: accepted.

## Context

[ADR 0010](0010-voice-mode.md) introduced open-app Voice Mode behind a swappable `speak` /
`speakStop` / `onSpeech` contract, and [ADR 0011](0011-voice-full-duplex.md) added full-duplex
hardware AEC and on-device Silero VAD vocal barge-in on Android 13+ and iOS 17+. Both phases relied
on the operating system's built-in TTS (`android.speech.tts.TextToSpeech` and
`AVSpeechSynthesizer`), which sounds robotic on many devices and varies wildly across OEMs.

Shipping neural voice weights inside the APK/IPA would bloat every download by 20–130+ MB, and
hardcoding a single TTS model would lock Pine to one speed/quality/license trade-off. Moreover,
bundling `espeak-ng` (GPL-3.0) inside an MIT-licensed mobile app distributed on the App Store and
Google Play is unacceptable.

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
  Electron app. The same `sherpa-onnx` runtime prepares Phase 5 ("Hey Pine" keyword spotting)
  without adding a second inference engine.

### 2. Engine-agnostic swappable voice catalog in Settings

Rather than coupling Pine to a single model family, a native declarative catalog (`PineVoiceModels`)
exposes multiple downloadable engines behind a single **Speech voice** setting (`Settings >
Conversations`, directly below `Voice language`):

- **`system`** (default, 0 MB): OS on-device TTS (`TextToSpeech` / `AVSpeechSynthesizer`). Remains
  the permanent, automatic fallback whenever a neural pack is not installed, does not cover the
  detected reply language, or fails at load/synthesis time.
- **`supertonic-2`** (*Supertonic 2 · Multilingual*, 84.7 MB download, 44.1 kHz, OpenRAIL-M):
  66M-parameter flow-matching int8 model (`en`, `fr`, `es`, `pt`, `ko`), **zero G2P** (native
  Unicode character frontend handling numbers, dates, and abbreviations directly).
- **`supertonic-3`** (*Supertonic 3 · 31 languages*, 128.8 MB download, 44.1 kHz, OpenRAIL-M):
  99M-parameter int8 model covering 31 languages (`en`, `fr`, `de`, `it`, `es`, `pt`, `nl`, `ja`,
  `ko`, and more), zero G2P.
- **`piper-fr-siwis`** (*Piper Français · Siwis*, 20.9 MB download, 22.05 kHz, CC-BY 4.0): fast
  VITS medium int8 voice using a built-in permissive French grapheme-to-IPA converter passing
  `phonemeCodepoints` directly to `sherpa-onnx` (no `espeak-ng`, no GPL).
- **`piper-en-lessac`** (*Piper English · Lessac*, 27.3 MB download = 21.0 MB model + 6.3 MB
  `lexicon-en-us.txt`, 22.05 kHz, permissive): fast VITS medium int8 voice using `sherpa-onnx`'s
  native lexicon frontend plus permissive text/number normalisation.

Adding or swapping a voice pack later (for example Kokoro-82M or another ONNX model supported by
`sherpa-onnx`) requires only a new catalog entry with no changes to `VoiceModeController`, the
audio pipeline, or the Settings UI.

### 3. On-demand download, SHA-256 verification, and bounded storage

- **Catalog-only HTTPS URLs**: download URLs live exclusively in native code; the WebView/renderer
  only passes catalog pack IDs (`voiceModelDownload(id)`, `voiceModelSelect(id)`,
  `voiceModelCancel(id)`, `voiceModelDelete(id)`).
- **Integrity & extraction safety**: downloads stream to a `.tmp` file while hashing SHA-256,
  verify against the pinned digest before extraction, reject archive path traversal (`..`, absolute
  paths, symlinks) and unpacked payload sizes above 450 MB, and swap into place atomically.
- **Bounded disk**: total installed voice packs are capped at **300 MB** in app-private storage
  (`filesDir/voice-models/` on Android, `Application Support/pine/voice-models/` excluded from
  iCloud backup on iOS, `<userData>/voices/` on Desktop). Stale partial files are pruned on
  startup, and every pack can be deleted individually from Settings (reverting to `system` if
  active).
- **100% offline synthesis**: once downloaded, no text or audio ever leaves the device.

### 4. Seamless PCM/AEC/barge-in wiring behind `PineSpeech`

The renderer's `speak` / `speakStop` / `onSpeech` contract and `VoiceModeController` stay
unchanged:

- **Android (`PineSpeech.kt` + `PineNeuralTts.kt`)**: synthesises on a dedicated background worker
  using `OfflineTts.generateWithConfigAndCallback`. Returned Float32 samples are converted to
  PCM16, measured for 24-band spectrum (`PineSoundMeter.measurePcm16`), and streamed through
  `AudioTrack` (`USAGE_VOICE_COMMUNICATION` while `PineAudioPipeline.isActive`, else
  `USAGE_ASSISTANT`), feeding `pipeline.onTtsPlaybackRms()` for vocal barge-in. Returning `0` from
  the generation callback aborts in-flight synthesis immediately on `speakStop()` or vocal
  barge-in (`< 10 ms` acoustic cutoff).
- **iOS (`PineSpeech.swift` + `PineNeuralTts.swift`)**: synthesises via
  `SherpaOnnxOfflineTtsWrapper.generateWithConfig` with an abortable progress callback, converts
  Float32 PCM to `PineAudioPipeline.ttsPlaybackFormat` (24 kHz mono Float32) when full-duplex is
  active (preserving hardware VoiceProcessingIO AEC, live 24-band FFT bars, and `< 5 ms` barge-in
  cutoff), or plays through a dedicated `AVAudioEngine` + `AVAudioPlayerNode` outside full-duplex
  mode.
- **Desktop (`desktop/electron/speech.ts`, `neural-tts.ts`, `voice-models.ts`, `g2p.ts`)**:
  synthesises off the main event loop via `OfflineTts.createAsync` / `generateAsync` (abortable
  via `onProgress` returning `0`), encodes Float32 samples into a temporary `0600` PCM16 WAV file,
  computes real 24-band spectrum rows via `src/tui/levels.ts` (`Meter`) emitted as `bars` events in
  sync with playback, and plays via the OS built-in audio player (`/usr/bin/afplay` on macOS,
  `paplay`/`pw-play`/`aplay` on Linux, PowerShell `System.Media.SoundPlayer` on Windows) with
  instant termination and temp-file cleanup on `speakStop()`. Falls back silently to OS TTS
  (`say` / `System.Speech` / `spd-say`) whenever `system` is selected, no matching pack is
  installed, the native runtime is unavailable, or synthesis/playback fails.
- **Language mismatch & resilience**: if the active single-language pack does not match a reply's
  detected language, Pine checks if another installed pack covers that language before falling back
  transparently to system TTS. Any model load or synthesis error falls back immediately to system
  TTS without stalling the conversational loop.

## Consequences

- Voice Mode on Android, iOS, and Desktop gains natural, low-latency, offline neural voices with
  zero model weight in the app binaries and zero GPL dependencies.
- Switching voice engines or adding new models is isolated to Settings + the native catalog.
- App binaries carry only the statically/unpacked `sherpa-onnx` native runtime for the target
  architecture, which will be reused directly by Phase 5 wake-word detection.
