# 0011: Full-Duplex Voice Mode & Vocal Barge-In

Status: accepted.

## Context

[ADR 0010](0010-voice-mode.md) shipped open-app Voice Mode with streaming on-device TTS, live
24-band audio meters, and tap-to-interrupt (`Interrupt` button). In half-duplex mode, the microphone
must disarm before TTS starts to prevent the recogniser from transcribing the assistant's own voice,
so interrupting a long reply still requires tapping the screen.

The next step toward hands-free "Hey Pine" (Phase 3) is **full-duplex vocal barge-in** on mobile
(Android 13+ and iOS 17+): keep the microphone continuously captured with hardware acoustic echo
cancellation (AEC) and on-device voice activity detection (VAD) while TTS speaks, cut playback
immediately when the owner speaks, and preserve the opening syllables of the interruption into STT
without changing Dictation (`Mic`) or weakening WebView isolation.

## Decision

### 1. Unified 16 kHz mono native full-duplex audio pipeline (`PineAudioPipeline`)

Both Android and iOS introduce a dedicated session-scoped native audio pipeline activated only while
Voice Mode is open (`voiceSession(true)` / `voiceSession(false)`), leaving Dictation (`Mic`) and
non-Voice-Mode TTS untouched:

- **Android 13+ (`PineAudioPipeline.kt`)**:
  - Opens a single `AudioRecord` (`MediaRecorder.AudioSource.VOICE_COMMUNICATION`, 16 kHz mono
    PCM16) with hardware `AcousticEchoCanceler` and `NoiseSuppressor` enabled on its session.
  - Switches `AudioManager` to `MODE_IN_COMMUNICATION` (requiring `MODIFY_AUDIO_SETTINGS`, normal
    install-time permission) and routes output via `setCommunicationDevice()` preferring wired/USB/BT
    headsets when attached and explicitly forcing `TYPE_BUILTIN_SPEAKER` otherwise so Voice Mode
    never drops to the phone earpiece. Dynamic plug/unplug updates via `AudioDeviceCallback` also
    toggle speaker vs. headset barge-in thresholds.
  - `PineSpeech.kt` switches its `AudioTrack` usage from `USAGE_MEDIA` to
    `USAGE_VOICE_COMMUNICATION` while the pipeline is active so Android's HAL AEC cancels TTS
    playback against the capture stream, feeds smoothed playback RMS into the detector, and cuts
    playback directly from the capture thread on barge-in (`stopImmediateForBargeIn()`).
  - `PineVoice.kt` attaches an `EXTRA_AUDIO_SOURCE` pipe (`ParcelFileDescriptor.createPipe()`) to
    the same `PineAudioPipeline` instead of opening a second `AudioRecord`, eliminating mic
    contention.
  - Devices below Android 13 (API < 33) or where AEC/capture init fails return
    `{ fullDuplex: false }` and fall back transparently to ADR 0010 half-duplex tap barge-in.

- **iOS 17+ (`PineAudioPipeline.swift`)**:
  - Runs a single `AVAudioEngine` with `AVAudioSession` category `.playAndRecord`, mode
    `.voiceChat`, options `[.defaultToSpeaker, .allowBluetoothHFP, .allowBluetoothA2DP]`, and
    `inputNode.setVoiceProcessingEnabled(true)` (Apple's hardware VoiceProcessingIO AEC).
  - Attaches an `AVAudioPlayerNode` (24 kHz mono Float32) to the **same** `AVAudioEngine`. While
    full-duplex is active, `PineSpeech.swift` synthesises via
    `AVSpeechSynthesizer.write(_:toBufferCallback:)` converted into that `AVAudioPlayerNode`, which
    gives both true hardware VPIO AEC cancellation and live 24-band FFT `bars` during iOS TTS (plus
    `< 5 ms` stop on barge-in).
  - An input tap resamples capture to 16 kHz mono Float32 for VAD, the pre-roll ring buffer, and
    `SFSpeechAudioBufferRecognitionRequest` (via `PineVoice.swift`).
  - Session activation/deactivation runs off the main thread (`Task.detached` / global queue) to
    avoid iOS `AVAudioSession` main-thread hang warnings. If VPIO is unavailable (for example on a
    headless simulator), `voiceSession(true)` returns `{ fullDuplex: false }` and falls back to
    half-duplex.

- **Phase 4 wake-word seam**: both `PineAudioPipeline.kt` and `PineAudioPipeline.swift` expose a
  pluggable 16 kHz mono PCM consumer hook (`addPcmConsumer` / `removePcmConsumer`) so Phase 4
  keyword spotting (`sherpa-onnx`) taps the exact same AEC-cleaned stream without a second capture
  pipeline.

### 2. Zero-dependency on-device Silero VAD (`silero_vad_16k.safetensors`)

Rather than bundling ONNX Runtime (~18 MB of Android `.so` libraries that would also collide with
Phase 4 `sherpa-onnx`'s `libonnxruntime.so`, and whose upstream SwiftPM repo is unmaintained), both
platforms share one canonical MIT-licensed weight file:

- `mobile/models/silero_vad_16k.safetensors` (1.24 MB, 15 fp32 tensors from `snakers4/silero-vad`
  16 kHz model; shared by Android via Gradle `assets.srcDirs` and iOS via Xcode bundle resources
  without duplicating in git).
- `PineVad.kt` (Kotlin) and `PineVad.swift` (Swift + Accelerate `vDSP_dotpr`) implement the exact
  Silero VAD v5/v6 forward pass (64-sample sliding context, reflection-padded STFT magnitude, 4-stage
  1D Conv encoder, 128-unit LSTM, 1x1 sigmoid head) in ~150 lines each, running in `< 0.5 ms` per
  32 ms (512-sample) frame on mobile CPUs with zero external native dependencies.

### 3. Anti-false-positive barge-in & zero-clipping pre-roll

Both `BargeInDetector` implementations share identical, hardware-calibrated rules (verified on
Pixel 5 loudspeaker against live external speech):

- **Grace window**: 250 ms on speakerphone (200 ms on headset) after TTS playback starts while
  stepping Silero VAD to keep its LSTM state warm and letting hardware AEC converge.
- **Sustained confirmation with double-talk dip tolerance**: requires 5 voiced frames (~160 ms) on
  speakerphone (4 frames / ~128 ms on headset) with `prob >= 0.72` (headset `0.55`), at least 2
  energetic frames above `minRms` (`0.015` speaker / `0.006` headset) and the echo guard
  (`prob >= 0.88` or `rms >= playbackRms * 0.14`), tolerating up to 2 dropout frames (64 ms) when
  hardware AEC + NS momentarily suppresses energy between syllables during double-talk.
- **1.0 s circular pre-roll ring buffer**: every captured sample is written into a lock-protected
  16,000-sample ring buffer with a monotonic `totalSamplesWritten` counter. On vocal barge-in:
  1. The detector anchors `fromSample = onsetSample - 4000` (250 ms before the first voiced frame).
  2. Native silences TTS immediately (`AudioTrack.pause/flush` or `AVAudioPlayerNode.stop`) and
     emits `{ type: "bargeIn" }` on `onSpeech`.
  3. `VoiceModeController` suppresses remaining streamed `delta` tokens for the interrupted turn and
     immediately calls `voiceStart()` (zero rearm delay, no redundant `speakStop()`).
  4. When STT attaches to `PineAudioPipeline`, the pipeline atomically replays
     `[fromSample .. now]` before live frames so opening words are never clipped.
- **Approval safety**: whenever `tab.approvals.size > 0`, `VoiceModeController` calls
  `bridge.voiceBargeIn(false)` so ambient speech cannot trigger barge-in while an approval card is
  open, and re-enables it once resolved.
- **Lifecycle teardown**: backgrounding or closing the app stops `PineAudioPipeline`, releasing the
  microphone and restoring `AudioManager` / `AVAudioSession`.

## Consequences

- Mobile Voice Mode supports hands-free vocal interruption on speakerphone and headsets with no
  extra native runtime binaries and zero change to Dictation (`Mic`) or WebView security boundaries.
- iOS Voice Mode TTS gains real 24-band FFT bars while full-duplex is active.
- Android APK adds `android.permission.MODIFY_AUDIO_SETTINGS` (normal, non-runtime permission;
  allowlisted in `mobile/test/config.test.ts` and `.github/workflows/release.yml`).

## Follow-Ups

- **Desktop full-duplex**: wire macOS `AVAudioEngine` VPIO (`voice.swift`) + native PCM TTS playback
  and Windows/Linux AEC so Desktop Voice Mode gets vocal barge-in too.
- **Semantic end-of-turn**: layer prosodic/semantic turn detection (e.g. Smart Turn v3) onto the
  same 16 kHz capture stream to replace heuristic silence timers.
- **Phase 4 ("Hey Pine" wake-word)**: attach on-device KWS (`sherpa-onnx`) to
  `PineAudioPipeline`'s `PcmConsumer` hook plus opt-in Android foreground microphone service.
