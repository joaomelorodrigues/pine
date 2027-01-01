# How pine works

pine on one page. Each section links to the reference chapter with full details.

## The picture

pine is a single daemon that runs multiple agents. You talk to them in the Pine desktop app ([desktop.md](desktop.md)), terminal UI ([tui.md](tui.md)), phone app ([mobile.md](mobile.md)), web client ([web.md](web.md)), or paired Telegram. Events and schedules wake agents; MCP servers, skills, and extensions extend what they can do:

```
          you:  Pine app · terminal UI · phone · browser · Telegram
                               │
                               ▼
 wake it                 ┌───────────┐            it uses
 events ───────────────► │           │ ◄───────── MCP servers
   folders · mail · chat │           │ ◄───────── skills
   web pages · webhooks  │   agent   │ ◄───────── extensions
   MQTT · cameras · etc  │           │
 schedules ────────────► │           │
   repeating · once      └─────┬─────┘
   on startup                  │  delegate ──► other agents
                               │  subagent ──► clean copies, in parallel
                               │  boards   ──► shared tasks and notes
                               ▼
                 answers · messages · actions
```

| Capability | Tools | Chapter |
|---|---|---|
| Event sources: files, devices, pages, mail, chat | `add_source`, `subscribe`, `send`, `read_source` | [sources.md](sources.md) |
| Schedules: cron, interval, one-off, or on startup | `add_schedule`, `remove_schedule` | [events.md](events.md) |
| Routes and decision models: event rules without waking an agent | `add_route`, `add_decision_model` | [events.md](events.md) |
| MCP servers: external and bundled tools | `add_mcp_server`, `sign_in_mcp_server` | [mcp.md](mcp.md) |
| Skills: saved procedures and workspace skill folders | `add_skill`, `remove_skill` | [agents.md](agents.md) |
| Extensions: pi extensions and packages | `add_extension`, `update_extension` | [extensions.md](extensions.md) |

Each resource can be scoped to one conversation, one agent, or (main agent only) all agents ([setup.md](setup.md)). Only the main agent creates or administers agents and global pine settings. Agents query pine's docs on demand with the `manual` tool.

## Events

Every event is written to one SQLite log, `data/pine.db`, retained for `cleanup.eventDays` (default `30`; [cleanup.md](cleanup.md)). Each event carries a `topic` (e.g. `agent/gonzo/done`), a `payload`, the emitting `source`, and a `trust` level (`owner` or `untrusted`) determined by entry point ([events.md](events.md)).

## From event to work

- **Subscription**: routes a source's events into a subscribed conversation as messages. An enabled source runs while at least one conversation or global subscription listens, a route names it (`source/<key>/...`), or `"start": "always"` is set; otherwise it stays stopped ([sources.md](sources.md)).
- **Schedule**: wakes its agent with a task on `cron`, `every`, `at`, `in`, or `start: true` (each pine startup) ([events.md](events.md)).
- **Route**: a rule in `pine.json` that reacts to matching topics: sets shared state (`set`), makes one toolless model call (`call`), asks a decision model typed questions (`ask`), runs a sandboxed command (`run`), publishes another event (`publish`), or wakes an agent (`agent`) ([events.md](events.md)).

A task is one prompt for one agent in one conversation:
- Within a conversation, tasks run sequentially; a message sent while the agent is busy steers the active run.
- Across conversations, runs execute in parallel up to `limits.maxConcurrentRuns` (default `8`) and per-model caps in `limits.models`. A run waiting on `subagent` or `delegate` yields its slot.
- Conversations survive restarts. Queued tasks, unread steered owner messages, active `/goal` and `/swarm` loops, and running owner turns continue automatically on startup (unless the conversation was in `plan` mode or its folder needs `bypass` mode, which resets on restart). Sub-agents and async delegations report their interruption to their caller.
- Replies return to their originating channel. An exact reply of `NO_REPLY` sends nothing ([agents.md](agents.md)).

## Agents working together

| Mechanism | Behavior |
|---|---|
| `delegate` | Hands a task to another agent under the stricter of the two modes; files cross only as pine-made copies (`files`, `give_files`) ([agents.md](agents.md)) |
| `subagent` | Runs parallel clean-context copies of the agent; with `wait: false` the caller continues and receives all results later in one message ([agents.md](agents.md)) |
| `conversations`, `read_conversation`, `start_conversation`, `ask_conversation` | Inspect, start, or message conversations of yours or of agents you can delegate to ([agents.md](agents.md)) |
| Boards, `/swarm` | Shared tasks and notes; `/swarm` lets a lead agent drive sub-agents on a board until checked ([boards.md](boards.md)) |
| `/goal` | Loops an agent on a task until a judge model confirms the goal is met ([agents.md](agents.md)) |
| `state_get`, `state_set` | Small shared key-value facts ([agents.md](agents.md)) |
| `events` | Read-only event log queries within the agent's visible topics ([events.md](events.md)) |
| `publish_event`, `send` | Publishes on allowed topics, or sends through a send-capable source ([sources.md](sources.md)) |

Delegation chains cannot cycle or exceed `limits.maxDelegationDepth` (default `3`). Events beyond `limits.maxEventHops` (default `8`) from an outside trigger stop routing.

## Trust

Origin decides capability, never message content ([security.md](security.md)):

| Entry point | Execution |
|---|---|
| Owner message (any UI, paired Telegram, `pine send`), or schedule | `owner`: full agent tools under the agent's mode |
| Route waking an agent | Uses the event's trust unless the route overrides it. Untrusted runs use a separate `~u` session and the agent's `untrusted` profile, without app control |
| Subscribed source event | Runs in the owner's conversation by default. With `"separate": true`, the source's trust determines whether it runs in `~u` |
| Reading a web page, app window or tool result in an owner conversation | Doesn't change the conversation's trust or permissions |
