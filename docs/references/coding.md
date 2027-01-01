# Working on code

A conversation can work in a **folder** or a git **worktree**, inspect changes in the **code pane**, run **background commands**, and take turns back with `/undo` (files included).

```bash
cd ~/dev/shop
pine .
```

## A folder for a conversation

Gives the agent's shell and file tools that directory as their starting cwd alongside its workspace. The folder's `AGENTS.md` or `CLAUDE.md` also load as instructions.

Sandbox rules do not change (`safe`/`manual` keep home and network closed; `auto`/`bypass` reach your account). The folder covers this conversation, its sub-agents, and threadless `delegate` tasks, persisting across restarts and renames until closed or deleted.

| How | Effect |
|---|---|
| `pine .`, `pine <folder>` | Opens the TUI on the main agent's conversation for that folder (existing or new) |
| `/folder <path>`, `/folder none` | Sets or closes the conversation's folder (`off` and `-` also close it; `/folder` alone opens the picker) |
| Bottom bar folder button | Switches folders; includes "Pick a folder …" on macOS |
| Drag a folder onto the terminal | Sets the active conversation's folder (dropping a file attaches it) |
| Pine app header | Opens or switches the folder ([desktop.md](desktop.md)) |

Only you can open a folder (no agent tool). Outside `bypass` mode, pine refuses folders that are, contain, or lie inside pine's home (including `~`), pine's own code, or another agent's workspace, and blocks changes while busy or in a worktree. In `bypass` mode, any existing folder (including pine's own code and `~/.pine`) can be opened; folders overlapping pine's snapshot store skip undo snapshots. For a permanent project folder, set `workspace` in `agent.json` ([agents.md](agents.md#workspaces)).

## A worktree for a conversation

Parallel conversations or sub-agents in one repo overwrite each other's files and collide on `/undo`. A **worktree** gives each its own locked checkout at `.pine/worktrees/<name>` (ignored via `.pine/.gitignore`) on branch `pine/<name>` from `HEAD`. Uncommitted edits stay in the main folder; the conversation starts in the matching subfolder.

Names sanitize to `[A-Za-z0-9._-]`: repeated dots collapse to `.`, leading/trailing `.`/`-` and trailing `.lock` strip, max 40 chars (fallback `work`), and collisions append `-2`, `-3`, …

| Entry point | Behaviour |
|---|---|
| `/worktree [name]` | Moves this conversation into a new worktree. Inside one, opens the menu: merge, squash, update, ask the agent to commit, discard. Bottom bar shows `⎇ pine/<name>`; code pane shows ahead/behind counts |
| `/new --worktree [name]`, `/branch --worktree [name]` | New conversation or branch ([agents.md](agents.md#branching-a-conversation)) in a worktree. TUI also accepts `-w` |
| `pine <folder> --worktree [name]` | Opens a new conversation in a worktree of `<folder>` (also with `pine --ssh <host> <folder> --worktree [name]`). Requires `<folder>` and long `--worktree` (not `-w`) |
| `.worktreeinclude` | Repo-root file using `.gitignore` syntax. Ignored regular files matched by it (e.g. `.env`) are copied into new worktrees (no tracked files or symlinks; max 200 files, 1 MB each). Ignored whole directories (e.g. `node_modules/`, `.venv/`) are symlinked into the worktree (max 20, never outside the repo) and opened read-only in its sandbox; if `.gitignore` uses a trailing slash, pine adds `/<path>` to `.git/info/exclude` so git does not flag the symlink as untracked |
| `worktree` on `subagent` / `delegate` | Owner conversations with a folder only. `true`: fresh worktree per task (`pine/<conversation>-sub`, `-sub-2`, …). `"<name>"` (single task) or `["a", "b"]` (one distinct name per task, in `ids` order first, then `tasks` order): creates named worktrees or re-enters existing open sub-task worktrees owned by this conversation. `stages` only allows `true`. On `subagent` requires waiting (`wait !== false`); on `delegate` requires no `thread`, and with `wait: false` the worktree is settled when the task ends and its status goes with the answer. Works with `pool`, `note`, `check`, `verify`, and `stages` (`check` inspects the checked task's worktree). At task completion, pine removes only new, untouched worktrees it can verify are merged. Worktrees with edits or a moved `HEAD` stay open with no auto-commit |
| `remove_worktree` | Lists open sub-task worktrees of this conversation when `name` is omitted (handle, branch/HEAD, path, commits, dirty count, busy flag). With `name` (handle, `pine/<name>`, or path), removes the folder and branch (`keepBranch: true` keeps the branch). Never touches a conversation's own worktree |

The Pine app exposes the same worktree actions ([desktop.md](desktop.md)). Only you create, merge, update, or discard a conversation's own worktree; agents only manage sub-task worktrees for their conversation.

### Merging, updating, discarding

| Action | Behaviour |
|---|---|
| Merge | Brings worktree commits into the base branch (fast-forward if possible, else a merge commit via `git merge-tree --write-tree`, which requires **git 2.38+**). Uncommitted files block the merge; pine offers to ask the agent to commit first |
| Squash | Same as Merge, written as a single commit |
| Update | Merges new commits from the base branch into the worktree (fetching first when the base is a remote-tracking ref like `origin/next`). Aborts cleanly on conflict so nothing stays dirty; ask the agent to merge the base and resolve it |
| Discard | Deletes the worktree folder and branch (`keepBranch` keeps the branch). Asks first if work is unmerged or uncommitted |

On conflict nothing changes and pine lists conflicting files. If the base branch is checked out, git fast-forwards it (refusing to overwrite local edits) and waits while a conversation works there. Detached `HEAD` bases cannot merge via pine.

If you squash or rebase a branch elsewhere, pine looks for its changes on the base branch or its remote-tracking branch. A squash must match the branch's combined changes in one commit. For a rebase, the commits must match in order, with no gaps. Pine compares paths, contents and file modes before and after each change. Whitespace counts. If pine can't verify a match, it keeps the branch. The sidebar can also show a merged GitHub pull request, but cleanup doesn't rely on that badge.

Worktrees survive renames and resets. Deleting a conversation removes a worktree only if it's clean and pine can verify that the checked-out tip of `pine/<name>` has merged. Orphans appear in `pine storage`, `pine check` (daemon running), and `GET /worktrees`. Pine removes them once clean and merged or tries to fold them after `cleanup.worktreeDays` (default 7 days). See [abandoned worktrees](cleanup.md#abandoned-worktrees) for `pine storage fold <path>`, `pine storage discard <path>` and what happens if the folder is missing.

### Worktree limits

- Merging and updating run git with hooks, filters (`cat`), merge drivers (`false`), and GPG signing disabled: Git LFS files land as pointers, custom merge drivers surface as conflicts, and commits are unsigned.
- Ignored dependency directories (`node_modules`) are not copied. Add `node_modules/` to `.worktreeinclude` to symlink them read-only, or install inside the worktree.
- Non-git tools (watchers, test runners) may scan `.pine/worktrees`; exclude `.pine` in their config.
- Repositories with no commits, bare repos, or repos made with `--separate-git-dir` cannot use worktrees.
- In unsandboxed modes (`auto`, `bypass`), worktrees isolate conversations only by starting directory ([security.md](security.md)).

## The code pane

Open with `▤ code` in the tab bar, `ctrl+g`, or `/code`. It takes half the terminal (44–96 columns) at 100 columns or wider, or the full width below 100 columns. It refreshes after each tool call; `↻` refreshes manually, `×` or `/code off` closes it.

| View | Command | Shows | On click |
|---|---|---|---|
| **Changes** | `/code changes` | Files differing from `HEAD` (`M`, `A`, `D`, `R`, `+` in TUI; raw `?` in `/view/changes`) with line counts | File diff |
| **Last message** | `/code turn` | Changes made by your last message (what `/undo` restores) | File diff |
| **Files** | `/code files` | Folder tree (omits `.git` and `.DS_Store`; skips links leading outside) | File text or image |
| **Output** | `/code output` | Tool calls from the last 8 top-level messages, newest first | Full tool output |
| **Running** | `/code running` | Programs and background commands running for this conversation, with ports | `■ stop` ends immediately |
| **Board** | `/code board`, `/board` | Up to 6 boards total (conversation's board first, then named boards it can use; last 200 tasks and 12 unattached notes each) ([boards.md](boards.md)) | Full task details |

Aside from `■ stop`, the pane is strictly read-only, runs no project code, and sends nothing to a model. Caps: 256 KB per file preview, 200,000 characters per diff, 200,000 characters and 4,000 lines per tool output, 300 changed files, 500 entries per directory. Binary files show size only.

## Commands in the background

Waiting shell commands default to 300 s when `timeout` is omitted and stop at `bashTimeoutSec` (default 900 s). On Unix, stdout and stderr go to a file so background jobs keep running without SIGPIPE, progress bars collapse carriage returns, and long output keeps one-third head and two-thirds tail with the full log saved under `sandbox/<agent>/tmp/bash-output/` (aged out by `cleanup.scratchDays`). On timeout, only foreground processes stop; interactive conversations hint `background: true`, while unattended or single runs hint a larger `timeout` or a detached command. For builds, test suites, installs, or dev servers in interactive conversations, the agent passes `background: true` and keeps working; pine notifies the conversation when commands finish.

| Name | Behaviour |
|---|---|
| `background` | `bash` parameter. `true` starts the command in the conversation's sandbox and folder with no time limit, returning its id and log path immediately (omitted and refused on outside, single, and unattended runs) |
| `timeout` | `bash` parameter (seconds; defaults to `min(300, bashTimeoutSec)`, capped at `bashTimeoutSec`). On timeout, only foreground processes stop |
| `stop_program` | Stops a background command or left-running program by id; lists running ones when called without an id |

- Logs go to `sandbox/<agent>/tmp/background/<token>.log` (agent-readable). Finished logs age out after `cleanup.scratchDays` (default 7 days); active logs stay.
- **Board claims & zero-token live progress**: if the conversation holds claimed board task(s), claims stay held while `background: true` commands are running and hand off to the wake turn when they finish. Background commands receive `PINE_BOARD_TASK`/`PINE_BOARD_ID` when holding a task and can emit live progress without waking the model via OSC `9;4` sequences or `PINE_PROGRESS <json>` lines on stdout/stderr ([boards.md](boards.md)).
- On exit, pine posts a system notice (id, command, exit status, duration, tail lines; exits within 300 ms share one notice; inherits start-time taint).
- `■ stop` ends it immediately (no confirmation dialog) and notifies the agent. A finished command with surviving children moves to **Running**.
- Resetting/deleting stops commands silently. After a daemon restart, pine re-adopts live ones and reports ones that finished meanwhile.

Max 8 per conversation; sub-agents can start them. Refused for outside events, unattended runs, threadless single runs (`new`, threadless `delegate`), and tainted Linux conversations ([security.md](security.md)).

## What an agent left running

If a command starts a background process (e.g. `npm run dev &`) and exits, pine detects the surviving processes by process group on macOS/Linux (`ps` + `lsof`/`ss`) or by `PINE_GROUP` PEB tracking + its Win32 helper on Windows:

- **Running** in the code pane lists each group with listening TCP ports. `■ stop` ends it immediately with no confirmation dialog (`SIGTERM` then `SIGKILL` after 2 s on Unix; immediate process-tree termination on Windows).
- The agent sees active programs and ports in its next `<pine-note>` and stops them with `stop_program`.
- The status line displays active programs while idle.
- Resetting or removing the conversation stops them. Quitting pine and `/undo` leave them running, and pine re-lists them after restart.

Programs that detach into a new session are not tracked. Inside the Linux sandbox, nothing outlives its command—use `background: true`. Sandboxed (`safe`, `manual`) servers cannot bind ports reachable from outside without `request_access` (`network: true`, holds for the conversation) or `sandbox.network: true` in `agent.json` ([configuration.md](configuration.md)). `auto` and `bypass` need neither.

## Taking a message back

`/undo` reverts your last typed message: pine cancels its active work (including sub-agents and delegated tasks), restores changed files in the folder (or workspace), rewinds the conversation, restores prior taint/grants, and puts the message text back in the input box.

To jump back several turns at once, click the rewind button under an earlier message in the Pine app (or pass `to` to `POST /agents/<id>/undo`). pine undoes that message and every later one newest-first; `/redo` restores them one at a time, starting with the target message.

| Command | Behaviour |
|---|---|
| `/undo` | Reverts your last message, its work, and its file changes (keeps last 40 turns) |
| `/redo` | Re-applies the last `/undo`, one message at a time, until a new message is sent (keeps last 20 undone messages) |
| `/code turn` | Lists files changed by your last message (what `/undo` restores) |

### What is restored, and what is not

pine snapshots the folder into bare git repositories under `data/snapshots/` before a turn's first tool call and after its work ends—never touching your `.git` directory or history, and working on non-git folders too. Only files that changed during the turn are reverted, so your own edits elsewhere remain intact.

Not restored:
- Ignored files (`.gitignore` and `.git/info/exclude`, never your global gitignore) and files over **2 MB** (skipped and listed in `left`).
- Nested git repositories (submodules, inner clones).
- Turns where recording failed: > 50,000 new/changed files, > 512 MB new/changed data, > 1,000 skipped large files, or an excluded filename containing a newline (the conversation still rewinds).
- Changes outside the folder, commits/branches in `.git`, outbound requests/messages, or pine config changes (sources, schedules, MCP servers, skills).

An undo also reverts `"always"` approvals, `request_access` grants, and the outside-content mark added by that turn; `/redo` restores them.

Only you can undo (UI or control API), and only your own typed messages (not steered messages or outside runs). A pending message is withdrawn immediately without entering the redo stack. File recording requires git and a sandbox (macOS, or Linux with bubblewrap); without them only the conversation rewinds. Snapshot garbage collection runs at most once per day per folder (`git gc --prune=3.days.ago`), deleting directories for missing or unreferenced folders after 1 day idle.

## Safety

Code-pane git calls run in a read-only, network-free sandbox with hooks, diff drivers, and fsmonitor off; symlinks pointing outside the folder are ignored. Undo writes through git in a sandbox restricted to the target folder and `data/snapshots/`, with global/system git config, hooks, filters, and attributes disabled, and never writes through symlinks. Outside events run in the agent's workspace, never in an opened folder ([security.md](security.md)).

An opened folder's `AGENTS.md`/`CLAUDE.md` act as agent instructions, and `.git/hooks` / `.git/config` execute when you run git: only open folders you trust. After outside content, file tools cannot modify instruction or git hook/config files; in `safe`/`manual` neither can bash, and in `auto` bash commands naming hooks or `.git/config` prompt for approval.

## Control API details

Full route list in [api.md](api.md). Key coding endpoints:

| Endpoint | Behaviour |
|---|---|
| `GET /agents/<id>/view/changes?session=` | Working-tree diff summary against `HEAD` (up to 300 files). Raw status codes: `M`, `A`, `D`, `R`, `?` (untracked) |
| `GET /agents/<id>/view/changes?session=&range=base`, `/view/diff?session=&path=&range=base` | Worktree conversations only: files and diff from where the branch left its base (closest merge-base of `HEAD` with the base branch, its upstream, `origin/<base>` and every remote's default branch), committed and uncommitted; renames show as `D` + `A`; a conversation in a subfolder lists only that folder. Answer adds `since: { base, sha }`. 404 outside a worktree; any other `range` is 400 |
| `POST /agents/<id>/view/write` `{ session?, path, text }` | Writes a file atomically via a folder-only sandboxed helper: max **32 MB**, parent folder must exist, preserves file mode, refuses paths/symlinks escaping the folder and systems without a sandbox |
| `POST /agents/<id>/view/files` `{ session?, op, path?, to?, paths?, into? }` | File-tree operations (`folder`, `file`, `rename`, `copy`, `move`, `delete`; up to 1,000 paths per batch). Copies pick a free name; symlinks act as links; `AGENTS.md`, `SOUL.md`, `TOOLS.md`, and `MEMORY.md` in an agent's workspace cannot be deleted, moved, or renamed |
| `POST /agents/<id>/undo` `{ session, to? }`, `POST /agents/<id>/redo` `{ session }` | Rewinds one message or down to message `to` (`taken` counts undone messages; `withdrawn` returns any later pending messages). Returns `prompt`, optional `quotes` (`{ text, source?, reply? }`, max 20 quotes of 10,000 chars, `source` optional: `"letter" \| "welcome" \| { task, part }`), optional `references` (`{ agent, session, title?, group?, last? }`, max 10) and `body`, `restored` (`root`, `changed`, `removed`, `back`, first 20 `files`, `left`), `note`, `stopped`, `waiting`, `redo`, and `more` |
