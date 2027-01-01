# Control API

HTTP API served by the pine daemon (default `http://127.0.0.1:7463`, configured via `http.host` / `http.port`). Start or discover a daemon with `pine service` ([commands.md](commands.md)).

- **Auth:** `Authorization: Bearer <token>` from `data/http-token` (required on all routes except `GET /health`, `POST /hook/<name>`, and internal `POST /open/<token>`).
- **Encoding & limits:** JSON request/response bodies require `Content-Type: application/json` (`415` otherwise); errors return `{ "error": "..." }`. Default max body is **1 MB** (**64 MB** on `/agents/<id>/prompt`, `/agents/<id>/view/write`, `/home/write`, `/agents/<id>/design/import-file`, and `/agents/<id>/design/frame/write`). `session` defaults to `"main"`.
- **Browser guards:** Authenticated routes reject requests with `Origin` or `Sec-Fetch-Site` headers (`403`) and require a loopback or configured `Host` header (`403`).

## Daemon, notices, chrome, and manual

| Endpoint | Purpose |
|---|---|
| `GET /health` | Liveness `{ ok: true }` (no auth) |
| `GET /status` | Limiter, running tasks, `queued` (tasks waiting for a model slot: `position`, `waiting`, `active`, `max`, `model?`, `since`), live sessions, `agents`, `approvals`, `questions` (open questions, matching `GET /questions`), `bypassWhenTainted`, `version` |
| `GET /notices` | Open startup notices `{ notices }` (`browser`, `own-browser`, `views`, `worktrees`) |
| `POST /notices/<id>` | `{ answer: "later" \| "seen" }`: dismiss or acknowledge a notice; returns updated `{ notices }` |
| `GET /chrome` | Browser extension state (`browsers`, `connected`, `store`, etc.) |
| `GET /vault`, `POST /vault` | The owner's password vault: `{ status: "none" \| "locked" \| "open", provider?, server?, email?, missing?, download?, version?, newer?, places?, logins? }`. `{ action: "connect", server, email, password, code? }` (answers `code: true` when a two-step code is needed), `{ action: "unlock", password }`, `{ action: "choose", place, on }` (a folder or collection of `places`, by its id), or `{ action: "lock" \| "sync" \| "update" \| "disconnect" }` |
| `POST /chrome` | `{ connect: true \| false }`: register or unregister native messaging host for Chrome/Brave/Edge |
| `GET /agents` | Agent list: `id`, `main`, `name?` (what it is called on screen), `description`, `color?`, `initials?`, `shape?`, `material?`, `expression?`, `scroll`, `notify`, `workspace`, `model`, `ownModel?`, `onboarded?` (on main), `thinking`, `mode`, `delegates`, `subscriptions?`, `schedules?`, `subscriptionsPaused?`, `modelProblem?` |
| `GET /approvals` | Pending approvals (including `details`, `critical`, `tainted`, `holds`, `remember`, `persist`, `inputs`) |
| `GET /permissions` | Ordered saved permission rules: `{ global, agents }` ([security.md](security.md)) |
| `GET /work` | Active and queued work summary across agents |
| `GET /git/status` | Git/PR/CI status for active conversation folders (`?fresh=1` bypasses cache) |
| `GET /models` | Available models with credentials as `provider/id`, excluding hidden providers (`?all=1` returns the full catalog) |
| `POST /models/refresh` | `{ provider? }`: reload `models.json` and `.env`; returns `{ ok, chosen? }` |
| `GET /acp` | Installed ACP programs (`id`, `name`, `version`, `models`, `auth`, `running`, `users`, `login`, `sha256?`, `local?`, `signIn?`, `limit?`), `offered`, `progress?`, `signIn` map, `cannot?` |
| `GET /acp/available` | Registry programs pine supports (`?any=1` lists all) |
| `POST /acp/add` | `{ id, any?, scripts?, local?, args? }`: install registry program or copy local standalone binary (`409` if already installing) |
| `POST /acp/refresh` | `{ id }`: re-probe installed program for models and auth methods |
| `POST /acp/remove` | `{ id }`: uninstall program and sign-in (refused while used) |
| `POST /acp/login` | `{ id, method? }`: start sandboxed program sign-in (poll `GET /acp` `signIn`) |
| `POST /acp/login/code` | `{ id, code }`: submit one-line sign-in code (`409` if none waiting) |
| `POST /acp/login/cancel` | `{ id }`: cancel active program sign-in |
| `GET /manual` | Manual chapter index in `SKILL.md` order |
| `GET /manual/chapter?id=<id>` | One chapter's sections (`id`, `title`, `level`, Markdown); rejects path traversal (`404`) |
| `GET /manual/search?q=<words>` | Search manual (same engine as agent `manual` tool) |
| `GET /mcp` | Configured MCP servers |
| `POST /mcp` | `{ name, server, agent? }` to add, or `{ name, remove: true, agent? }` to remove (refuses `${NAME}` env refs live); refreshes idle sessions |
| `POST /mcp/refresh` | Close idle sessions so they restart with current MCP servers |
| `POST /open/<token>` | Internal `sandbox-bin/open` link forwarder (plain-text body ≤ 8 KB, no bearer token, rejects `Origin`) |

## Agents

| Endpoint | Purpose |
|---|---|
| `POST /agents` | `{ id, name?, instructions, description?, color?, notify?, model?, tools? }`: create agent (`pine agent add`) |
| `GET /agents/<id>/detail` | Full config, `context` (extra instruction files from `agent.json`, as full paths), `designsDir`, `subagents`, `subagentWait?`, `defaultSubagentWait`, `standardSkills?`, `defaultStandardSkills`, `cleanup`, `defaultCleanup`, `holdings` (`?brief=1` skips workspace file listing), and `files` (`instructions`, `soul`, `tooling`, `memory`, `rules`) |
| `POST /agents/<id>/update` | `{ name?, color?, initials?, shape?, material?, expression?, scroll?, notify?, instructions?, soul?, tooling?, model?, thinking?, mode?, tools?, delegates?, network?, read?, write?, forget?, listen?, publish?, context?, standardSkills?, subagentWait?, cleanup? }` (`context`: full new list of existing file paths; `[]` clears and refreshes cached instruction prefixes) |
| `POST /agents/<id>/id` | `{ agent, to }`: rename agent (`agent` must match `<id>`; `409` while busy) |
| `POST /agents/<id>/erase` | `{ agent, keepFiles? }`: delete agent (`agent` must match `<id>`) |
| `GET /agents/<id>/model?session=` | Effective `model`, per-conversation `override?`, `modelProblem?` |
| `POST /agents/<id>/model` | `{ model, session? }`: set conversation override (`null`/`""` resets to agent default) or, without `session`, agent default |
| `GET /agents/<id>/thinking?session=` | Effective `thinking` level and per-conversation `override?` |
| `POST /agents/<id>/thinking` | `{ level, session? }`: set conversation override (`null`/`""` resets) or agent default |
| `GET /agents/<id>/mode?session=` | Effective `mode`, per-conversation `override?`, and security `level` |
| `POST /agents/<id>/mode` | `{ mode, session? }`: set conversation override (`auto`/`safe`/`manual` persist across restarts, `bypass`/`plan` until restart, `null`/`""` resets) or agent default |
| `GET /agents/<id>/todos?session=` | Agent's todo list for that conversation |
| `GET /agents/<id>/quota?session=` | Provider quota windows (`{ quota: { provider, plan?, windows, binding, at } }`) for Claude/ChatGPT OAuth (cached 1 min); `{}` for others |

## Conversations

| Endpoint | Purpose |
|---|---|
| `GET /agents/<id>/sessions` | Conversation list: `session`, `name?`, task count, last use, `pinned`, `zone?`, `archived?`, `tab`, `folder`, `model`/`thinking`/`mode` overrides, removal date, `branch`, `worktree` |
| `GET /agents/<id>/open?session=` | Combined snapshot for opening a conversation in a UI (history, state, overrides, folder, worktree, reactions, design, etc.) |
| `GET /agents/<id>/live?session=` | In-flight live events for an active turn in that conversation |
| `POST /agents/<id>/pin` | `{ session, pinned? }`: pin (`pinned !== false`) or unpin (pinning removes from any custom zone or Archive) |
| `GET /zones` | Cross-agent sidebar zones, unified order, and archived timestamps: `{ zones: [{ id, name, icon?, onlyHere, members }], pinnedAt, order, archived }` |
| `POST /zones` | `{ action: "add" \| "rename" \| "icon" \| "only-here" \| "move" \| "remove" \| "set" \| "archive", ... }`: manage custom zones (including optional single-emoji `icon`), reorder zones (including `"pinned"` and `"archive"`), archive/unarchive conversations, and move conversations between zones (removing a zone leaves conversations untouched) |
| `POST /agents/<id>/rename` | `{ session, to }`: rename conversation (works while busy); returns `{ session, name }` |
| `POST /agents/<id>/remove` | `{ session }`: permanently delete (refuses `main` or busy, `409`) |
| `POST /agents/<id>/close` | `{ session }`: UI closed tab; ends conversation-only subscriptions |
| `POST /agents/<id>/move` | `{ session, to }`: copy conversation to agent `to` and remove original (not `main`, busy, or worktree) |
| `POST /agents/<id>/branch` | `{ session?, at?, to?, worktree? }`: branch after owner task `at` (default all) into `to` (`409` while busy) |
| `POST /agents/<id>/compact` | `{ session? }`: queue compaction (`202 { task }`) |
| `POST /agents/<id>/reset` | `{ session? }`: reset history and end conversation-only subscriptions |
| `POST /agents/<id>/untaint` | `{ session? }`: legacy compatibility no-op on owner chats (`{ untainted }`; owner conversations don't taint; `400` on `~u` untrusted runs) |
| `POST /agents/<id>/undo` | `{ session?, to? }`: undo last owner message + file changes (or back through task `to`; `409` if unavailable) |
| `POST /agents/<id>/redo` | `{ session? }`: redo last undone turn |
| `GET /agents/<id>/goal?session=` | `{ goal }` (`objective`, `status`: `active\|paused\|met\|blocked\|limit`, round, note, judge reason) |
| `POST /agents/<id>/goal` | `{ session?, objective }` to start, or `{ session?, action: "pause" \| "resume" \| "clear" }` |
| `POST /agents/<id>/btw` | `{ session?, question, wait? }`: toolless side question against the live conversation snapshot without steering, pausing a goal, or mutating history (`200 { id, answer, model }`, or `202 { id }` with `wait: false`; streams `agent/<id>/btw` SSE events) |
| `POST /agents/<id>/btw/cancel` | `{ id }`: cancel an in-flight `/btw` side question (`{ cancelled }`) |
| `GET /agents/<id>/swarm?session=` | `{ swarm }` (`objective`, `status`: `active\|waiting\|done\|paused\|limit`, round, `checking`, note) |
| `POST /agents/<id>/swarm` | `{ session?, objective }` to start, or `{ session?, action: "pause" \| "resume" \| "clear" }` |
| `GET /agents/<id>/pinned-messages` | The messages the owner pinned, kept with the agent: `[{ id, task, part, text, excerpt?, at, pinned, session? }]` (≤ 500, `text` ≤ 100,000 chars). No `session`: the message is gone from its conversation |
| `POST /agents/<id>/pinned-messages` | `{ session, task, part: "prompt" \| "answer", text, excerpt? }` to pin (`excerpt: true`: `text` is a part of the message), or `{ id, pinned: false }` to unpin |
| `GET /agents/<id>/reactions?session=` | The owner's reactions: `[{ task, part, emoji, told? }]` (≤ 500) |
| `POST /agents/<id>/reactions` | `{ session, task, part: "prompt" \| "answer", emoji }`: one emoji per message, `null` takes it off. Starts no turn; the agent is told in the note of its next one |
| `GET /ui/tabs`, `POST /ui/tabs` | Get or save terminal UI tabs (`{ tabs, active, code?, notify? }`, ≤ 50 tabs) |
| `GET /ui/sidebar`, `POST /ui/sidebar` | Get (`{ sidebar: UiSidebar \| null }`) or save durable cross-device sidebar preferences (`colored`, `named`, `pinned`, `pinnedOnlyHere`, `onlyShowInZones`, `showArchive`, `showEphemeral`, `zoneViews`, `foldedZones`, `grouped`, `sorted`, `favorites`, `agentOrder`, `chatOrder`); publishes `pine/sidebar` |
| `GET /ui/brand`, `POST /ui/brand` | Get (`{ brand }`) or replace the name and logo the apps wear: `{ name?, logo?, show? }` (`logo` a PNG, JPEG or WebP `data:` URL up to 100,000 characters, `show` `"logo"` or `"none"`); empty is Pine's own; publishes `pine/brand` |
| `GET /ui/backgrounds`, `GET /ui/backgrounds/<agent>`, `POST /ui/backgrounds/<agent>` | What lies behind each agent's conversations: all of them (`{ backgrounds: { <agent>: { preset, dim? } \| { picture, dim } } }`, `picture` a name for its bytes), one picture's bytes (`{ picture }`, a `data:` URL or `null`), or set one: `{ preset, dim? }`, `{ picture, dim? }` (a PNG, JPEG or WebP `data:` URL up to 900,000 characters, `dim` 0–90), `{ dim }` to keep the background, `{}` for none; publishes `pine/background` |

## Tasks and approvals

| Endpoint | Purpose |
|---|---|
| `POST /agents/<id>/prompt` | `{ prompt, session?, wait?, attachments?, whenBusy?, mentions?, quotes?, references?, via?, cancelOnDisconnect? }`: submit owner task (`200` result, or `202 { task, steered? }` when `wait: false`) |
| `POST /tasks/<id>/now` | Interrupt active step so running work reads steered message immediately (`{ sent }`) |
| `POST /tasks/<id>/withdraw` | Withdraw unread steered or pending queued owner message (`{ withdrawn, task?, prompt?, quotes?, references?, body?, steered? }`) |
| `POST /tasks/<id>/cancel` | Cancel task (`{ cancelled }`) |
| `GET /tasks?agent=&session=&status=&limit=` | List tasks (default `limit` 50, max 1000). `kind: "notify"` marks pine notices (`meta.label`, `meta.body`); `meta.asked` holds open/past `question` tool calls |
| `GET /tasks/search?q=&agent=&limit=` | Full-text BM25 search over conversation prompts and replies (SQLite FTS5; default `limit` 30, max 100). Returns the best-matching turn per conversation with snippet, matched fragment, and score |
| `GET /tasks/<id>` | Fetch one task record |
| `GET /tasks/<id>/transcript` | Task steps with truncated tool results (`?full=1` up to 200,000 chars) |
| `POST /agents/<id>/terminal` | `{ session, command, state: "running" \| "ended", code?, seconds?, output? }`: report desktop Run (▶) output (`202 { task }`, command ≤ 4000 chars, output tail ≤ 16,000 chars) |
| `POST /approvals/<id>` | `{ allow, always?, persist?, values? }`: answer approval (`persist: true` saves the offered `allow` rule to `agent.json`; `values` supplies required secret/input fields; `question` tool calls are answered by your next message in the conversation or via `POST /questions/<id>/answer`) |
| `POST /permissions` | `{ scope?, add: { action, target, effect } }` or `{ scope?, remove: <index> }`: adds an ordered permission rule (`allow`, `ask`, or `deny`) or removes one by 0-based index (`scope` is `"global"` or an agent id, default `"global"`); returns updated `{ global, agents }` |

## Questions

An agent's `question` stays open until you answer or cancel it: your next message in its conversation answers all open questions there, while turns started by a schedule, event, or another conversation leave them open.

| Endpoint | Purpose |
|---|---|
| `GET /questions?status=&agent=&session=&limit=` | List questions newest first (`status`: `open` default, `answered`, `cancelled`, `all`): `id`, `agent`, `session`, `task`, `at`, `question`, `header?`, `options?`, `multiSelect?`, `state`, `answer?`, `by?` (`message` \| `api` \| `source:<name>`), `created`, `decided?` |
| `POST /questions/<id>/answer` | `{ answer }`: answer one question as your message in its conversation (a bare number picks that option; other questions in the turn stay open). Returns `{ decided: true, task }` or `{ decided: false, already: true, state, answer?, by? }` |
| `POST /questions/<id>/cancel` | Close a question without answering or waking anyone (same response shape as `/answer`) |

`POST /agents/<id>/prompt` options:

| Field | Detail |
|---|---|
| `whenBusy` | `"steer"` injects into running work instead of queueing; response carries `steered` |
| `mentions` | `@`-referenced file paths (e.g. `"src/a.ts#20-45"`) |
| `quotes` | Up to 20 `{ text, source?, reply? }` (≤ 10,000 chars each); `source` is `{ task, part: "prompt" \| "answer" }`, `"letter"`, or `"welcome"`. Allows empty `prompt` |
| `references` | Up to 10 `{ agent, session, title?, last? }` conversation references (owner only; rejects `~u`, unknown, or self). Grants target- and caller-scoped `read_conversation` access without widening `ask_conversation`. Allows empty `prompt` |
| `attachments` | Up to 10 `{ name, data }` base64 files (≤ 20 MB each), saved under workspace `inbox/` |
| `via` | `"app"` marks Pine app formatting (adds Run buttons on bash blocks) |
| `cancelOnDisconnect` | `true` cancels the task if the HTTP client disconnects before completion |

## Folders, worktrees, storage, and files

| Endpoint | Purpose |
|---|---|
| `GET /agents/<id>/folder?session=` | `{ folder, repo?, workspace }` |
| `GET /agents/<id>/folders?in=` | Agent's open folders (optional `?in=<folder>` filters to conversations in that folder) |
| `POST /agents/<id>/folder` | `{ session?, folder }`: open folder (`null` closes; refuses pine home/code, other workspaces, or busy, `409`) |
| `GET /agents/<id>/worktree?session=` | `{ worktree }` (`branch`, `base`, `path`, `repo`, `ahead`, `behind`, `dirty`, `merged`, `mergeable`) or `null` |
| `POST /agents/<id>/worktree` | `{ session, name? }`: create worktree from open folder (`409` while busy) |
| `POST /agents/<id>/worktree/merge` | `{ session, how?: "merge" \| "squash", message? }`: merge into base (`409 { error, conflicts }` on conflict) |
| `POST /agents/<id>/worktree/update` | `{ session }`: bring in base commits (`409 { error, conflicts }` on conflict) |
| `POST /agents/<id>/worktree/remove` | `{ session, keepBranch? }`: discard worktree (and branch unless `keepBranch: true`) |
| `GET /worktrees` | All pine worktrees (`kind`: `"conversation" \| "task"`, `orphan?`, `left?`) |
| `POST /worktrees/remove` | `{ path, how: "fold" \| "discard" }`: resolve an orphaned worktree |
| `GET /storage` | Disk usage breakdown (`total`, `pine`, `agents`, `orphans`) ([cleanup.md](cleanup.md)) |
| `GET /storage/trash` | Trashed workspace items `{ items, total, root }`, newest first |
| `POST /storage/trash/restore` | `{ agent, path }`: restore item to workspace and mark `keep` (`409` if destination exists or busy) |
| `POST /storage/trash/delete` | `{ agent, path }`: permanently delete one trashed item (`{ freed }`) |
| `POST /storage/trash/empty` | `{ agent? }`: permanently empty trash for one agent or all (`{ freed, removed }`) |
| `POST /storage/tidy` | Run cleanup sweep now |
| `POST /storage/review` | Start attended workspace cleanup review with main agent (`{ started, task? }`) |
| `POST /storage/clear` | `{ agent, what: "caches" \| "scratch" \| "trash" \| "designs" }`: clear agent area (`{ freed }`) |
| `GET /agents/<id>/view/changes?session=&range=` | Git status + worktree summary for folder/workspace; `range=base` (worktree only): every file the branch changed since its base, with `since: { base, sha }` |
| `GET /agents/<id>/view/diff?session=&path=&range=` | Git diff for one file; `range=base` diffs from the worktree's base |
| `GET /agents/<id>/view/tree?session=&path=` | Directory listing |
| `GET /agents/<id>/view/file?session=&path=&max=` | Read text file (default **256 KB**; `&max=` up to **32 MB**) |
| `GET /agents/<id>/view/find?session=&q=` | Fuzzy file name search (`q` ≤ 200 chars) |
| `GET /agents/<id>/view/grep?session=&q=` | Content search (`q` ≤ 200 chars) |
| `GET /agents/<id>/view/turn?session=`, `/view/turndiff?session=&path=` | Last-turn changed files (≤ 300) and single-file diff |
| `POST /agents/<id>/view/files` | `{ session?, op: "folder" \| "file" \| "rename" \| "copy" \| "move" \| "delete" \| "discard", … }` |
| `POST /agents/<id>/view/write` | `{ session?, path, text }`: write text file up to **32 MB** inside the open folder/workspace (never pine home/code) |
| `POST /agents/<id>/view/download` | `{ session?, paths }`: download one file or a ZIP archive |
| `folder` on `/view/*` and `/image` | Except `turn`/`turndiff`: the folder chosen for a conversation nothing was said in yet, as a query or body field. Used only while the conversation has no folder of its own; `409` where the folder could not be opened for the agent |
| `GET /home/tree?path=`, `/home/file?path=&max=` | Read pine's home (folders first; default **256 KB**, `&max=` up to **32 MB**; secret files return `secret: true` without text) |
| `GET /home/media?path=` | Serve image/video/audio from pine's home (supports `Range`; `404` for secrets or non-media) |
| `POST /home/write` | `{ path, text }`: save editable file in pine's home (up to **32 MB**; `409` if locked) |
| `POST /home/download` | `{ path }`: download file or ZIP from pine's home |
| `GET /agents/<id>/programs?session=` | Left-running and background commands for a conversation |
| `POST /agents/<id>/programs/stop` | `{ session?, id }`: stop a tracked program |

## Design canvas

Manages design pane state and workspaces under `agents/<id>/designs/` ([design.md](design.md)).

| Endpoint | Purpose |
|---|---|
| `GET /agents/<id>/design?session=` | Current design pane state (open workspace, selection, pins) |
| `POST /agents/<id>/design` | `{ session?, … }`: sync design pane state from owner UI |
| `GET /agents/<id>/design/workspaces` | List workspaces `{ root, workspaces }` |
| `GET /agents/<id>/design/workspace?name=` | Read one workspace `{ workspace }` |
| `GET /agents/<id>/design/bundle?workspace=&file=` | Bundled HTML for live frame rendering |
| `GET /agents/<id>/design/export?workspace=&file=` | Standalone exported HTML bundle |
| `GET /agents/<id>/design/asset?workspace=&file=` | Serve workspace image/media asset bytes |
| `POST /agents/<id>/design/workspace` | `{ name?, slug?, preset?, blank? }`: create workspace |
| `POST /agents/<id>/design/workspace/rename` | `{ workspace, name }`: rename workspace |
| `POST /agents/<id>/design/workspace/delete` | `{ workspace }`: delete workspace |
| `POST /agents/<id>/design/workspace/layout` | `{ workspace, frames }`: save frame positions/sizes |
| `POST /agents/<id>/design/frame/create` | `{ workspace, title?, preset?, file? }`: add artboard frame |
| `POST /agents/<id>/design/frame/write` | `{ workspace, file, text }`: write frame HTML/CSS (body up to 64 MB) |
| `POST /agents/<id>/design/frame/duplicate` | `{ workspace, file }`: duplicate frame |
| `POST /agents/<id>/design/frame/rename` | `{ workspace, file, to }`: rename frame |
| `POST /agents/<id>/design/frame/delete` | `{ workspace, file }`: delete frame |
| `POST /agents/<id>/design/import-file` | `{ name, data, workspace?, encoding?: "base64" \| "utf8", width?, height? }`: import HTML or image file |
| `POST /agents/<id>/design/import-folder` | `{ sourceDir, name? }`: import folder as a design workspace |
| `POST /agents/<id>/design/export` | `{ workspace, file, format: "pdf" \| "png", width?, height?, scale? }`: render offline and stream attachment download |

## Canvas playground

Manages per-conversation interactive HTML playgrounds, shared JSON state, runtime errors, and live multi-user cursors ([canvas.md](canvas.md)).

| Endpoint | Purpose |
|---|---|
| `GET /agents/<id>/canvas?session=` | Current Canvas panel state `{ state, cursors }` (open flag, active canvas id, summaries, and active surface cursors) |
| `GET /agents/<id>/canvas/doc?session=&id=&version=` | Read one canvas `{ doc, cursors }` (HTML source, shared JSON state, on-disk asset list, version history, and reported errors) |
| `GET /agents/<id>/canvas/asset?session=&id=&file=` | Read one relative asset file from a canvas folder as `{ path, mime, hash, data }` (base64) |
| `POST /agents/<id>/canvas` | `{ session?, open?, activeId? }`: open/close the Canvas tab or switch the active canvas |
| `POST /agents/<id>/canvas/write` | `{ session?, id?, title?, html?, edits?, state?, open? }`: create, write, or search/replace edit a canvas HTML version |
| `POST /agents/<id>/canvas/sync` | `{ session?, id, open?, force? }`: sync on-disk `index.html` and asset changes and broadcast live to viewers |
| `POST /agents/<id>/canvas/import-folder` | `{ session?, sourceDir, title?, id?, open? }`: import an owner-chosen folder containing a root `index.html` into the conversation's canvases |
| `POST /agents/<id>/canvas/patch` | `{ session?, id, ops }`: apply atomic `set`/`delete`/`merge`/`push` ops to shared `pine.state` |
| `POST /agents/<id>/canvas/cursor` | `{ session?, surface?: "canvas" \| "design", targetId?, x?, y?, visible?, label?, data? }`: broadcast the host's live cursor or ephemeral presence |
| `POST /agents/<id>/canvas/send` | `{ session?, id, text?, data?, target? }`: send a structured `pine.send` message into the conversation |
| `POST /agents/<id>/canvas/errors` | `{ session?, id, version, errors }`: report frame console, uncaught, or CSP errors back to the daemon |
| `POST /agents/<id>/canvas/run-result` | `{ runId, ok, value?, error? }`: settle a pending `canvas({ action: "run" })` evaluation from an open owner frame |
| `POST /agents/<id>/canvas/delete` | `{ session?, id }`: delete a canvas from the conversation |

## Embedded browser

Controls the bundled browser of an owner conversation ([mcp.md](mcp.md)).

| Endpoint | Purpose |
|---|---|
| `GET /agents/<id>/browser?session=` | `{ open, tabs: [{ title, url }], current, window, visited? }` (last 12 visited URLs; starts nothing) |
| `GET /agents/<id>/browser/frame?session=` | Current page JPEG (`404` when closed/empty) |
| `POST /agents/<id>/browser/input` | `{ session?, ops }`: ordered input ops (`click`, `move`, `drag`, `wheel`, `text`, `key`, `back`, `forward`, `reload`, `tab`, `closetab`, `newtab`, `size`) |
| `POST /agents/<id>/browser/open` | `{ session?, url }`: open URL through browser guard (allows local targets for this conversation, never pine's control port) |
| `POST /agents/<id>/browser/inspect` | `{ session?, x, y }`: inspect DOM element at coordinates `{ element }` |
| `POST /browser/embedded` | `{ host? }`: declare embedded browser UI (suppresses `browser_show` window for 90 s; optional local Pine app `host`) |

## Live app-control preview

Read-only preview and owner focus for a conversation's bundled `computer` server ([computer.md](computer.md)).

| Endpoint | Purpose |
|---|---|
| `GET /agents/<id>/computer?session=` | `{ active, app?, window?, mode?, hasFrame, seq, width?, height?, activity? }` |
| `GET /agents/<id>/computer/frame?session=` | Latest single-window JPEG frame (`404` when none yet) |
| `POST /agents/<id>/computer/focus` | `{ session? }`: owner-only; bring the currently previewed app window to the front on the host computer |

## Events, state, boards, and webhooks

| Endpoint | Purpose |
|---|---|
| `GET /events?topic=&after=&trace=&limit=` | Query stored events (default `limit` 100, max 1000; `after=<id>` pages forward). `trace=<id>` returns that event and every stored event it caused oldest-first (default/max 1000; non-positive/non-integer returns `400`) |
| `GET /events/stream?topic=&after=&ids=&persisted=` | SSE stream (`: connected`, `: ping` every 20 s). Without `after`, `Last-Event-ID`, or `ids=1`, emits `data:` only. With `after=<id>` or `Last-Event-ID` (`after` wins; invalid `after` returns `400`), replays missed stored events then streams live events with `id:` and no duplicates (clamps past newest id; emits `: gap` if pruned; disconnects if > **2000** live events queue during replay). `ids=1\|true` adds `id:` without replay; `persisted=1\|true` omits unstored events (streamed text/progress) |
| `POST /events` | `{ topic, payload?, trust?: "owner" \| "untrusted" }`: publish event (`202 { id }`). Refuses wildcards (`+`, `#`) and reserved topics (`agent/`, `approval/`, `question/`, `pine/`, `state/`, `timer/`, `board/`) |
| `GET /state?key=`, `POST /state` | List state matching pattern (default `#`), or set `{ key, value }` (`null` deletes) |
| `GET /boards`, `GET /boards/<id>`, `GET /agents/<id>/boards?session=` | List all boards, read one board, or list boards for a conversation ([boards.md](boards.md)) |
| `POST /agents/<id>/boards/post`, `POST /boards/<id>/post`, `POST /boards/items/<n>`, `POST /boards/<id>/remove` | Post task/note, act on a board item (`action`, `text`), or delete a board |
| `POST /hook/<name>` | Webhook endpoint for `http.hooks` or a `webhook` source (`202 { id }`, no bearer token, rejects `Origin`/`Sec-Fetch-Site`, **120 req/min** per hook). Validates `Authorization: Bearer <secret>` or HMAC-SHA256 `X-Hub-Signature-256` / `X-Signature` (`sha256=…`) when `secret` is set; always published `trust: "untrusted"` |

## Sources, subscriptions, and media

| Endpoint | Purpose |
|---|---|
| `GET /sources`, `GET /agents/<id>/sources?session=` | All sources with state, or sources available to `<id>` with subscription scope (`agent`, `global`, `local`) |
| `POST /agents/<id>/subscribe`, `POST /agents/<id>/unsubscribe` | `{ source, session?, note?, when?, throttle?, debounce?, separate? }` / `{ source, session? }` |
| `POST /agents/<id>/subscriptions` | `{ paused: boolean }`: pause or resume all event subscriptions and schedules of `<id>` without removing them or asking again (`{ subscriptions, schedules?, subscriptionsPaused }`) |
| `POST /subscribe`, `POST /unsubscribe` | `{ source, … }` / `{ source }`: subscribe or unsubscribe all agents |
| `GET /media/path?target=` | Resolve a media target URL to its local file path `{ path }` (`404` if not found) |
| `GET /media/tool/<id>` | Image returned by a tool (`images` ids in tool events/transcripts) |
| `GET /tasks/<id>/images/<n>` | `n`-th image attached to task `<id>` |
| `GET /agents/<id>/image?path=&session=` | Image, video, or audio file from workspace or open folder (supports `Range`) |
| `POST /images/fetch` | `{ url }`: fetch image (≤ 20 MB), video, or audio (≤ 100 MB) from a public `https` URL |

## Setup through the control API

Owner-only administration routes (`src/owner.ts`) reuse the same validators as main-agent setup tools without interactive approval prompts.

| Endpoint | Purpose |
|---|---|
| `GET /overview` | `{ version, home, main, platform, sandbox, browser, warnings, modelNotes, log }` |
| `GET /settings`, `POST /settings` | List settings (`{ key, title, about, kind, labels?, now, live, saved? }`), or set `{ key, value }` (`"default"` resets) |
| `GET /themes` | `{ theme, chosen, themes }` from `<home>/themes` |
| `GET /views`, `GET /views/<name>` | `{ view, chosen, views }`, and stripped JS code for one view ([views.md](views.md)) |
| `GET /shared`, `POST /shared` | Read or replace shared files (`AGENTS.md`, `TOOLS.md`, `USER.md`; `{ name, text }`, ≤ 200,000 chars) |
| `GET /skills`, `GET /skills/unread` | Loaded skills (with `instructions`) and skipped/invalid `SKILL.md` files |
| `GET /skills/folders`, `POST /skills/folder`, `POST /skills/folder/remove` | Workspace skill folders (`{ agent, folder }`) |
| `POST /skills`, `POST /skills/remove` | Create/replace `{ name, description, instructions, agent? }` or remove one `{ name, agent?, session? }`: a managed skill is deleted, one in a workspace skill folder goes to pine's trash (`trashed`) |
| `GET /extensions`, `GET /extensions/pi` | Installed pi extensions, and extensions present in `~/.pi` to import |
| `POST /extensions/propose`, `POST /extensions`, `POST /extensions/remove`, `POST /extensions/update` | Inspect `{ source }`, install `{ source, agent?, scripts? }`, remove `{ source, agent? }`, or check/update `{ source, agent?, check?, scripts? }` |
| `GET /schedules`, `POST /schedules`, `POST /schedules/remove` | List schedules, add/replace `{ name, task, cron \| every \| at \| in \| start, agent?, session?, replace? }` (`every` ≥ `1m`), or remove `{ name, agent? }` |
| `GET /routes`, `POST /routes`, `POST /routes/remove` | List routes, add/replace `{ name, on, when?, throttle?, debounce?, agent?, prompt?, session?, whenBusy?, reply?, set?, publish_topic?, publish_payload?, call_*, ask_*, run_*, trust?, of?, replace? }` (`whenBusy`: `"steer" \| "queue"` and `reply`: `false \| { topic, payload? }` are API-only, not on `add_route`), or remove `{ name }` |
| `GET /decisions`, `POST /decisions`, `POST /decisions/remove` | Decision models (`{ name, server? \| url?, model?, key?, local? }`, `409` while used by a route) |
| `POST /decisions/typesafe`, `POST /decisions/typesafe/remove` | Save `{ key }` or sign out of TypeSafe |
| `GET /search`, `POST /search/key`, `POST /search/key/remove` | Web search engine state; save `{ engine, key }` or remove `{ engine }` |
| `GET /git/github`, `POST /git/github/key`, `POST /git/github/key/remove` | GitHub PAT state for PR/CI status; save `{ key \| token }` or remove |
| `GET /sources/types`, `POST /sources/propose` | Registered source types (schemas) and dry-run proposal `{ name, type, options, agent?, ask? }` |
| `POST /sources`, `POST /sources/remove` | Add source `{ name, type, description, options, agent?, own?, values?, ask? }` (`values` written to `.env`) or remove `{ name, agent? }` |
| `GET /models/servers`, `POST /models/servers`, `POST /models/servers/refresh`, `POST /models/servers/remove` | Local/custom model servers (`{ name, url, key?, context?, reasoning? }`, `409 { locked: true }` if key needed; refresh `{ name }` re-reads live models or installed Ping models on disk and updates `models.json`; `409 { users }` on remove while used) |
| `POST /models/servers/limit` | `{ name, model, limit }`: per-model concurrency limit (`1`–`64` or `null`) |
| `POST /models/model`, `/models/model/set`, `/models/model/remove` | Add `{ model, context?, like? }`, configure `{ model, context?, maxTokens?, images?, reasoning?, runs? }`, or remove `{ model }` |
| `GET /models/local` | Probe local servers (Ping `7464` or installed models under `PING_HOME` / `%LOCALAPPDATA%\ping` / `~/.ping`, llama.cpp `8080`, Ollama `11434`, LM Studio `1234`, Pinecone `8080`/`8090`) |
| `GET /models/providers` | Providers with `signedIn`, `via` (`oauth\|api_key`), `models` count, `oauth`, and `hidden` booleans |
| `POST /models/providers/hidden` | Hide or unhide one provider `{ provider, hidden }` in `providers.hidden` |
| `GET /models/hidden`, `POST /models/hidden` | Hidden model ids (`providers.hiddenModels`); POST `{ model, hidden }` hides or shows one |
| `POST /models/login`, `GET /models/login/<id>`, `POST /models/login/<id>`, `POST /models/logout` | Interactive provider sign-in (`{ provider, type?: "api_key" \| "oauth" }` → `{ id }`; poll state; post `{ answer }` or `{ cancel: true }`; up to 4 concurrent sign-ins) and logout `{ provider }` |
| `GET /mcp/states`, `POST /mcp/login` | Live MCP connection states; run remote MCP OAuth sign-in `{ name, agent? }` (`{ code, out }`) |

## Pine-to-Pine peers

Owner-only endpoints for pairing, permissions, LAN discovery, and direct peer chat ([peers.md](peers.md)).

| Endpoint | Purpose |
|---|---|
| `GET /peers`, `GET /peers/nearby` | Peer status (`peerId`, settings, active invites, paired peers with live state and remote rosters) and discovered Bonjour LAN peers |
| `POST /peers/settings` | Toggle `{ enabled?, visible?, service? }` in `pine.json` |
| `POST /peers/add` | Pair a peer over direct SSH `{ name, sshHost, trust?, agents?, approval?, rateLimit?, files? }` |
| `POST /peers/invite`, `POST /peers/invite/revoke` | Create a single-use 10-minute `pine://peer#...` invite (`{ name, trust?, agents?, approval?, rateLimit?, files? }`) or revoke `{ id }` |
| `POST /peers/join` | Accept a single-use invite URI `{ link, name?, trust?, agents?, approval?, rateLimit?, files? }` and connect over WebRTC P2P |
| `POST /peers/update`, `POST /peers/remove`, `POST /peers/refresh` | Update a peer's permission sheet `{ name, rename?, access?, models?, modelRate?, ... }` (`rename` changes what it is called, not its address; `access` is `full` or `models`; `access`, `models` and `modelRate` are refused through `/peers/proxy`), revoke `{ name }` immediately, or refresh remote rosters `{ name }` |
| `POST /peers/nearby/pair`, `POST /peers/nearby/answer` | Initiate a Bonjour LAN pairing `{ peerId, name?, trust?, agents? }` (returns 4-digit SAS) or answer an incoming request `{ id, allow, name?, trust?, agents? }` |
| `GET /peers/chats`, `GET /peers/chat?peer=&agent=&session=`, `POST /peers/chat`, `POST /peers/chat/cancel`, `POST /peers/chat/delete` | List, read, send a direct owner message (`{ peer, agent, session?, text, title?, attachments?, wait? }`, zero local model turns; `wait: false` returns `202` immediately and streams completion on `peer/chat-updated`), cancel an in-flight turn, or delete a persisted peer chat transcript |
| `GET /peers/stdio` (WebSocket) | Loopback bearer-authenticated stream upgrade used by `pine peer stdio` over SSH |
| `GET /shares` | List active conversation shares (pending invites, paired guests with live online status, `viewer`/`chat`/`collaborator` role, `ownerPeer` flag, `exposedBoards`, and `availableAgentBoards`; optional `?agent=&session=`) |
| `POST /shares/invite` | Create a single-use 24 h P2P share link (`https://<service>/#share=<peerId>.<secret>`) for `{ agent, session, role?: "viewer" \| "chat" \| "collaborator" }` |
| `POST /shares/grant/update` | Change a non-owner guest's role live (`{ id, role: "viewer" \| "chat" \| "collaborator" }`); demotion immediately releases remote board leases and pushes `share.meta` |
| `POST /shares/room/boards` | Set the room's host-exposed `scope: "agent"` board allowlist (`{ agent, session, boards: string[] }`); unexposing releases collaborator leases and pushes `share.meta` |
| `POST /shares/invite/revoke`, `POST /shares/grant/revoke`, `POST /shares/stop` | Cancel a pending link (`{ id }`), revoke a paired guest immediately (`{ id }`), or revoke all shares for `{ agent, session }` |
| `GET /shares/remote/<id>/canvas/{doc,asset}`, `POST /shares/remote/cursor`, `POST /shares/remote/canvas/{write,patch,errors,send}` | Proxy live cursors, on-demand canvas assets, and Canvas mutations from a connected Pine guest tab (`{ shareId, … }`) to the host room |
| `GET /shares/remote/<id>/boards`, `GET /shares/remote/<id>/boards/read`, `POST /shares/remote/boards/{post,act,remove,takeover}` | Proxy distributed room & exposed board reads/mutations (`boardAccess: "owner" \| "collaborator"`), offline cache fallback (`cached: true`), and `Take over as host` forks ([boards.md](boards.md#distributed-room-boards)) |
