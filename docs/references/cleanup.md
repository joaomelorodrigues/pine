# Cleanup and storage

pine automatically prunes temporary, cached, and expired data on a schedule you configure. Workspace files are never deleted purely by age unless you explicitly list a folder under `cleanup.folders` — otherwise they go only after the agent releases them, active conversations agree, the main agent proposes them, and they sit unused past `cleanup.idleDays`.

## Automatic cleanup

pine runs a full tidy pass at startup and every 6 hours (`pine storage tidy` runs it immediately). Agents currently running a task are skipped until the next pass.

| Category | Path / scope | Removal rule | Setting |
|---|---|---|---|
| Idle conversations | `agents/<id>/sessions/` | Days without a message. Never removes `main`, pinned, zoned, open-tab, subscribed, scheduled, route-named, or goal/swarm conversations | `cleanup.conversationDays` |
| Pending one-time reminders created by `add_schedule` | `data/pine.db` | Removed when they fire, are cancelled, or lose their owning conversation or agent. Events and conversation history have their own retention rules. | Automatic |
| Archived conversations | `agents/<id>/sessions/`, `data/peers/chats/` | Days after placing a conversation in the Archive zone before permanent removal (`0`: keep forever) | `cleanup.archiveDays` |
| Ephemeral sessions | `data/pine.db`, `agents/<id>/sessions/_tasks/` -> `trash/<agent>/sessions/` | Days after finishing before moving standalone `_t...` runs (from `fresh: true` subscriptions, `session: "new"` schedules/routes, etc.) to Pine's trash, where they wait for `trashDays` before permanent deletion | `cleanup.ephemeralDays` |
| Sub-agent & delegate logs | `agents/<id>/sessions/_tasks/` | Days after completion (or with parent conversation); final answer stays in thread | `cleanup.runDays` |
| Agent temp files & browser downloads | `sandbox/<id>/tmp/` (`$TMPDIR`), `data/downloads/<id>/` | Days since last write; active background-command outputs stay | `cleanup.scratchDays` |
| Agent caches | `sandbox/<id>/` (`.npm`, `.pnpm-store`, `.yarn/cache`, `.bun/install/cache`, `.cargo/registry`, `.gradle/caches`, `.m2/repository`, `.nuget/packages`, `go/pkg/mod/cache`, `.cache/*`, `Library/Caches/*`, Windows `AppData/Local/*` caches) | Oldest-modified caches removed whole until total fits cap | `cleanup.cacheMb` |
| Swept workspace folders | Folders listed in `cleanup.folders` | Days since last write (permanent; respects `cleanup.protect`, never skill folders) | `cleanup.folders` |
| Design workspaces | `agents/<id>/designs/` and `conversations/*/designs/` | Days since last file change; workspaces open in an active conversation stay | `cleanup.designDays` |
| Workspace tidying | Agent workspace | Released by agent + conversation consensus + main-agent `clean_workspace` + unused for `idleDays` | `cleanup.tidy`, `cleanup.idleDays`, `cleanup.reviewDays` |
| Pine trash | `~/.pine/trash/<agent>/` (metadata in `data/trash.json`) | Days after trashing (`0`: permanent deletion immediately) | `cleanup.trashDays` |
| Received source files | `data/sources/<name>/` | Days kept (even if source is stopped; source's own `keepDays` takes precedence; deleting source removes files at once) | `cleanup.receivedDays` |
| Event log, tool media, reset copies, one-off tasks, answered questions | `data/pine.db`, `data/media/tool/` | Older than event retention window | `cleanup.eventDays` |
| Image thumbnails | `data/media/thumbs/` | Cached responsive `?w=` image variants capped at 128 MB and 14 days (oldest evicted first on periodic tidy) | Fixed |
| Chat background pictures | `data/pine.db` | One for each agent, at most 900,000 characters; removed when another background is chosen or with the agent | Fixed |
| Daemon log | `data/pine.log` | Drops older half when size exceeds cap | `cleanup.logMb` |
| Staged artifacts | `data/artifacts`, `data/shares/remote-artifacts` | Evicts least-recently-used blobs when total size exceeds cap | `cleanup.artifactsMb` |
| Abandoned worktrees | `.pine/worktrees/` | Removed once merged and clean; unmerged folded after threshold | `cleanup.worktreeDays` |
| Undo snapshots | `data/snapshots/` | Removed when no conversation message references them | Fixed |
| Peer chat transcripts | `data/peers/chats/` | Days without a message (pruned on periodic tidy; identity and peer config stay) | `cleanup.conversationDays` |
| Shared conversation grants | `data/shares/shares.json` | Expired 24 h invite links and grants for deleted/moved conversations pruned on periodic tidy (caps: 10 pending links/conv, 25 grants/conv, 200 global) | Fixed |
| Shared room backing sessions | `agents/<id>/sessions/` (`room-live-*`, `share-*~u`) | Hidden backing sessions removed at once when you leave the room or revoke a grant, and pruned on periodic tidy once idle past `ephemeralDays` | `cleanup.ephemeralDays` |
| ACP session map | `acp/<id>/sessions.json` | Keeps 200 most recent entries (the ACP program manages `acp/<id>/home` itself; [acp.md](acp.md)) | Fixed |
| Mobile push devices | `data/push-devices.json` | Max 32 devices; removes devices inactive for 90 days or reporting invalid tokens (`410`) | Fixed |
| On-device neural voice packs | App-private storage (`<userData>/voices/` on Desktop, `filesDir/voice-models/` on Android, `Application Support/pine/voice-models/` on iOS) | On-demand downloads capped at 300 MB total; stale partial files pruned on startup; delete individual packs in **Settings > General > Speech voice** | Fixed |
| On-device wake-word model | App-private storage (`<userData>/voices/wake-word/` on Desktop, `filesDir/wake-word/` on Android, `Application Support/pine/wake-word/` on iOS) | On-demand download (~5 MB on disk); stale staging folders pruned on startup; delete in **Settings > General > Wake word** | Fixed |

## Settings

Numeric values are whole days or megabytes. `0` means **never** (except `trashDays: 0` = delete immediately, `idleDays: 0` = no wait). `cleanup.eventDays`, `cleanup.logMb`, and `cleanup.artifactsMb` must be `>= 1` (`0` is invalid). `cleanup.folders` accepts `1`–`3650` days.

| Key | Default | Scope | Meaning |
|---|---|---|---|
| `cleanup.conversationDays` | `7` | Global + agent | Days inactive before removing eligible conversations (legacy alias: `limits.conversationDays`). |
| `cleanup.archiveDays` | `7` | Global + agent | Days conversations stay in the Archive zone before automatic deletion (`0`: keep forever). |
| `cleanup.ephemeralDays` | `1` | Global + agent | Days after finishing before moving standalone ephemeral (`_t...`) sessions to Pine's trash, where they wait for `cleanup.trashDays` before permanent deletion (`0`: keep until `cleanup.eventDays`). |
| `cleanup.runDays` | `7` | Global + agent | Days to keep sub-agent/delegated step logs after completion. |
| `cleanup.scratchDays` | `7` | Global + agent | Days before deleting temp files in `sandbox/<id>/tmp`. |
| `cleanup.cacheMb` | `1024` | Global + agent | Max MB for package/tool caches in `sandbox/<id>/`. |
| `cleanup.tidy` | `auto` | Global + agent | Workspace tidying mode: `auto` (no prompt when all gates pass), `ask` (confirm every list), `off` (never). |
| `cleanup.idleDays` | `14` | Global + agent | Minimum unused days before `tidy: "auto"` moves a released file to trash. |
| `cleanup.trashDays` | `7` | Global + agent | Days trashed workspace files and ephemeral sessions stay in `~/.pine/trash/<agent>` (`0`: permanent delete immediately). |
| `cleanup.receivedDays` | `7` | Global + agent | Days to keep files received by event sources (overridden by a source's own `keepDays`). |
| `cleanup.designDays` | `30` | Global + agent | Days untouched design workspaces (session and agent-scoped) stay before removal (`0`: forever). |
| `cleanup.folders` | `{}` | Agent only | Map of workspace-relative folder to days (`1`–`3650`), e.g. `{ "audio": 2 }`. Cannot target workspace root, skill folders, or a `protect` path (a protected subfolder inside a swept folder is allowed). |
| `cleanup.protect` | `[]` | Agent only | Workspace-relative files/folders never removed by tidying, sweeps, `release_files`, or `remove`. |
| `cleanup.reviewDays` | `7` | Global only | Days between automatic weekly workspace reviews (`0`: off). |
| `cleanup.worktreeDays` | `7` | Global only | Days before folding abandoned unmerged worktrees (`0`: keep until manual fold/discard). |
| `cleanup.eventDays` | `30` | Global only | Days of event history, tool media, and one-off task records to retain (`>= 1`; legacy alias: `limits.eventRetentionDays`). |
| `cleanup.logMb` | `10` | Global only | Max MB for `data/pine.log` before halving (`>= 1`). |
| `cleanup.artifactsMb` | `4096` | Global only | Max MB for staged conversation, board, and remote-share artifacts before LRU eviction (`>= 1`). |

### Where to configure

| Interface | Global (all agents) | Per agent |
|---|---|---|
| Pine app | **Settings > Storage > Cleanup rules** | **Settings > Agents > \<agent\> > Cleanup** |
| Chat / tools | Main agent `set_setting` (`cleanup.<key>`) | Agent's `cleanup` tool (main agent can pass `agent`) |
| Config file | `"cleanup"` in `pine.json` | `"cleanup"` in `agents/<id>/agent.json` |
| CLI | Edit `pine.json` | `pine agent update <id> --cleanup '{"conversationDays": 3}'` |

## Cleanup tools

### `cleanup` (every agent)

Calling `cleanup` with no mutating arguments reads current settings (classified `look`; works in `plan` mode).

| Argument | Meaning |
|---|---|
| `conversationDays`, `runDays`, `scratchDays`, `cacheMb`, `idleDays`, `trashDays`, `receivedDays`, `designDays` | Whole number or `"default"` to inherit global setting |
| `tidy` | `"auto"`, `"ask"`, `"off"`, or `"default"` |
| `sweep` | Add/update age-swept folders: `"audio: 3, exports: 14"` (`1`–`3650` days) |
| `unsweep` | Remove folders from age sweeps |
| `protect` | Add workspace paths to permanent protection |
| `unprotect` | Remove paths from protection |
| `now` | `true`: prune due conversations, runs, temp files, caches, swept folders, designs, trash, and agent source files immediately |
| `remove` | Move named own-workspace paths to trash immediately (overrides `keep` and idle wait; skips built-in files and `protect`) |
| `agent` | Main agent only: act on another agent (`remove` is own-workspace only; use `clean_workspace` for others) |
| `review` | Main agent only: run an attended workspace review in this conversation |
| `dry` | With `review`: report what would go or stay without removing anything |
| `days` | With `review`: one-off `idleDays` override (not saved) |

**Confirmation and bypass rules:**
- Lengthening retention or adding `protect` applies immediately without asking.
- **Shortening retention** (fewer days, lower `cacheMb`, switching `tidy` closer to `auto`, adding/shortening `sweep`, removing `protect`, or resetting to a shorter global `"default"`) **always confirms, even in `bypass`**, and is refused in unattended runs.
- `now` asks in `manual` mode or when tainted (skipped in active `bypass`); refused unattended if confirmation is needed.
- `remove` asks in `manual` mode, when tainted, or when `trashDays` is `0` (skipped in active `bypass`); refused unattended if confirmation is needed.

### Workspace review tools

| Tool | Who | Purpose |
|---|---|---|
| `release_files` | Every agent | Mark own workspace paths `remove` (no longer needed) or `keep` (relied on). Deletes nothing; pine records per-agent/per-conversation verdicts. Invalid names are rejected. Releases made only in tainted conversations never auto-delete without confirmation. |
| `workspace_files` | Main agent | List an agent's workspace entries (`agent`, optional `folder`) with sizes, ages, and usage flags. Reads no file contents; result taints the caller. With `ask: true` (blocked in `plan`), asks the agent and up to 12 kept conversations that used listed files (in ephemeral copies, newest first, skipping busy threads) to call `release_files`. |
| `clean_workspace` | Main agent | Move listed workspace paths (`agent`, `remove`, optional `why`, `ask`, `dry`, `days`) to trash (or delete if `trashDays: 0`). Refuses unknown paths. Under `tidy: "ask"`, `ask: true`, or `days < idleDays`, **always confirms even in `bypass`** (and refuses unattended). Under `tidy: "off"`, removes nothing. |
| `storage` | Main agent | Report disk usage and active cleanup rules across pine and all agents. |

## Storage inspection and CLI

`storage` and `pine storage` break down disk usage into:
- **pine itself**: `database` (`pine.db`, `-wal`, `-shm`), `log`, `media` (tool images), `thumbs` (cached responsive image thumbnails in `data/media/thumbs/`), `snapshots` (`/undo`), `sources` (received files), `peers` (direct peer chat transcripts in `data/peers/chats/`).
- **Per agent**: `conversations`, `runs` (sub-agent logs), `workspace`, `designs` (session and agent-scoped designs), `trash`, `temp` (`scratch`), `caches`, and rest of private `home`.
- **Abandoned worktrees**: unowned/unmerged worktrees under `.pine/worktrees/`.

| Command / UI | Action |
|---|---|
| `pine storage` | Print disk usage, per-agent rules, and abandoned worktrees |
| `pine storage tidy` | Run the full 6-hour tidy pass now |
| `pine storage review` | Start an attended workspace review now (includes `tidy: "ask"` agents) |
| `pine storage clear <agent> caches\|temp\|trash\|designs` | Immediately empty one category for an idle agent (clearing `designs` also resets open canvas design state while keeping browser pins/selection) |
| `pine storage fold <folder>` | Commit open changes on `pine/<name>`, remove folder, keep branch |
| `pine storage discard <folder>` | Delete abandoned worktree folder and its branch permanently |
| **Settings > Storage** (Pine app) | Usage overview, **Tidy now**, **Review workspaces**, per-agent **Clear**, **Trash** viewer, and **Cleanup rules** |

## Workspace tidying lifecycle

Under `cleanup.tidy: "auto"`, a workspace file moves to permanent deletion only after passing every gate in order:

1. **Always-kept check**: Not a built-in agent file (`AGENTS.md`, `SOUL.md`, `TOOLS.md`, `MEMORY.md`), not a skill folder, not in `cleanup.protect`, not marked `keep`, `tidy` is not `off`, and the agent is not actively running.
2. **Agent release**: The agent marked it `remove` via `release_files` in an untainted conversation (releases from tainted-only conversations require owner confirmation).
3. **Conversation consensus**: Every kept owner conversation that mentioned the file in a tool call or answer also released it (asked via ephemeral copy; re-using the file afterwards revokes its release; any `keep` blocks removal).
4. **Main-agent selection**: Main agent names the exact path in `clean_workspace` (`tidy: "ask"` prompts the owner with sizes here). Released folders are checked per file: old unused files go while newer, protected, kept, or memory-referenced files inside stay.
5. **Idle & unreferenced check**: Untouched for at least `cleanup.idleDays` (default `14`) and unreferenced by `MEMORY.md`, instructions, or schedules. Usage is the latest of: file `mtime`, OS `atime` (ignoring bulk scans like backups/indexers; Linux updates ~daily, macOS only first read after write, some volumes disable it), and last mention in kept transcripts (newest 64 MB; generic nested filenames like `index.html` or `output.json` match by relative path; sub-agents and deleted threads leave no trace). Reading a file during its own review run does not count as use.
6. **Trash (`~/.pine/trash/<agent>/<path>`)**: Moved via folder-scoped `helperArgv()` sandbox (collisions numbered like `file 2.png`; timestamps and original paths stored in `data/trash.json`). Skipped when `trashDays: 0`.
7. **Permanent deletion**: Removed from trash on the next periodic tidy pass after `cleanup.trashDays` (default `7`), or immediately via `pine storage clear <agent> trash` / **Settings > Storage > Trash**.

**Shortcuts that skip gates 2–5**: `cleanup.folders` (age-swept directly during periodic tidy, respecting `protect` and skill folders) and explicit `cleanup` with `remove` or `clean_workspace` with `ask: true` (still go to trash unless `trashDays: 0`).

### Weekly and on-demand reviews

pine checks at startup and every hour whether `cleanup.reviewDays` (default `7`, `0` = off) have elapsed since the last review. Unattended weekly reviews only inspect `tidy: "auto"` agents that have files older than `idleDays` outside built-in, protected, and age-swept paths; if none qualify, no model runs. Every removal is logged and recorded as a main-agent task (`pine tasks`). Attended reviews (`pine storage review`, app **Review workspaces**, or asking the main agent with `cleanup` `review`) also inspect `tidy: "ask"` agents, support `dry: true` and one-off `days`, and report why skipped agents were omitted.

### Pine's trash

In **Settings > Storage > Trash**:
- **Inspect** files read-only (text, code, images, audio, video; secret values stay masked) or open `~/.pine/trash`.
- **Put back** restores to the original workspace path (refuses to overwrite existing files) and automatically marks the item `keep`.
- **Delete…** / **Delete all…** permanently deletes selected or all items after confirmation.

Renaming an agent moves its trash folder and metadata; removing an agent deletes its trash (unless `keep_files` is set).

## Abandoned worktrees

- Removing a conversation deletes any merged, clean worktree (and clean merged sub-task worktrees) immediately. Unmerged/dirty worktrees stay and notify you once.
- Tidy removes a clean checkout as merged only if it's on `pine/<name>` and pine can [verify the merge](coding.md#a-worktree-for-a-conversation). Cleanup skips checkouts with `assume-unchanged` or `skip-worktree` flags because Git can hide edits to those files. If the folder is missing, pine keeps unmerged branches and preserves Git's worktree registration if it may hold staged changes or a detached commit.
- After `cleanup.worktreeDays` (default `7`), pine tries to fold remaining worktrees: commit changes, skip untracked symlinks, remove the folder and keep the branch. If you checked out another branch, switch back to `pine/<name>` before folding. Pine saves a detached `HEAD` only if it can fast-forward `pine/<name>` to it. Otherwise, merge the detached commits first.
- Folding stops before staging anything if there's an unresolved conflict, if you edited a file after staging it, or if you recreated a file after staging its deletion. Resolve conflicts and commit the versions you want to keep, then try again.
- Open sub-task worktrees (`subagent`/`delegate`) don't auto-commit while their parent conversation exists. The agent can remove them with `remove_worktree`. Tidy can remove a clean one once its new commits have merged. If you delete the parent conversation, abandoned-worktree rules apply.
- Foreign worktrees under `.pine/worktrees/` (from another pine instance or older version) are listed in `storage` but never auto-removed. Legacy unowned sub-agent worktrees fold on startup; merged `pine/<name>-sub` branches are deleted.

## Never removed automatically

- Protected paths (`cleanup.protect`), agent own files (`AGENTS.md`, `SOUL.md`, `TOOLS.md`, `MEMORY.md`), and skill folders.
- Unreleased or recently used workspace files (outside `cleanup.folders`).
- Anything in an owner-opened conversation folder.
- Unmerged commits in worktrees (folding preserves the branch).
- System `/tmp` files written under `sandbox.sharedTmp`.

## Troubleshooting

| Symptom | Fix |
|---|---|
| Conversation vanished | Exceeded `cleanup.conversationDays` (or `cleanup.archiveDays` in Archive). Pin or place important threads in a custom zone, or raise the limit. |
| Packages re-download repeatedly | Agent caches exceed `cleanup.cacheMb`; raise it for that agent. |
| Needed workspace file was trashed | Restore via **Settings > Storage > Trash > Put back** (marks `keep` automatically). If moved manually from `~/.pine/trash/<agent>/`, call `release_files` with `keep` or note it in `MEMORY.md`. |
| Nothing gets tidied from a workspace | Agent has not released files, or `cleanup.tidy` is `ask`/`off`. Ask main agent to run a review to see why each file stayed. |
| Released files stayed | Newer than `cleanup.idleDays`. Ask main agent for `clean_workspace` with `ask: true` or a one-off `days` override. |
| `clean_workspace` rejects a path | Must match exact workspace-relative path from `workspace_files`. |
| Sub-agent steps unavailable | Exceeded `cleanup.runDays`; the final reply remains in the conversation. |
