# The Pine app

**Pine** is pine's desktop app for macOS, Linux, and Windows. It talks to the pine daemon over the
control API—sharing the same conversations, approvals, and state as the terminal UI and
Telegram—and adds a multi-pane workspace, code editor, terminal, embedded browser, Design and
Canvas tabs, visual View panel, Settings, Manual, media players, and notifications. Contributor build/test
internals live in [dev/desktop.md](../dev/desktop.md).

## Getting and updating it

Download from <https://github.com/pmndre/pine/releases/latest> (bundles pine, Node, and native
dictation, app-control, and `system` helpers; no separate install needed):

| File | Platform |
|---|---|
| `Pine-<version>-arm64.dmg`, `Pine-<version>-x64.dmg` | macOS 13.5+ (Apple silicon / Intel). Drag Pine into Applications. |
| `Pine-<version>-x86_64.AppImage`, `Pine-<version>-arm64.AppImage` | Linux (any distro). `chmod +x` and run in place. |
| `Pine-<version>-amd64.deb`, `Pine-<version>-arm64.deb` | Debian / Ubuntu (`sudo apt install ./Pine-….deb` into `/opt/Pine`). |
| `Pine-<version>-x64-setup.exe`, `Pine-<version>-arm64-setup.exe` | Windows 10/11 per-user installer (`%LOCALAPPDATA%\Programs\Pine`). |

macOS Homebrew (use the full cask name; `brew upgrade` skips self-updating casks;
`brew uninstall --zap` keeps `~/.pine`):

```bash
brew tap pmndre/pine https://github.com/pmndre/pine
brew install --cask pmndre/pine/pmndre-pine
```

Mobile apps ship in the same release ([mobile.md](mobile.md)) and pair via
[Browser access](#browser-access-a-browser-with-no-ssh-to-set-up).

### Updates

- **macOS**: Checks GitHub once on startup and downloads stable releases silently (never previews).
  The sidebar footer shows **Downloading Pine \<version\>…**, then **Restart to update**. Installs
  on click or quit—never restarts unprompted. If agents are busy, offers **Restart now**, **Restart
  when they are done** (cancelable in the footer or Settings > General), or **Cancel**. Running
  from a DMG or read-only folder prompts you to move Pine to Applications.
- **Linux & Windows**: Opens the GitHub release page; quit Pine and replace the app or run the new
  installer (`AppImageUpdate`/Gear Lever can delta-update AppImages). `~/.pine` stays untouched.
- **Controls**: **Check for Updates…** (Pine/Help menu or palette), plus **Check now**, **Check for
  updates at start**, and **Update automatically** in **Settings > General**.

### The first start

| Condition | Behavior |
|---|---|
| No pine home | Runs `pine init` automatically (copies example home, downloads ~600 MB browser once). On Linux, displays admin commands for bubblewrap/AppArmor; runs unsandboxed until set up. |
| Welcome letter | Main agent's `main` conversation opens with a UI-only welcome note (never sent to any model). |
| No working model | Opens **Onboarding** until setup completes. Afterward, broken models trigger notices pointing to **Settings > Models** (or **Use default model** for broken overrides). |
| Broken skills | Corner warning lists failed skill files until fixed; the agent is informed on the next turn. |
| First message | Agents never write first; each introduces itself once on your first reply (`defaults.introduce` toggles this). |
| Startup notices | Daemon-owned queue shown one at a time across UIs: **needed** (e.g., missing browser build → **Download** / `pine browser-install`), **offers** (Chrome/Brave/Edge extension → **Get the extension**), and **news** (new or preserved `*-mine` views → **Got it**). Local-machine notices are hidden when connected to a remote pine. |

### Onboarding: getting started

**Onboarding** is the main agent's pinned `setup` conversation, shared across desktop, mobile, and
web. Before a model is configured, pine drives setup via question cards above the input (not seen
by any model; typing an option name picks it; API key fields mask input):

| Step | Options |
|---|---|
| **How should your agents run?** | **A subscription** (Claude, ChatGPT, GitHub Copilot), **An agent CLI (ACP)** (Antigravity, Gemini CLI, Claude Code, Codex, OpenCode; requires sandbox; [acp.md](acp.md)), **An API key** (Anthropic, OpenAI, Google Gemini, OpenRouter, xAI, or search all), or **A model on this computer**. |
| **Which server?** (local) | Probes `127.0.0.1` for **Ping** (`7464` / `~/.ping`), **Pinecone** (llama.cpp on `8080` + auto-adds its MCP server on `8090`), **llama.cpp**, **Ollama**, and **LM Studio**, or **Another address**. Prompts for key or context size if needed ([setup.md](setup.md)). |
| **API key / sign-in** | Browser OAuth (with device code copy if needed) or hidden key field stored in `~/.pine/auth.json` (unreadable by agents). |
| **Default model** | Sets `defaults.model` (recommended model first, up to 4 alternatives, or full search), then hands off to the main agent. |

### `pine` in a terminal

On macOS (from Applications) and Linux (`.deb`), first launch symlinks `pine` into `~/.local/bin`,
`~/bin`, `/usr/local/bin`, or `/opt/homebrew/bin` if writable and no `pine` exists on `PATH`.
Otherwise use **Pine > pine in a Terminal…** or **Settings > General** (which also manages/removes
the link). Windows installs `pine.cmd` onto user `PATH`.

## Your own name and logo

**Settings > General > Appearance > Branding** replaces Pine's name and logo at the foot of the
sidebar, in the window title, and on the start screens, on every app connected to this pine. Leave the
name empty or press **Reset** for Pine's own; **Show in the sidebar** picks logo and name, logo only,
or nothing. The app icon and the name in the system's menus stay as installed. The version is in
**Settings > General > App & pine**.

## Daemon connection

Pine calls `pine service` ([commands.md](commands.md)) on startup:

- **Running daemon**: Attaches (`attached`); quitting leaves it running. If the daemon is older
  than the app's bundled pine, the sidebar footer shows **An older pine is running**.
- **No daemon**: Starts its own (`started here`, logs to `data/pine.log`), auto-restarts it if it
  drops, and stops it on quit (`⌘Q` on macOS; closing the last window elsewhere unless kept in the
  system tray).
- **General settings**: **Keep pine running after the app quits** (leaves schedules, sources, and
  Telegram active after quit; on Linux and Windows, also adds a system tray icon with a waiting
  dot, click to reopen, and a menu with **Open Pine**, **New Window**, **Add a Device…**, and
  **Quit**, and keeps the app in the tray when the last window closes; on Linux desktops without a
  tray indicator such as stock GNOME without AppIndicator, launching Pine again reopens the running
  app), **Home folder** (default `~/.pine`), **Notifications** (when no Pine window is focused;
  sanitized plain text; plain approvals include **Allow once** / **Always here** / **Deny** buttons
  and auto-dismiss when handled; individual agents can also be muted in **Settings > Agents > [agent] > Overview**, the sidebar agent menu, or via `set_notifications`), and **Answer questions with a card** (saved in `prefs.json`).

## Window layout and sidebar

On Linux and Windows, `Ctrl` replaces `⌘` in all shortcuts. Drop a folder onto the app icon or run
`Pine <folder>` to open a conversation in that folder. The app badge counts conversations waiting
for you across connected machines.

- **Top bar**: The sidebar button (`⌘B`) shows and hides the sidebar. Beside it sit **Back / Forward**
  history buttons (`⌘[` / `⌘]` on macOS, `Alt+←` / `Alt+→` on Windows/Linux, plus `⌃-` / `⌃⇧-` on
  macOS, mouse side buttons, macOS three-finger swipe, and right-click on either button for a
  searchable history list). The middle names the conversation in front; a click on it opens its
  agent's conversations in the sidebar. At the right are **Attention**, a bell that counts what waits
  for you, the button that shows and hides the **Code panel** (`⌥⌘B`), and the chat's `…` menu: **Share
  chat…**, **Read answers aloud**, rename, pin, branch, archive, remove, and the rest of the
  conversation's menu.
- **Sidebar**: Lists each agent once, with its last message. A click opens what needs you, else its
  newest conversation. The arrow shows its conversations under it, closed at first: pinned ones with a
  star, then the newest, and **Archived**. The `+` starts a new one. The button beside search expands or
  collapses those of all agents. Right-click an agent to pin it to the top, move it to a section of your
  own, or open **Agent settings**, a page of its own with its sources, schedules, routes, boards, goals
  and swarms. Drag an agent onto a chat to mention it there, or a conversation to attach it as a
  reference. Drag an agent or a
  conversation to change its place (or `Alt`+`↑`/`↓` on it): an agent among the pinned ones, in a section,
  or among the rest; a conversation among its agent's. New conversations come on top; **Newest chats
  first** in the agent's menu drops the order. A click on a section's name folds it. Pins and the order sync across devices via `/ui/sidebar`;
  sections are kept per device.
- **Search** (`🔍`): finds conversations of every agent by title or by what was said, the newest first.
- **Pine's menu** (`☰`, at the foot of the sidebar): **Views** (`⇧⌘O`), **Events**, **Files**,
  **Settings** (`⌘,`), **Manual**, the environments, and app menus on Linux/Windows.
- **Sidebar footer**: Displays update notices, older-pine warnings, and Pine's menu with the
  environment/machine switcher (adapts to sidebar width).

### An agent's and a conversation's menu

- **Agent** (right-click): new conversation, open a folder, pin, move to a section, pause subscriptions
  and schedules, rename (what it is called on screen, with capitals, spaces and emoji; its id stays, and changes
  under Settings > Agents > Overview), **Avatar…** (a dialog for style, shape, expression, color or 1–2 char initials, with
  **Save** and **Cancel**; an avatar holds still until the pointer is on it or its agent works, and shows whether it
  works, waits, has a new answer or was idle for days), mute or turn on notifications, settings, remove.
- **Conversation** (right-click): open (also in a new window), branch (also into a worktree), worktree
  actions, copy branch, path or reference, **Reference Here**, share as Markdown, show in the file
  manager, rename, **Move to Agent**, **Mark as Unread**, pin, archive, remove. Archived ones
  are deleted after `cleanup.archiveDays`. One marked as unread has the dot of a new answer until you
  open it again or write in it; the mark is kept on this device.

### Tabs, windows, and responsive layout

- **Preview tabs**: Clicking a conversation in the sidebar, command palette, or a link opens it as
  a preview tab (italic title) that replaces the group's previous preview tab instead of adding a
  new one. Clicking into the composer, typing, taking any action inside the tab, dragging or
  splitting the tab, double-clicking the tab, or choosing **Keep Open** in the tab menu makes it a
  permanent tab. Tabs waiting for approval are never replaced.
- **Tab groups**: At ≥ 1024 px, drag tabs onto edges to split side-by-side or stacked; right-click
  for Close (`⌘W`), Close Others/Right/All (keeps tabs awaiting answers), Keep Open (on preview
  tabs), Split Right/Down, Move to New Window, Pin. Drag a conversation tab outside all windows to
  pop it into a new window; drag between windows on the same pine.
- **Multiple windows**: `⌘N` opens a window; `⇧⌘W` closes it. Quitting restores window bounds,
  open tabs (Conversations, Settings, Files, Events, Manual), split groups, active panel view,
  and scroll positions.
- **Narrow viewports**: Shrinks down to 360 px. Below 1024 px, tabs use one row and Code/View open
  as right sheets; below 768 px,
  as on a phone, the list of agents and the chat are a screen each (see [mobile.md](mobile.md#screens)); below 640 px, sheets take
  full width; below ~720 px, Settings navigation moves to a top bar. Zoom with `⌘+`, `⌘-`, `⌘0`.
- **Search**: `⌘K` (command palette) searches the last 1,000 tasks across agents, tabs, projects,
  worktrees, agents, settings, commands, and manual sections (`↩`/`⇧↩` step through matches).
  `⌘F` searches inside the open conversation or file.

## Conversations

### Header, scrolling, and transcript

- **Header line**: Only where it has something to say: a branch's path (`parent › title`), steps, live
  sharing, or pins. Where a conversation works (folder, branch, and worktree actions) is in the
  footer bar below the composer.
- **Context & subscription usage**: Hover the context percentage under the composer, beside the
  mode, for tokens, cost, cache share, speed, and (on Claude Pro/Max or ChatGPT sign-ins) 5-hour and
  weekly plan limits with reset times. At ≥ 65% the limiting window shows in yellow in place of the
  percentage (red at ≥ 85%). A task's page has it in its header.
- **GitHub PR and CI state**: the preview card of a conversation and the Changes view name its branch,
  pull request (`#number`, open, merged, closed or draft), CI state and branch stack. GitHub PR/CI badges and branch stacks (`index/size`, `parent ← branch`) stay with that conversation.
- **Messages**: Both sides are in bubbles, yours in the agent's color where it has one and else in the
  theme's brand color. **Reply** and a `…` menu (pin, copy, quote, read aloud, branch, **Undo from
  here…**) stand beside each message. The last is [`/undo`](coding.md) to that message: everything after
  it goes too, with its file changes, and `/redo` brings it back until you send another message.
- **Scroll fades & scrollbars**: Scrollable areas (sidebar, transcript, panel, hover cards)
  apply soft edge scroll fades and auto-hiding custom scrollbars (native overlay scrollbar on
  WebKit/iOS). Scrolling up locks position and shows a jump-to-bottom button.
- **Chat background**: **Chat background…** in a chat's **···** menu or an agent's menu, or **Settings > Agents >
  [agent] > Overview**. Pick one of Pine's (Forest, Hills, Waves, Stars, Aurora, Dusk, Dots, Grid), drawn in the
  theme's and the agent's colors, one of its 12 **Scenes** (flat landscapes such as Northern lights, Balloons and Sailing),
  or a picture of your own. **Dim** sets how much a scene or a picture fades. One for each agent,
  the same on every app connected to this pine. The picture is made smaller and kept with pine's data; it goes when
  another background is chosen or the agent is removed.
- **Date and time**: **Settings > General > Appearance > Date and time on messages** (`ui.messageTimes`, off by
  default) shows them under every message, on every app connected to this pine.
- **Message actions**: Hover/focus messages for timestamp, **Read aloud** (one-shot playback of that
  message), **Go back to before this message** (undoes to draft; `⇧⌘Z` undoes last message),
  **Branch from here** (or into a worktree), and **Copy**. `↳ … ↗` opens sub-agent/delegated work.
- **Tool calls and progress updates**: In `standard` and `extended` modes (`ui.toolCalls`), short
  progress updates written mid-turn stay visible between independently collapsible groups of tool
  calls. `edit` and `write` rows display `+N −M` line counts. While a turn runs, the latest edits
  temporarily expand a compact 5-line diff preview directly under their row, then fold away with
  the rest of the work when the turn ends (click any edit row to expand its colored diff again).
  Set `ui.toolCalls` to `compact` to fold the whole turn into one summary line.
- **Inline compaction summaries**: Compaction boundaries show live progress while shortening, then
  collapse to **Conversation summarised** with before/after token counts; click to load and render
  the Markdown summary inline.
- **Quotes**: Select text in an answer for **Quote** (adds badge above composer; click to jump),
  **Reply** (inline per-quote reply) or **Pin** (that text alone, with the pinned messages).
- **Pinned messages**: **Pin** in a message's `…` menu keeps it, yours or the agent's, in the panel's **Pinned**
  tab, which has the pinned messages of all the agent's chats. A pin keeps the text and belongs to the agent: it
  stays when the chat is reset or deleted and goes when the agent is deleted. Files and pictures are not kept with it. Agents are not told of pins.
- **Mentioning automations**: `@` also lists schedules, sources and routes under the agent they belong to, last in
  the list. Picking one writes its kind, name and agent: `@schedule:morning@books` is the schedule `morning` of the
  agent `books`, and without an agent it is for all agents. The main agent's chat lists those of every agent, any
  other chat its own agent's and those for all agents. A mention changes nothing by itself.
- **Inline instruction-file updates**: When an agent updates a workspace instruction file
  (`AGENTS.md`, `SOUL.md`, `TOOLS.md`, `MEMORY.md`) during an owner turn, or when `main` updates a
  shared home file (`AGENTS.md`, `TOOLS.md`, `USER.md`), an inline diff card appears below the turn
  outside folded work. Click **Edit** to adjust the snippet inline (`⌘↩`/`Ctrl+↩` to save, `Esc` to
  cancel, or **Full file** to open that tab in the Agent panel or Settings), or **Undo** to revert
  it into a compact marker with **Restore**. These cards are owner-only and never shared with
  guests or peers.
- **Conversation references & deep links**: Attach up to 10 other conversations as chips above the
  composer via sidebar right-click (**Copy Reference**, **Reference Here**, or multi-select
  **Reference N Here**), dragging a sidebar conversation or open chat tab onto the composer,
  pasting `https://<service>/#conversation=<agent>/<session>` or `pine://conversation/<agent>/<session>`
  URL(s), or typing `@` (with **Files** above **Conversations**). **Copy Reference** copies a
  clickable HTTPS link (`#conversation=<agent>/<session>`, fragment-only so nothing is sent to the
  server) that opens directly in Pine Desktop (`pine://conversation/...`), paired Web browsers,
  Android (App Links), or iOS while showing a neutral private notice to non-owners — ideal for
  linking one or more sessions from a PR or issue. Hover a chip for a last-message preview; click
  to open it. Only the reference is sent (not the transcript), granting scoped read-only
  `read_conversation` access from the referencing conversation; `~u` (incognito) threads cannot be
  referenced.

### Composer and input controls

New conversations open as **lazy drafts**: click the agent name on the empty screen to switch agent,
and pick folder, Git checkout mode, model, effort, or security mode in the permanent footer bar
below the input before sending. Closing an unsent draft leaves no empty session or worktree behind.

| Control / Key | Behavior |
|---|---|
| Input bar (`+`, stash, read aloud, mic, Send/Stop) | `+` / paste attaches copies of up to 10 files (20 MB each; click chip to insert `@name`). A dropped folder goes with the message by its path (several per message): a chip above the text shows the path, the text names it `@My files`, and the agent gets the whole path. It never changes the conversation's folder: that is the folder button's. In `safe` and `manual`, pine asks when the agent needs a folder it cannot reach. A dropped file goes in by its path too in `auto` and `bypass` on this computer; pictures, and files anywhere else, are attached as copies. Clicking a composer chip with a target (image, conversation, design, quote, or question answer) opens or previews it, and every composer chip exposes an `@` action button to insert its `@` mention into the prompt. Shows `outside content` + **Trust thread** once tainted (clears taint on owner threads without resetting; unavailable on `~u` threads). |
| Permanent footer bar (left) | **Folder** (`Agent workspace`, known folders, `Browse…`, `Copy path`, `Show in Finder`/`Explorer`/`Files`, `Open terminal`) and, in a Git repo, checkout mode (`Local` or `Worktree` with `Branch from` before sending; `Copy branch`, `Copy repository path`, worktree actions, or `Move into a worktree` once active). |
| Permanent footer bar (right) | `ModelEffortPicker` (searchable list of signed-in, non-hidden models with a **Show all providers** toggle, flagged in-use hidden/signed-out models, segmented reasoning effort, **Connect a model**) and **Mode** menu (`auto`, `plan`, `safe`, `manual`, `bypass`; `⇧⇥` cycles when empty; includes **Trust thread** when tainted). |
| **Drafts & Stash** (`⇧⌘S` / `/stash`) | Unsent messages, quotes, references, and stashed drafts persist per host across tab closes and restarts (attached copies of files stay in memory for the current session; dropped paths are kept). `⇧⌘S` stashes the current draft above the input (click to restore). |
| **Dictate** (`⌃R` / `/voice [lang]`) | Local on-device speech-to-text into the composer: tap `Mic` to toggle, or press and hold (> 300 ms) for push-to-talk (`never auto-sent`; releasing leaves text in the draft; `↩` or typing stops, and so does sending or stashing the message; `esc` discards), with live level meter and `Undo`/`Redo`. Starting dictation silences active Read Aloud playback without turning continuous mode off. Uses this computer's microphone even on remote pines. |
| **Wake word** | Opt-in on-device keyword spotter (**Settings > General > Wake word**, also offered once above the composer after using dictation, macOS and Linux) backed by `sherpa-onnx` phoneme Zipformer KWS (~31 MB archive downloaded on demand, ~5 MB extracted on disk, SHA-256-verified, Apache-2.0, 100% offline). Listens while a Pine window is visible, pauses automatically during dictation, Read Aloud, or system sleep/lock, and opens dictation in the active chat on `"Hey Pine"` (default) or `"Pine"` (`never auto-sent`). |
| **Read aloud** | **Read answers aloud** in the chat menu (the composer has a button only while it is on) (exclusive to one conversation per device across tabs and windows) to stream replies sentence-by-sentence via local OS TTS (`say` on macOS, `System.Speech` on Windows, `spd-say`/`espeak-ng`/`espeak` on Linux) or an optional on-device neural voice pack (**Supertonic 2** / **Supertonic 3**, downloaded on demand in **Settings > General > Speech voice**, SHA-256-verified, capped at 300 MB in app-private storage, 100% offline with automatic fallback to OS TTS), plus remote messages with a speaker prefix, `Question` cards, and a short alert on blocking approvals (tool calls and thinking are skipped). The active conversation's tab shows live audio bars while speaking or a speaker icon while armed; other tabs and sibling desktop windows replace the composer toggle with a compact jump button naming that agent (click to jump back; hover to **Switch here**, **Open**, or **Stop**). Click **Read aloud** on any message bubble for one-shot playback. |
| **Send** / **Stop** / **Queued** | `↩` sends (steers active run with **send now**, **edit**, **cancel** before read); `⌥↩` queues for after current run (holding `⌥` while busy shifts Send to `--warn` with a queue popover); `⌘↩` (`Ctrl+Enter` on Windows/Linux, `⇧⌘↩` on touch) or `/btw <question>` sends an ephemeral side question; `⇧↩` newline; `↑`/`↓` input history; `esc` or Stop cancels active work; `/` commands; `@` files, conversations, agents, automations, and boards (`@board`, `@board:<name>`, `@board:<name>#<id>`). When waiting for a free agent/model slot, a live queued indicator shows position in line and busy slots (on tab, sidebar, and composer) and can be cancelled or withdrawn immediately. |

### Question cards and approvals

- **Inline approval and question rail**: Approvals, secret/token inputs, sign-in choices, and open
  `question` calls share one collapsible rail above the composer rather than opening blocking modal
  dialogs. When a single item is waiting, it renders as a standalone collapsible card; when two or
  more wait together, each appears as a compact row in an accordion rail with one row expanded at a
  time, capped at three visible rows (`+N more waiting` expands the rest) and a **Hide all**
  collapse into a one-line summary bar. Settling one item expands the next automatically, and
  collapsing or switching rows keeps drafted questionnaire answers intact. Plain approvals are
  decided via their buttons (no bare single-key shortcuts, so typing in the composer below cannot
  approve or deny by accident; the composer placeholder indicates an approval is waiting above), and
  expanded secret inputs save directly to `~/.pine/.env` while blocking pastes into the composer
  below. Question cards can still be turned off in Settings > General, and typing in the composer
  always answers in your own words. **Skip** leaves a question to the agent: it goes on with the choice
  it finds best, or says what it left undone. Skipping approves nothing.
- **Attention drawer, background toasts, and OS notifications**: Waiting permissions, secret
  requests, and questionnaires from any conversation collect in the **Attention** drawer (top-bar
  bell or `⇧⌘N` / `Ctrl+Shift+N`), with bulk allow/deny for safe permissions. While you're looking
  at a different session and the Attention drawer is closed, a brief toast also appears at the top right with
  a **Review** button that jumps straight to that conversation (opening its tab if closed) with the
  item expanded; nothing pops up for a conversation already visible on screen. Native OS
  notifications fire when Pine is unfocused.

### Rich media, Mermaid, and image lightbox

- **Mermaid diagrams**: `mermaid` fenced code blocks (plus unlabeled/`flowchart` blocks that parse
  as Mermaid) render inline as sanitized, theme-aware SVGs (`data:image/svg+xml`, re-rendered on
  theme switches). Actions: toggle diagram/source, copy source, and enlarge in the lightbox.
- **Videos & sounds**: `![caption](path)` workspace videos render inline in an HTML5 `<video
  controls>` player (supporting user-gesture fullscreen). Workspace audio (`wav`, `mp3`, `m4a`,
  `ogg`, `flac`, up to 100 MB) renders an inline player with frequency bars (omitted over 10 min);
  the first newly arrived clip in the active conversation auto-plays once. Remote media URLs never
  auto-fetch—click `Load picture/video/audio · https://…` to fetch through the daemon's SSRF guard.
- **Full-viewport image lightbox**: Clicking any inline image or Mermaid diagram opens a
  full-viewport lightbox:
  - **Pan & zoom**: Drag/scroll/pinch or `+`/`-`/`0`.
  - **Slideshow & filmstrip**: Cycles through every image in the conversation (`←`/`→`,
    `Home`/`End`, touch swipe) with a bottom thumbnail filmstrip grouped by message (separators
    between turns; dot badge on annotated slides).
  - **Annotations**: Tools for **Pan** (`V`/`H`), **Rectangle** (`R`), **Arrow** (`A`),
    **Freehand** (`D`), and **Text** (`T`), color palette, **Undo** (`⌘Z`), and **Clear**. Newly
    placed annotations stay selected with handles; click an annotation in Pan mode (or in its
    matching tool) to select, drag to move, drag corner or endpoint handles to resize, recolor via
    the palette, double-click text (or press `Enter`) to edit, or press `Delete`/`Backspace` to
    remove it.
  - **Copy, share & batch attach**: **Copy** copies the rendered PNG; **Share** / **Share N
    annotated** (plus the split menu's **Share all (N)** in slideshows, up to 10 images) sends one
    or more rendered PNGs through the native share sheet where available; **Attach** / **Attach N
    annotated** attaches the current image or every annotated slide in the slideshow to the
    composer in one step.
- **Native sharing**: On macOS (`ShareMenu`), iOS/iPadOS (`UIActivityViewController`), Android
  (`ACTION_SEND` / `ACTION_SEND_MULTIPLE` via `FileProvider`), and browsers with the Web Share API
  (files when `navigator.canShare({ files })` holds), Pine exposes **Share** on messages, media
  context menus, the lightbox, non-secret files in the panel and Home files, conversations
  (sidebar context menu or `/share [full]`), and Markdown links. Share controls are
  hidden on platforms without a native share sheet.

### Slash commands and shortcuts

All TUI commands ([tui.md](tui.md)) work in the composer and palette:

| Command / Shortcut | Action |
|---|---|
| `/untaint` | Clear outside-content mark (**Trust thread**) without resetting. |
| `/code [tab\|off]` / `⌥⌘B` | Toggle the panel (`changes`, `base`, `turn`, `files`, `terminal`, `browser`, `design`, `canvas`, `agent`, `pinned`, `running`, `board`, `off`). |
| `/terminal` / `` ⌃` `` | Open Terminal tab in the panel. |
| `/browser` / `⇧⌘B` | Open Browser tab in the panel. |
| `/design [ws\|off]` / `⇧⌘U` | Open Design tab in the panel ([design.md](design.md)). |
| `/canvas [id\|fullscreen\|off]` | Open Canvas playground in the panel ([canvas.md](canvas.md)). |
| `/stash` / `⇧⌘S` | Stash current draft. |
| `/share [full]` | Share the current conversation as Markdown via the native share sheet (`full` includes thinking and tool output; shown only where native sharing is supported). |
| `/voice [lang]` / `⌃R` | Toggle local dictation. |
| `/emit <topic> [json]` | Publish an event (`/emit` alone opens a form). |
| `/new-goal`, `/new-swarm`, `/new-board-task` | Open a fresh unified draft in Goal, Swarm, or Board task mode (also in palette). |
| `⌘T`, `⇧⌘T`, `⌘O`, `⌥⌘T` | New conversation draft (reuses untouched blank draft / pick agent upfront / pre-filled with folder / in worktree). |
| `/ask [question]` / `⌘J` | Open the Quick ask popup (`Enter` creates a new conversation with `main` and sends immediately; `/ask <question>` sends directly). |
| `⌘[` / `⌘]` (`Alt+←` / `Alt+→`) | Go back / forward in navigation history (also `⌃-` / `⌃⇧-` on macOS and mouse side buttons). |
| `⌘1`–`⌘9`, `⌃⇥`, `⌘K`, `⌘,` | Switch tabs, next tab, command palette, Settings. |

## The panel and home files

The panel (`⌥⌘B`) follows the most recently active conversation's folder (or workspace). Active
agent steps show at the top. Its tabs are the top row of its own column. Tabs appear in this
order:

| Tab | Contents |
|---|---|
| `Changes` | **Since base** (worktrees only, default: everything the branch changed since its base, committed or not), **Uncommitted** (git diff since HEAD), and **Last turn** diff with **Undo**, chosen at the top of the list. The changed files stand by folder (or as a list, from **More**) beside the diff of the one in front: line numbers, syntax colors, changed words, foldable unchanged lines, arrows between changes, one below the other or side by side. A row offers **Mention in the chat**, **Open the file** and, in Uncommitted, **Discard the changes** (back to the last commit; asked first). In a narrow panel the list and the diff take turns. |
| `Files` | Directory tree beside the open files, each in a tab (a click shows a file in a tab the next one reuses, a double click or an edit keeps it), with marks beside the lines that differ from the last commit; `⌘P` (`Ctrl+P`) finds a file while the panel is open; filename/full-text search (respects `.gitignore`, skips `node_modules`), Markdown edited as it reads (`.md`/`.markdown`/`.mdx`, with a Source toggle), and code editor. Agents can open files directly here via `open_file`. Git-modified files are color-coded; workspace instruction files (`AGENTS.md`, `SOUL.md`, `TOOLS.md`, `MEMORY.md`) appear grey and cannot be deleted, cut, or renamed. |
| `Terminal` | Local login shell (`$SHELL`, PowerShell on Windows) in the folder. Hidden on remote pines. |
| `Browser` | Conversation's embedded browser (`⇧⌘B`; "The browser"). |
| `Design` | Multi-frame HTML/image design canvas (`⇧⌘U`; [design.md](design.md)). |
| `Canvas` | Live interactive HTML playground shared with agents and room guests (`/canvas`; [canvas.md](canvas.md)). |
| `Agent` | (Only for another machine's agent.) Editable purpose, model, reasoning, mode; delegates, skills, MCP servers, sources, schedules, routes, inline instruction editors (`MEMORY.md` read-only), and **Manage** links to Settings. |
| `Running` | Conditional (shown while background commands run or `/code running`): port links, tail output, Stop. |
| `Board` | Conditional (shown when a board exists, in owner-peer shared rooms, or `/code board`): tasks by state, inline answers for blocked tasks, Take back / Reopen / Done / Remove, **Mention in chat** (`@board` / `@board:<name>#<id>`), notes, add task, Clear ([boards.md](boards.md)). |

### File actions, editor, and remote downloads

- **Shortcuts**: `↩` open, `⌥⌘R` (`Alt+Shift+R`) Show in Finder/Explorer/Files, `⌘X`/`⌘C`/`⌘V`
  cut/copy/paste, `⌥⌘C` copy path, `⌥⇧⌘C` copy relative path, `F2` rename, `⌘⌫` (`Delete`)
  permanent delete (no trash), `⌘A` select all, `⌘S` save.
- **Remote downloads**: On remote environments, paired peers, and the web client, **Download…**
  streams a single file directly, or packs a folder or multi-file selection into a `.zip` archive.
  Secret files are never downloadable.
- **Editor, Markdown preview & Home Files**: Markdown files (`.md`, `.markdown`, `.mdx`) open formatted and ready to type in: the marks (`**`, `#`, a link's address) show only where the cursor is, a table stays drawn and its cells are typed in, a picture or diagram stays drawn, a task's box can be ticked, and `↗` or `⌘`-click opens a link. Find marks matches in that drawn text, including inside a table. Only what you type changes in the file. **Source** in the file bar shows the plain text, and pressed again goes back. Code editor provides syntax highlighting, line numbers, `⌘F`, and auto-reloads on external edits (warns if unsaved). Binary files and files over 2 MB are read-only. Writes run through the daemon's folder-scoped OS sandbox. **Files** (`☰ > Files`) opens `~/.pine`: editable for
  workspaces, `themes`, `views`, `skills`, and instruction files; read-only for `pine.json`,
  `agent.json`, and `data/`; locked (never shown) for `.env`, `auth.json`, `models.json`, keys, and
  tokens.

### The terminal and Run (▶)

Each window/conversation tab keeps an independent, unsandboxed login shell (invisible to agents;
ends on tab/window close or environment switch; `↻` restarts). Off macOS, `Ctrl+<letter>` goes to
the shell while `Ctrl+Shift+C`/`V` copy/paste and `Ctrl+Shift`/`Ctrl+Alt`/digit shortcuts stay with
the app.

Shell code blocks (`bash`, `sh`, `zsh`, `shell`, `fish`, `ksh`) gain a **▶** button once finished
streaming. Clicking sends the command to the terminal (blocks with hidden control, escape, bidi, or
zero-width characters are refused; never runs while another command is active). For zsh, bash, and
PowerShell, pine posts `terminal: ended` (exit code and last 30 lines, or a 10 s still-running
update) back to the conversation.

## The browser

The panel's **Browser** tab (`⇧⌘B`, `/browser`) shares pages and logins with the agent's
browser tools without spawning a separate window. You can open it in a new draft before sending your
first prompt to browse, sign in, or inspect elements; the agent inherits the live tab once you send.

- **Local vs remote**: Renders the live page locally; on remote pines, mobile, or web it streams
  frames (no upload/download/IME in picture mode).
- **Controls**: Click, type, scroll, drag, paste, back/forward, reload, tabs (`+`/close), URL bar,
  and **Inspect** crosshair (picks DOM elements to pin into the composer).
- **Guard**: URLs you type pass pine's guard; typing a local address (`localhost:3000`) or a
  private-resolving hostname (`dashboard.example-tailnet.ts.net`) allows it for that conversation
  while keeping cloud metadata, loopback rebinding, and pine's control port closed.
- **Lifecycle & storage**: Closes after 15 idle minutes or daemon restart. Built-in browser cookies
  and storage belong to that conversation and stay in memory while Pine Desktop is open (they
  survive an idle shutdown or daemon restart, not a new conversation or quitting Pine Desktop). If
  you want logins that persist across conversations and app restarts, use **Pine in Chrome**
  (`defaults.browser: "chrome"`). When empty, lists running conversation ports and the agent's last
  12 non-refused URLs. Pages receive no browser permissions and can't keep downloads; logins stay
  separate from headless runs.

## The view

Opened via `☰ > View`, `⇧⌘O`, `View > Toggle View`, or `"View"` in `⌘K` (desktop only; hidden if
no views exist or `ui.view` is `"off"`). Displays a live script from `~/.pine/views/` above a
resizable **Activity** log and detail inspector, with pending approvals and open questions pinned at
the top (**Answer**). Click selects; double-click opens.

| Built-in view | Summary |
|---|---|
| `overview` | Default text board of triggers, agents, tools, and boards with animated activity links; opens auto-zoomed to fit the whole board (fit button, double-click empty board, or panel resize refits; eye icon toggles follow-activity). |
| `office` | Pixel-art tower house with a room/robot per agent, day/night sky, flying letters for hand-offs/sends, capsules for events, cork boards, and amber outside-content lamps. |
| `workshop` | North Pole variant: Santa (main), elves (other agents), sleigh sends, gumball/tree MCP indicators. |

Views only see pine's structure, never content ([views.md](views.md), "What a view cannot do").
Press `?` inside a view for its legend.

## The manual

Opened via `☰ > Manual`, **Help > Pine Manual**, or `⌘K` ("In the manual"). Serves the exact docs
indexed by the agent's `manual` tool from the connected daemon: chapter tree on the left (collapses
below ~720 px), article in the middle, **On this page** outline on the right (≥ 1000 px), and
`⌘F` manual search jumping straight to matching headings or table rows.

## Settings

`⌘,` toggles Settings. The first time you open it, you’ll see **Models**. Use the info button
beside a setting for details. `⌘F` searches settings, `pine.json` keys, agents, providers, servers,
skills, sources, schedules, routes, and machines. Pick a result to open its tab and highlight it.
The daemon validates and saves changes. Settings that need a restart are marked **After restart**.

| Group | Page | What you configure |
|---|---|---|
| Core | `Models` | **Providers**: missing-model alerts, browser OAuth subscriptions, API keys, Hide/Show per provider (`providers.hidden`), expand a signed-in provider and check the models to keep in pickers (`providers.hiddenModels`; Show all checks the section), **More options** to replace a key or sign out, collapsible local model servers (auto-detects Ping including offline `~/.ping` models, Pinecone, llama.cpp, Ollama, and LM Studio in **Connect a server**; per-server **Refresh** and **More options** → **Remove server**; per-model concurrency `limits.models` and a checkbox for each model). Change **Default model** (`defaults.model`) at the bottom of this tab. **Coding agents (ACP)**: install, sign in to, refresh or remove Agent Client Protocol CLIs, and expand a program to check which of its models stay in pickers ([acp.md](acp.md)). **Decision models**: typed-question models for routes. |
| Core | `Agents` | Shared home instructions (`AGENTS.md`, `TOOLS.md`, `USER.md`) and per-agent pages with tabs: **Overview** (avatar/initials, name, model/reasoning, scroll behavior, `subagents.wait`, `standardSkills`, per-agent notifications, workspace & `designs/` path/clear), **Instructions** (`AGENTS.md`, `SOUL.md`, `TOOLS.md`, read-only `MEMORY.md`), **Permissions** (mode, shell net, built-ins, delegates, route `listen` list, extra folders), **Capabilities** (skills + writable skill folders, each skill removable by itself, MCP, extensions), **Automations** (sources, schedules, routes), **Work** (boards including shared ones, goals, swarms, step lists), and **Cleanup** (per-agent overrides). |
| Capabilities | `Tools & Web` | **Web search** (`defaults.search`, Brave/Keenable API keys validated on save), **Browser** (`defaults.browser`, `defaults.closeBrowserTabs`, browser install, Chrome/Brave/Edge extension), and shared **MCP servers** (+ **Agents' own** links). |
| Capabilities | `Vault` | Connect Bitwarden or Vaultwarden, unlock and lock it, and see which logins agents can use on websites ([mcp.md](mcp.md)). |
| Capabilities | `Skills` | **Standard skills** (`defaults.standardSkills` for `~/.agents/skills` and project `.agents/skills` / `.claude/skills`), shared skills (create/edit/delete), and **Agents' own** links. |
| Capabilities | `Extensions` | Installed extensions (check updates, install from npm/git/path, remove) and **In pi** migration list ([extensions.md](extensions.md)). |
| Capabilities | `Events` | Sub-tabs for shared **Sources** (typed forms + secret fields, subscribe/remove), **Schedules**, and **Routes** (read-only if using advanced features). |
| System | `General` | **Appearance**: theme, window blur/backdrop and background opacity (macOS Off/Subtle/Medium/Strong, Windows 11 Off/Mica/Acrylic, Linux transparent compositor toggle), **Open links in** (`Pine's browser`/`Your browser`), **Speech language**, **Speech voice** (downloadable Supertonic 2 / 3 on-device neural packs, up to 300 MB total), **Wake word** (opt-in `"Hey Pine"` / `"Pine"` on-device spotter on macOS/Linux), notifications, worktree default, `ui.toolCalls`, `defaults.replySuggestions` (press Tab to accept a suggested reply). **Agent defaults**: `defaults.model`, `defaults.mode`, `defaults.thinking`. **App & pine**: updates, daemon status and restart, Keep pine running, and **System & CLI** for the `pine` command and home folder. |
| System | `Safety & Limits` | **Security & approvals** (`security.*`), **Saved permissions** (global and per-agent ordered `allow`/`ask`/`deny` rules), **Limits & timeouts** (`limits.*`, `defaults.bashTimeoutSec`, `defaults.taskTimeoutSec`), and **More agent defaults** (`defaults.subagentWait`, `defaults.introduce`, goal/swarm judges). |
| System | `Storage` | **Disk usage**: per-agent breakdown (conversations, sub-agent history, workspace, **designs**, temp, caches, trash) with **Clear** (incl. Designs), **Tidy now**, **Review workspaces**, pine DB/log, and abandoned worktrees (Fold/Discard). **Trash**: inspect/restore/delete `~/.pine/trash/<agent>`. **Cleanup rules**: global `cleanup.*` rules including `cleanup.designDays` ([cleanup.md](cleanup.md)). |
| System | `Pair` | Paired phones, browsers, other computers (invite links, nearby LAN, SSH/WSL), `Visible on this network`, `Open Pine at login`, and `Advanced` connection service settings. |

Secrets entered in Settings go directly to the daemon (`.env` / `auth.json`) and are never stored
or displayed by the app.

## Themes

Themes live in `~/.pine/themes/*.json` (VS Code color theme format, comments and trailing commas
allowed, no `include`, max 2 MB) and sync via `ui.theme`. Pick a light theme for a light window.

| Built-in themes | Kind |
|---|---|
| `pmndre` (default), `neutral-dark` (grey, pmndre's code colors), `one-dark-pro`, `dracula`, `tokyo-night`, `catppuccin-mocha`, `nord`, `github-dark`, `gruvbox-dark` | Dark |
| `github-light`, `one-light`, `catppuccin-latte`, `solarized-light`, `rose-pine-dawn` | Light |

An optional `"pine"` object overrides exact UI tokens (`#rrggbb` / `#rrggbbaa`): `bg`, `surface`,
`raised`, `sunk`, `side`, `text`, `text-muted`, `faint`, `line`, `line-soft`, `hover`, `press`,
`select`, `brand`, `on-accent`, `warn`, `warn-soft`, `bad`, `info`, `plan`, `add`, `del`, `merged`,
`code-*` (syntax/editor tokens), and `term-0`…`term-15`, `term-bg`, `term-fg`, `term-cursor`,
`term-select`. Agent avatar colors and 1–2 char `initials` persist across themes.

## Environments: local homes and remote machines

Each window connects to one pine daemon, shown in the sidebar footer (nothing extra for default home,
folder name for another local home, or host name remotely).

- **Local homes**: Other running `--home` daemons (`pine list`) appear under **Running on this
  Mac/computer**. Switch, open in a new window (`⌘`-click), or **Save** (each concurrent home needs
  a unique `http.port`). Local terminal, Run, and Finder stay active.
- **SSH / WSL machines**: Add in **Settings > Pair** (`server`, `user@server`, `~/.ssh/config`
  alias; options/spaces/`;` rejected). Uses a single SSH tunnel launching `pine service` (requires
  `ssh-agent` or passwordless SSH, known host key, `pine init` remotely). Remote windows disable
  local terminal, Run, and Finder, and route remote browser `localhost` to that machine. Quitting
  ends connections and stops daemons started by the app.
- **State storage**: Machines, windows, and layouts save to `prefs.json` (on macOS,
  `~/Library/Application Support/Pine`; unreadable files move to `prefs.json.unreadable`;
  `prefs.log` logs machine removals).

## Browser access: a browser with no SSH to set up

Lets phones, tablets, and other browsers connect peer-to-peer to this computer's pine without SSH
([web.md](web.md#a-computer-paired-by-qr-code-a-browser-with-no-ssh-to-set-up),
[mobile.md](mobile.md#pairing-with-a-computer-that-runs-the-pine-app)). Off by default—no network
contact or discovery runs until enabled in **Settings > Pair** on a local window.

### Pairing a device

| Control | Behavior |
|---|---|
| `Allow remote connections` | Master switch under **Settings > Pair > Advanced**. When on, listens at the connection service while Pine is open so paired computers, phones, and browsers can connect (directly when possible, or through an end-to-end encrypted relay otherwise). Off disconnects devices while keeping their keys. |
| `Open Pine at login` | Starts Pine when you sign in so this computer stays reachable after reboot. |
| `Connection service` | Default `https://pine-main.drcmda.workers.dev` or self-hosted ([web.md](web.md#deploying-it)). Helps devices find this computer and relays encrypted traffic when direct connections are blocked. Changing requires re-pairing. |
| `Add a device` | `⇧⌘D`, Pine/File menu, Dock, or `device` in palette. Generates a single-use QR code and link valid for 2 minutes (5 wrong codes close it). |
| `Allow` / `Refuse` | Compare the 4-digit code shown on both devices before clicking **Allow** (2-minute timeout; desktop notification when backgrounded). |
| `Devices` / `Remove` | Lists paired devices, connection mode (`same network`, `direct`, `relayed`), and immediate key revocation (**Remove**). |

### Without scanning a code

| Control | Behavior |
|---|---|
| `Visible on this network` | On by default while Browser access is on. Announces key fingerprint prefix via Bonjour (never computer name) so the mobile app on the same Wi-Fi can request pairing directly. |
| `Requests without a code` | Local network only, one at a time. A non-approved request blocks others for 30 s; 3 refusals in 10 minutes pause visibility for 1 hour (**Turn on now** overrides). |
| `pine://pair` | Triggered by "Open Pine on this computer" in the web client when Browser access is on; requires **Allow** after comparing 4 digits. |

### For contributors

| Control | Behavior |
|---|---|
| `Test services` | Off by default (marked sensitive). Lets a web-client preview (`https://pine-pr-<n>.drcmda.workers.dev`, `https://pine-next.drcmda.workers.dev`, or `localhost`/`127.0.0.1`) pair through a secondary host beside `Service address` (which stays unchanged and connected). Once paired, the secondary host stays up so the preview browser stays connected and reconnects until you turn `Test services` off or quit Pine (refused, cancelled, or expired pairings close it). Requires typing the 4 digits shown on the device; keep off unless testing pine itself. |

Paired devices connect to the app's embedded SSH server using only allowed Ed25519 keys (stored
encrypted in the OS keychain; no shell, SFTP, or other ports; bound strictly to this computer's
daemon).

### Automatic encrypted relay fallback

When strict carrier NATs or firewalls block a direct WebRTC connection (such as mobile data on 5G or CGNAT), Pine automatically falls back to an end-to-end encrypted WebSocket tunnel (`pine-relay-v1`) through the connection service (`/meet/relay`). No TURN server setup is needed. Both sides perform an ephemeral X25519 key exchange authenticated by the computer's pinned Ed25519 host key before deriving AES-256-GCM traffic keys, so the connection service forwards only opaque encrypted frames and can't read or modify traffic.

| Error | Fix |
|---|---|
| `<name> does not answer` | Computer is asleep/off, Pine is closed, or remote connections are turned off in **Settings > Pair > Advanced**. |
| `Could not connect to <name> from this network` | Check network connectivity or try switching Wi-Fi / mobile data; Pine keeps retrying automatically. |
| `This browser/phone is no longer known` | Device was removed or browser storage cleared; pair again. |
| Not found on same Wi-Fi | Ensure `Visible on this network` is on in **Settings > Pair**, macOS local-network permission is granted, and Wi-Fi does not isolate clients. |

## What the app is careful about

| Boundary | Enforcement |
|---|---|
| Daemon token isolation | Token stays in Electron's main process; the renderer page has no token and no direct filesystem/process access. |
| Markdown sanitization | Strips scripts, styles, forms, frames, raw `<svg>`, media tags, and `javascript:` URLs. Small `data:` images (png/jpeg/gif/webp) and sanitized Mermaid SVGs render safely. |
| Visible links | Prints the destination URL beside any link whose label differs; only `http`/`https` open. Web links follow **Settings > General > Open links in** (default Pine's browser; `⌘`/`Ctrl`/`⌥`-click opens in the other browser), or open in your own browser when `defaults.browser` is `chrome`; local links always open in your browser unless you pick Pine's browser from the right-click menu. |
| Zero auto-fetch | Remote images, videos, and audio never auto-load; clicking fetches through the daemon's private-network SSRF guard. |
| Electron permissions | `pagePermits` allows only **`clipboard-sanitized-write`** (Copy buttons/terminal) and user-gesture **`fullscreen`** (inline `<video>` fullscreen), strictly for the app's own main frame at its own origin. Camera, microphone, geolocation, clipboard read, `automatic-fullscreen`, notifications, iframes, and browser tabs are all refused. |
| Notifications | Only shown when no Pine window is focused; stripped of control/bidi characters and markdown; action buttons attach only to plain pending approvals (never inputs, sign-ins, or Always-here on critical/tainted actions). |
| Outbound requests | Only GitHub (releases/updates) and, when remote connections are on, the connection service (all relayed traffic is end-to-end encrypted with keys the service never sees). |
