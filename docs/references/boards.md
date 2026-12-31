# Boards and swarms

A board is a shared SQLite list of **tasks** and **notes** for an agent and its sub-agents, or across multiple agents. One run holds a task at a time; claims belong to a daemon task run, stay held while that conversation has daemon-tracked `background: true` command(s) running, and release automatically once the run (or its background follow-up wake turn) ends unsettled or pine restarts. View boards in the Pine app's Board tab ([desktop.md](desktop.md)), with `/board` in the TUI ([tui.md](tui.md)), or through the control API.

## Scopes

Board names normalize to lowercase `[a-z0-9_-]`, max 40 characters (leading `#` stripped; spaces, `.`, and `/` become `-`). Creating a named board requires an explicit `scope`; sub-agents and untrusted runs cannot create named boards. Without `scope`, a name resolves to the nearest board: `local` -> `agent` -> `global`.

| Scope | Visibility | Created by | Lifecycle |
|---|---|---|---|
| `(unnamed)` | Conversation, its sub-agents, and `delegate` calls without `thread` | First post, pool call, or Board tab | Dropped on conversation reset/removal or ephemeral run end |
| `local` | Same as unnamed | `board_post` with name + `scope: "local"` | Dropped with the conversation |
| `agent` | All conversations of that agent | `board_post` in owner turns | Dropped when the agent is removed |
| `global` | All agents | `board_post` by main agent only | Kept until removed; removing an agent deletes its posts |

## Tools

Board actions live in the `pine_board` tool family (`boards` is in `pine_list`; see [agents.md](agents.md)). Without `board`, calls target the conversation's unnamed board. `board_post`, `board_claim`, `board_done`, and `board_answer` append up to 12 new notes posted since the run last checked that board.

| Tool | Parameters | Behaviour |
|---|---|---|
| `boards` | — | Lists visible boards with scope and `open`/`taken`/`done`/`failed`/`blocked`/`notes` counts. Marks nobody as tainted. |
| `board_read` | `board?`, `id?` | Reads the last 80 tasks and last 30 notes on a board. With `id`, reads one task or note in full with `data` fields, result/failure/question, and all notes about it. |
| `board_post` | `text`, `type`, `board?`, `on?`, `after?`, `scope?`, `files?`, `artifacts?` | Posts a `"task"` or `"note"` (`on`: task ID a note belongs to; `after`: task IDs that must finish before a task is ready; `files`/`artifacts`: attach deliverables on `local` conversation/room boards). |
| `board_claim` | `id?`, `board?` | Claims one task atomically (by `id`, or oldest ready task) until `board_done` or turn end (stays held while the conversation has active `background: true` commands running). Shows attached artifacts and artifacts from `after` dependencies. |
| `board_progress` | `id`, `current?`, `total?`, `unit?`, `label?`, `etaSec?`, `clear?` | Updates numeric progress in place on a task this run holds (no append-only note spam). Pass `clear: true` to remove progress. |
| `board_done` | `id`, `result?`, `outcome?`, `files?`, `artifacts?` | Settles a claimed task as `done` (default), `failed`, `blocked` (question in `result`), or `open` (release), optionally attaching deliverable `files` or existing `artifacts` on `local` boards. A non-leaf conversation can also settle an unheld `open`/`blocked` task on its own unnamed `local` board as `done` or `failed`. |
| `board_answer` | `id`, `text`, `all?` | Answers a `blocked` task's question (adds a note with `data.question`) and reopens it. With `all: true`, reopens all other `blocked` tasks on that board and posts a job note for remaining `open`/`taken` tasks. Refused for sub-agents. |
| `board_remove` | `board?`, `id?` | Permanently removes a board or one item (and notes `about` it, stripping its ID from other tasks' `after` lists). Stops any pool sub-agent on removed items; refuses removing a board with an active pool call from this conversation. Main agent only for `global` boards. Omitted for sub-agents and untrusted runs. |

## Task states

| State | Meaning |
|---|---|
| `open` | Unclaimed. *Ready* once every task in `after` is `done`. |
| `taken` | Held by one active daemon run (or by a conversation with active `background: true` commands, handing off to its wake turn); reopened automatically if the run ends unsettled, the conversation stops/resets/deletes, or pine restarts. |
| `done` | Settled with a result. |
| `failed` | Settled with a reason; tasks waiting on it stay blocked until it is reopened or removed. |
| `blocked` | Waiting for an answer from the coordinator (`board_answer`) or the owner (Board tab / API). |

## Live progress

A `taken` task can carry optional in-place numeric progress: `{ current, total?, unit?, label?, etaSec?, updatedAt }`. Progress is cleared automatically when a task is settled `done` or reopened, and preserved on `failed`/`blocked` for inspection.

- **From an agent**: call `pine_board` with `action: "board_progress"` (holder run only).
- **From a `background: true` command (zero LLM tokens)**: while a conversation holds a claimed task and runs a `background: true` command, the daemon polls its sandboxed log without waking the model and propagates updates to the held task (also exposed via `PINE_BOARD_TASK` / `PINE_BOARD_ID` env vars):
  - **OSC `9;4`**: standard terminal progress sequences (`\x1b]9;4;1;<0-100>\x07` or ST `\x1b\\`; state `0` clears).
  - **Structured stdout/stderr line**: `PINE_PROGRESS {"current":42,"total":100,"unit":"frames","label":"Rendering","etaSec":18}` (or `PINE_PROGRESS clear`).
- **Surfaces**: Desktop Board tab, Overview view (numeric-only in views, full detail in the side panel), TUI `/board`, and Mobile Live Activities / Live Updates (iOS receives only phase `"board"` + integer `step`/`total`, never free text).

## Board item artifacts

Tasks and notes on `scope: "local"` boards (a conversation's unnamed/named boards and owner-peer shared-room boards) can carry up to `20` immutable file artifact references (`id`, `name`, `mediaType`, `bytes`, `sha256`, `fromAgent?`, `fromPeer?`) backed by the conversation's `ArtifactStore`:

- **Attaching**: pass `files` (workspace paths staged via the sandboxed streaming path, including from sub-agents) or `artifacts` (existing artifact IDs from `give_files` or `board_read`) to `board_post` or `board_done`. `agent` and `global` boards refuse artifacts; cross-conversation IDs are rejected.
- **Shared rooms**: host rooms verify `artifactIds` on `share.board_mutate` against the room's `ArtifactStore` and stream blobs on demand over WebRTC (`a2a.artifact_read`). Remote guest agents reference existing room artifact IDs via `artifacts` or deliver new files with `give_files`.
- **UI & expiry**: Desktop renders compact chips directly under each task or note (safe raster images open in Lightbox, video/audio toggle an inline preview with jump to **Files → Shared data**, other types stay download-only). Blobs evicted by quota/TTL are projected as `expired: true` with no active download link.

## Distributed room boards

Shared rooms synchronize boards hosted in the room owner's SQLite database for two grant tiers: paired **owner peers** (`boardAccess: "owner"`) and **collaborators** (`role: "collaborator"`, `boardAccess: "collaborator"`; [peers.md](peers.md#owner-peer-shared-rooms-and-reverse-a2a)).

You can also share a single `local` or `scope: "agent"` board directly from the **Share** button in the Board header (or `POST /shares/invite` with `target: { kind: "board", scope, name }` and `permanent: true`) with zero conversation/chat exposure. Standalone board links are permanent by default until revoked and support two roles: `viewer` (`boardAccess: "viewer"`, strictly read-only board + artifacts attached to items on that board) and `collaborator` (`boardAccess: "collaborator"`, untrusted/tainted writes and artifact uploads). Standalone board grants never escalate to `boardAccess: "owner"`, even for a paired owner peer, and reject access to sibling boards or unattached artifacts.

- **Room boards & `exposedBoards`**: A room exposes its `0..N` `scope: "local"` boards (`@board` and `@board:<name>`) plus any `scope: "agent"` boards on the host agent explicitly allowlisted for that room via **Participants → Exposed boards** or `POST /shares/room/boards`. Non-exposed `agent` boards, other agents' boards, `global` boards, and other-session boards remain strictly isolated.
- **Collaborator permissions & taint**: Collaborators can read, post tasks/notes on existing room or exposed boards (no `create: true`), claim tasks, update progress, settle/reopen their own active claim (`runKey`), and answer blocked tasks. They cannot create or delete boards, delete items, or mutate tasks held by others. Every collaborator write is stamped server-side with `trust: "untrusted"` and `tainted: "from collaborator (<device>)"`, propagating taint when the host or an owner peer reads it.
- **Direct worker addressing (`share:<shareId>/<boardName>`)**: Any local worker turn (including `start_conversation`, schedules, and event routes) can address a remote room or exposed board explicitly via `board: "share:<shareId>/<boardName>"` (or `"share:<shareId>/"` for the unnamed default room board) without calling `share.agent_join` first. Reading a collaborator-tier remote board taints the worker; active claims auto-resolve on `board_progress` / `board_done` and release automatically when the run ends.
- **Transparent `pine_board` routing**: Non-leaf `trust: "owner"` turns running inside a connected shared room (`owner` or `collaborator` board access) also route plain `pine_board` calls over WebRTC `PeerChannel` to the host (`local` room `0..N` -> exposed `agent` -> local fallback). Creating a new named room board (`create: true`) requires `boardAccess: "owner"`; cross-board `after`/`on` references are rejected.
- **Automatic lease release**: Remote claims (`taken`) are bound to the caller's `runKey` and release automatically when the remote run finishes (`share.board_release`), after a 5-minute disconnect grace period, or immediately when a grant is revoked, demoted out of board access, a board is unexposed, or sharing stops.
- **Local offline cache & Take over as host**: Connected guests persist a local JSON cache of synchronized board metadata and items under `data/shares/board-cache/<shareId>.json` on each `share.board` update (no background artifact pre-fetching). When the host is offline, `GET /shares/remote/<id>/boards` and `boards/read` fall back to the cache (`cached: true`). **Take over as host** (`POST /shares/remote/boards/takeover`, available in the offline banner and the online board menu) forks active tasks (`taken` reset to `open`, `blocked` preserved, `after`/`about` remapped) and notes into a new local conversation/board plus a fresh `collaborator` share link; when the host is online it pulls missing active artifacts first (clean handoff), and when offline it copies already-cached artifacts and marks uncached ones expired with no automatic merge on host return.
- **Rate limit & redaction**: `share.board_*` calls are capped at 120 calls/min per grant and redacted on the host before crossing P2P.

| RPC / Event | Behaviour |
|---|---|
| `share.board_list` | Lists the `0..N` local room boards plus any host-exposed `scope: "agent"` boards with item counts. |
| `share.board_read` | Reads a room or exposed board (by optional `board` name and `scope`) or a single item by `id` (with notes `about` it). |
| `share.board_mutate` | Host-authoritative writes and leases (`op`: `post`, `claim`, `progress`, `done`, `answer`, `act`, `remove`), enforced per grant (`owner` vs `collaborator`). |
| `share.board_release` | Releases all room-board claims held by a remote `runKey` when its run ends. |
| `share.board` | Live push event notifying connected board-authorized peers when a room or exposed board changes, refreshing the local offline cache, CodePanel **Board** tab, composer autocomplete, and the local `remote-board/<shareId>/<boardName>/<what>` bus topic. |

## Mentioning boards

Type `@` in any local composer or connected owner-peer shared room composer to reference a board or specific item inline (and click **Mention in chat** on any task in the Board tab to insert its token). Typing `#` drills into items (`@board#`, `@renders#`, `@board:renders#12`, `@#`) without interfering with `@file#L10` line anchors.

| Mention token | Target |
|---|---|
| `@board` | The conversation's (or shared room's) unnamed default board. |
| `@board:<name>` | Named board `<name>` (local room board, `agent`, or `global`). |
| `@board#<id>` | Item `#<id>` on the unnamed default board. |
| `@board:<name>#<id>` | Item `#<id>` on named board `<name>`. |

## Sub-agent pools

`subagent` runs up to `subagents.maxParallel` sub-agents concurrently (default `limits.maxSubagents`: `4`). A call runs as a **pool** on a board when `profile.board` is enabled and any of these hold: `pool: true`, `tasks.length > maxParallel`, active swarm, or any of `note`, `check`, `verify`, `stages`, or `ids` is passed ([agents.md](agents.md)). `wait: false` is disallowed in pools.

| Pool option | Behaviour |
|---|---|
| `pool` | `true` posts `tasks` onto the conversation's board and works through them `maxParallel` at a time. Distinct `ids` and new tasks across all stages count toward `limits.maxPoolTasks` (default `100` per call). Call with `pool: true` and no tasks to resume existing board work. Multiple calls in one turn join the same pool. |
| `note` | Shared context/rules posted once on the board (up to 8000 chars) and shown in full to every task in that call. |
| `stages` | Array of task arrays (mutually exclusive with `tasks`). Each stage runs in parallel after all tasks (and `check` tasks) in the prior stage finish, receiving their results. |
| `ids` | Existing task IDs on one visible board; sub-agents work and settle those tasks in place (adding any `tasks`, `note`, `check`, or `verify` to that board). |
| `check` | Rules text for a second sub-agent per task (requires `tasks`, `stages`, or `ids`). Ends with `PASS` or `FAIL` on its own line. On `FAIL`, the task is reworked once with the findings and re-checked without interrupting the parent turn; a second `FAIL` reports back to the parent. |
| `verify` | One final check task after all other tasks finish, run by a fresh sub-agent that changes nothing and ends with `PASS` or `FAIL`. No auto-rework; skipped after 3 consecutive failed job checks since the last pass. Works with no tasks to check existing board work. |
| `worktree` | `true`, `"<name>"`, or one name per task (requires an open conversation folder; [coding.md](coding.md)). Each task runs in its own worktree and re-enters it on rework or after `blocked`; `check` inspects the checked task's worktree. Tasks sharing a worktree serialize. |

Pool runtime rules:
- **Context passed to each sub-agent**: task text, results of `after` tasks (skipping passing `check` tasks; up to ~6000 chars total), up to last 8 notes `about` the task, up to last 12 general/job notes for it, and answered questions last.
- **Deduplication**: repeating an identical unsettled task or `note` text in another call does not create a duplicate.
- **Early return & questions**: a sub-agent blocks via `board_done(..., outcome: "blocked")` or by ending its final answer with `?` (outside code blocks). The pool returns early on any new failure or unanswered question (still-running peers finish in the background). If a running sub-agent asks a question after `board_answer(..., all: true)` already answered it, the pool reopens it once automatically.
- **Transient retries**: sub-agents that fail on transient model/network errors (rate limit, overload, dropped connection — not account quota/balance) are retried automatically up to twice, after 4s and 8s.
- **Cancellation**: stopping the conversation cancels its pool sub-agents and reopens their tasks.

## Swarms

`/swarm <objective>` makes the conversation's agent the **lead**: it plans, delegates work through board pools (and `delegate` without `thread`), answers questions, and writes the final answer. The daemon tracks progress from the board and runs an independent answer check before marking the swarm done. Only the owner can start or control a swarm (no agent tool; never runs on untrusted `~u` sessions).

| Command | Behaviour |
|---|---|
| `/swarm <objective>` | Starts a swarm (max 4000 chars), replacing any prior one. Refused if `subagents.enabled` is false, a `/goal` is active, or `defaults.checker` names an unresolvable model. Only board tasks created after start belong to the swarm. |
| `/swarm` | Shows current swarm status (`active`, `waiting`, `done`, `paused`, `limit`) and round count. |
| `/swarm pause` | Stops scheduling further rounds (`esc` cancels an active turn). |
| `/swarm resume` | Resumes after pause, round limit (adds another `limits.swarmRounds` rounds), or owner reply. Marks `done` immediately if an answer check already passed. |
| `/swarm clear` | Clears the swarm from the conversation; the board stays intact. |

After each lead turn ends:
- **Waiting (`waiting`)**: if the lead called `question`, or ended its answer with `?` while tasks remain open/blocked or before taking any action. The owner's next message resumes the swarm and is recorded (last 8 exchanges) so the checker treats owner-supplied values as given.
- **Unfinished work**: if any swarm task is `open`, `taken`, or `blocked`, pine re-prompts the lead with only the owner's objective, boilerplate, and task IDs (up to `limits.swarmRounds`, default `8`, then status `limit`).
- **Answer check**: when all tasks are settled and the lead has answered, pine posts a check task holding the objective, owner replies, and lead answer (head 6000 + tail 6000 chars if longer), and runs it itself on `defaults.checker` (or the agent's model). `PASS` finishes the swarm (`done`). `FAIL` (or no verdict) calls the lead to fix and re-answer; after 2 checks (`MAX_CHECKS`), the swarm finishes (`done`) and cites the last check task ID.
- **Interruptions**: cancelling a turn, daemon shutdown, or a non-transient check failure pauses the swarm (`paused`); an aborted/failed check does not count toward the 2-check limit, and transient check failures retry automatically. Resetting or removing the conversation clears the swarm.

## Board events

Named `agent` and `global` boards publish events on pine's bus (`local` and unnamed boards publish none; `taken` and `removed` publish none). Any agent can add its own route on a `global` board or its own `agent` board, never another agent's board ([events.md](events.md)).

| Topic | When published |
|---|---|
| `board/<name>/task` | A task is posted ready (no unfinished `after`) or reopened ready (includes up to last 3 notes about it). Not published when `after` dependencies finish. |
| `board/<name>/note` | A note is posted. |
| `board/<name>/done` | A task is settled as `done`. |
| `board/<name>/failed` | A task is settled as `failed`. |
| `board/<name>/blocked` | A task is settled as `blocked`. |
| `remote-board/<shareId>/<boardName>/<what>` | Metadata-only guest bus event published whenever a connected remote room or exposed board changes (`{ shareId, boardId, boardName, boardScope, what, itemId?, by?, tainted? }`, zero free-text body, always `trust: "untrusted"`, reserved against `publish_event` spoofing). Routes can subscribe to react to collaborator/host updates and call `board_read` on `share:<shareId>/<boardName>`. |
| `pine/board` | Unpersisted UI notification on every board change (`board`, `scope`, `agent`, `session`, `name`, `change`, `item?`, `kind?`, `state?`, `holder?`, numeric `progress?`); never carries text. |

Event payload for `board/<name>/*`: `{ board, scope, owner?, id, by, holder?, text }`. Trust is `"owner"` only when the item and every included note have `trust: "owner"` and no taint mark; otherwise `"untrusted"`.

```json
{ "name": "bugs", "on": "board/bugs/task", "agent": "fixer",
  "prompt": "{{payload.text}}\n\nTake it with board_claim, fix it, and settle it with board_done." }
```

## Security and approvals

- **Taint propagation**: every item stores the author's `trust` and `tainted` reason. Reading a tainted item or starting a sub-agent with one marks the reader as having read outside content ([security.md](security.md)). `boards` (listing counts) does not taint.
- **Untrusted runs**: have no board tools unless `untrusted.board` is `true` in `agent.json` ([configuration.md](configuration.md)). Their posts are marked untrusted and they cannot create named boards or use `board_remove`.
- **Action classes**: `boards` and `board_read`, plus `board_post`/`board_claim`/`board_done`/`board_answer` on the conversation's unnamed board, are class `look` (allowed in plan mode, no prompt). Naming a `board` on a write tool or calling `board_remove` is class `local` (refused in plan mode, prompted in `manual` mode). `board_remove` on an `agent` or `global` board also prompts for owner confirmation in *every* mode (including `auto` and `bypass`).

## Limits

| Limit | Value |
|---|---|
| Task text / task result | `4000` chars (longer pool task refused; longer result truncated with notice; internal swarm check task allows `16000`) |
| Note text / pool `note` / item `data` | `2000` chars / `8000` chars / `2000` JSON chars |
| Items per board / total boards | `500` items / `200` boards |
| `limits.maxPoolTasks` | `100` tasks per pool call |
| `limits.maxSubagents` (`subagents.maxParallel`) | `4` concurrent sub-agents |
| `limits.swarmRounds` | `8` lead turns per swarm (another `8` on `/swarm resume`) |
| Auto-rework on failed `check` | `1` time per task |
| Consecutive failed `verify` checks | `3` before skipping further `verify` |
| Swarm answer checks | `2` (`MAX_CHECKS`) |
| Transient sub-agent retries | `2` (after `4s`, then `8s`) |

## Control API

Authenticated with the owner token ([api.md](api.md)); posts are recorded with `by: "owner"` and `trust: "owner"`.

| Endpoint | Body / query | Behaviour |
|---|---|---|
| `GET /boards` | — | Lists all boards with counts, active `runs`, and metadata for the last 200 tasks (no text). |
| `GET /boards/<id>` | — | Full board with tasks, notes, `holder`, `run`, `sub`, `waits`, and `outside`. |
| `GET /agents/<id>/boards` | `?session=` | Boards visible to that conversation (unnamed own board first). |
| `POST /agents/<id>/boards/post` | `{ session?, text, kind?, after?, on? }` | Posts a task (or `"note"`) on the conversation's unnamed board (`session` defaults to `"main"`). |
| `POST /boards/<id>/post` | `{ text, kind?, after?, on? }` | Posts a task or note on board `<id>`. |
| `POST /boards/items/<n>` | `{ action, text?, progress? }` | `action`: `reopen`, `answer` (`text`), `done` (`text`), `remove` (cancels any pool sub-agent on it), or `progress` (`progress` object or top-level `current`/`total`/`unit`/`label`/`etaSec`, `null` to clear). |
| `POST /boards/<id>/remove` | — | Removes board `<id>` and cancels active pool sub-agents. |
| `GET /shares/remote/<id>/boards` | — | Lists the room and exposed boards of a shared room (`boardAccess: "owner" \| "collaborator" \| "viewer"`). Falls back to the local offline cache (`cached: true`, `cachedAt`) when the host is offline. |
| `GET /shares/remote/<id>/boards/read` | `?board=&scope=&id=` | Reads a room or exposed board (`scope=local\|agent`) or single item; falls back to the local offline cache (`cached: true`) when offline. |
| `POST /shares/remote/boards/post` | `{ shareId, board?, scope?, create?, kind?, text }` | Posts a task or note on a connected room or exposed board (`create: true` requires `boardAccess: "owner"`). |
| `POST /shares/remote/boards/act` | `{ shareId, id, action, text? }` | Runs `reopen`, `answer`, `done`, or `remove` on a remote board item (`collaborator` is limited to `answer` on blocked tasks). |
| `POST /shares/remote/boards/remove` | `{ shareId, board?, id? }` | Removes a remote room board or one item (`boardAccess: "owner"` only). |
| `POST /shares/remote/boards/takeover` | `{ shareId, board?, scope?, agent? }` | Forks a remote board into a new local conversation/board + `collaborator` invite link (pulls missing active artifacts when online; recovers from local cache when offline). |
| `GET /agents/<id>/swarm` | `?session=` | Returns current swarm state for the conversation. |
| `POST /agents/<id>/swarm` | `{ session?, objective }` or `{ session?, action }` | Starts a swarm (`objective`) or runs `action`: `pause`, `resume`, or `clear`. |
