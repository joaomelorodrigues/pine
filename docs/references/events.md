# Schedules and routes

Schedules trigger work at set times or on startup. Routes are declarative rules on the event bus that update shared state, publish events, make one toolless model call, ask a decision model typed questions, run a sandboxed script, or wake an agent. To wake an agent whenever a source reports something, subscribe to the [source](sources.md) instead of writing a route.

## Schedules

A schedule runs repeatedly, once, or on each pine startup. It uses the same three scopes as sources, MCP servers, and skills ([setup.md](setup.md)):

| Scope | Config file for saved schedules | Woken when due | Lifecycle |
|---|---|---|---|
| Side conversation | `agent.json` (`session`) | That conversation | Removed when the conversation is removed; follows renames |
| Agent (main conversation or "as an agent") | `agent.json` | Agent's `main` conversation | Stays until removed |
| All agents (main agent only) | `pine.json` | Every agent's `main` conversation (when `task` is set) | Stays until removed |

**One-time reminders.** When you ask an agent to remind you at a time (`at`) or after a delay (`in`), `add_schedule` stores the reminder in this Pine home's `data/pine.db`. This keeps the task out of the config files and exported agent bundles. Reminders survive a restart and appear in `pine schedules` even while the daemon is stopped.

Editing a reminder keeps it local unless you turn it into a recurring or startup schedule. Schedules you create directly in a file, the app or the control API continue to use the config files. Existing entries stay where they are.

Scheduled tasks count as the owner's own instructions: the agent runs with its normal tools and no outside-content taint. Pausing an agent (`subscriptionsPaused` in `agent.json`, the sidebar pause pill, or `POST /agents/<id>/subscriptions`) pauses its schedules too. Its own timers and startup runs don't fire, global task schedules skip it, and cron catch-up skips the paused window.

### Tools, API, CLI, and config keys

Manage schedules with agent tools (`schedules`, `add_schedule`, `remove_schedule`), control API (`GET /schedules`, `POST /schedules` with optional `replace`, `POST /schedules/remove`), CLI (`pine schedules`), or `schedules` arrays in `pine.json` / `agent.json`. Confirmation follows [setup.md](setup.md); `add_schedule` and `remove_schedule` always ask in `manual` mode or after outside content (except in `bypass`).

```json
"schedules": [
  { "name": "brief", "cron": "30 7 * * 1-5", "task": "Prepare the morning brief and send it to me on Telegram." },
  { "name": "dentist", "at": "2026-11-12T17:00", "task": "Remind me to call the dentist." },
  { "name": "back", "start": true, "task": "Tell me on Telegram that pine is running again." },
  { "name": "printer-check", "every": "10m" }
]
```

Every schedule needs `name` and **exactly one** of `cron`, `every`, `at`, `in`, or `start: true`:

| Key / option | Scope | Behavior |
|---|---|---|
| `name` | All | Required. `/^[a-z][a-z0-9_-]{0,39}$/` (1–40 chars). Unique across all schedules via tool/API. |
| `cron` | All | Five local-time fields: `minute hour day-of-month month day-of-week` (0 or 7 = Sunday; lists, ranges, steps e.g. `*/15 8-18 * * 1-5`). When both day fields are restricted, either matches. Checked every 15 s. |
| `every` | All | Interval (`"15m"`, `"2h"`, or ms in config). Tool/API require `>= 1m`. Starts counting anew at a restart. One that came due while the computer slept fires once after it wakes, then goes on. |
| `at` | All | One-off local/ISO time (`"2026-12-24 17:00"`, `"2026-12-24T17:00"`, or epoch ms). Tool/API reject times > 60 s in the past. Self-deletes after firing; marked `late` if 3 minutes or more overdue. |
| `in` | Tool / API | One-off relative delay (`"10s"`, `"20m"`), converted to `at`. Seconds allowed (only `every` has the `1m` floor). |
| `start` | All | `true`: fires once each time pine finishes starting (see "When pine starts"). |
| `task` | All | Prompt sent to the agent (≤ 4,000 chars via tool/API). Required in `agent.json`, tools, and API; optional in `pine.json` (omitting publishes only the timer event). |
| `session` | `agent.json` / API | Conversation to wake (`agent.json` default `main`). In `add_schedule`, controlled by `scope`. |
| `topic` | Files only | Event topic override. Default `timer/<name>` (global) or `timer/<name>@<agent>` (agent). |
| `payload` | Files only | Extra fields merged into event payload (non-objects wrapped as `{ "value": ... }`). Payloads always carry `name`, `scheduled` (ISO), plus `late: true` when 3 minutes or more late, and `task`/`note` when `task` is set. A late one with a `task` also has `missed`: `{ why: "asleep" \| "off", agent, session }`. |
| `catchUp` | Files only (`cron`) | Default `true` with `task`, `false` without. On startup and after the computer wakes, fires once for the earliest time missed in the last 7 days (marked `late`), however many were missed, counted from when the schedule was added. `false`: a missed time is skipped. `at` always fires when overdue; `start` never catches up. |

Every schedule also publishes an `owner`-trusted event on its `topic`, so a global schedule without `task` can drive a route (`{ "on": "timer/printer-check", "call": { "prompt": "..." } }`).

### When the computer was asleep or off

Nothing runs while the computer sleeps or is off. Missed `cron` times (see `catchUp`) and overdue `at` or `every` schedules wait until the computer has stayed awake for about 2 minutes, since a sleeping laptop also wakes briefly for maintenance, or run right away when pine starts. This works the same on macOS, Windows, and Linux. The agent is told that the run is late and why, and the Pine app and the terminal UI tell the owner (not for an agent with `notify: false`).

Once a task starts, pine holds an OS sleep lock (`caffeinate -i -s` on macOS, `systemd-inhibit` on Linux) until the queue goes idle. On macOS, `-s` keeps a plugged-in Mac in DarkWake with the screen off so a running task finishes instead of getting cut off; on battery, macOS ignores `-s` so a closed laptop still sleeps. If the computer sleeps mid-run anyway, task and stream timeouts pause across the gap, sleep-interrupted failures don't trip the background circuit breaker, and a scheduled task that fails before calling any tools retries once after a short settle delay. For a schedule that must fire on the dot, keep the computer awake or run pine on a machine that stays on.

### When pine starts

A `"start": true` schedule runs after agents, sources, and routes are up (after reboot, update, or restart). It does not fire when added; its first run is the next start, with no `next` timestamp and nothing to catch up.

Routing on `pine/started` wakes an agent only as an untrusted run (reduced tools) and is blocked for an agent's own routes. Use a `start: true` schedule to wake an agent at startup, and a `pine/started` route only for non-agent actions (`run`, `set`, `publish`).

## Topics

Topics are slash-separated levels. In patterns, `+` matches one level (`cam/+/motion`) and `#` matches zero or more remaining levels at the end (`source/#`, or `#` for everything).

| Topic | Published when | Trust |
|---|---|---|
| `source/<name>/<event>` (`source/<name>@<agent>/<event>`) | A source reports ([sources.md](sources.md)) | `untrusted`, or `owner` with `"trust": "owner"` (e.g. paired Telegram) |
| `hook/<name>` (or hook's `topic`) | `POST /hook/<name>` called ("Webhooks") | `untrusted` |
| `<custom>` | `pine emit`, `POST /events` | `owner`, or `untrusted` if requested |
| `timer/<name>` (`timer/<name>@<agent>`) | A schedule fires | `owner` |
| Topics in agent's `publish` list | Agent calls `publish_event` | `owner`, or `untrusted` if run is restricted |
| `board/<name>/task`, `/note`, `/done`, `/failed`, `/blocked` | A named `global` or `agent` board changes ([boards.md](boards.md)) | `owner` if posted from an untainted owner conversation, else `untrusted` |
| `state/<key>` | Shared state value changes (`{ value, previous }`) | Writer's trust (`owner` from control API, owner's unrestricted `state_set`, or owner-trusted route; else `untrusted`) |
| `agent/<id>/started`, `/done`, `/failed`, `/goal`, `/swarm`, `/undone`, `/redone` | Task, goal, swarm, or undo state changes | `untrusted` |
| `agent/<id>/tool` | Tool call starts or ends (live only, not stored). `question` start carries `asked` | `untrusted` |
| `approval/requested`, `approval/decided` | Approval requested or decided | `untrusted` |
| `question/asked` | Agent calls `question` (`id`, `agent`, `session`, `task`, `at`, `question`, `header`, `options`, `multiSelect`, `outside`) | `untrusted` |
| `question/answered`, `question/cancelled` | Question settled (`id`, `agent`, `session`, `task`, `at`, `by`; answered adds `message`, `choice` or `text`, `tainted` when from a non-owner source; never agent text) | `untrusted` |
| `pine/started` | Daemon finished starting (`{ agents }`) | `untrusted` |
| `pine/route-failed` | A route threw (`{ route, topic, event, error }`, where `event` is the triggering event id) | `untrusted` |
| `out/source/<name>` (`out/source/<name>@<agent>`) | Outgoing reply; sent if that source is running and can send | as published |

Other live-only (unstored) topics exist for UI sync (`agent/<id>/steered`, `/withdrawn`, `/read`, `/todos`, `pine/automations`, `pine/models`, `pine/git-remote`, `pine/conversation`, `pine/settings`, `pine/skills`, `pine/board`, `pine/design`).

Reserved prefixes (`approval/#`, `agent/#`, `pine/#`, `state/#`, `timer/#`, `board/#`, `question/#`) are daemon-only: `publish_event`, `POST /events`, `add_route` (`publish_topic`), and `reply.topic` reject them.

### Publishing from agents (`publish_event`)

An agent receives the `publish_event` tool only when its `agent.json` has a non-empty `publish` list of topic patterns.

| Parameter | Meaning |
|---|---|
| `topic` | Exact topic (no `+`/`#`, not reserved, must match `publish`). |
| `text` | Optional message string added as `payload.text`. |
| `data` | Optional JSON object merged into payload (non-objects become `payload.data`). |

pine adds `agent: "<id>"` to the payload, links `cause` to the triggering event, increments hops, and sets trust to `owner` (or `untrusted` if the run is restricted/tainted).

### Querying and streaming events

| Interface | Usage |
|---|---|
| `pine emit` | `pine emit <topic> [json]` — publish an `owner`-trusted event (`POST /events`). |
| `pine events` | `pine events [--topic <pattern>] [--limit n] [-f]` — list recent events (default 30) or follow live. |
| `POST /events` | `{ "topic": "...", "payload": ..., "trust"?: "owner" \| "untrusted" }` — returns `202 { id }`. |
| `events` tool | Owner runs (`pine_other`, class `look`): `topic`, `after`, `trace`, `limit` (default 50, max 200). Non-main agents see only topics their own routes may listen to (`ownListens` + global/own boards); main sees all topics (honoring `state.read`). Reading any untrusted event taints the conversation; daemon events published without `trust` (`pine/started`, `agent/<id>/done`) are untrusted, so narrow `topic` to keep a conversation clean. Not offered to sub-agents. |
| `GET /events` | Query params: `topic`, `after` (event id), `limit` (cap 1000; default 100, or 1000 with `trace`), `trace` (positive event id). `trace=<id>` returns that event and all causal descendants via `cause`, oldest first. |
| `GET /events/stream` | SSE stream. Query params: `topic` (default `#`), `ids=1` (adds `id:` on stored events), `persisted=1` (omit live-only events), `after=<id>` or `Last-Event-ID` header (`after` wins; replays missed stored events then streams live with no duplicates, adding `id:` and sending `: gap` first if older events were pruned). |

## Routes

Routes live in `routes` in `pine.json` and run without waking an agent unless `agent` is set. Any agent can manage its own routes (`routes`, `add_route`, `remove_route`); pine-wide routes belong to the main agent, the Pine app (Settings > Events > Routes), or the control API (`GET /routes`, `POST /routes` with optional `replace`, `POST /routes/remove`). Changes take effect live without restart.

### Route keys (`pine.json`, API, and `add_route`)

`pine.json` supports every key below. `POST /routes` (and the Pine app) accepts flattened `RouteInput` fields (shown in the third column), plus `replace` and `of`. The `add_route` tool accepts the same fields as `POST /routes` **except** `whenBusy` and `reply`. Four keys (`key`, `label`, `priority`, `run.timeout`) are `pine.json` only.

| `pine.json` key | Meaning | `add_route` / `POST /routes` |
|---|---|---|
| `name` | Identifier (`pine.json` default `route<n>`; tool/API requires `/^[a-z][a-z0-9_-]{0,39}$/`). | `name` |
| `on` | Topic pattern or array of patterns. Naming `source/<name>/...` keeps that source running (`source/#` does not). | `on` (comma-separated) |
| `when` | Filter object; all entries must match ("Filters"). | `when` (JSON string) |
| `debounceMs` | Wait until matching events stop for this duration, then handle the batch together (duration string or ms). | `debounce` (e.g. `"4s"`) |
| `throttleMs` | Handle the first event immediately, collect events arriving during the pause, and handle them together when it ends (nothing dropped). | `throttle` (e.g. `"5m"`) |
| `key` | Bucket template for `debounceMs`/`throttleMs`. Default `{{topic}}`. | `pine.json` only |
| `set` | Write shared state (`{ "<key>": <value> }`). `null` or a single `{{path}}` resolving to missing deletes the key. | `set` (JSON string) |
| `call` | One toolless model call with event images (up to 8, from declared media roots): `{ prompt, system?, model? }`. Answer in `{{result}}`. | `call_prompt`, `call_system`, `call_model` |
| `ask` | Typed questions for a decision model: `{ model, questions, data? }`. Answers in `{{answers.<name>}}` ("Typed questions"). | `ask_questions`, `ask_model`, `ask_data` |
| `run` | Sandboxed script, no model: `{ command, agent?, timeout? }` (`timeoutMs` also accepted; default `30s`). Output in `{{output}}` ("Running a script"). | `run_command`, `run_agent` (`timeout` is `pine.json` only) |
| `publish` | Publish `{ topic, payload? }`. Default payload depends on prior steps (below). | `publish_topic`, `publish_payload` |
| `agent` | Agent id to wake. | `agent` |
| `prompt` | Task template for `agent`. Default: `payload.text` (if string) or JSON payload. | `prompt` |
| `session` | Conversation template for `agent`. Default `main`; `"new"` starts a fresh conversation each time. | `session` |
| `whenBusy` | `"steer"` (default: join active turn, or queue if reply goes elsewhere) or `"queue"` (wait until free). | `POST /routes` + `pine.json` only |
| `reply` | `{ topic, payload? }` for the agent's final answer, or `false` (nowhere). Default: event's reply target. | `POST /routes` + `pine.json` only |
| `label` | Short task label template for `pine tasks` and UIs. | `pine.json` only |
| `priority` | Queue priority under model concurrency limits. Default `10` for `owner` trust, `0` otherwise. | `pine.json` only |
| `trust` | Override event trust (`"owner"` or `"untrusted"`). `"owner"` grants full tools; use only for owner-only sources (`pine check` flags these; refused from tainted conversations). | `trust` |
| `of` | Ties an agent's own route to that agent (follows renames/deletes). | `POST /routes` + `pine.json` (automatic in `add_route`) |

### Execution order and constraints

A route needs at least one of `set`, `call`, `ask`, `run`, `publish`, or `agent`:

1. `set` runs first — **unless** the route has `ask` or `run`, in which case `set` runs after them so it can store `{{answers.*}}` or `{{output}}`.
2. `call`, `ask`, and `run` execute in that order (`call` and `ask` cannot be combined).
3. `publish` runs next. When `publish.payload` is omitted, the default payload is:
   - with `run`: `{ output, answers?, of }` (includes `answers` if `ask` ran, plus original payload as `of`)
   - with `call` (no `run`): `{ text: <result>, of }`
   - with `ask` (no `run`): `{ answers, of }`
   - otherwise: original event payload
4. `agent` submits a task last. Neither `call` nor `ask` may be combined with `agent` (publish the result and match it with a second route).
5. `ask` **requires** at least one of `run`, `publish`, or `set` on the same route.

Loop protection: a route ignores events with `source === "route:<name>"` and drops events exceeding `limits.maxEventHops` (default `8`).

Batching (`debounceMs` / `throttleMs`) keeps up to 20 most recent events (`events`, oldest first) plus total `count`; if any event in a batch is `untrusted`, the batch is `untrusted`. For `agent`, `prompt` renders per event and joins them within `limits.maxEventChars` (default `20000`). Untrusted event text for `call` and `agent` is truncated at `limits.maxEventChars` and framed as untrusted data.

A source only sends `out/source/<name>` while running; set `"start": "always"` on send-only sources with no subscriber or route on `source/<name>/...`.

### Templates

`{{path}}` interpolates in `prompt`, `label`, `session`, `key`, `set` (keys and values), `publish` (`topic` and `payload`), `reply` (`topic` and `payload`), `call.system`, `call.prompt`, and `ask.data`. It is **not** interpolated in `call.model`, and `{{` is rejected in `ask.questions` and `run.command`.

A value equal to one `{{path}}` preserves its JSON type. Inside larger strings, objects serialize as JSON and missing values become `""`.

| Path | Value |
|---|---|
| `payload`, `payload.a.b` | Event payload or nested field |
| `topic`, `source`, `id`, `ts`, `time` | Event fields (`time` is local `YYYY-MM-DD HH:MM:SS`) |
| `state.<key>` | Shared state value, e.g. `{{state.house/mode}}` |
| `result`, `answers.<name>`, `output` | Output of `call`, `ask`, and `run` |
| `count`, `events` | Batch size (1 without batching) and up to 20 events, oldest first (other paths refer to the last event) |

### Filters

`when` maps dotted context paths to a plain value (JSON equality) or an operator object. Every key must match.

```json
{
  "payload.value.temperature": { "gt": 30 },
  "payload.value.room": { "in": ["kitchen", "boiler"] },
  "payload.text": { "regex": "^alarm", "flags": "i" },
  "state.house/mode": { "ne": "home" },
  "payload.value.battery": { "exists": true }
}
```

Operators: `eq`, `ne`, `in`, `gt`, `gte`, `lt`, `lte`, `exists`, `contains` (string or array), `regex` (optional `flags`).

### Example: cheapest handler first

```json
[
  { "on": "source/house/message", "when": { "payload.topic": "house/mode" }, "set": { "house/mode": "{{payload.value}}" } },

  { "on": "source/cam/added",
    "debounceMs": "4s",
    "call": { "system": "Look at one camera image. Answer in one line: PERSON, VEHICLE, ANIMAL or NOTHING, then a short description.",
              "prompt": "Camera file {{payload.file}}" },
    "publish": { "topic": "cam/classified", "payload": { "file": "{{payload.file}}", "verdict": "{{result}}" } } },

  { "on": "cam/classified",
    "when": { "payload.verdict": { "regex": "^(PERSON|VEHICLE)" }, "state.house/mode": "away" },
    "agent": "house", "session": "new",
    "prompt": "Camera saw: {{payload.verdict}} ({{payload.file}}). The house is in away mode.",
    "reply": { "topic": "out/source/telegram" } }
]
```

### Running a script

`run` executes a fixed shell command (no `{{...}}`) without a model or agent turn:

```json
{ "name": "desk", "on": "source/ui@main/message", "run": { "command": "python3 ui/answer.py" } }
```

- Runs in the restricted sandbox and workspace of `run.agent` (default: main agent). Refuses to run on platforms without a sandbox.
- Receives one JSON line on stdin: `{ topic, payload, trust, ts, elapsedMs, count?, events?, result?, answers? }`.
- Stdout (capped at 64 KB) is trimmed, parsed as JSON if valid, and exposed as `{{output}}`.
- Default timeout is `30s` (override in `pine.json` with `run.timeout` or `run.timeoutMs`). Non-zero exit or timeout fails the route (`pine/route-failed` with the last 300 characters of stderr).
- Unsubscribe the agent from the source if the script handles events on its own; add a second route with `when` to wake the agent selectively.

### Typed questions

`ask` sends named questions about an event to a decision model (`decisions` in `pine.json`, managed by the main agent with `add_decision_model` / `remove_decision_model`, `POST /decisions`, or Settings > Models; see [configuration.md](configuration.md)). Decision models return structured values directly instead of free text.

```json
[
  { "name": "mail-judge", "on": "source/inbox/mail",
    "ask": {
      "model": "decider",
      "data": "From {{payload.from}}: {{payload.subject}}\n{{payload.text}}",
      "questions": {
        "urgent": { "type": "yesno", "question": "Does this need an answer today?" },
        "kind": { "type": "choice", "question": "What is it?", "options": { "invoice": "A bill to pay", "personal": "From a person I know", "other": "Anything else" } },
        "tone": { "type": "score", "question": "How upset is the sender?", "levels": ["calm", "annoyed", "angry"] }
      } },
    "publish": { "topic": "mail/judged" } },

  { "name": "mail-urgent", "on": "mail/judged",
    "when": { "payload.answers.urgent.yes": { "gte": 0.8 }, "payload.answers.kind.choice": { "ne": "other" } },
    "agent": "main", "prompt": "Urgent mail: {{payload.of.subject}}" }
]
```

| Question `type` | Fields | Answer shape |
|---|---|---|
| `yesno` | `question` | `{ "yes": 0.87 }` (probability 0–1) |
| `choice` | `question`, `options` (≥2 entries; option keys ≤80 chars, no control chars; values describe when each applies) | `{ "choice": "invoice", "confidence"?: 0.9 }` |
| `score` | `question`, `levels` (2–10 unique non-empty strings, lowest first) | `{ "level": "annoyed", "score": 1, "confidence"?: 0.85 }` (0 is lowest; fractional scores round to nearest `level`) |

Rules and limits:
- Up to 16 questions per route. Question names must match `/^[A-Za-z_][A-Za-z0-9_-]{0,63}$/` (1–64 chars, starting with a letter or `_`). Read answers as `payload.answers.<name>` or `{{answers.<name>}}`.
- `ask` must pair with `run`, `publish`, or `set` (never `agent` or `call`).
- `model` must name a configured decision model (not a chat model). Router timeout is 3 minutes (per-model default is 20 s for TypeSafe, 120 s otherwise).
- Question text, option names/descriptions, and levels must be fixed text (no `{{`). Put event content in `ask.data` (default: entire payload, truncated at `limits.maxEventChars`).
- All questions go in one request. Any missing or out-of-type answer fails the route (`pine/route-failed`) and publishes nothing. Valid answers contain no event text and preserve the event's trust.

### An agent's own routes

Non-main agents can add and remove their own routes (`of: "<agent>"`), scoped to what they can already see and bounded to their own sandbox and resources. Permission is rechecked on every event, so revoking a source, `state.read`, or `listen` entry silences matching routes immediately.

| Allowed `on` topics | Pattern |
|---|---|
| Own sources and permitted global sources | `source/<name>@<agent>/...`, `source/<name>/...` |
| Own and readable shared state (`state.read`) | `state/agent/<agent>/...`, `state/<key>` |
| Own task, goal, and swarm events | `agent/<agent>/started`, `/done`, `/failed`, `/goal`, `/swarm` |
| Own schedules | `timer/<name>@<agent>` |
| Daemon startup | `pine/started` |
| Global boards and own `agent` boards (never another agent's board of the same name) | `board/<name>/task`, `/note`, `/done`, `/failed`, `/blocked` |
| Owner-listed topics (`listen` in `agent.json`) | custom topics, `hook/<name>` |

Allowed actions for an own route:
- `call` (one toolless model call)
- `ask` (any configured decision model)
- `run` (own sandbox and workspace only)
- `set` (keys under `agent/<agent>/` only)
- `publish` (`out/source/<name>@<agent>` only)
- `agent` (self only; in `pine.json`/`POST /routes`, `reply` may be `false` or `out/source/<name>@<agent>`)
- `trust` override is forbidden; events keep their incoming trust.

Self-wake and startup blocks: an own route on **any** of the five own-task events (`agent/<agent>/started`, `/done`, `/failed`, `/goal`, `/swarm`) or on `pine/started` cannot set `agent` (it must use `run`, `set`, `publish`, `call`, or `ask`). On `agent/<agent>/*`, `"when": { "payload.depth": 0 }` excludes sub-agent turns. For startup agent turns, use a `start: true` schedule.

```json
{ "name": "eightball", "on": "source/telegram@eightball/message", "of": "eightball",
  "ask": { "model": "decider", "data": "{{payload.text}}",
           "questions": { "reply": { "type": "choice", "question": "Which Magic 8 Ball answer fits?",
             "options": { "It is certain": "clear yes", "Reply hazy, try again": "uncertain", "My reply is no": "clear no" } } } },
  "publish": { "topic": "out/source/telegram@eightball", "payload": { "text": "{{answers.reply.choice}}" } } }
```

### The `listen` list

`listen` in `agent.json` grants an agent's own routes access to non-pine topics (such as `pine emit` topics or `hook/<name>`):

```json
{ "listen": ["house/#", "hook/door"] }
```

Edit `agent.json`, use Settings > Agents (**Events its routes can react to**), run `pine agent update <id> --listen house/#,hook/door` (`none` clears), or ask the main agent to call `update_agent`. Patterns cannot be `#` or `+` alone, contain spaces, or start with built-in prefixes (`approval`, `agent`, `pine`, `state`, `timer`, `board`, `question`, `source`, `out`).

### Trying a route

Test a route without waiting for an external event by routing on `state/agent/<id>/...` and calling `state_set` / `state_get`:

```json
{ "name": "try-decider", "on": "state/agent/main/try",
  "ask": { "model": "decider", "data": "{{payload.value}}",
           "questions": { "overdue": { "type": "yesno", "question": "Is the invoice past its due date?" } } },
  "set": { "agent/main/try-answer": "{{answers}}" } }
```

Write sample text to `agent/main/try`, then read `agent/main/try-answer` (empty means check `pine/route-failed`). Remove the route afterward.

## Webhooks

Entries under `http.hooks` in `pine.json` accept HTTP POSTs and publish bus events for routes. For waking a subscribed agent directly, use a `webhook` source instead ([source-types.md](source-types.md)); if both share a name, `http.hooks` wins.

```json
"http": { "hooks": { "doorbell": { "secret": "${DOORBELL_SECRET}" } } }
```

- Endpoint: `POST http://127.0.0.1:7463/hook/<name>` → returns `202 { id }` and publishes `hook/<name>` (or custom `topic`) with `trust: "untrusted"`. JSON bodies are parsed; non-JSON becomes `{ "text": "..." }`.
- Auth: `secret` (checked against `Authorization: Bearer <secret>` or hex HMAC-SHA256 of the raw body in `X-Hub-Signature-256: sha256=<hex>` / `X-Signature`), or `"open": true` (`pine check` flags open hooks). Browser cross-origin requests are blocked.
- Limits: 120 requests/minute per hook name (`429`), 1 MB max body, `404` for unknown hooks.
- Signatures authenticate the sender, not the content; events remain `untrusted`. Expose externally only through a tunnel or reverse proxy forwarding `/hook/`.

## When nothing happens

1. `pine events --topic "<pattern>"` — check whether the event arrived and its exact topic and payload shape.
2. `GET /events?trace=<id>` — inspect all downstream events caused by event `<id>`.
3. `pine tasks` and `pine task <id>` — check if a task was queued, completed, or failed.
4. `pine events --topic "pine/route-failed"` — read `error` and triggering `event` id.
5. Check the daemon log for `dropped ... after N hops` (`limits.maxEventHops` loop cut).
6. Compare `when` paths against the real event payload from step 1.

Source issues: [sources.md](sources.md). Daemon issues: [operations.md](operations.md).
