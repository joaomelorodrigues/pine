# The terminal UI

Full-screen chat with your agents over the control API (`http` in `pine.json`). Messages go through the same event bus, tasks, and approvals as Telegram, the Pine desktop app ([desktop.md](desktop.md)), and `pine send`.

| Command | Opens |
|---|---|
| `pine` or `pine tui` | Attaches to a running daemon (which keeps running when you quit), or starts an embedded daemon (log in `data/pine.log`) that stops on exit |
| `pine <folder>` (or `pine .`) | Opens a tab for a conversation in `<folder>` ([coding.md](coding.md)) |
| `pine <folder> --worktree [name]` | Opens a new conversation in a git worktree of `<folder>` |
| `pine --ssh <host> [folder] [--worktree [name]]` | Connects to another machine's pine over SSH ("The pine of another machine") |

## Startup notices and first model

When the UI starts, pine prints any open notices from `GET /notices` in the active tab with the matching CLI command:

| Notice | When shown | Command |
|---|---|---|
| `browser` | Every start until the Playwright browser build (~600 MB) is installed (skipped on `--ssh`) | `pine browser-install` |
| `own-browser` | Once when Chrome, Brave, or Edge is found without the Pine extension (skipped on `--ssh`) | `pine chrome install` |
| `worktrees` | Once when unmerged worktrees were left behind after a conversation was removed | `pine storage` |

`views` notices are skipped in the terminal UI and shown in the Pine app instead.

A fresh home has no model. The welcome message in the main conversation tells you how to connect one (`pine login <provider>`, `pine acp add <id>`, or `pine model add`). The first connected model becomes the default; `/model` switches per conversation ([operations.md](operations.md)).

## Tabs and conversations

Each tab holds one conversation (an agent and a session). Tab 1 is the main agent's `main`.

| Tab marker | Meaning |
|---|---|
| `★` | Pinned |
| `•` | New output while you were on another tab |
| Spinner | Agent is working |
| `!` | Waiting for your approval |

Open tabs, active tab, code pane state, and `/notify` are saved and restored next start. Closing a tab keeps the conversation (and ends subscriptions scoped only to that conversation, except on `main`). Messages from Telegram, `pine send`, or routes appear in the tab too.

Unused conversations are removed after `cleanup.conversationDays` (default `7`; `0` keeps all) unless pinned, in a custom zone, or open in a tab ([agents.md](agents.md#sessions)). Open `/sessions` (or click the conversation name) to browse, filter, and manage them:

| In `/sessions` | Action |
|---|---|
| `enter` or click | Open in a tab |
| `pin` / `unpin` (`ctrl+p`) | Pin or unpin (pinned conversations sort first) |
| `×` (`ctrl+x`) | Permanently remove after a second press (`remove? ×`), with history, grants, and conversation-only subscriptions/setup; blocked while busy. On a non-main agent's `main`, asks whether to remove the agent or reset |
| `reset` (`ctrl+x` on main's `main`) | Starts over like `/reset` after a second press; the main agent cannot be removed |

## Keys and mouse

| Key | Action |
|---|---|
| `enter` | Send. While the agent works, steers into the active turn at its next step ([agents.md](agents.md#a-message-while-the-agent-works)). When waiting for a free model/agent slot, a live queued indicator shows position in line and busy slots (cancel with `esc` or withdraw immediately). On an empty line, reopens a waiting approval |
| `alt+enter` | Queue message until the current work finishes |
| `shift+enter` | New line |
| `up` / `down` | Input history |
| `esc` | Stop the agent and pause an active goal or swarm. A queued message starts next; a second `esc` within 3 seconds spares it. Closes open lists/dialogs first |
| `shift+tab` | Cycle mode when input is empty (`auto` → `plan` → `safe` → `manual` → `bypass`) |
| `tab`, `alt+1` … `alt+9` | Next tab (empty input), or jump to tab `1`–`9` |
| `ctrl+t`, `ctrl+w` | New conversation with current agent; close current tab (last tab stays) |
| `ctrl+g` | Toggle code pane |
| `ctrl+r` | Start or stop voice dictation |
| `ctrl+v` | Attach clipboard image (where the terminal forwards the key) |
| `pgup` / `pgdn`, wheel | Scroll |
| `ctrl+c` | Clear input; press twice within 1.5 s on empty input to quit |
| `ctrl+d` | Quit on empty input |

Clicking elements in the top and bottom bars opens the same pickers: tabs, `+` (new tab), `×` (close tab), `▤ code` (code pane), agent name (agents + sub-tasks), conversation name (`/sessions`), folder/worktree, model, reasoning level, mode, `▸` fold lines, and `http(s)` links (opened in your browser, always printed in full). Lists filter as you type (`enter`/click picks, `esc` closes). Dragging selects text through the UI; hold Option (Terminal, iTerm) or Shift (most others) for native terminal selection.

Bottom bar figures (hidden right-to-left on narrow terminals, keeping mode longest):

| Indicator | Meaning |
|---|---|
| `context <n>%` | Context window usage (yellow ≥ 65%, red ≥ 85%); pi auto-compacts near full |
| `$<amount>` | Reported session cost when supplied by the model or ACP program |
| `cache <n>%` | Share of the last request served from prompt cache (yellow < 50%) |
| `↑ <n> t/s ↓ <n> t/s` | Prompt-processing and generation speed over the last task |

## Commands

Type `/` to open autocomplete; keep typing to filter.

| Command | Action |
|---|---|
| `/help` | List commands and keys |
| `/skill:<name>` | Run an active skill by name, or `/skill:<pack>:<name>` for an extension pack skill; works at the start or inline (multiple per prompt) with colon-scoped `/` autocomplete |
| `/new [--worktree\|-w] [name]` | New conversation in a new tab; `--worktree` (`-w`) creates it in a worktree of the current conversation's folder |
| `/agent [id] [session]` | Open a tab with an agent; picker if omitted |
| `/sessions [name]` | Open one of this agent's conversations; list if omitted |
| `/tab <n>`, `/close` | Switch to tab `<n>`, or close the current tab |
| `/rename <name>` | Rename this conversation and tab (works while busy) |
| `/branch [--worktree\|-w] [name]` | Branch from a chosen message (or all of the conversation when named); `--worktree` (`-w`) gives the branch its own worktree ([agents.md](agents.md#branching-a-conversation)) |
| `/pin`, `/unpin` | Keep this conversation indefinitely, or allow age cleanup |
| `/reset` | Start this conversation fresh |
| `/untaint` | Legacy compatibility no-op (owner conversations no longer taint on outside content; [security.md](security.md)) |
| `/undo`, `/redo` | Take back your last message and revert its file changes, or redo until you send a new message ([coding.md](coding.md#taking-a-message-back)) |
| `/compact` | Queue compaction: summarises older history to free context. Shows an inline `⟲ … ▸ view summary` link once done; clicking opens the summary tab |
| `/notify [on\|off]` | Terminal bell + OSC 9 notification when done, failed, or waiting for approval in the background (on by default; Terminal.app rings only; agents with `notify: false` stay silent) |
| `/copy` | Copy the agent's last answer as Markdown |
| `/export [copy] [full]` | Save as `pine-<agent>-<session>-<date>.md` in the start directory; `copy` copies to clipboard; `full` adds thoughts, tool calls, and compaction summaries |
| `/folder [path\|none]` | Open a folder for this conversation; `none` (`off`, `-`) closes it |
| `/worktree [name]` | Create a worktree from the open folder, or open the merge/squash/update/commit/discard menu when already in one |
| `/code [changes\|turn\|files\|output\|running\|board\|off]` | Open the code pane on that view (`turn`: changes from your last message), or toggle it |
| `/board` | Open the conversation's board in the code pane (`○` open, `●` taken, `?` blocked, `✓` done, `✗` failed) ([boards.md](boards.md)) |
| `/stop` | Stop running work (same as `esc`) |
| `/goal [objective\|pause\|resume\|clear]` | Goal mode: loop turns until a judge marks the objective met ("Goals") |
| `/btw <question>` | Ask a quick side question from the live conversation snapshot without steering, pausing a goal, or saving to history |
| `/swarm [objective\|pause\|resume\|clear]` | Swarm mode: lead sub-agents on the board and verify the result ("Swarms") |
| `/model [provider/id\|default]` | Switch this conversation's model (persisted per conversation); `default` restores the agent's default |
| `/reasoning [off\|minimal\|low\|medium\|high\|xhigh\|max\|default]` | Switch this conversation's reasoning level (persisted per conversation); `default` restores the agent's default |
| `/mode [auto\|safe\|manual\|bypass\|plan\|default]` | Switch this conversation's mode ("Modes"); `default` restores the agent's default |
| `/voice [language]` | Start/stop dictation (`ctrl+r`); a language tag (e.g. `/voice de-DE`) holds until quit |
| `/attach <path>`, `/detach [n]` | Attach files to the next message, or remove all / item `n` |
| `/paste` | Attach the clipboard image |
| `/mcp [login [name]]` | List MCP servers and connection states, or run browser OAuth login for a remote server ([mcp.md](mcp.md)) |
| `/status` | Model slots, running tasks, and live sessions |
| `/sources` | Event sources, running state, and subscribers |
| `/subscribe [local\|agent\|global] <source> [note]` | Subscribe to an event source (default: `local` for non-main tabs, ending on tab close; `agent` on `main`) |
| `/unsubscribe [local\|agent\|global] <source>` | Remove a subscription |
| `/tasks`, `/task <id>` | Recent tasks for this agent, or open task `<id>` in a live read-only tab |
| `/events` | Open the live event log tab |
| `/approve [id] [always]`, `/deny [id]` | Answer a waiting approval (`always` remembers for this conversation) |
| `/state [pattern]` | Read shared state matching `<pattern>` (default `#`) |
| `/emit <topic> [json]` | Publish an owner event |
| `/clear` | Clear the tab's display (keeps history) |
| `/quit`, `/exit` | Quit (tabs reopen next start) |

## Mentions and attachments

- **`@` mentions:** Type `@` and fuzzy letters to pick a file from the conversation's folder (or workspace), optionally with `#120` or `#120-160`. Only items selected from the popup count. In git repos, lists tracked/unignored files; elsewhere skips hidden directories and `node_modules`.
- **Attachments:** Drag files onto the terminal, use `/attach <path>`, or `/paste` / `ctrl+v` for clipboard images. Limits: **10 files** per message, **20 MB** each (~48 MB total). Saved to `inbox/` in the agent's workspace; vision models also see attached images up to **10 MB**. Dropping a folder opens it as the conversation's folder instead.

## Dictating a message

Click `🎤`, press `ctrl+r`, or run `/voice [language]`. Words stream into the input locally; nothing leaves the machine or sends until you press `enter`. `enter` or `ctrl+r` stops listening (keeping text to edit); `esc` discards what was heard; typing any character stops listening and types that key. Dictation times out after **20 seconds** if it does not start (usually waiting on an OS microphone prompt).

| Platform | Engine and requirements |
|---|---|
| `macOS` | On-device speech helper **pine voice**, compiled with `swiftc` (`xcode-select --install`, prebuilt in the Pine app). Before macOS 26, enable Dictation in **System Settings > Keyboard > Dictation** and allow Speech Recognition in **System Settings > Privacy & Security > Speech Recognition**. Allow Microphone in **System Settings > Privacy & Security > Microphone** |
| `Windows` | `System.Speech`, compiled once with .NET Framework 4 `csc.exe` (enable `.NET Framework 4.8 Advanced Services` if missing). Install Speech recognition for the language in **Settings > Time & language > Language & region** and allow desktop microphone access |
| `Linux` | Local `whisper.cpp` plus a recorder and model (below). Audio chunks on pauses (at most 6 s per chunk); silence is skipped |

On `macOS` and `Windows` (x64), **Cohere Transcribe 2** recognises the words instead when its model is installed: it follows a speaker who mixes languages in one sentence. Put [`cohere-transcribe-2.0-Q8_0.gguf`](https://huggingface.co/handy-computer/cohere-transcribe-2.0-gguf) (2.4 GB; about 2.7 GB of memory while dictating) into `~/.local/share/pine/voice`; pine downloads nothing. It knows Arabic, Chinese, Dutch, English, French, German, Greek, Italian, Japanese, Korean, Polish, Portuguese, Spanish and Vietnamese; for any other `/voice` language the system's recogniser is used. Windows needs the [Visual C++ Redistributable](https://aka.ms/vs/17/release/vc_redist.x64.exe) 14.40 or newer for it.

Linux lookup paths:

| Piece | Where pine looks | Install |
|---|---|---|
| Recorder | `parecord` (PulseAudio/PipeWire), then `arecord` (ALSA), on `PATH`, `/usr/local/bin`, `/usr/bin`, `/bin` | `sudo apt install pulseaudio-utils` (or `alsa-utils`) |
| `whisper-cli` | `whisper-cli` or `whisper-cpp` in `~/.local/share/pine/voice` (or `$XDG_DATA_HOME/pine/voice`), `~/.local/bin`, `PATH`, `/usr/local/bin`, `/usr/bin`, `/bin`, `~/whisper.cpp/build/bin`, `~/whisper.cpp`, `/opt/whisper.cpp/build/bin`, `/opt/whisper.cpp`. Falls back to legacy `main` in those build directories only when no `whisper-cli` sits beside it | Build from `https://github.com/ggml-org/whisper.cpp` (`cmake -B build && cmake --build build --config Release`) and symlink `build/bin/whisper-cli` into `~/.local/bin` |
| Model | `~/.local/share/pine/voice` (or `$XDG_DATA_HOME/pine/voice`), named `ggml-<size>.bin` | `ggml-base.en.bin` (English) or `ggml-base.bin` (multilingual) from `https://huggingface.co/ggerganov/whisper.cpp` (prefers English models for English and `base` over slower sizes) |

## Modes

Change mode via bottom-bar click, `shift+tab`, or `/mode` ([security.md](security.md)).

| Mode | Behaviour |
|---|---|
| `auto` | Unsandboxed (your account + network); asks before Hard Red Lines, high-risk confirms, LAN browser hosts, and app control. Default for all agents |
| `safe` (green) | Sandboxed to agent folders, no network; asks for more |
| `plan` (magenta) | Read-only; asks questions and answers with a plan |
| `manual` (cyan) | Sandboxed; asks before every command, edit, or send until "Always here" |
| `bypass` (red) | Unsandboxed, no approval dialogs |

Switching mode in the TUI stores a **per-conversation override** in pine's KV store (not `agent.json`): `auto`, `safe`, and `manual` persist across restarts for that conversation; `bypass` and `plan` last until pine restarts; other conversations of the agent keep theirs. `/mode default` reverts to the agent's default in `agent.json`.

## Approvals

Waiting approvals show the agent, tool, summary, and reason ([security.md](security.md)). Approvals time out after `security.approvalTimeout` (default `5m`) and count as denied. Requests in background tabs mark the tab `!` and show in the status line. With Telegram paired, approvals go there too and the first answer wins (except secret-input dialogs).

### Single approval dialog

| Key | Action |
|---|---|
| `a` or `y` | Allow once (or for the whole conversation where the button says so, e.g. a folder, network, or app) |
| `s` | Always here (this tool/MCP server/critical class in this conversation; omitted when configured to ask every time) |
| `p` | Always allow (saves a persistent `allow` rule to `agent.json` when offered) |
| `d` or `n` | Deny |
| `←` / `→` / `↑` / `↓` / `tab` / `shift+tab`, `enter` | Move between buttons and select |
| `esc` | Later (`enter` on empty input reopens) |

When a request requires secret input (tokens, passwords), letter shortcuts turn off so printable characters type into the field; secrets mask as dots, write directly into `.env`, and never reach the agent or model (non-secret values like Telegram pairing codes show as typed and are not stored):

| Input-dialog key | Action |
|---|---|
| `enter` | Save and allow (or jump to the first empty field) |
| `tab` / `↓`, `shift+tab` / `↑` | Next / previous field (or click a field) |
| `ctrl+u`, `backspace` | Clear field / delete character; bracketed paste supported |
| `esc` | Later (Deny is a clickable button) |

### Several approvals at once

Plain approvals waiting simultaneously in one conversation group into one expandable list (secret-input and sign-in dialogs open separately). Sequential calls and `bash`/`read`/`write`/`edit` prompts still ask one at a time.

| Key | Action |
|---|---|
| `↑` / `↓` / `tab` / `shift+tab`, wheel | Move selection |
| `enter`, `space`, click | Toggle marked row open/closed (`→` opens, `←` closes) |
| `a` | Allow all once (ignored for 500 ms after a new row joins) |
| `d` | Deny all |
| `y`, `n`, `s` | Allow, deny, or "Always here" for the marked row alone |
| `esc` | Later for all |

## Questions, todos, tool calls, and thoughts

- **Questions (`question` tool):** Rendered numbered (`Q1`) with optional shared reference media (`Media: [path] ...`) and numbered options (recommended first, showing `[path]` when an option carries a local `media` file). No modal dialog and no timeout — answer with a normal message when ready. While one question with options is open, typing a bare option number (`2`, `10`) sends that option's label; anything else sends literally. With multiple open questions, reply in your own words (`Q1: sqlite`). Unavailable in untrusted runs, sub-agents, `delegate`, or one-off sessions.
- **Todo list (`todo` tool):** Shows `✓` done, `◐` in progress, `☐` pending, plus `step X of Y` in the status line and up to 6 steps at the top of the code pane. Persists across restarts; cleared by `/reset` or if left unchanged across an owner reply.
- **Tool calls:** Fold into one clickable summary line. Live display follows global `ui.toolCalls` (`compact`: summary only; `standard`, default: summary + last 6 calls; `extended`: all calls expanded); turns fold when finished unless manually opened. Sub-agents and delegated tasks show indented with `↳`; click or `/task <id>` to open a live read-only tab (`esc` stops only that task).
- **Thoughts and speed:** Reasoning streams under `▸ thinking <n>s` (last 4 lines) and folds to `▸ thought for <n>s · ↑ <n> t/s ↓ <n> t/s` (click to expand/collapse; not kept across restarts). `↑` measures uncached prompt processing (hidden below 200 new tokens); `↓` measures generation speed.

## Markdown, folding, and media

Code blocks highlight ~190 languages (`diff`/`patch` color added/removed lines), tables render aligned grids with `<br>` line breaks, headings render bold/colored, and `NO_COLOR` disables ANSI color.

`<details><summary>Label</summary>…</details>` folds long output into one clickable line (`<details open>` starts open; without `<summary>`, labels `Details`; nested tags work; `/copy` and `/export` preserve tags; Telegram ignores them).

| Media | Rendering and limits |
|---|---|
| Images (`png`, `jpg`, `gif`, `webp`) | Kitty graphics protocol in kitty, Ghostty, WezTerm, Warp; colored half-blocks (≤ 44×14 cells; click enlarges) elsewhere or beside the code pane. Half-blocks and non-PNG formats need `sips` (macOS) or `ffmpeg` (Linux) |
| Video (`mp4`, `mov`, `webm`, ≤ 100 MB) | Silent 10 fps playback via `ffmpeg` (still frame without it); auto-plays on arrival; `▸ open in player` opens system player with sound |
| Audio (`wav`, `mp3`, `m4a`, `ogg`, `flac`, `aiff`, ≤ 100 MB) | Plays one at a time via macOS `osascript` or Linux `ffplay` / `mpv` / `pw-play` / `paplay` / `aplay`, with 24-band spectrum bars (80 Hz–8 kHz, decoded natively for WAV or via `ffmpeg`/`afconvert`) |
| Web URLs | Never auto-fetched; click `▸ load picture …` / `▸ load sound …` to fetch. Converters/players run with no network and temp-dir write only |

## Goals and swarms

- **Goals (`/goal <objective>`):** Loops rounds until a judge returns met ([agents.md](agents.md#swarms-and-goal-mode)). Status line shows round progress and verdicts (only you see judge reasons). `‖` marks paused/blocked/at-limit; `esc` or a typed message pauses; `/goal resume` continues; `/goal clear` removes.
- **Swarms (`/swarm <objective>`):** Agent coordinates sub-agents on the conversation's board across rounds, followed by an independent checker sub-agent ([boards.md](boards.md)). `‖` marks paused/waiting/at-limit; `esc` pauses (an active check finishes); `/swarm resume` continues; `/swarm clear` removes while keeping the board; `/board` opens the board.

## The pine of another machine

`pine --ssh <host> [folder] [--worktree [name]]` opens the TUI against another machine's pine with no local pine home needed. `<host>` accepts `server`, `user@server`, or a `~/.ssh/config` alias (raw `ssh` flags are rejected). One SSH session runs `pine service` remotely and forwards a local port to the remote loopback only; a daemon started by this connection stops when you quit.

| Detail | Behaviour |
|---|---|
| Requirements | Non-interactive SSH (key in `ssh-agent` or Tailscale SSH), a known host, and an initialized pine with `pine service` (`pine update` if older) |
| Folders | Remote paths (`pine --ssh you@server ~/site`, `/folder <path>`); no local folder picker or folder drag-and-drop |
| Local I/O | Attachments, dictation, link clicks, images, and audio use your local computer |
| `/mcp` | Shows remote servers; OAuth sign-in runs remotely (`ssh <host> pine mcp login <name>`) |
| Other CLI commands | `--ssh` is TUI-only; run CLI subcommands with `ssh <host> pine <cmd>` |
