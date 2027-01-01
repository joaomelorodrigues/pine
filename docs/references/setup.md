# Setup by asking an agent

Agents configure pine through validated setup tools rather than editing config files (which stay closed outside `bypass` mode). Each tool checks inputs, asks confirmation where required, writes only its entries, and cleans them up on removal. Hand edits ([configuration.md](configuration.md)) and CLI commands ([commands.md](commands.md)) remain available.

## Who can set up what

| Resource | One conversation (`local`) | One agent (`agent`) | All agents (`global`) |
|---|---|---|---|
| Event source, subscription, schedule, MCP server, skill | Any agent | Any agent (when asked) | Main agent only |
| Own background notifications (`set_notifications`) | — | Any agent (for itself) | — |
| Any of the above + `cleanup` for another agent | Main agent only (`agent`, `conversation`) | Main agent only (`agent`) | — |
| Route (`add_route`, `remove_route`) | — | Any agent (own routes only) | Main agent only |
| Agents, settings, source types, extensions, models/servers, decision models, sign-ins, conversation admin, `storage`, `workspace_files`, `clean_workspace` | — | — | Main agent only |

The **main agent** is `main` in `pine.json`, falling back to `main`, else the first configured agent. Setup and listing tools exist only in owner conversations, never in sub-agents or untrusted runs (such as webhooks).

## Three scopes

| Scope | Who gets it | Lifetime |
|---|---|---|
| `local` | This conversation and its sub-agents (default) | Until conversation removal; subscriptions also end on tab close or `/reset` |
| `agent` | Every conversation of the agent (subscriptions wake `main`, or a fresh session if `fresh: true`) | Until removed |
| `global` | Every agent (main agent only) | Until removed |

Requests default to `local`; wider scopes need explicit owner intent ("as an agent", "always", "for all agents"). In `main`, `local` and `agent` are identical. Deleting a conversation removes its `local` sources, subscriptions, schedules, MCP servers, and skills; renaming keeps them.

## What you are asked

Plan mode blocks all setup mutations and `workspace_files` with `ask: true`; read-only/listing tools still run. See [security.md](security.md) for mode and gate rules.

| When pine asks | Tools and conditions |
|---|---|
| **Always (including `bypass`, only when secrets/answers are needed)** | Every secret-input dialog (`add_source` required/`ask` secrets, `add_mcp_server` `secrets`, `add_decision_model` `url` + `key: true`, `add_model_server` API key dialog when locked, keyed `sign_in`) and interactive `sign_in` OAuth/token prompts |
| **`auto`** | Routine setup runs without confirmation. See [which changes still require approval](security.md#routine-setup-vs-high-risk-confirms). |
| **`safe` and `manual`** | `remove_agent`; `add_source_type`, `remove_source_type`; `add_extension`, `update_extension`, `remove_extension`; `sign_out`, `sign_in` / `sign_in_mcp_server` pre-confirmation; `cleanup` shortening retention or dropping protection; `clean_workspace` (`tidy: "ask"`, `ask: true`, or `days < idleDays`); `board_remove` on an `agent`/`global` board; `add_mcp_server` (no secrets); `add_source` (no secrets) when opening an outside folder, connection, or port, or with `own: true`, `scope: "global"`, or `manual`; `subscribe` (`global`, `agent` from non-main conversation, or `manual`); `add_schedule` and managed `add_skill` (`global`, `agent` from non-main, or `manual`); `add_skill` and `remove_skill` with `folder`; `remove_source`, `remove_mcp_server`, `remove_schedule`, managed `remove_skill` (non-local or non-main `agent` scope, or `manual`); main agent's `remove_*` and `unsubscribe` for another agent/conversation (`agent`/`conversation`); `create_agent`, `update_agent`, `rename_agent`, `set_setting`; `add_route`, `remove_route`, `add_decision_model` (no `key`), `remove_decision_model`; `add_model_server` (address check), `remove_model_server`, `add_model`, `configure_model`, `remove_model`; `remove_conversation`; `set_conversation` only in `manual` or when closing a non-main tab with conversation-scoped subscriptions; `set_notifications` (`manual`); `cleanup` `now` (`manual`) and `remove` (`manual` or `trashDays: 0`); `request_access` (sandboxed modes) |
| **`manual` mode only** | Own `unsubscribe`; own-conversation `subscribe`; `board_remove` on a `local` board |
| **Never** | Listing/read-only tools (`sources`, `schedules`, `mcp_servers`, `skills`, `models`, `agents`, `settings`, `routes`, `extensions`, `storage`, `conversations`, `read_conversation`, `boards`, `board_read`, read-only `cleanup`, read-only `set_notifications`, `workspace_files` without `ask: true`, `stop_program`, `remove_worktree` without `name`); own-conversation (or `main`) `add_source` (in-workspace), `add_schedule`, managed `add_skill`, and removals; non-`manual` `set_notifications`; `set_conversation` pin/open/rename/subscription-free close outside `manual`; `cleanup` lengthening retention or adding `protect`; `clean_workspace` under `tidy: "auto"` with `days >= idleDays` |

## Agents

Main agent only; changes roll back if pine's config loader rejects them.

- **Create (`create_agent`):** `id` (`^[a-z][a-z0-9_-]{1,30}$`, 2–31 chars starting with a lowercase letter), `instructions` (first paragraph = delegation purpose), optional `model`, `tools` (default all 7 built-ins), `color`, `notify` (default `true`; pass `false` for autonomous/background agents that notify via another channel or run silently on events/schedules). Opens a tab immediately with no MCP servers or sources ([agents.md](agents.md)). Sub-agents use `subagent`, not `create_agent`.
- **Update (`update_agent`):** updates only given fields below; warns when widening access (`auto`, `bypass`, `network`, `listen`). Refuses pine's home, pine's code, and other agents' workspaces. Applies next message; CLI: `pine agent update <id>`. Any agent can also toggle its own `notify` setting via `set_notifications` ([agents.md](agents.md#background-notifications)).
- **Rename the id (`rename_agent`):** (for what an agent is called on screen, set `name` with `update_agent`.) Moves folder, conversations, routes, source/schedule topics (`source/<name>@<new-id>/...`), webhooks (`/hook/<name>@<new-id>`), `delegates`, all-agent lists, `main` in `pine.json`, `.env` secrets, boards, tasks, and KV state. Refused while busy, with running programs, or for `main` itself (use Settings > Agents or `pine agent rename <id> <new-id>`). The same agent keeps admin rights even if `main` was unset. `AGENTS.md` and event log text stay untouched.
- **Remove (`remove_agent`):** stops work; removes conversations, sources, MCP servers, schedules, skills, designs, boards/tasks/KV, routes (`agent`, `of`, `run.agent`), `.env` secrets, and references; deletes `agents/<id>`, `sandbox/<id>`, `trash/<id>`. `keep_files: true` moves `agents/<id>` to `removed/<id>-<time>`. External workspaces and event log stay. Main cannot remove itself (`pine agent remove <id>`).
- **Act for another agent:** main can pass `agent` (and optional `conversation`) to `cleanup`, `sources`, `subscribe`, `unsubscribe`, `add_source`, `remove_source`, `mcp_servers`, `add_mcp_server`, `remove_mcp_server`, `schedules`, `add_schedule`, `remove_schedule`, `skills`, `add_skill`, and `remove_skill`. Calls follow target rules; removals and `unsubscribe` ask outside `bypass`.

### `update_agent` fields

| Field | Values and behavior |
|---|---|
| `name` | What the agent is called on screen (`"Pine Bot"`): up to 40 characters, capitals, spaces, accents and emoji allowed, not what another agent goes by; `"none"` shows the id again. The id, folder and conversations stay. Main can name itself |
| `color` | `#rrggbb` or `"none"` |
| `initials` | 1–2 avatar characters in Pine app, or `"none"` |
| `shape` | Avatar shape in Pine app: `pine`, `acorn`, `mushroom`, `leaf`, `owl`, `sprout`, `log`, `stone`, `mountain`, `cabin`, `cat`, `dog`, `bunny`, `bear`, `mouse`, `fox`, `frog`, `fish`, `bird`, `hedgehog`, `circle`, `triangle`, `diamond`, `squircle`, `capsule`, `hexagon`, `pebble`, `cloud`, `droplet`, `ghost`, `spark`, `pentagon`, `octopus`, `flower`, or `"none"`. Wins over `initials` |
| `material` | How the avatar is drawn: `flat`, `plush`, `sticker`, `matrix`, or `"none"` (flat) |
| `expression` | Its resting face: `natural`, `focus`, `curious`, `unsure`, `smile`, `surprise`, `concern`, `firm`, `drowsy`, or `"none"` |
| `scroll` | `top` (default, message moves to top), `follow`, or `"default"` |
| `notify` | Boolean; whether UIs send unfocused/background notifications for this agent (default `true`; `false` for autonomous/background agents with their own channel or silent scheduled/event work) |
| `instructions` | Full replacement for `AGENTS.md` (read with `agents` first; non-empty) |
| `soul` | Full replacement for `SOUL.md` (non-empty) |
| `tooling` | Full replacement for agent's `TOOLS.md`; empty clears it |
| `model` | `provider/model` or `"default"` |
| `thinking` | `off`, `minimal`, `low`, `medium`, `high`, `xhigh`, `max` |
| `mode` | `auto`, `safe`, `manual`, `bypass`, `plan`, or `"default"` to inherit `defaults.mode` (`auto` if unset). Outside `bypass`, pine asks before switching an agent to `bypass`, even by inheritance ([security.md](security.md)). |
| `tools` | Full comma-separated list from `read, bash, edit, write, grep, find, ls` |
| `delegates` | Full comma-separated agent ids (`*` = all except `main`) |
| `network` | Boolean; shell network access in sandbox |
| `read` | Array of full paths outside workspace to allow reading |
| `write` | Array of full paths outside workspace to allow reading and writing |
| `forget` | Array of full paths to drop from `read`/`write` |
| `listen` | Comma-separated external/webhook topic patterns (`+`/`#`) for own routes, or `"none"` ([events.md](events.md)) |
| `standardSkills` | `on`, `off`, or `"default"` (load `~/.agents/skills` and project `.agents/skills` / `.claude/skills`) |
| `subagentWait` | `agent`, `always`, `never`, or `"default"` (maps to `subagents.wait`) |

## pine's settings

`settings` lists all keys `set_setting` accepts; `"default"` removes the override. Changes apply live unless marked *(restart)*; *(warns)* flags relaxed safeguards in the dialog. Defaults and bounds: [configuration.md](configuration.md).

| Setting | Meaning |
|---|---|
| `defaults.model` | Default `provider/model` for agents without one |
| `defaults.thinking` | Default reasoning level (`off`–`max`) |
| `defaults.mode` | Default mode for owner chats. Outside `bypass`, pine asks before setting `auto` or `bypass`. This includes resetting `safe`, `manual` or `plan` to `"default"`, which restores `auto` *(warns)*. |
| `defaults.judge` | Model for `/goal` judge (unset: agent's own) |
| `defaults.checker` | Model for `/swarm` answer checker (unset: agent's own) |
| `defaults.introduce` | Boolean; agents introduce themselves on first reply |
| `defaults.replySuggestions` | Boolean; show agent-suggested follow-up replies as Tab-acceptable ghost text in the composer (default `true`) |
| `defaults.chatTitles` | Boolean; name chats by what they are about instead of by the first message (default `true`; one small extra model request per chat; the title then stays) |
| `defaults.titleModel` | Model that writes chat titles, as `provider/id`, or `default` for the chat's own |
| `defaults.browser` | `pine` (isolated built-in) or `chrome` (owner's Chrome/Brave/Edge via extension) *(warns)* ([mcp.md](mcp.md)) |
| `defaults.closeBrowserTabs` | Boolean; close the tabs agents opened in the owner's own browser once they are done (default `true`) ([mcp.md](mcp.md)) |
| `defaults.search` | Default web search: `brave`, `keenable`, `duckduckgo` (unset: keyed Brave -> keyed Keenable -> DuckDuckGo) ([mcp.md](mcp.md)) |
| `defaults.standardSkills` | Boolean; load read-only skills from `~/.agents/skills` and opened-folder `.agents/skills` / `.claude/skills` (default `false`) |
| `defaults.subagentWait` | `agent`, `always`, or `never` (overridden by `subagents.wait`) |
| `defaults.bashTimeoutSec` | Max shell command duration in seconds *(restart)* |
| `defaults.taskTimeoutSec` | Max idle seconds with no task activity (`0` = off) *(restart)* |
| `limits.maxConcurrentRuns` | Max active agents and sub-agents across all conversations |
| `limits.maxSubagents` | Max parallel sub-agents per conversation |
| `limits.maxPoolTasks` | Max tasks per sub-agent pool batch |
| `limits.maxDownloadMb` | Max `download` size in MB |
| `cleanup.conversationDays` | Days before inactive non-pinned conversations are removed (`0` = never) ([cleanup.md](cleanup.md)) |
| `cleanup.runDays` | Days to keep finished sub-agent/delegated logs (`0` = never) |
| `cleanup.scratchDays` | Days to keep temp files (`0` = never) |
| `cleanup.cacheMb` | Max MB for package caches (`0` = unlimited) |
| `cleanup.trashDays` | Days tidied files stay in `~/.pine/trash/<agent>` (`0` = delete immediately) |
| `cleanup.tidy` | Workspace tidying: `auto`, `ask`, or `off` |
| `cleanup.idleDays` | Days a released file must sit unused before `auto` tidy removes it (`0` = no wait) |
| `cleanup.reviewDays` | Days between automatic workspace reviews (`0` = never) |
| `cleanup.receivedDays` | Days to keep incoming event-source files (`0` = never) |
| `cleanup.designDays` | Days before untouched design workspaces are removed (`0` = never) |
| `cleanup.worktreeDays` | Days before abandoned git worktrees are folded (`0` = manual only) |
| `cleanup.eventDays` | Days of event log, tool media, and reset backups to keep |
| `cleanup.logMb` | Max pine log size in MB |
| `cleanup.artifactsMb` | Max staged artifacts disk quota in MB (default `4096`) |
| `security.askAccess` | Boolean; prompt automatically when a sandboxed agent hits a blocked path or network |
| `security.approvalTimeout` | Approval timeout (e.g. `5m`) before auto-denying *(restart)* |
| `ui.theme` | Pine app theme name from `themes/` |
| `ui.view` | Pine app side-panel view name from `views/`, or `off` |
| `ui.messageTimes` | Date and time under every message in the Pine app: `true` or `false` |
| `ui.phoneAlerts` | Phone notifications: `all`, or `important` (only permission requests, questions and errors) |
| `ui.toolCalls` | Live tool-call display: `compact`, `standard`, or `extended` |
| `providers.hidden` | Comma-separated provider ids kept out of model pickers, `/model`, `pine model list`, and `models` (or `none`) |
| `providers.hiddenModels` | Comma-separated models as `provider/model` kept out of model pickers, `/model`, `pine model list`, and `models` (or `none`) |

## Model servers and models

`add_model_server` adds any OpenAI-compatible server (`llama-server`, vLLM, LM Studio, Ollama) under a short name that does not match a built-in provider (`anthropic`, `openai`, ...). Outside `bypass`, pine confirms the address before probing models, context windows, image support, and reasoning support. If locked, a second dialog collects the API key **in every mode (`bypass` included)** and saves it to `.env` as `PINE_MODEL_<NAME>_API_KEY` (rejected keys are dropped). Writes `models.json`; select with `/model <name>/<model>`. CLI: `pine model add <name> <address>` ([configuration.md](configuration.md)).

### A model server on this computer

Pine app **Onboarding** > **A model on this computer** and **Settings > Models > Connect a server** ([desktop.md](desktop.md)) probe only `127.0.0.1` and add nothing until picked:

| Port | Offered as |
|---|---|
| `7464` | **Ping** (reads live models or installed models on disk from `PING_HOME`, `%LOCALAPPDATA%\ping` on Windows, or `~/.ping` on macOS/Linux; works even when Ping is stopped; models default to `1` concurrent run) |
| `8080` | **llama.cpp**, or **Pinecone** if its MCP server also answers on `8090` (picking Pinecone also registers its `pinecone` MCP server globally) |
| `11434` | **Ollama** |
| `1234` | **LM Studio** |

For individual models: `add_model` adds a server model (`server/model`, must be served/aliased) or a post-bundle model on a signed-in provider (`provider/model` + `context`, cloning setup from the closest-named built-in model or `like`). `configure_model` sets `context` (for `llama-server`, `-c / -np`), `max_output` (default ≤ half of context), `pictures`, `reasoning`, and `runs` (1–64 via `limits.models`, `0` resets); built-in provider models accept only `runs`. `remove_model` and `remove_model_server` refuse while in use (by an agent, default, `defaults.judge`, `defaults.checker`, or a route), and `remove_model` refuses a server's last model.

## Routes

Routes in `pine.json` react directly to bus events ([events.md](events.md)). `add_route` validates names, agents, models, JSON, durations, reserved topics, and fixed `ask_questions` (no `{{...}}`) up front; changes apply live. To edit a route, remove and re-add it.

- **Main agent:** any route plus `add_decision_model` / `remove_decision_model` (refused while a route uses it). `trust: "owner"` treats matching events as owner messages (always asks confirmation outside `bypass`).
- **Other agents:** own routes only (`of: <agent>`), listening to their own sources, readable shared state, own tasks/schedules, boards, `pine/started`, and `listen` topics; acting only within themselves; querying existing decision models; never setting `trust`.
- **Hand-edited only:** `reply`, `whenBusy`, `priority`, `key`, and `label` in `pine.json`.

## Conversations and tabs

Every agent (in owner chats, not sub-agents) can list, read, start, and message its own conversations and those of its `delegates` ([agents.md](agents.md)); main sees all agents and manages UI tabs, pins, names, and removals.

- `start_conversation` creates a new persistent conversation with an opening message in the target agent's default workspace, without opening a tab on your screen, and refuses existing or reserved names. `ask_conversation` messages an existing non-`~u`, non-mode-capped (`~`) conversation, keeping its folder/worktree, and refuses missing names. Both block stricter-to-wider mode calls and cap chain depth.
- Names accept spaces and emoji (`conversations` shows display name and key; `name` accepts either). Renaming keeps history, pin, tab, zone, and local setup; renaming `main` sets a display name while keeping key `main`.
- Agent-opened tabs (`set_conversation` with `tab: true`, `main` only) appear behind yours; a new name with `tab: true` opens an empty tab for you to write in. Closing a non-main tab ends its conversation-scoped subscriptions (asking outside `bypass`) while keeping the conversation.
- `read_conversation` omits tool results.
- No tool can rename, close, or remove the active conversation you are in, or set a conversation's folder or goal.

## All tools

Built-in tools (`read`, `bash`, `edit`, `write`, `grep`, `find`, `ls`) are selected via `tools` in `agent.json`. Config updates apply on the next message without restart; after `add_mcp_server`, pine triggers an immediate follow-up turn with the new tools.

### Events and schedules

| Tool | Who | Parameters and behavior |
|---|---|---|
| `sources` | Any | Lists available sources, state, subscriptions, and send/read support |
| `add_source` | Any (main: `global`) | `name`, `type`, `description`, [`options`], [`scope`], [`note`], [`when`], [`throttle` \| `debounce`], [`fresh`], [`own`], [`ask`]. Creates a source ([source-types.md](source-types.md)); with `note` also subscribes. `own: true` trusts events as owner messages; `ask` prompts for optional secrets |
| `subscribe` | Any (main: `global`) | `source`, [`scope`], [`note`], [`when`], [`throttle` \| `debounce`], [`fresh`]. `throttle` default `"10s"` (`"0s"` = every event); `debounce` waits for quiet (exclusive with `throttle`). `fresh: true` starts an `agent`-scoped fresh session per event ([sources.md](sources.md)) |
| `unsubscribe` | Any (main: `global`) | `source`, [`scope`: `local` \| `agent` \| `all` \| `global`]. Ends subscriptions and reports any left |
| `send` | Any | `source`, [`text`], [`file`], [`data`]. Sends via a sending source (Telegram, MQTT); `file` attaches workspace media (images ≤20 MB, video ≤100 MB). Owner Telegram messages never wait for approval |
| `read_source` | Any | `source`, [`data`]. Reads history from a readable source (e.g. Slack). Never asks; output (≤24 KB) taints the conversation |
| `remove_source` | Any (main: `global`) | `name`. Stops and deletes a source, its subscriptions, and granted folder read access |
| `add_source_type` | Main | `name`, `file`. Registers a workspace `.ts` module (≤200 KB) as a daemon source type; pine keeps a copy of the confirmed text ([sources.md](sources.md)) |
| `remove_source_type` | Main | `name`. Deletes an unused registered source type |
| `publish_event` | Any with `publish` | `topic`, [`text`], [`data`]. Publishes on a topic in the agent's `publish` list ([events.md](events.md)) |
| `schedules` | Any | Lists schedules, scope/session, and next fire time |
| `add_schedule` | Any (main: `global`) | `name`, `task`, one of `cron` \| `every` (≥`1m`) \| `at` \| `in` \| `start: true`, [`scope`]. One-shot schedules delete themselves after firing ([events.md](events.md)) |
| `remove_schedule` | Any (main: `global`) | `name`. Ends a schedule |

### Routes, MCP, skills, and extensions

| Tool | Who | Parameters and behavior |
|---|---|---|
| `routes` | Any | Lists all routes (main) or the agent's own routes |
| `add_route` | Any (own) / Main | `name`, `on`, [`when`], [`agent`, `prompt`, `session`], [`set`], [`publish_topic`, `publish_payload`], [`call_prompt`, `call_system`, `call_model`], [`ask_questions`, `ask_data`, `ask_model`], [`run_command`, `run_agent`], [`throttle`], [`debounce`], [`trust`] ([events.md](events.md)) |
| `remove_route` | Any (own) / Main | `name`. Removes a route immediately |
| `add_decision_model` | Main | `name`, (`server` [`model`] or `url` `model` [`local`] [`key`]). Adds Pinecone, `typesafe` Jev (after `sign_in`), or a TypeSafe-compatible URL ([configuration.md](configuration.md)) |
| `remove_decision_model` | Main | `name`. Removes an unused decision model |
| `mcp_servers` | Any | Lists active MCP servers, scope, connection/tool status, and other-conversation servers |
| `add_mcp_server` | Any (main: `global`) | `name`, `url` or `command`, [`secrets`], [`description`], [`scope`]. Remote https URL or local sandboxed command (`secrets` = env var names prompted via dialog). Re-adding a `local` server with `scope: "agent"` promotes it ([mcp.md](mcp.md)) |
| `remove_mcp_server` | Any (main: `global`) | `name`. Removes a server and its tools from the next message |
| `sign_in_mcp_server` | Main | `name`, [`agent`]. Opens remote MCP OAuth sign-in on pine's host browser; same as `pine mcp login <name>` |
| `skills` | Any | Lists active skills, scope, kind, skill folders, and other-conversation skills |
| `add_skill` | Any (main: `global`) | `name`, `description`, `instructions`, [`files`], [`scope`] — writes/replaces a pine-managed read-only skill (copies workspace `files` folder). Or `folder` alone — registers an editable workspace skill folder (agent-scoped only) ([agents.md](agents.md)) |
| `remove_skill` | Any (main: `global`) | `name` (deletes managed skill) or `folder` (unregisters skill folder; files stay) |
| `extensions` | Main | Lists installed pi extensions/packages, versions, and contents |
| `add_extension` | Main | `source` (`npm:...`, `git:...`, `https://...`, or workspace path), [`agent`], [`scripts`]. Pins and installs an extension ([extensions.md](extensions.md)) |
| `update_extension` | Main | `source`, [`agent`]. Updates an extension to latest version/commit |
| `remove_extension` | Main | `source`, [`agent`]. Uninstalls a managed extension |

### Agents, settings, models, sign-in, and cleanup

| Tool | Who | Parameters and behavior |
|---|---|---|
| `agents` | Main | [`id`]. Lists agents with holdings; with `id`, adds workspace, `delegates`, `listen`, and full `AGENTS.md`/`SOUL.md`/`TOOLS.md` |
| `create_agent` | Main | `id`, `instructions`, [`model`], [`tools`], [`color`], [`notify`]. Creates an agent and opens its tab |
| `update_agent` | Main | `id` + any fields in `update_agent` fields table above |
| `rename_agent` | Main | `id`, `to`. Renames an idle agent and updates all references |
| `remove_agent` | Main | `id`, [`keep_files`]. Deletes an agent (`keep_files: true` moves folder to `removed/`) |
| `settings` | Main | Lists all `set_setting` keys with current values and bounds |
| `set_setting` | Main | `key`, `value` (`"default"` clears override). Updates one `pine.json` setting |
| `models` | Any | Lists available `provider/model` entries and capabilities; main also sees unadded/missing server models |
| `add_model_server` | Main | `name`, `url`, [`context`]. Probes and adds a custom OpenAI-compatible server |
| `remove_model_server` | Main | `name`. Removes an unused server and its `.env` key |
| `add_model` | Main | `model`, [`context`], [`like`]. Adds a server model or post-bundle provider model |
| `configure_model` | Main | `model`, [`context`], [`max_output`], [`pictures`], [`reasoning`], [`runs`]. Updates metadata and/or concurrency |
| `remove_model` | Main | `model`. Removes a server model or manually added provider model |
| `sign_in` | Main | `provider`, [`way`: `browser` \| `key`]. Signs into a model provider (`auth.json`), `typesafe`, or web search (`brave`, `keenable` in `.env`); same as `pine login` ([mcp.md](mcp.md)) |
| `sign_out` | Main | `provider`. Removes stored credentials/keys and lists affected agents |
| `cleanup` | Any (main adds `agent`, `review`) | [`conversationDays`], [`runDays`], [`scratchDays`], [`cacheMb`], [`idleDays`], [`trashDays`], [`receivedDays`], [`designDays`], [`tidy`], [`sweep`], [`unsweep`], [`protect`], [`unprotect`], [`now`], [`remove`]; main adds [`review`], [`dry`], [`days`] ([cleanup.md](cleanup.md)) |
| `release_files` | Any | [`remove`], [`keep`]. Marks workspace paths releasable or relied-on for tidying; deletes nothing |
| `set_notifications` | Any | [`enabled`]. Checks or toggles this agent's own unfocused/background notifications (`notify` in `agent.json`; default `true`, set `false` for autonomous/background agents with their own channel or silent scheduled/event work) ([agents.md](agents.md#background-notifications)) |
| `storage` | Main | Reports pine's disk usage, per-agent cleanup rules, and orphan worktrees ([cleanup.md](cleanup.md)) |
| `workspace_files` | Main | [`agent`], [`folder`], [`ask`]. Lists workspace metadata (no reads). `ask: true` asks agent + conversations to classify files (blocked in `plan`). Output taints the conversation |
| `clean_workspace` | Main | [`agent`], `remove`, [`why`], [`ask`], [`dry`], [`days`]. Moves named paths to `~/.pine/trash/<agent>` (or deletes immediately if `trashDays: 0`) ([cleanup.md](cleanup.md)) |

### Conversations, collaboration, and utilities

| Tool | Who | Parameters and behavior |
|---|---|---|
| `conversations` | Any (main: all) | [`agent`]. Lists reachable conversations (pin, zone, archived, tab, activity, folder/worktree, messages, expiry, taint) |
| `read_conversation` | Any (main: all) | `name`, [`agent`], [`last`: 1–30, default 10], [`before`]. Reads messages/answers without tool outputs |
| `start_conversation` | Any (main: all) | `name`, `message`, [`agent`], [`wait`], [`files`]. Starts a new persistent conversation with its first message (no tab opened; fails if name exists) ([agents.md](agents.md)) |
| `ask_conversation` | Any (main: all) | `name`, `message`, [`agent`], [`wait`], [`files`]. Messages an existing conversation and returns its reply (fails if missing) ([agents.md](agents.md)) |
| `set_conversation` | Main | `name`, [`agent`], [`pinned`], [`tab`], [`rename`]. Pins, opens/closes tab (new name + `tab: true` opens an empty tab for the owner), or renames |
| `remove_conversation` | Main | `name`, [`agent`]. Deletes a conversation and its `local` setup |
| `delegate` | Any with `delegates` | `agent`, `task`, [`wait`], [`thread`], [`worktree`], [`files`]. Hands a task and optional file copies to another agent ([agents.md](agents.md)) |
| `give_files` | Any (owner chat, shared room, or delegated/thread) | `files`. In a direct owner chat, registers local files or folders zero-copy as deliverable cards (Show in Finder, folder contents, preview/download); in shared rooms/A2A stages file artifacts; in delegated tasks copies files back to the requesting agent ([agents.md](agents.md)) |
| `subagent` | Any | `tasks` / `stages` / `ids`, [`pool`], [`note`], [`check`], [`verify`], [`model`], [`thinking`], [`worktree`], [`wait`]. Runs parallel sub-agents or board pools ([agents.md](agents.md), [boards.md](boards.md)) |
| `boards` | Any | Lists accessible boards and task/note counts ([boards.md](boards.md)) |
| `board_read` | Any | [`board`], [`id`]. Reads a board or one item in full |
| `board_post` | Any | `text`, `type` (`task` \| `note`), [`board`], [`on`], [`after`], [`scope`]. Posts a task or note |
| `board_claim` | Any | [`id`], [`board`]. Claims a task (or oldest ready task) |
| `board_done` | Any | `id`, [`result`], [`outcome`: `done` \| `failed` \| `blocked` \| `open`]. Settles or returns a task |
| `board_answer` | Any | `id`, `text`, [`all`]. Answers a blocked task and reopens it |
| `board_remove` | Any | [`board`], [`id`]. Deletes an item or board |
| `state_get` | Any with `state.read` | `key`. Reads shared state ([agents.md](agents.md)) |
| `state_set` | Any with `state.write` | `key`, `value`. Writes shared state |
| `events` | Owner runs (not sub-agents) | [`topic`], [`after`], [`trace`], [`limit`] (max 200). Reads visible event history; untrusted events taint ([events.md](events.md)) |
| `question` | Owner chats only | `question`, [`header` ≤12 chars], [`media`: local image/video/audio paths shown as shared reference media above the options (never URLs)], [`options`: ≥2 `{label, description?, media?}` where `media` is a local workspace/designs/folder image, video, or audio path (`image` accepted as alias), never a URL], [`choices`], [`multiSelect`]. Returns immediately (`Asked as Q1`); owner replies next turn. Works in `plan`; unavailable in sub-agents, untrusted runs, `delegate`, or `session: "new"` |
| `todo` | Owner runs | `items` (≤30 `{text, status: pending \| in_progress \| done}`). Sent whole; reminds after 6 tool calls without update; drops stale lists after the next owner turn |
| `design` | Owner runs | `action` (`open` \| `status` \| `list` \| `export` \| `clear_pins` \| `close`), [`workspace`], [`file`], [`files`], [`preset`], [`format`], [`scale`], [`ids`]. Controls the Design pane under `agents/<id>/designs/` ([design.md](design.md)) |
| `canvas` | Owner runs & room agents | `action` (`list` \| `create` \| `write` \| `edit` \| `read` \| `state` \| `patch_state` \| `cursor` \| `errors` \| `run` \| `open` \| `close` \| `delete`), [`id`], [`title`], [`html`], [`edits`], [`state`], [`ops`], [`version`], [`x`], [`y`], [`label`], [`visible`], [`code`], [`waitMs`], [`open`]. Builds and operates live interactive HTML playgrounds with shared `window.pine` state and cursors ([canvas.md](canvas.md)) |
| `open_file` | Owner runs | `path` (relative to the conversation folder/workspace, or an absolute path inside it). Opens an existing file in the panel's **Files** tab; Markdown files open rendered as formatted preview with an **Edit** toggle |
| `stop_program` | Any with `bash` | [`id`]. Lists or stops daemon-tracked background/left-running commands ([coding.md](coding.md)) |
| `remove_worktree` | Any | [`name`], [`keepBranch`]. Lists or removes open sub-task worktrees owned by this conversation; never removes the conversation's own worktree ([coding.md](coding.md)) |
| `request_access` | Sandboxed owner runs | [`path`], [`write`], [`network`], `reason`. Requests temporary path or shell network access for this conversation ([security.md](security.md)) |
| `download` | Any | `url`, `path`. Downloads a public `https` URL (or MCP server link) into workspace ([mcp.md](mcp.md)) |
| `manual` | Owner runs | [`search`], [`read`]. Searches and reads this manual ([agents.md](agents.md)) |

## What is written

Setup tools write only their entries; conversation-scoped items carry `"session": "<name>"` so removing that conversation cleans up its sources, subscriptions, folder read grants, MCP servers, schedules, and skills while leaving agent-scoped items intact.

```jsonc
// agents/main/agent.json: agent-scoped MCP + schedule; conversation-scoped ("taxes") source + subscription
{
  "mcp": { "notes": { "url": "https://mcp.example.com/mcp", "approve": "tainted" } },
  "sources": { "scans": { "type": "folder", "description": "what the scanner saves", "session": "taxes", "dir": "/Users/me/Scans" } },
  "sandbox": { "read": ["/Users/me/Scans"] },
  "subscribe": [{ "source": "scans", "note": "Say which document arrived.", "session": "taxes" }],
  "schedules": [{ "name": "brief", "cron": "30 7 * * 1-5", "task": "Prepare the morning brief." }]
}
```

Pine-managed skills need no config entry—their folder on disk sets scope, and agents can read but not write them (`pine skills` lists them). Editable workspace skill folders live under `skills` in `agent.json`.

```
~/.pine/
  skills/<name>/                                       global (all agents)
  agents/<id>/skills/<name>/                           agent
  agents/<id>/conversations/<session>/skills/<name>/   local (one conversation)
```

## What stays yours

Agents cannot change: the control API and its token, `.env` secrets, route keys `reply`/`whenBusy`/`priority`/`key`/`label`, unsandboxed local MCP servers, options of an already-added MCP server, or hand-written source types. Edit those in pine's config files or via `pine`; most need a restart ([configuration.md](configuration.md)).
