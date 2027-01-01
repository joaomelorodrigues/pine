# App control: the helpers

For contributors. What an owner or an agent needs is in
[references/computer.md](../references/computer.md).

`mcp/computer.ts` is the MCP server: it decides which app a call may act in (a reference belongs
to the named app, a position lies in one of its windows, never the app pine runs in nor the Pine
app: `answersHere`), maps picture positions to the screen and words every answer. Who gets the
server and which app a call is about is `src/computer.ts` (`computerSession`, `appTarget`),
shared with the gate in `src/agents.ts` and `classify()` in `src/actions.ts`. Node cannot reach
the native APIs directly. Each helper translates the requests and checks focus and window
ownership during playback. All three speak the same line protocol, so the checks in `computer.ts` are the same on
every system; the tests drive the server with a stand-in that speaks it (`FAKE_HELPER` in
`test/computer.test.ts`).

| System | Helper | What it uses |
|---|---|---|
| macOS | `mcp/computer.swift` | The accessibility API, CGEvent for pointer events at the HID tap and keys sent to the app's process, window pictures. Built with `swiftc` on first use into `data/computer/` of pine's home; the Pine app carries it built (`src/prebuilt.ts`) |
| Windows | `mcp/computer.cs` | UI Automation for the outline, `SendInput` for mouse and keys, `PrintWindow` for pictures (a window it draws black is taken from the screen after the app came to the front). Built with the `csc.exe` every Windows carries (C# 5, `src/csharp.ts`). Store apps are drawn in `ApplicationFrameHost`'s frame and counted as the app's; elevated processes are detected and refused; `app_open` resolves names through `App Paths`, Windows' own programs and Start menu entries |
| Linux (X11) | `mcp/computer-linux.py` | The system's `python3` with `pyatspi` (AT-SPI) and `python-xlib` (XTEST for pointer and keys); `/usr/bin/xdotool` for activation, ImageMagick's `/usr/bin/import` for pictures. The app pine runs in is the first process above pine with a window, or the window `WINDOWID` names |

`hasDesktop()` in `src/computer.ts` decides where to register the server (macOS, Windows,
Linux with `DISPLAY` and not Wayland). `appInputTools()` identifies the actions in an
`app_input` call so a sequence can't bypass an individual tool's permission rule. A button
hold counts as both a click and a drag. Pointer modifiers require `app_key`, text steps
require `app_type`, and trackpad gestures require `app_scroll`. Keep that mapping in step
with the input planner.

## What agents see

In owner conversations `src/catalogue.ts` groups the actions under the server name. It keeps
only the first sentence of each description (up to 100 characters) and drops argument
descriptions for bundled servers. Put the key distinction there, such as hovering without
clicking. `find_tools` gives the full description and argument help for an action. Keep the
examples in `docs/references/computer.md` in sync with `toolsFor()` and `inputPlan()`.

## Input playback

`mcp/computer-input.ts` turns shortcuts, pointer tools, accessibility fallbacks and `app_input`
steps into a bounded list of pointer, keyboard, text, trackpad and timing events.
It rejects unbalanced holds and builds fresh events rather than forwarding arbitrary
fields from the caller. `computer.ts` checks the picture, re-reads the window frame, translates
all points with one transform and checks each requested waypoint before sending
`{cmd:"input", pid, events}`. Only the server chooses the PID. `type` and embedded `text`
steps use the same platform code to type characters rather than shortcuts.

The helpers resolve keys before playback and check focus and pointer ownership as they go.
On Windows and X11 the OS routes input globally. These checks narrow the race with a change
of focus but can't make the check and dispatch atomic. On macOS the helper posts keys to the
PID, including real modifier transitions for apps that track their own keyboard state. It sends
one Unicode scalar per key pair. Blender takes only the first scalar from each event, even
when the rest are combining marks or part of a joined emoji. For a held key, send additional
key-down events and one release. AppKit can drop PID-targeted events marked as hardware
autorepeats. Pointer events move the system cursor so the next shortcut reaches the right editor. An MCP cancellation drops a queued call or closes the active helper's stdin to
interrupt playback. On failure, release only the keys and buttons the call held. Never send
Escape to the new foreground app.

The Mac helper uses Quartz gesture fields (see WebKit's `CoreGraphicsTestSPI.h`) because
AppKit has no public constructor for magnification, rotation or navigation swipes. It checks
that AppKit decodes the expected `NSEvent` before posting. These events must go through the
window server: posting to a PID alone doesn't deliver them to the view. Check the system
cursor, focus and hit target for every sample. Never synthesize a Dock or Spaces gesture.

On X11, type mapped characters with XTEST. For other characters, borrow unused, non-modifier
keycodes and restore them after each batch, even on cancellation. Don't reuse one code for
different characters in the same batch: Blender can look up several keycodes together in a
later frame. The helper waits 400 ms before restoring borrowed mappings. X11 doesn't tell
us when the app has consumed them. Check the text buffer and keyboard map after a change.

The Windows helper sends pen and touch frames through `InjectSyntheticPointerInput`.
It checks every contact against the named app, including each point along an interpolated
path. Hit-test in desktop coordinates before subtracting the virtual screen origin for
injection. If interrupted, cancel only the contacts the helper sent and destroy its temporary
devices. A `touch` step needs `app_move`, `app_click`, `app_drag` and `app_scroll` because
the app decides which gesture the contacts represent.

## Input feedback

A `capture` event calls the helper's window capture code inside playback so the model can
see transient states such as a pie menu while Z is down. Pictures come back with the tool
result, never as a chance to leave the button or key down across turns. The model's most
recent `app_screenshot` remains the coordinate reference.

`waitForChange` splits the sequence into balanced groups. `validate` resolves the entire
sequence first, without posting events. For each checked group the server samples its region
before running the group, then waits for two steady samples that differ from the baseline.
The helper crops before scaling to at most 96 pixels per side and returns raw RGB. This
avoids comparing compression artifacts, timestamps or color profiles. A change means at
least 1% of sampled pixels differ by 18 or more in any channel. This isn't text recognition.

Both steps need `app_screenshot` permission and a window picture of the same process.
The server supplies the window reference and a per-call temporary directory. It removes
that directory even if a capture fails or the call is cancelled. Don't refocus the app
between groups: a focus change must interrupt playback.

## Screenshot crops

`app_screenshot` composes crop rectangles as fractions of the original picture. The helper
crops a fresh capture before downsampling and returns the actual pixel-aligned fractions.
The server uses those for the cursor and the next input, including after a window moves.
Changing window, display, capture size or menu offset invalidates the crop. On Mac the mask
around attached menus follows the crop, so zooming in doesn't expose areas outside the app.

## Live window preview & background steering

On macOS, `mcp/computer.swift` advertises `background_open`, `insert`, `ax_hit`, and (on macOS 14+) `stream` in `status.capabilities`. `mcp/computer.ts` uses those to keep single-app steering in the background (`open -g`, background `AXMenuBar` press, `AXSelectedText` insert/replace, and window-scoped AX hit-testing) and automatically falls back to foreground activation + `ScreenGlow` when an app disables background menus or has no accessible control at a click target.

For owner conversations (never leaf sub-agents), `src/agents.ts` passes `viewFile` (`<dataDir>/computer-views/<perm>.json`, mode `0600`, hidden by `homeSecret()` and cleared on startup). `mcp/computer.ts` opens a loopback HTTP door (`startComputerDoor`) mirroring `src/browser-view.ts`, and `src/computer-view.ts` proxies `GET /agents/:id/computer`, `GET /agents/:id/computer/frame`, and owner-only `POST /agents/:id/computer/focus`. On macOS 14+, `LiveWindowStream` runs `SCStream` (`SCContentFilter(desktopIndependentWindow:)`, 4 fps, max edge 960 px) on a background queue and atomically writes `live.jpg` inside the server's scratch folder only while a UI is actively polling `/frame` (auto-stopped after 5 s without polls or when idle). Other platforms serve the latest window screenshot or throttled on-demand shots.

## Verification

`test/computer.test.ts` uses a stand-in even under `npm run test:live`. Check native input
separately on a desktop with the required grants. Use a disposable document and the [Blender
example](../references/computer.md#blender-search-select-and-transform). Verify the transform in the
app, not just the helper's reply. Check that switching apps during a held modifier stops the
sequence and releases the modifier.

The app pine runs in, where it never acts: on a Mac the Pine app or the terminal app the daemon
was started from; on Windows the console window it was started from or the terminal app above it;
on Linux the first process above pine with a window, or the window `WINDOWID` names. Windows'
menus show their entries only while open, so `app_menu` opens them on the screen; pictures there
come from `PrintWindow`, and a window it cannot draw is photographed from the screen.
