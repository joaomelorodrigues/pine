# 0010: Voice Mode (open-app conversational loop)

Status: superseded by [0013-read-aloud-mode.md](0013-read-aloud-mode.md).

## Context

On-device speech dictation (`voiceStart` / `voiceStop` / `onVoice`) works across Desktop, Android,
and iOS (`PineVoice.kt`, `PineVoice.swift`, `src/tui/voice.ts`), staging transcribed words into the
composer draft and strictly never auto-sending. The goal is to evolve Pine toward a hands-free
"Hey Pine" conversational experience (priority mobile, full-duplex with wake-word and acoustic echo
cancellation) without weakening dictation's safety invariant or breaking WebView isolation
(`getUserMedia` stays blocked in the mobile WebView; all audio stays native).

## Decision

**Strict boundary between Dictation and Voice Mode.**
- **Dictation** (`Mic` button / `/voice`) remains strictly `never auto-sent`: speech only populates
  the draft and waits for explicit owner submission.
- **Voice Mode** (`AudioLines` button beside `Mic`) is an explicit, conversation-scoped opt-in
  session. Only while Voice Mode is active on a tab does finalised speech auto-send as the owner's
  message, followed by streaming TTS playback of the assistant's reply and automatic re-arming of the
  microphone once playback finishes.

**Swappable on-device TTS contract (`speak` / `speakStop` / `onSpeech`).**
Every native host exposes the same minimal speech contract to the renderer so the synthesis backend
can later be swapped (for example to an on-device neural engine such as Piper or Kokoro) without
changing the UI or conversational turn controller:

- `speak(text, { id?, language?, flush? })`: queues (or replaces when `flush: true`) an utterance
  on the device's speech synthesizer. Audio and text stay strictly on the device.
- `speakStop()`: immediately interrupts active playback and drops any queued utterances.
- `onSpeech(fn)`: emits `{ type: "start" | "done" | "error" | "pulse" | "bars", id?, error?, bars? }`
  so the renderer knows when the last queued sentence finishes and drives the speaking waveform
  from real 24-band PCM spectrum analysis (`PineSoundMeter.kt` on Android via `AudioTrack` playback
  of synthesized WAV files, `AVSpeechSynthesizer` word-range `pulse` + envelope fallback on iOS).
- `onVoice(fn)`: emits throttled `{ type: "bars", bars }` (24-band `0..255` spectrum matching
  `src/tui/levels.ts`, computed via `AudioRecord` + `PineSoundMeter.kt` on Android 13+ and
  `AVAudioEngine` `StreamingMeter` on iOS/macOS) so listening bars react to real frequency content
  via isolated meter subscriptions (`VoiceModeController.subscribeMeter` and `dictationBars`) that
  never re-render the composer.

Platform backends in this phase:
- **Android**: `PineSpeech.kt` wrapping `android.speech.tts.TextToSpeech` (local/offline voice
  preference, `AudioManager.AUDIOFOCUS_GAIN_TRANSIENT_MAY_DUCK` held only while speaking,
  synthesizing to WAV + `AudioTrack` playback through `PineSoundMeter.kt` for live 24-band bars,
  with automatic fallback to `tts.speak()`, torn down on pause/destroy). `PineVoice.kt` captures
  mic PCM via `AudioRecord` (`AudioPipe`) feeding both `SpeechRecognizer` (`EXTRA_AUDIO_SOURCE` on
  Android 13+) and `PineSoundMeter.kt`.
- **iOS**: `PineSpeech.swift` wrapping `AVSpeechSynthesizer` (`AVAudioSession` playback with
  `.duckOthers`, deactivated with `.notifyOthersOnDeactivation` on completion/background) and
  `PineVoice.swift` feeding live 24-band FFT bars from `AVAudioEngine`.
- **Desktop**: `desktop/electron/speech.ts` via Electron main-process IPC (`say` on macOS,
  `System.Speech.Synthesis.SpeechSynthesizer` on Windows, `spd-say`/`espeak-ng`/`espeak` on Linux),
  giving deterministic `start`/`done`/`error` lifecycle events independent of Chromium's
  `speechSynthesis` quirks and keeping the renderer free of OS-process coupling.
- **Web client & preview**: explicit unsupported / no-op stubs matching `voiceStart` / `voiceStop`.

**Sentence-chunked streaming from live `delta` tokens.**
`desktop/src/voice-speech.ts` listens to assistant `delta` text on the active Voice Mode tab, strips
fenced code blocks, markdown markers, URLs, and `<pine-next>`/`NO_REPLY` directives, buffers text
until sentence boundaries, and queues each sentence into `bridge.speak()` as it arrives so the first
spoken sentence starts before the full turn completes.

**Unified welded audio header, intact Composer, and reused `<Sound />` visual grammar.**
Neither Dictation nor Voice Mode hides the composer or its footer buttons (`Mic | AudioLines |
Send`, attachments, folder/worktree, model/effort, mode, stash stay permanently reachable; switching
between Dictation and Live Voice awaits a clean 200 ms native mic handover). A single-line
`VoiceStrip` (`InputGroupAddon align="block-start"`) docks welded to the top of the composer for
both modes and reuses Pine's 24-band `sound-bars` waveform grammar (`SoundBars` with `align="center"`
from `desktop/src/components/sound.tsx`, backed by `BANDS` from `src/tui/levels.ts`):
- **Dictation**: `[24 bars] Dictating` with silence-based phrase checkpoints (`Undo` + icon-only
  `Redo`, shown once speech has been captured) and `×` to stop.
- **Live Voice**: `[24 bars] Listening / Speaking / Waiting for approval` with `Interrupt` while
  speaking, `Retry` if the recogniser stalls after repeated errors, and `×` to exit (the footer
  `AudioLines` button acts as the start/stop toggle; no duplicate pause button).

**Tap barge-in, active listening while working, and quiet approval handling.**
- Tapping **Interrupt** (`Interrompre`) calls `bridge.speakStop()` and immediately re-arms
  listening.
- While the agent is working (`tab.busy`) before its first spoken delta arrives, Voice Mode keeps
  the microphone armed in the `listening` state (no redundant `Thinking…` strip — Pine's own
  `working · ...` status line already tracks agent progress), so the owner can steer by voice with
  zero echo; the mic disarms as soon as the first spoken `delta` arrives.
- While a tool approval card is open on the active tab (`tab.approvals.size > 0`), Voice Mode does
  not show an intrusive pause modal and does not exit: it simply leaves the microphone unarmed
  (flat idle `sound-bars`) so ambient speech or reflexive "yes" cannot fire stray chat messages, and
  resumes listening automatically once the approval is resolved. Structured questions remain
  voice-active since answering them sends an ordinary chat reply.

**Voice exit (local shortcut + agent-driven).**
- Short explicit exit commands in French or English (`isVoiceExitCommand`, e.g. "coupe le mode
  vocal", "exit voice mode") exit Voice Mode locally without sending a message to the agent.
- Voice-submitted turns pass `voice: true` on `POST /ui/agents/:id/prompt`, adding a one-line
  `<pine-note>` hint so the agent can honor natural conversational sign-offs by ending its reply
  with `<pine-voice-stop/>` (stripped by `src/reply-suggest.ts` and `SpeechChunker` before display
  or TTS); `VoiceModeController` then closes Voice Mode cleanly once the goodbye TTS finishes.

**Turn-taking and language handling.**
- Android 13+ runs `SpeechRecognizer` in continuous segmented mode (`EXTRA_SEGMENTED_SESSION`), and
  `VoiceModeController` applies an adaptive silence timeout (`silenceDelayFor`: shorter on complete
  sentences, longer on trailing connectors/hesitations) with zero extra turn buttons — the intact
  Composer's Send button already handles immediate submission when desired.
- Settings exposes an optional **Voice language** preference (`Auto` by default). On Android 14+,
  `Auto` enables `EXTRA_ENABLE_LANGUAGE_SWITCH` (`LANGUAGE_SWITCH_BALANCED`) across installed
  on-device packs; on iOS/macOS/Windows/Linux, picking a language overrides the OS default.
- Streamed assistant replies auto-detect their language (`detectSpeechLanguage`, plus
  `NLLanguageRecognizer` fallback on iOS) so TTS speaks in the reply's language even on an
  English-locale device.

## Consequences

- Dictation (`Mic`) keeps its `never auto-sent` invariant untouched.
- Mobile WebView stays locked down (`getUserMedia` blocked); all mic capture and TTS playback happen
  in native Kotlin/Swift or Electron main-process code.
- Swapping the TTS engine later (local neural voices, adjustable rate/voice picker) is isolated
  behind `speak` / `speakStop` / `onSpeech`.

## Future Work

- **Phase 3 (Full-duplex, vocal barge-in & semantic turn detection)**: unify Android
  (`AudioRecord` + `AcousticEchoCanceler`) and iOS/macOS (`AVAudioEngine` VoiceProcessingIO) raw
  PCM capture with on-device VAD (Silero VAD) and prosodic/semantic end-of-turn detection (e.g.
  Pipecat Smart Turn v3 ONNX) so speaking interrupts TTS hands-free and pauses are judged by
  intonation rather than fixed silence timers.
- **Phase 4 ("Hey Pine" wake-word)**: on-device keyword spotting (`sherpa-onnx`) + opt-in Android
  `ForegroundService` (`microphone`) waking the open-app Voice Mode loop.
