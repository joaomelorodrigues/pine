# 0013: Read Aloud Mode and Inline Audio Controls

Status: accepted. Supersedes [0010-voice-mode.md](0010-voice-mode.md).

## Context

ADR 0010 introduced an open-app, hands-free conversational **Voice Mode** (`AudioLines` button in
the composer, auto-send after silence timeouts, `<pine-voice-stop/>` sign-off tag, and planned
full-duplex AEC + Silero VAD + semantic turn detection). In practice, hands-free auto-send is
fragile in noisy environments, adds complex acoustic and daemon-side coupling (`voice`/`voiceStop`
plumbing), and forces users into a modal conversational loop when what they most often want is
deterministic spoken playback of replies — including with a phone locked in a pocket — paired with
fast, safe dictation.

## Decision

**Pivot from full-duplex Voice Mode to Read Aloud + upgraded Dictation.**
- Remove hands-free auto-send Voice Mode, the `AudioLines` composer button, and all daemon-side
  voice coupling (`voice`, `voiceStop`, `<pine-voice-stop/>`).
- Keep dictation strictly `never auto-sent` and keep mobile WebView audio locked down
  (`getUserMedia` stays blocked; all mic capture and TTS synthesis stay native).
- Separate output (**Read Aloud**, in the conversation header and on individual message bubbles)
  from input (**Dictation**, in the composer footer).

**Inline meter buttons with hover-only Stop (`MouthOff` / `Mouth` / `Mic`).**
- **Conversation header (`ConvHead`) — Continuous Read Aloud toggle** (for `chat` and `peer-chat`
  on platforms with local TTS):
  - `OFF`: ghost button with `MouthOff`.
  - `ON` (armed, silent): secondary primary-tinted button with `Mouth`.
  - `ON` (actively speaking): secondary primary-tinted button displaying an **inline 5-bar centered
    live histogram** (`InlineSoundBars`, downsampled from the 24-band FFT spectrum via
    `downsampleBars`) in place of the icon, swapping to `Square` (Stop) **only on pointer hover**
    (`@media (hover: hover)` so touch screens never stick on Stop). Clicking always toggles
    continuous mode ON/OFF.
- **Message bubbles (`AnswerActions` & `OwnerActions`) — One-shot Read Aloud**:
  - Idle: ghost `Mouth` icon button.
  - Playing: secondary primary-tinted button with the same inline 5-bar meter (forcing the bubble's
    action row visible while playing) and hover-only `Square` Stop. Clicking stops playback.
  - One-shot playback cleans the bubble text and speaks it with `flush: true` without changing the
    continuous Read Aloud state.
- **Zero banner above the composer for Read Aloud**: continuous and one-shot playback never weld a
  strip onto the composer.

**Dictation: tap toggle + push-to-talk (`Mic`) with 24-band `DictationStrip`.**
- **Tap / click**: toggles on-device dictation ON/OFF into the composer draft.
- **Press & hold (> 300 ms, Push-to-Talk)**: uses `setPointerCapture`, `touch-action: none`, and
  context-menu prevention; records while held and stops on release, **leaving transcribed text in
  the draft** (`never auto-sent`).
- While dictating, the `Mic` button renders the inline 5-bar meter (with hover-only `Square` Stop
  in tap mode). The single-line **24-band `DictationStrip`** (`<SoundBars />` + status + `Undo` /
  `Redo` + `×`) stays welded above the bottom-anchored composer in **both** tap and push-to-talk
  modes — growing upward without shifting `Mic` under the thumb, and keeping live audio levels
  visible even when a finger covers `Mic`.
- Starting dictation (tap or PTT) or sending a message immediately calls `speakStop()` to silence
  active TTS playback without disarming continuous Read Aloud in the header.

**Spoken content rules (continuous mode).**
1. **Agent replies**: live sentence-chunked streaming from assistant `delta` tokens via
   `SpeechChunker` (`desktop/src/voice-speech.ts`), stripping fenced code blocks, markdown markers,
   URLs, `<pine-next>`, and `NO_REPLY`, with per-utterance language detection.
2. **Remote incoming messages** (sent from another device, Telegram, peer, or schedule): queued as
   complete utterances with a short localized speaker prefix (`"Toi : "` / `"You: "` for remote
   owner messages; `"<Peer>: "` for peer messages). Locally sent messages from the current window
   are tracked briefly so echoed SSE owner turns are never re-read.
3. **Structured `Question` cards**: speaks each question line in order when a `questions` item
   arrives (even when paired with `NO_REPLY`).
4. **Blocking `Approval` cards**: speaks a short localized alert (`"Validation requise."` /
   `"Approval needed."`) when an open approval arrives on the armed tab.
5. **Ignored**: tool calls, thinking traces, and status lines.

**Per-device exclusivity (`speechClaim`).**
- Only one conversation holds continuous Read Aloud per device. Enabling it on another tab — or in
  another Desktop Electron window — automatically disarms the previous tab/window.
- On Desktop, `bridge.speechClaim()` invokes main-process IPC (`pine:speech-claim`), which stops
  `DesktopSpeaker` and broadcasts `pine:speech-claimed` (`bridge.onSpeechClaimed`) to every other
  `BrowserWindow` so they clear their active Read Aloud state cleanly.

**Mobile lock-screen and background playback (`speechSession` / `remoteStop`).**
Output-only playback sessions are coordinated through `bridge.speechSession({ active, title?,
subtitle? })` and a `"remoteStop"` `SpeechEvent` emitted when the user presses Stop or Pause from
the lock screen or a headset:
- **Android**: declares `FOREGROUND_SERVICE` and `FOREGROUND_SERVICE_MEDIA_PLAYBACK` and runs
  `PinePlaybackService` (`foregroundServiceType="mediaPlayback"`), holding a platform
  `MediaSession` and low-importance media notification (conversation title, agent subtitle, Stop
  action) so TTS playback and the daemon SSE stream survive screen-off/backgrounding. `PineSpeech`
  stays alive across `handleOnPause` while a session is active, stops automatically when the
  session ends or on `remoteStop`, and tears down cleanly on `handleOnDestroy`.
- **iOS**: declares `UIBackgroundModes: audio`, publishes `MPNowPlayingInfoCenter` metadata, wires
  `MPRemoteCommandCenter` pause/stop commands to emit `remoteStop`, and configures
  `AVAudioSession` (`.playback` / `.spokenAudio`, without `.duckOthers` during a full media
  session). While continuous mode is armed in the background, `PineSpeech.swift` runs a lightweight
  silent PCM `AVAudioEngine` keep-alive loop bounded by a **15-minute idle timeout** to protect
  battery, and stays alive across `didEnterBackgroundNotification` while a session is active.

**Swappable on-device TTS contract for neural packs.**
Every native host exposes the same output-only speech contract (`speak`, `speakStop`,
`speechSession`, `speechClaim` / `onSpeechClaimed`, and `onSpeech` emitting
`start | done | error | pulse | bars | remoteStop`):
- **Desktop**: `desktop/electron/speech.ts` (macOS `say`, Windows `System.Speech`, Linux
  `spd-say`/`espeak-ng`/`espeak`).
- **Android**: `PineSpeech.kt` (`TextToSpeech` + `AudioTrack` + `PineSoundMeter.kt` 24-band bars).
- **iOS**: `PineSpeech.swift` (`AVSpeechSynthesizer` word-range `pulse` + envelope fallback).
- **Web client & preview**: explicit unsupported / no-op stubs.

Because `ReadAloudController` (`desktop/src/read-aloud.ts`) depends only on this minimal contract,
on-device neural TTS engines (such as `sherpa-onnx` Supertonic or Piper packs) can replace OS TTS
behind `PineSpeech.kt`, `PineSpeech.swift`, and `desktop/electron/speech.ts` — playing synthesized
PCM directly through each host's existing output pipeline — without changing UI controls,
streaming chunking, or lock-screen session handling.

## Consequences

- Daemon stays completely agnostic of voice playback (zero prompt/event voice flags or hidden tags).
- Dictation preserves its `never auto-sent` invariant across both tap and push-to-talk.
- Mobile WebView stays locked down (`getUserMedia` remains blocked); Android adds only
  output-only media-playback foreground service permissions, with zero extra runtime prompts.
- Neural TTS packs plug in cleanly behind the existing `speak` / `speakStop` / `speechSession` /
  `onSpeech` boundary without needing full-duplex AEC or VAD pipelines.
