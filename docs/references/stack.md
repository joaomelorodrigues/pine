# Technology

Runtime, external system programs, OS helpers, and current test coverage. For contributor internals on how pine embeds pi, see [docs/dev/stack.md](../dev/stack.md).

## Core stack

- **Node 24+** (`engines.node >= 24`): runs TypeScript directly via type stripping in a checkout; the npm package ships compiled JS.
- **`@earendil-works/pi-coding-agent`** (pi SDK): runs each agent session — model streaming, tool calls, compaction, retries, skills, extensions, and MCP (`@earendil-works/pi-mcp`).
- **SQLite (`node:sqlite`, WAL mode)**: `data/pine.db` stores events, tasks, shared state, and internal KV (outside-content marks, goals, boards, `/undo` history, source private state).
- **ACP harnesses (`src/acp.ts`)**: runs external vendor agent CLIs inside pine's sandbox with no native FS/terminal access, exposing pine's own tools over a loopback MCP bridge (`mcp/acp-bridge.ts`).

## System programs

| Program | Platform | Purpose | Without it |
|---|---|---|---|
| `sandbox-exec` | macOS | OS sandbox for `safe`/`manual` modes, outside runs, helpers, and ACP harnesses ([security.md](security.md)) | No sandbox (`safe` mode unavailable) |
| `bwrap` (bubblewrap) | Linux | OS sandbox for `safe`/`manual` modes, outside runs, helpers, and ACP harnesses | No sandbox. `pine init` installs `bwrap` and Ubuntu 24.04's AppArmor rule |
| `wsl.exe` (WSL) | Windows | Pine desktop app runs pine inside WSL to get Linux's `bwrap` sandbox | Native Windows has no OS sandbox: unconfigured agents default to `auto`, explicit `safe` agents get no shell, and outside runs / `command` sources do not run |
| `git` | All | Code pane diffs, conversation and sub-task worktrees, `/undo` snapshots ([coding.md](coding.md)) | Those features are unavailable |
| Chromium (`@playwright/mcp`) | All | Bundled `browser` MCP, `http` source `render`, Design PDF/PNG export | Downloaded by `pine init` / `pine browser-install`; web search and plain page fetch work without it |
| `swiftc` | macOS | Compiles native Swift helpers on first use: app control (`computer.swift`), dictation (`voice.swift`), `system` source (`system.swift`) | Run `xcode-select --install`. The Pine desktop app ships these prebuilt |
| `csc.exe` (.NET Framework 4) | Windows | Compiles C# 5 helpers on first use (`src/csharp.ts`): app control (`computer.cs`), dictation (`voice.cs`), `system` source (`system.cs`) | Built into Windows 10/11 (enable .NET Framework 4.8 Advanced Services if missing). The Pine desktop app ships these prebuilt |
| `python3` with `python-xlib` and `pyatspi`, `xdotool`, `import` (ImageMagick) | Linux (X11) | App control helper (`computer-linux.py`) ([computer.md](computer.md)) | No app control. Not supported under Wayland |
| `gdbus` | Linux | `system` source helper (`system-linux.ts`) over D-Bus (`systemd-logind`, `UPower`, `NetworkManager`/`systemd-networkd`) | `system` source reports the missing service; Linux has no `display-off`/`display-on` or `apps` events |
| `whisper-cli` (or `whisper-cpp`) + `parecord` or `arecord` | Linux | On-device voice dictation (`voice-whisper.ts`) using an owner-supplied whisper.cpp model | No voice input in TUI or desktop app on Linux (pine downloads no model) |
| `transcribe-cpp` (optional npm dependency) + an owner-supplied `cohere-transcribe-2.0-*.gguf` | macOS, Windows (x64) | On-device dictation that follows mixed languages (`voice-cohere.ts`, [setup](tui.md#dictating-a-message)) | The system's recogniser is used, as for languages the model does not know |
| `sips`, `ffmpeg` | macOS (`sips`), All (`ffmpeg`) | Inline image scaling/conversion and video frames in the terminal UI | Only raw PNG renders on Kitty-protocol terminals; no video frames |
| `ffmpeg`, `afconvert`, `ffprobe`, `afinfo` | All (`ffmpeg`/`ffprobe`), macOS (`afconvert`/`afinfo`) | Audio waveform bars and duration in the terminal UI (WAV is read directly) | Only WAV gets waveform bars without `ffmpeg` on Linux/Windows; the Pine desktop app decodes audio itself |
| `osascript` / `afplay`; `ffplay`, `mpv`, `pw-play`, `paplay`, `aplay` | macOS; Linux/other (first found) | Audio playback in the terminal UI | No sound playback in the terminal UI |
| `claude -p` | Optional | Dev-only OpenAI-compatible server (`pine dev-model`, `dev/...` models) | Not needed for normal use |

## Verified and unverified

**Tested automatically**:
- CI (`.github/workflows/test.yml`) runs `npm run check`, `npm test`, and `npm run desktop:test` on Ubuntu 24.04 (`x64` and `arm64`, with `pine init` setting up `bwrap` + AppArmor), macOS 15 (`sandbox-exec`), and Windows (native `auto` mode; sandbox tests skip with an explicit reason).
- `npm run test:live` exercises a real model (`claude -p`), Chromium, web/render and the macOS voice and `system` helpers. It uses a stand-in for the [app control helper](../dev/computer.md#verification). With `PINE_LIVE_URL` set, it also checks `llama-server` KV-prefix slot reuse across turns, sub-agents and restarts.

**Not verified automatically**:
- Hosted provider OAuth flows (`pine login`) and third-party API compatibility (tested manually; no CI credentials).
- Tool-calling reliability and prompt-injection resistance of heavily quantized (2–3 bit) local models.
- Long-running uptime (weeks): SQLite/session growth and recovery of external MCP servers that drop connections.
- Linux distributions beyond Ubuntu 24.04 (`dnf`, `yum`, `pacman`, `zypper`, `apk` in `pine init`), Podman containers, and real Linux terminal emulators for the TUI.
