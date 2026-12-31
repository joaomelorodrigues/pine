# Canvas

Canvas is a live HTML playground in the Code panel (**Canvas** tab, `/canvas`). Agents and people build and use apps there together—drawing boards, games, todos, calculators, charts, or quick tools—with shared state, live multi-user cursors, and direct agent interaction.

Every canvas belongs to its conversation: HTML (`index.html`), up to 12 version snapshots (`.versions/`), and any relative assets (images, video, audio, JS, CSS, fonts, JSON) live on disk under `~/.pine/agents/<agent-id>/conversations/<session>/canvases/<canvas-id>/`, while lightweight metadata and live shared JSON `pine.state` stay in Pine's SQLite database. Moving or deleting the conversation brings its canvases along. Changes stream live across the owner, invited host agents, shared-session guests (desktop and web), and guest-brought agents.

## Opening, creating, and importing

- **Open Canvas**: click **Canvas** in the Code panel (`⌥⌘B` / `Ctrl+Alt+B`) or run `/canvas` (`/canvas <id>`, `/canvas fullscreen`, `/canvas off`).
- **Create, import, & edit**: hit **+ New** for a blank shared sketchpad right away, **Import folder…** to copy a ready-made HTML folder (root `index.html` + JS/CSS/images/video/audio; up to 500 files / 100 MB, 25 MB per file), or ask an agent to build something. From the toolbar you can switch canvases, edit HTML source inline, reload/sync disk edits, see who's viewing, and open runtime errors with an **Ask agent to fix** button.
- **Fullscreen**: toggle **Fullscreen** (or run `/canvas fullscreen`) to fill the window. Press `Esc` or click **Exit fullscreen** to return.

## Sandbox and `window.pine` runtime

Every canvas renders inside an opaque-origin `<iframe sandbox="allow-scripts">` under `DESIGN_CSP` (`connect-src 'none'`, `frame-src 'none'`, `object-src 'none'`). It has no network access, no storage or cookies, and no access to daemon tokens. All communication with Pine runs over a private `MessageChannel` port transferred before any script executes.

Pine injects `window.pine` before your inline `<script>` runs:

| API | What it does |
|---|---|
| `pine.state.value` / `pine.state.rev` | Current shared JSON state object (up to 1 MiB) and monotonic revision number. |
| `pine.state.get()` | Resolves to a copy of the current shared state. |
| `pine.state.watch(fn)` | Calls `fn(state, { rev, by })` immediately and on every local or remote state change; returns an unsubscribe function. |
| `pine.state.set(path, value)` | Atomically sets a key or nested path (`"count"` or `["todos", "a1"]`) and broadcasts to all viewers and agents. |
| `pine.state.delete(path)` | Atomically removes a key or nested path. |
| `pine.state.merge(obj, path?)` | Shallow-merges an object at the root or a nested path. |
| `pine.state.push(path, value, max?)` | Appends an item to an array at `path`, optionally capped to the newest `max` entries. |
| `pine.state.patch(ops)` | Applies an atomic batch of `{ op: "set" \| "delete" \| "merge" \| "push", path, value, max? }` ops. |
| `pine.presence.me` | Current viewer descriptor: `{ id, name, color, kind, role }`. |
| `pine.presence.list()` / `pine.presence.watch(fn)` | Live list of active viewers, agents, and their ephemeral presence payloads. |
| `pine.presence.set(data)` | Broadcasts ephemeral JSON (up to 4 KB, rate-limited) to everyone viewing the canvas. |
| `pine.send(payload)` | Sends a string or `{ text?, data?, target? }` into the conversation as the interacting user (with optional `@agent` target). Refused in read-only viewer mode. |
| `pine.asset(path)` | Synchronously returns the sandboxed `blob:` URL for a pre-loaded relative file in this canvas's folder (all HTML/CSS-referenced files plus assets ≤ 2 MiB). |
| `pine.loadAsset(path)` | Async loader returning a sandboxed `blob:` URL for any relative file in this canvas's folder (on-demand for large videos/audio/assets, cached per version hash). |
| `pine.download(blob, filename)` | Prompts the user to save a file as `application/octet-stream` outside the sandbox. |
| `pine.meta` | `{ id, version, readOnly }`. |

Relative `<img src>`, `<video src>`, `<audio src>`, `<source src>`, `<script src>`, `<link rel="stylesheet" href>`, CSS `url(...)`, and static relative ES module imports in `.js`/`.mjs` files resolve automatically to `blob:` URLs inside the sandbox. Owner conversations have read/write sandbox access to `~/.pine/agents/<agent-id>/conversations/<session>/canvases/`, so agents can write or drop files directly into `<canvas-id>/` and changes stream live to viewers.

## Agent tool: `canvas`

| Action | What it does |
|---|---|
| `list` | Lists canvases in the conversation with version, state revision, active viewer count, and error count. |
| `create` / `write` | Creates a new canvas or writes a new HTML version (up to 2 MiB, keeps up to 12 versions, clears prior errors, and opens the Canvas tab unless `open: false`). Accepts optional initial `state`. |
| `edit` | Applies exact unique `{ old, new }[]` replacements to the current HTML to create the next version. |
| `read` | Reads the current (or specific `version`) HTML source. |
| `sync` | Re-reads `index.html` and assets from the canvas folder on disk and pushes updates live to all viewers (also triggered automatically after agent `write`/`edit` calls inside `canvases/`). |
| `state` | Reads the live shared JSON state, active viewers/cursors, and runtime errors. |
| `patch_state` | Applies atomic `ops` to `pine.state`, updating every open viewer live without reloading HTML. |
| `cursor` | Shows or moves the agent's live colored cursor at normalized `(x, y)` in `0..1` with an optional `label`. |
| `errors` | Reads console, uncaught, and CSP errors captured from open frames (also surfaced in `<pine-note>`). |
| `run` | Runs an async JS snippet inside an open owner frame and returns the JSON result (up to 1 MiB). |
| `open` / `close` / `delete` | Focuses a canvas in the Canvas tab, closes the tab, or deletes a canvas. |

## Shared sessions, Design, and multi-user cursors

- **Shared sessions**: Guests joining a shared conversation (in Pine's live-share tab or in the web client) get live access to the room's **Canvas** and a read-only view of the room's **Design** workspace, with referenced canvas assets streamed on demand over the encrypted WebRTC share channel (cached by file hash).
- **Standalone Canvas sharing**: Share a single canvas directly from the **Share** button in the Canvas toolbar (or `POST /shares/invite` with `target: { kind: "canvas", id }` and `permanent: true`) without exposing the conversation, messages, or any other surface. Standalone Canvas links are permanent by default until revoked, open full-screen in the browser or Pine, and support two roles: `viewer` (read-only + live cursors) and `interact` (live `pine.state` patches, `pine.presence`, and runtime error reporting, with `pine.send`, canvas HTML edits, and chat RPCs blocked).
- **Owner-locked views**: In shared conversations, participants follow the canvas and Design frame selected by the owner. In standalone Canvas shares, guests stay locked to the targeted canvas `id`.
- **Permissions**: `"chat"` (conversation) and `"interact"` (standalone Canvas) guests can interact with `pine.state` and broadcast `pine.presence`; `"chat"` guests can also trigger `pine.send`. `"viewer"` guests can view the canvas and broadcast ephemeral pointer cursors, while state writes and `pine.send` stay blocked.
- **Invited agents**: Local host agents invited into a shared room and guest-brought agents operating in a `"chat"` room automatically target the shared room's Canvas when calling the `canvas` tool.
- **Multi-user cursors**: Pointer movement over Canvas and shared Design surfaces broadcasts colored name-tagged cursors (plus agent cursors from `canvas({ action: "cursor" })`) to everyone viewing that surface.
