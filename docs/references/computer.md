# Operating apps on the computer

The bundled `computer` MCP server controls desktop apps on the machine running Pine. It works on macOS, Windows and Linux with X11. On Linux, `pine check` reports Wayland or a missing display on the agent's `apps` line. `pine init` adds `"computer": { "pine": "computer" }` to `pine.json`. Pine also adds it once to existing homes on startup. Remove the entry or set `"enabled": false` to disable it.

## Computer use: mouse, keyboard and gestures

1. Call `apps` to find the app and window. If several documents are open, use `app_open` with `window` to bring the right one forward before typing. Taking a screenshot doesn't necessarily focus a window.
2. For buttons and fields, use `app_snapshot` and the control references it returns. For a canvas or 3D viewport, take an `app_screenshot` of the window. Wait for the picture before choosing coordinates. Use `app_move` to hover without changing the selection.
3. Use `app_type` for literal text, `app_key` for keyboard shortcuts and `app_input` when a key or button must stay down while you do something else.
4. Check the result in the app before making an edit that depends on it. If a call stops partway through, look again before retrying. Earlier steps may already have changed the document.

## Who gets it

App control runs with your full account, so pine registers it only for owner conversations of agents in `auto` or `bypass` mode (such as `main` by default). Sub-agents inherit access and existing per-app approvals when `subagents.mcp` is on (default), but cannot prompt you for a new app.

Agents in `safe` or `manual` mode and untrusted runs (`~u`) do not get app control. `request_access` cannot enable it—switch the agent to `auto` (`/mode auto`, or `mode` in `agent.json`; [security.md](security.md)).

## Background app control vs. taking the screen

On macOS, single-app control stays in the background by default so you don't lose focus while Pine works in one app:

- `app_open` launches with `-g` unless `focus: true` or `window` is set.
- `app_menu` tries menu items via Accessibility before bringing the app forward.
- `app_type` inserts via `AXSelectedText` when a field accepts it (unless `delayMs` is set), and `app_set_text` falls back from `AXValue` to `AXSelectedText` for rich text editors like Notes.
- Plain single left `app_click` checks the target window's accessibility tree before falling back to the global cursor.
- Pass `background: true` on `app_menu`, `app_press`, `app_set_text`, `app_type`, or `app_click` to fail instead of taking focus on screen.

Drags, scrolling, hovers, shortcuts (`app_key`), `app_input` sequences, multi-app work, and custom canvases bring the app forward with the screen border glow and Pine's compact floating window. While an app is steered, Pine Desktop shows a live preview card in chat and a status bar with **Hide preview** and **Stop**. Click the preview or its arrow button to bring the real window to the front.

## Accessibility outline vs. screenshots

- **Outline (`app_snapshot`)**: Works with any model. Reads the window's accessibility tree into a compact text outline with control references (`[ref=e7]`) for `app_press` and `app_set_text`. References invalidate when the window changes; take a fresh snapshot after acting.
- **Screenshots (`app_screenshot`)**: For drawings, maps, games, and custom editors. Give pointer positions in pixels from the top left of the last picture. Pine follows a window if it moves. If it changes size, take another picture. Capturing an open menu or sheet may bring the app forward.

Prefer `app_snapshot` when it works. Browser-based apps (Slack, VS Code) often expose fuller accessibility trees starting on the second snapshot.

## Tools

In an owner conversation, call `computer` with `action` and the arguments together, e.g. `{"action":"app_screenshot","app":"Blender"}`. If you see separate tools, call `mcp__computer__app_screenshot` with just `{"app":"Blender"}`. The examples below show arguments only. For the exact arguments on this machine, call `find_tools` with `{"names":"app_input"}` or another action name.

Use the `app` name from `apps` (case-insensitive), a macOS bundle ID (`com.apple.TextEdit`), or a Windows/Linux program or window class (`notepad`, `gedit`). Only `apps` and whole-display screenshots omit `app`. Calls run one at a time.

| Tool | What it does |
|---|---|
| `apps` | Lists running apps (front first), windows and screens (when multiple). Needs no per-app approval |
| `app_open` | Launches an app by name (never a path); stays in the background on Mac unless `focus: true` or `window` is given |
| `app_snapshot` | Window accessibility outline (`window`: index or title substring; default front). Cut at 24,000 chars |
| `app_press` | Presses control `ref` (button, checkbox, link, tab, row); falls back to clicking its center (pass `background: true` to block foreground fallback) |
| `app_set_text` | Replaces text in field `ref` via `AXValue`/`AXSelectedText` (falls back to click + select-all + type unless `background: true`). If the field needs Return to submit, follow with `app_key` and `keys: "return"` |
| `app_menu` | Picks `path` like `"File > Save"` (trailing `…`/`...` ignored; macOS skips Apple menu). Empty `path` lists menus; a menu name lists its entries. Runs in the background when enabled, bringing the app forward only if greyed out (unless `background: true`) |
| `app_screenshot` | Captures a window (`app`, `window`) or whole display (`screen`, default `1`). Reports the pointer position if it falls in the picture. Use `crop` for a closer look |
| `app_move` | Hovers at `x`, `y` without clicking. Use it before shortcuts that act on the editor under the pointer |
| `app_click` | Clicks at `x`, `y`. On Mac, plain left clicks try the target window's accessibility tree first before falling back to the cursor (pass `background: true` to block fallback). Set `button`, `count` (1–3), or `holdMs` for a long press |
| `app_drag` | Drags from `x`, `y` to `to_x`, `to_y`. Set `button`, `holdMs` before moving, or `durationMs` for the motion |
| `app_scroll` | Scrolls at `x`, `y` in `direction` (`up`, `down`, `left`, `right`). `unit`: `line` (default 5 lines), `tick` (default 1 wheel notch), or `pixel` (macOS). `amount`: 1–100 lines or ticks, or 1–1,000 pixels (default 5) |
| `app_type` | Types `text` without changing the clipboard. On Mac without `delayMs`, inserts via `AXSelectedText` in the background when possible (pass `background: true` to block fallback). Newlines press Return. To slow down typing, set `delayMs` (0–1,000 extra ms between characters). Try 60 for live search. Split long text into calls under 20 seconds or use `app_set_text` |
| `app_key` | Presses a key, shortcut, or sequence (`keys`: `"cmd+shift+z"`, `"shift+f4"`, `"g x - 2 . 5 return"`). `holdMs` controls how long to hold each key, `intervalMs` the pause between keys |
| `app_input` | Combines keys, text, pointer paths, button holds, scrolling, pauses, Mac trackpad gestures and Windows touchscreen contacts in one `steps` array. Use `capture` during a hold or `waitForChange` before a dependent edit |

## Zoom in on small controls

Take an `app_screenshot` first. On the next call, give the same `app` and a `crop` in pixels of that picture, e.g. `{"x":600,"y":200,"width":180,"height":90}`. Pine captures the area again at the original resolution before resizing it. The result is a PNG, not an enlargement of the last JPEG. Use coordinates from the new picture to click, drag or crop again. Omit `crop` for a full view. This works on whole-display pictures too.

## Keys and pointer gestures

`app_move`, `app_click`, `app_drag` and `app_scroll` accept `modifiers`, e.g. `["shift", "alt"]`. Buttons are `left` (default), `middle`, `right`, `back` and `forward`. Modifiers are `shift`, `ctrl`, `alt`, `cmd` and `fn`. To use the right-hand key, specify `rightshift`, `rightctrl`, `rightalt` or `rightcmd`. On Windows and Linux, Command maps to Control and `fn` isn't available.

For `app_key`, join a shortcut with `+` and separate presses with spaces or commas. Write `shift+a` for Shift+A: `A` alone names the same key as `a`. Use single characters, `comma`, `plus`, `return`, `tab`, `space`, `delete` (Backspace), `forwarddelete`, `escape`, `left`, `right`, `up`, `down`, `home`, `end`, `pageup`, `pagedown`, `insert`, `menu`, `pause`, `printscreen`, `capslock`, `scrolllock`, `numlock` or `f1`–`f24` (through `f20` on Mac). Numpad keys are distinct from the main keyboard: `numpad0`–`numpad9`, `numpaddecimal`, `numpadenter`, `numpadadd`, `numpadsubtract`, `numpadmultiply`, `numpaddivide`, `numpadequal`, `numpadclear`. Support depends on the system and keyboard layout. Num Lock can affect what the app sees.

`holdMs` ranges from 0 to 10,000 ms (default 16 for a key, 20 for a click and 80 before a drag). `intervalMs` between key presses ranges from 0 to 5,000 ms (default 32). `durationMs` for motion ranges from 1 to 10,000 ms (default 180 for `app_drag`).

On Mac and Windows, `repeatMs` (10–5,000) repeats a held key without releasing it. For example, `holdMs: 1200` and `repeatMs: 100` send one press and eleven repeats, then release the key. On Mac these arrive as additional key-down events, not hardware autorepeats. On X11 the display server controls which keys repeat and when. For a fixed number of separate presses, list the key several times instead.

## Blender: search, select and transform

With the default keymap in Object Mode:

1. Take an `app_screenshot` of Blender, then `app_move` into the 3D viewport. Use `app_key` with `keys: "f3"`. Check that search opened before typing.
2. Use `app_type` with `text: "Add Cube"` and `delayMs: 60`. Check the highlighted result before pressing `return`. To replace a query, press `cmd+a` on macOS or `ctrl+a` elsewhere, then type the new text.
3. Confirm the new cube is selected. Move back over the viewport without clicking. Use `app_key` with `keys: "g x - 2 . 5 return"` to move it −2.5 along X. Use `s 0 . 5 return` to halve its size or `r z 4 5 return` to rotate it 45° around Z. Check the Transform panel after each edit.
4. To change the view, drag with `button: "middle"` to orbit, add `modifiers: ["shift"]` to pan, or scroll by ticks to zoom. Use `numpad1` for front view or `numpaddecimal` to frame the selection.

## Combining gestures with app_input

Use one call for a freehand stroke, a pie menu, or a modifier change during a drag. Pine can confirm that it sent the events, not that the app accepted them. If the next edit depends on a selection, stop and check it with `app_screenshot` or `app_snapshot` first.

Take a window screenshot first for any pointer path or visual check. Adjust the coordinates to your picture. This example presses Shift halfway through a middle-button drag:

```json
{
  "app": "Blender",
  "steps": [
    {"type": "move", "x": 300, "y": 300},
    {"type": "down", "button": "middle"},
    {"type": "move", "x": 370, "y": 310, "durationMs": 200},
    {"type": "keyDown", "key": "shift"},
    {"type": "move", "x": 410, "y": 350, "durationMs": 150},
    {"type": "up", "button": "middle"},
    {"type": "keyUp", "key": "shift"}
  ]
}
```

- Start each pointer path with a `move` step, even if you just called `app_move`. Buttons, the wheel and trackpad gestures use the last point in this call. `moveBy` adds `dx` and `dy` to the last point in picture pixels (right and down are positive). Give `durationMs` on either kind of move after the first point to trace a straight segment.
- `click` takes `button`, `count` and `holdMs`. To double-click and drag, use `down` with `count: 2`, then `move` and `up`. `scroll` takes `direction`, `amount` and `unit`.
- A `key` step takes `keys` (plural) and the timing options of `app_key`. For a hold, use `keyDown` and `keyUp` with `key` (singular), one key at a time. On Mac and Windows, `keyRepeat` repeats a held non-modifier key once. Use these steps instead of a `modifiers` field inside `steps`.
- A `text` step takes `text` and optional `delayMs`. Release held inputs before typing text. Use `wait` with `ms` (1–10,000) to pause for a known duration.
- Pair each `down` with `up` and each `keyDown` with `keyUp` in the same call. Limit: 256 steps, 2,048 events including intermediate moves, and 12 seconds of planned input. If focus changes, Pine stops and releases held inputs. It can't undo steps already sent.
- On macOS and Windows 10 version 1809 or later, set `pressure` (0–1) on a left `down` to start a pen stroke. Vary it and `tiltX`/`tiltY` (−1 to 1) on `move` or `moveBy` steps. Finish with `up`. Apps decide which tablet events to use.

## Blender pie menu: hold Z and capture the menu

Take an `app_screenshot` of the Blender window. In `app_input`, move to the 3D viewport and hold Z to open the shading pie menu. With the default keymap, moving left and releasing Z chooses Wireframe. Start far enough from the viewport edges for the menu to open around the pointer.

```json
{
  "app": "Blender",
  "steps": [
    {"type": "move", "x": 400, "y": 320},
    {"type": "keyDown", "key": "z"},
    {"type": "wait", "ms": 300},
    {"type": "capture"},
    {"type": "moveBy", "dx": -130, "dy": 0, "durationMs": 200},
    {"type": "keyUp", "key": "z"}
  ]
}
```

The `app_input` call returns the picture **after** the gesture finishes. It shows the open menu, not the result. Check the viewport with a fresh `app_screenshot`.

## Visual checks during app_input

Take an `app_screenshot` of the target window first. Both steps below require screenshot permission. A picture of the whole display won't do.

| Step | What it does |
|---|---|
| `capture` | Returns a full window picture taken at this step, even while a key or button is down. Up to three per call. These pictures show the gesture in progress. They don't replace the last `app_screenshot` for positioning |
| `waitForChange` | Checks a rectangle (`x`, `y`, `width`, `height`) in the last screenshot's pixels. Put it **after** the action. Pine compares the rectangle with its appearance before the sequence, or just after the previous check. It must change and then look steady in two successive pictures. Otherwise Pine skips the remaining steps. Release held inputs before this step. `timeoutMs`: 500–5,000 (default 2,000), counted against the 12-second limit |

For example, open Blender's search and wait for the results panel before typing. Adjust the rectangle to fall inside the panel on your screen. This example stops before Return so you can inspect the highlighted result:

```json
{
  "app": "Blender",
  "steps": [
    {"type": "move", "x": 393, "y": 332},
    {"type": "key", "keys": "f3"},
    {"type": "waitForChange", "x": 421, "y": 375, "width": 230, "height": 85},
    {"type": "text", "text": "Add Cone", "delayMs": 40},
    {"type": "wait", "ms": 180},
    {"type": "capture"}
  ]
}
```

To guard a transform, put `waitForChange` after `return` and before `g`, over the active object's name. Choose a small, normally still region, away from blinking carets and hover effects. This checks for a visual change, not specific text. If you need to verify the exact selection, inspect the result before continuing.

## Mac trackpad gestures

Use these `app_input` steps after a `move` into the editor. They send native gesture events, not wheel shortcuts or individual finger contacts. How much the view changes depends on the app.

| Step | Arguments |
|---|---|
| `pinch` | `magnification`: nonzero change from −0.99 to 4, e.g. `0.25` to zoom in or `-0.25` to zoom out |
| `rotate` | `degrees`: up to 720° in either direction, positive counterclockwise, negative clockwise |
| `pan` | `dx`, `dy`: two-finger scroll in whole pixels (−4,000 to 4,000 each). Positive means right and down. In Blender this orbits the view. Hold Shift during the pan to move the view instead |
| `swipe` | `direction`: `up`, `down`, `left` or `right` for apps that handle navigation swipes |
| `smartZoom` | No arguments. Sends the trackpad's two-finger double-tap gesture |

`pinch`, `rotate` and `pan` accept `durationMs` (default 240). If the editor ignores a gesture, use its keyboard or mouse equivalent.

## Windows touchscreen gestures

On Windows 10 version 1809 or later, each `touch` step lists all fingers still touching the screen. Give each finger a different `id` from 1 to 10. Keep the same IDs as you move. Omit one to lift that finger, and finish with `contacts: []` to lift them all. Set `durationMs` only when moving the same fingers.

For example, spread two fingers apart to zoom in:

```json
{
  "app": "Photos",
  "steps": [
    {"type": "touch", "contacts": [{"id": 1, "x": 300, "y": 300}, {"id": 2, "x": 400, "y": 300}]},
    {"type": "touch", "durationMs": 300, "contacts": [{"id": 1, "x": 220, "y": 300}, {"id": 2, "x": 480, "y": 300}]},
    {"type": "touch", "contacts": []}
  ]
}
```

You can hold a key, pause or capture a picture while touching the screen. Lift all fingers before using the mouse or pen, then start with a new `move`. Apps choose how to respond to touch. Pine needs permission to move, click, drag and scroll for these gestures.

## Approvals and boundaries

- **Per app:** In `auto`, Pine normally asks once per app per conversation. "Always here" covers all apps in this conversation. "Always allow" saves a `computer` rule for that app across conversations. A saved deny rule blocks the app. If the owner says no, stop.
- **Whole screen:** `app_screenshot` without `app` requests separate approval for `screen`. Use a window picture when you only need one app.
- **Tool rules:** Per-app approval doesn't override a tool restriction. For example, denying `app_type` also blocks a `text` step inside `app_input`. See [saved permissions](security.md#saved-permissions).
- **Modes:** `bypass` skips approval prompts and permission rules. `plan` allows only `apps`, `app_snapshot` and `app_screenshot`. Switching to `safe` or `manual` blocks app control.

References must belong to the named app and pointer coordinates must land in its windows. Pine checks focus during input. Windows and X11 route input globally, and macOS routes pointer and trackpad events through the window server. Focus can still change between a check and the next event.

When Pine takes over the mouse or keyboard, a green border lights up around the display and a brief notice says "Pine is using your computer". On macOS, a small tag follows the cursor to show live actions ("Clicking", "Dragging", "Typing" with a short preview, and keycaps like ⌘ S for shortcuts). The border and tag let clicks through, stay out of Pine's own screenshots while remaining visible in screen recordings, and fade after input pauses. Direct accessibility edits don't trigger them. In the Pine desktop app on macOS and Windows, the window shrinks into a floating compact panel with a "Pine is using your computer" bar and Stop button. On macOS it stays visible in screen recordings while ScreenCaptureKit excludes it from agent snapshots, dodges to another corner if a pointer action targets underneath it, and restores when the turn ends.

Pine won't click, type or pick menu commands in the app that hosts it or in the Pine app itself. You can still inspect those windows. Approving another terminal or Finder grants access to everything you can do there.

## Options

| Option | Default | Meaning |
|---|---|---|
| `images` | `true` | `false` hides screenshots, pointer tools and `app_input` |
| `imageSize` | `1280` | Max edge in pixels (clamped `320`–`4000`; total area capped at 1,150,000 px) |
| `block` | none | Tool names to omit, e.g. `["app_type", "app_key"]`. Blocking screenshots, a pointer tool, `app_key` or `app_type` also hides `app_input`. Pointer modifiers require `app_key`. Individual tool permissions apply inside sequences. Trackpad gestures count as `app_scroll` |

Standard MCP keys (`description`, `enabled`, `agents`, `approve`, `timeout`) also apply ([mcp.md](mcp.md)).

## Platform setup

### macOS

The host app running pine (the Pine app or your terminal) needs two one-time grants under **System Settings > Privacy & Security**:

| Grant | Required for | Location |
|---|---|---|
| Accessibility | Reading windows, picking a specific window, operating controls and sending input. Listing app names, opening an app and taking a whole-display screenshot don't need it | Privacy & Security > Accessibility |
| Screen Recording | `app_screenshot`, `capture`, `waitForChange` | Privacy & Security > Screen & System Audio Recording (or Screen Recording), then relaunch host app and restart pine |

pine compiles `mcp/computer.swift` with `swiftc` on first use (~30 s; calls wait up to 20 s before asking to retry shortly). The Pine app ships a prebuilt binary. If command line tools are missing, run `xcode-select --install`.

### Windows

Compiles `mcp/computer.cs` with Windows' built-in C# compiler (`csc.exe`, or uses the Pine app's prebuilt binary). No extra system grants are needed. Input targets the foreground window, so pine activates the app, re-checks focus before each key/click, and aborts if another window takes focus. Administrator apps require running pine as administrator. `app_menu` opens menus to read items (close with `app_key` `escape`); menus drawn outside the parent window appear only in full-screen shots. `app_open` accepts program names (`notepad`, `excel`) or Start menu entries. Pine inside WSL cannot control Windows apps.

### Linux

For characters outside your layout, Pine temporarily assigns unused X11 keycodes and restores them after typing. If there aren't enough free keys for a long passage, split it into shorter calls. An unusually slow editor can miss a character when the original mapping returns. Check the text before submitting it.

Requires an X11 session (e.g. "Ubuntu on Xorg" at login) and system packages (run via `/usr/bin/python3 -I` on `mcp/computer-linux.py`):

```bash
# Debian / Ubuntu
sudo apt install python3-pyatspi python3-xlib xdotool imagemagick
# Fedora
sudo dnf install python3-pyatspi python3-xlib xdotool ImageMagick
```

Focus handling matches Windows. Pointer actions and shortcuts use XTEST. Accessibility outlines need AT-SPI (GTK, Qt, Firefox, LibreOffice); enable if needed with `gsettings set org.gnome.desktop.interface toolkit-accessibility true` and log out/in. GNOME apps without a menu bar return nothing from `app_menu`—use the menu button in `app_snapshot`.

## Troubleshooting

| Message | Meaning |
|---|---|
| `macOS does not let pine operate apps yet` | Grant Accessibility permission |
| `macOS does not let pine take pictures of the screen yet` | Grant Screen Recording permission and restart host + pine |
| `App control needs Apple's command line developer tools` | Run `xcode-select --install` |
| `pine is building the helper for app control` | First-use compile still running; retry shortly |
| `Another window came to the front ...` | Focus or the target under the pointer changed. Look at the app again before continuing |
| `the region didn't change and settle` | Later steps didn't run. Inspect the current state before retrying. Check that the rectangle covers the change and excludes animations |
| `The window changed size` / `The crop needs the same window` | Take a fresh `app_screenshot` without `crop` and use its coordinates |
| `That app runs as administrator` | Elevated Windows app; run step manually or run pine elevated |
| `does not describe its windows` | No accessibility support or started before AT-SPI; use `app_screenshot` or restart the app |
| `That window is put away in the Dock / taskbar` | Minimized window; bring forward with `app_open` first |
| `At that position is ..., not ...` | Another app covers those coordinates; take a fresh `app_screenshot` or target that app |
| `... is the app pine itself runs in` / `... is the Pine app` | pine will not act where approval prompts are answered |
| `... could not be brought to the front` | Blocked by a system dialog or full-screen app |
| `Operating apps uses your owner's whole account` | Conversation is in a sandboxed mode (`safe`/`manual`); switch to `auto` |
| Tools missing from list | `safe`/`manual` mode, untrusted run, Wayland/headless Linux, or `computer` disabled. If only some tools are missing, check `images` and `block` |
