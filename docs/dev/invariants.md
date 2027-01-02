# Security and safety invariants

For contributors. The short summary of these 18 rules lives in [AGENTS.md](../../AGENTS.md); where the core mechanisms live in code is in [security.md](security.md). A change that breaks an invariant needs a test that shows why it is still safe.

## Rule 1: Nothing an agent can write is ever executed or trusted by the daemon

Agents write only
to their workspace, their sandbox home and temp. Extensions, `agent.json` and
`pine.json` live elsewhere in pine's home, which the sandbox closes: in `safe` and `manual`
mode, and in every run started from outside. In `auto` mode there is no
sandbox (rule 2), and pine's home and code are kept from the agent by `checkPath` for the
file tools and by `pineOwn` in `src/actions.ts` for the shell. `pineOwn` reads the command
line: it is a net, said to be one in the manual, and not a wall. Do not widen what those
two let through outside `bypass`. In `bypass` mode, owner conversations run without path,
folder, `pineOwn`, or permission-dialog restrictions (only prompts that collect secret
`inputs` or interactive answers from the owner still run); untrusted `~u` runs stay locked
in `safe` mode. Agents change
configuration only through the setup tools in `src/tools.ts`. There are four things an
agent can be given, each with the same three scopes (a conversation, the agent, all agents):
events (`add_source`, `remove_source`, `subscribe`, `unsubscribe`), MCP servers
(`add_mcp_server`, `remove_mcp_server`; `mcp_servers` lists them), skills (`add_skill`, `remove_skill`) and schedules
(`add_schedule`, `remove_schedule`); the main
agent also has `create_agent`, `add_source_type` and `remove_source_type`, `add_model_server` and
`remove_model_server`, and the sign-ins `sign_in`, `sign_out` and `sign_in_mcp_server`, which run
the flows Settings runs and put every question of the flow to the owner as a question of pine's
(a key in a hidden field, `ApprovalDecision.values`), so that nothing typed passes a model. What an agent has of the four it is told by a tool, never by a file:
`sources`, `mcp_servers`, `skills`, `schedules`; a new kind of thing gets its list too. Each validates its input, writes only
the entry it is for, and asks the owner where `docs/references/setup.md` says so. A server
is a remote URL, or a command that runs where the commands of the agent that uses it run
(`sandboxed`, set by `add_mcp_server` and wrapped where the session registers it): inside
that agent's sandbox in `safe` and `manual` mode, with the owner's rights in `auto` and
`bypass`, which the owner's dialog says. Never a program with the daemon's environment,
and never through a shell. Global scope, agent creation and new source types are
refused to every agent but the main one. Routes are the main agent's too, but for an agent's
own (`of` on the route, `checkRoute` with `own`): on what that agent can see by another road
already, and nothing of another agent's work or of what the owner is asked and answers.
`ownListens` in `src/config.ts` is the one place that says what that is (its own sources and
those for all agents it may use, state it may read, the start and end of its own tasks, its
own schedules, `pine/started`, named boards, and the topics its `listen` list names), and the
router asks it again for every event, so that a route goes quiet when what it rested on is
taken away; of boards with one name it hears the one for all agents and its own agent's
(`ownBoardEvent`), never another agent's. A new topic of pine's is closed to such routes until
it is added there, with a test. The `listen` list (`agent.json`, `update_agent`, put to the
owner) is for topics that are nobody's and takes none of pine's own (`listenProblem`): it is
no way around `ownListens`. Such a route acts only within its agent (its own source to answer
through, its own state, its own sandbox, waking only itself, never `trust`), is put to the
owner, and is taken along by `eraseAgent` and `renameAgent`. It does not wake its agent on that
agent's own tasks (a turn that ends would start the next) nor on `pine/started` (an event that
is not the owner's word: the agent's task at the start is a schedule with `start`, rule 3).
`test/agent-routes.test.ts` fails without each of these. Such a route asks the decision models there are; adding and removing one
(`add_decision_model`, `remove_decision_model`) is the main agent's alone. Removing something must leave things as they were
before it was added.
The main agent is pine's administrator: besides `create_agent` it has `agents`,
`update_agent`, `rename_agent`, `remove_agent`, `settings`, `set_setting`, `routes`, `add_route` and
`remove_route` (`src/admin.ts`), and for managing the owner's tabs, pins, names and
removals across every agent `set_conversation` and `remove_conversation`. Those go through the functions the
control API has for the owner's own hand (`pinSession`, `renameSession`, `removeSession`), never a second road. Every agent (in owner
conversations, not sub-agents) has `conversations`, `read_conversation`, `start_conversation` and
`ask_conversation` scoped to itself and its `delegates` (`whoseVisible`; all agents for `main`).
`start_conversation` creates a new persistent conversation with its first message without opening
a UI tab and refuses existing or reserved names; both `start_conversation` and `ask_conversation`
enforce mode boundaries, depth limits and two-way taint.
`read_conversation` hands on the messages and the answers and of a tool call only its name
and subject, never what the tool returned (another agent's files are closed to the main
agent). No tool sets a conversation's folder or goal (rules 3 and 11). An agent that is removed leaves nothing: `eraseAgent` is the
one place that knows what carries an agent's name (routes, lists of others, secrets, stored
keys, folders under `data/`, its folder and private home), for the tool, the control API and
`pine agent remove` alike, and `test/admin.test.ts` looks for anything named after a removed
agent. Whatever is added to pine that is kept by agent goes into `eraseAgent` too, and into
`renameAgent` beside it, which is the same list the other way round: what one takes away, the
other moves (`rename_agent`, the control API and `pine agent rename` alike). Each change is
a few named values that are checked one by one, never text into a file; the configuration is
read back through `loadConfig` and the file put back if it does not load. Setup and admin confirmations follow three tiers in `src/tools.ts`: routine setup and admin calls run silently
in `auto` and `bypass` (`routineAsks()` confirms only in sandboxed `safe` and `manual` modes);
high-impact actions confirm outside `bypass` (local-command
`add_mcp_server`, `add_route` with `run_command` or `trust: "owner"`, `add_source` with `own`,
widening `set_setting` via `checked.wider`, `update_agent` setting `mode: "bypass"`,
`cleanup` with `trashDays: 0` or shortening retention, `add_extension`/`update_extension`/`remove_extension`,
`add_source_type`/`remove_source_type`, `remove_agent`, `sign_out`, and shared `board_remove`);
and input-collection dialogs ask in every mode including `bypass` (secret `inputs` dialogs and
interactive `sign_in` prompts that need owner credentials/answers). Untrusted `~u` runs
never get setup or admin tools registered (rule 4). A new setting gets an entry in `SETTINGS`
with what a value has to be, never a way to write a key by name. For another agent the main
agent uses the tools that agent has itself (`FOR_ANY_AGENT`, the end of `pineTools`): the call
is handed to that agent's own tool with a stand-in for its conversation, so there is one
implementation and one set of rules. Do not write a second road for "the admin does X to agent Y".
What takes something away from another agent asks the owner in sandboxed modes (`routineAsks()`).
A new kind of thing an agent can set up follows the same scopes and wording (`scopeOf`, `forWhom`,
`whoIs` in `src/tools.ts`), not rules of its own.
What an agent writes and pine reads back is text for a prompt, never code or
configuration: `AGENTS.md`, `SOUL.md`, `TOOLS.md` and `MEMORY.md` at the top of its workspace
(`WORKSPACE_FILES`; the main agent replaces another agent's with `update_agent`), and for
the main agent the files for all agents in pine's home (`AGENTS.md`, `TOOLS.md`, `USER.md`:
`SHARED_FILES` in `src/config.ts`), the only files there an agent may write, and text for
every agent's prompt. A new file of that kind goes into that list and nowhere else. Owner
conversations write them directly in `auto`, `safe`, and `bypass` (and with approval in `manual`);
once written, nothing checks the prose, as the manual notes under "What is not solved". Runs
started from outside (`~u`, `trust === "untrusted"`) are always restricted and never write them
(`ownFiles` and `roots.ownOpen` in `src/security.ts` keep them closed in the `restricted` sandbox).
Skills are instructions too, and need no configuration entry: where the folder lies says
whom it is for (`src/skills.ts`). Managed skills are written by `add_skill` into pine's home,
which the agent reads and cannot write; adding or removing one confirms in `safe` and `manual`
(`routineAsks()`).
The one kind an agent writes itself is a skill folder: a folder in its own workspace, listed
under `skills` in its `agent.json` (`add_skill` and `remove_skill` given `folder` in place of
a name, `addSkillFolder` and `dropSkillFolder` in `src/tools.ts`; or the owner's own entry).
There is one pair of tools for both kinds, and what it is given decides which: do not add a
second pair. Where a folder lies decides the kind, not who listed it (`skillFolders` in
`src/security.ts`). With `folder` the tools take only a folder inside the agent's workspace and
confirm in sandboxed modes (`routineAsks()`), with what a skill folder costs said in the dialog.
In an untrusted `~u` run, both sandboxes close workspace skill folders (`Roots.ownDirs`, `isOwn`)
and hold the folders above them in place (`pinned`), an `AGENTS.md` or a repository's hooks stay
closed inside them, and the run never writes them. The tool descriptions, the `skills` list and
the manual tell an agent how the two kinds differ (`SKILL_KINDS` in `src/skills.ts`): keep them
true to each other. `test/skills.test.ts` fails without the deny and without the pins.

## Rule 2: The mode says whether there is a sandbox, and where there is one the OS enforces file access, not a path check

One setting says how much an agent asks and how far it reaches
(`Level` in `src/config.ts`): `safe` and `manual` work in the sandbox, `auto` and `bypass`
without one, with the owner's whole account, in the owner's own conversations only
(`live.wide()`, from `effectiveLevel()` in `src/agents.ts`). `plan` lies on top of a level
(`AgentConfig.level`). Every agent (main and non-main) defaults to `auto` for owner
conversations unless `defaults.mode` or per-agent `mode` says otherwise. An unattended run
started from outside (`~u`, `trust === "untrusted"`) is always held to `safe` whatever the
agent's mode. Do not add a second setting that decides the sandbox, and do not add another way
to work without one.
In the sandbox, shell commands and all six file tools run behind `sandboxArgv()`:
`sandbox-exec` with the profile from `sandboxProfile()` on macOS, `bwrap` with the mounts
from `bwrapArgs()` on Linux. A rule goes into both or into neither, and a helper that
touches bytes from anywhere goes behind `helperArgv()`; nothing else names either program.
`live.variant()` picks `"open"` when `live.wide()`, `"restricted"` for untrusted `~u` runs,
and `"normal"` for sandboxed owner chats (`safe`/`manual`); access the owner granted with
`request_access` is written into that session's profiles. `checkPath()` only produces a
clear error early there; do not rely on it. Never add a tool that reads or writes files in
the daemon process on a path the model chose.
Without a sandbox (`live.variant()` is `"open"`, and the session's `jail` is an empty prefix)
the same tools run as they are. pine's home and pine's code stay closed all the same, by
`checkPath` and `pineOwn` (rule 1); Hard Red Lines (`critical` in rule 5) — including writes
to protected host files, shell startup files, keys, and repository hooks or configuration —
pause in `auto` (and every non-`bypass` mode), while ordinary shell commands and edits run
freely.
App control (`mcp/computer.ts`) is the same reach by another road: it acts in the owner's
apps, outside any sandbox. So it follows the modes without a sandbox and adds nothing to
them: `computerSession()` gives the server only to an agent in `auto` or `bypass` mode, in
the owner's own conversations, and the gate refuses it where `live.wide()` is false.
Owner conversations never taint and keep their chosen mode; a run started from outside (`~u`)
is always held to `safe` and never has account-wide reach or app control.
Windows has no sandbox of pine's: an AppContainer cannot run Git's bash or git, and `safe`
mode there is pine in WSL (`docs/adr/0004-three-systems.md`). Do not add a sandbox for
Windows that does not run the shell and the git an agent uses.
On a machine without a sandbox `safe` cannot be had. `levelOf()` in `src/security.ts`
gives an agent whose mode nobody chose `auto` there, and `audit()` names it; an agent that
was set to `safe` gets no shell (the gate), and a run started from outside gets none
(`profileFor`). Never start a shell for a run from outside where there is no sandbox, and
never move an agent that was set to `safe` out of it.
One part of pine's data folder is an agent's to read: the folders in which its event sources
keep the files they received (`Roots.sources`). Which they are, the daemon says, for every
call: what the running sources declared with `media` (`SourceHost.filesFor`: the agent's own
sources and those it is subscribed to), let through by `received()` in `src/security.ts`,
which opens nothing else in pine's home and nothing of another agent's. They are read and
never written, in every variant: the profile and the mounts allow reading only, and
`checkPath` and `pineOwn` follow. Do not open anything else under `data/` that way.
What a call needs beyond its sandbox, pine asks the owner for (`seek` in `coreExtension`):
before the call for what a file tool is given or a command names (`reaches` in
`src/access.ts`), after a command for what the system reports the sandbox refused it
(`Denials`: a text of the command's own in the profile, read back from the macOS log). Both
only find whom to ask and what to say. The answer is a grant like `request_access` gives
(`live.grant`), which the sandbox enforces, or a no that is kept for the conversation
(`AgentManager.refused`). Nothing they find allows or refuses a call by itself, a run
started from outside is never asked about, and what no answer can open (pine's home, pine's
code, another agent's files: `grantable`) is never put to the owner.
A web page a program in the sandbox opens (a server's sign-in, a command's `open`) goes through
pine: `sandbox-bin/open` and `xdg-open` (`SANDBOX_BIN`, read and never written in the sandbox)
are first on the PATH and the BROWSER of sandboxed MCP servers and the sandboxed shell
(`openerEnv`), and hand the address to the control port with the conversation's word
(`POST /open/<word>`, no token, refused with an `Origin`). The daemon opens a checked `http(s)`
address and nothing else (`webLink`, `openInBrowser` in `src/open-link.ts`), for an owner's
conversation only, after the owner's yes in `manual` mode, and tells the program and the agent
what came of it (`openFromSandbox`). Do not let it open a file, an app or another scheme.
`test/open-link.test.ts` fails without each of these.

## Rule 3: Trust comes from where an event entered, never from what it says

Origin Trust draws the line strictly at entry. Owner conversations (`trust === "owner"`) never
taint during normal use; unattended runs started by external events (`trust === "untrusted"`,
`~u` sessions) stay OS-sandboxed in `safe` mode (`restricted` variant) with capability-by-registration
(rule 4) and zero prompts.
Out of the box three things publish `trust: "owner"`: a Telegram account the owner paired in
pine (or listed), the authenticated control API, and a schedule. Everything else is `untrusted`
unless the configuration opts in (`trust` on a route or on a source). A source type may vouch
for its sender (`owner` in its plan), which the owner is told before confirming. `audit()`
reports the opt-ins on routes and on sources other than Telegram. A schedule acts in the
owner's name (`add_schedule` confirms in `safe` and `manual` via `routineAsks()`). Time is the
scheduler's business (`src/timers.ts`): there is no timer source, and nothing else should fire
on a clock of its own. pine's start is a moment of that kind: a schedule with `start` fires
each time pine is up (`Scheduler.started`, called once by `startPine`), with the owner's trust
like every schedule, and it is how an agent acts at the start. `pine/started` itself stays
untrusted. Children inherit the weaker trust (`AgentManager.submit`).
`POST /agents/:id/untaint` (`AgentManager.clearTaint`, `/untaint`) stays owner-only through the
control API (never an agent tool) and refuses `~u` sessions; because owner chats never taint,
it acts as a compatibility no-op on owner conversations.
A goal (`src/goals.ts`) calls an agent again in the owner's name too. Only the owner sets,
resumes or clears one, through the control API; there is no tool for it, and a run started
from outside has none. The task that continues the agent holds the owner's objective and
fixed text of pine's (`continuePrompt`), never a word of the agent's answer or of the
judge's reason: the answer may repeat outside content, and the judge has read it. No
verdict pauses the goal; it never counts as "go on".
A swarm (`src/swarm.ts`) calls an agent again in the owner's name in the same way: only the
owner starts, pauses, resumes or clears one, through the control API, there is no tool for
it, and a run started from outside has none. The task that calls the lead again holds the
owner's job and fixed text of pine's with the numbers of tasks (`continuePrompts`), never a
word of the lead's answer, of a sub-agent's result or of what a check found (the lead reads
that from the board with `board_read`). What decides whether it is called again is the board
(tasks that are not done, a check of the lead's answer that failed), never a model. The check
pine posts (`checkTask`) holds the lead's answer, and what the owner said while the swarm
worked with the lead's question beside it (`Swarm.told`): it is a task on the board carrying
the lead run's trust (rule 14), which is how any task the lead writes reaches a sub-agent, and
never a prompt in the owner's voice. pine starts the sub-agent for it itself
(`startBoardTask` in `src/agents.ts`), on the model the owner set for it where they set one
(`defaults.checker`, like the judge's `defaults.judge`): a sub-agent of that conversation under
the lead's turn, with the conversation's permissions and no way to ask the owner, whose run
holds the task like a pool's. Nothing else is started that way.

## Rule 4: Untrusted runs get their capabilities by registration

Runs started by external events (`trust === "untrusted"`) are always forced to `safe` mode in
the `restricted` OS sandbox with zero prompts. Tools and MCP servers that the untrusted profile
does not list are not registered in that session at all, and the session key gets `~u` so
history is never shared with the owner's session. The app control server is never registered
for such a run, whatever the profile lists (`profileFor`). Where its profile gives it
sub-agents, they are copies and nothing else: `model` and `thinking` of `subagent` are the
owner's conversations' to give, and are not declared to such a run.

## Rule 5: Every tool call passes `tool_call` in `coreExtension()`, and has a class

That is where deny patterns, the bash time limit, path checks, persistent permission rules,
Hard Red Lines, and approvals happen. `classify()` in `src/actions.ts` is the one place that
says what a call is (`look`, `local`, `reach`, `send`, `tell`, `own`, `critical`, `setup`); the
gate decides by ordered permission rules, Hard Red Lines, and mode. A new tool gets its class
there, not a check of its own somewhere else: one that only reads goes into `LOOK_TOOLS`. No
model judges a call: pine has no reviewer, and none is to be added.
What the owner is shown of a command (`src/command-facts.ts`) explains and decides nothing: the
agent's own sentence is always marked as the agent's, and the gate reads neither it nor pine's words beside it.
Persistent ordered rules (`src/permissions.ts`, `permissions` in `pine.json` then `agent.json`,
last match wins) run at the gate (`matchPermission`): `bypass` skips all permission rules and
prompts; outside `bypass`, `deny` blocks, `allow` skips prompting, and `ask` pauses unless already remembered in
the conversation. Approval requests that can be saved permanently carry `req.persist`
(`PersistOffer`), so "Always allow" (`persist: true`) writes `{ action, target, effect: "allow" }`
to `agent.json`.
What asks in `auto` (the default for every agent) is short on purpose: Hard Red Lines
(`critical`: `curl|sh`, `rm -rf /|~`, force push excluding `--force-with-lease`, `sudo`,
`chmod`/`chown -R /|~`, persistence hooks, and actual writes to protected host files like
`~/.ssh`, `~/.aws`, shell rc files, `.git/config`, and `.git/hooks`), explicit `permissions`
`ask` rules, `agent.approve` / MCP `"approve": "always"`, LAN browser hosts (loopback
auto-allows in `auto`), per-app `computer` control, and high-impact setup/admin tools (secrets,
host code, trust elevation, destructive actions). `delegate`, `ask_conversation`, `send`
(guarded by each source's own allowlists), `AGENTS.md`/memory edits, added MCP servers, and
routine setup/admin tools run silently in `auto`. `safe` mode OS-sandboxes to the workspace and
prompts when reaching outside or changing non-local setup; `manual` mode OS-sandboxes and
prompts on every mutating, outbound, or setup action; `bypass` skips all permission dialogs and
path/folder/rule/browser-local blocks, prompting only when it needs owner answers or secret
`inputs` tokens.
A `send` through a source whose type reaches the owner and nobody else (`toOwner`, Telegram) is
class `tell`, not `send`: a message to the owner is not information leaving, and an agent that
watches something has to be able to say what it saw with nobody there. Do not make `tell` ask
outside `manual` mode, explicit `ask` rules, and the `approve` list, and do not give `toOwner`
to a type that can reach anybody else. "Always here" is offered wherever the same question
would come again; for a critical call it is kept by the kind of action (`critical:<note>`), not
for the whole tool.
A sub-agent never waits for the owner: where anything would ask, a sub-agent's session is
refused with `SUBAGENT_CANNOT_ASK` (`lone` in `coreExtension`, `profile.leaf` in `src/tools.ts`),
and its conversation can ask. A new place that asks does the same. The UIs show several open
requests as one list with closed rows and one yes for all: a place that asks sets `critical` on
its request where its `why` says so, which is what a closed row warns with. The list holds no
request with something to type or pick, and its yes to all waits a moment after a row has
joined; grouping changes how it is answered, never what is asked. A sub-agent differs from its
conversation in the model it runs on and how much it reasons (`TaskMeta.model`, `.thinking`;
`modelOf`), and in nothing the gate looks at.
A tool of the app control server has its class from `ctx.app`: looking is `look`, acting is
`local`, so that a click is not asked about. What stands in for that is the owner's yes per app
(rule 13); do not take one away without the other.

## Rule 6: Secrets stay in `.env`

They are interpolated into the configuration and never exported to
`process.env`; `shellEnv()` builds the environment for child processes from an allow-list.
With the whole account it is the owner's own environment instead, without the daemon's
variables and without anything whose name looks like a credential.
Anything a source holds should be registered with `source.secret()` so it is redacted from
events and logs. A secret an agent passes to `add_source` was typed into a conversation
first: `SourceHost.add` redacts it from then on and scrubs it from stored events and tasks.
The way that avoids this is the default: a tool leaves the secret out, the approval request
lists it under `inputs`, and the owner's answer brings the value straight to the tool
(`ApprovalDecision.values`, never in an event). A new tool that needs a secret does the same.
A sign-in a source makes itself (`mail` with `signIn`: the owner signs in at Microsoft with
a code, pine is handed something it renews at every connection) is not a value anybody typed, and it
changes all the time: it is kept in the source's own storage (`source.kv`, pine's database
in its home) and goes when the source is removed. It is sent to the address it is for and
to no other: where that is, is fixed in the code (`oauth.authority` in
`src/sources/mail.ts`, which only a test moves) and never an option of a source. What the
owner is shown of such a sign-in (the page, the code) is checked to be what it claims;
nothing else the sign-in server writes is shown, logged or put into a status line. Waiting
for the owner never holds up the start of a source: at boot it would hold up pine.
A remote MCP server's `headers` are its key. Besides the server's own calls they go with one
thing: a `download` of an address that one of that server's tools returned in the same
conversation, as it was returned (`noteLinks` and `keyFor` in `coreExtension`). Not with an
address the agent wrote itself, not along a redirect, and not for a server that `taints`.

## Rule 7: A source that sends decides where to

Telegram sends only to the owner's chat; MQTT
publishes only to `publish` topics. That check is also what `toOwner` of a type rests on
(rule 5): the type's own code refuses every other recipient, whatever a call names. Do not move those checks into routes, prompts or the
`send` tool. There is one way to connect pine to something outside, in or out: a source
type in `src/sources/` with a schema. Do not add a second mechanism beside it.
A type that has to go and look uses `source.poll` and `source.changed`, never timers of its
own: the first look reports nothing, an unchanged look does nothing, a failed look backs off
and shows in the status. A status line is read by agents without the outside-content mark,
so it never repeats outside text (`harmless()` in `watching.ts`). A type that runs a command
uses `source.exec`, which is the sandbox of the agent the source belongs to, and for a
command that keeps running `source.follow`, which is the same sandbox and is refused on
Linux for the reason rule 12 gives (`Guard` protects nothing while a command runs on).
A type that is told things (a listener, a held connection) bounds what it passes on: each
event's text is cut (`clip`, `shown`), and how many a minute is capped (`capped`), so that
a device that talks all day fills neither the event log nor a conversation.
An address a type connects to is the one the owner confirmed: public unless it says by
itself that it is local or `local` was set (`publicOnlyAgent` for fetch, `reachOptions` in
`src/net.ts` for a socket), a redirect only on the same host, an address a device hands
back never followed to another host (onvif), and a token only to the host it was given for.
A type that listens on a port (ftp, smtp, syslog) receives and nothing else, and needs a
password or a list of client addresses, or says in the owner's dialog that anyone on the
network can write to it.
A type that needs a program of its own (system) builds it from pine's source into the
source's folder in pine's data, where no agent writes, and starts it by its path with
fixed arguments. Where pine carries the program built (the Pine app: `src/prebuilt.ts`),
it is the one beside the source in pine's own code, found by the source's hash, and no
other place is looked in. Which program the daemon runs is never an option of a source: a test puts
its stand-in into the module (`standIn` in `src/sources/system.ts`). The same holds for
the system's own tools a type starts (`ping`, `stty`): an absolute path, a fixed list of
arguments, and what comes from the options checked to be exactly what it claims.
The `slack` type runs on Slack's SDK (`@slack/web-api`, `@slack/socket-mode`), and pine
keeps what the SDK does not give: the Web API goes through a `fetch` of pine's own (the
address guard, no redirect, the token only to the API host and `*.slack.com`, an upload
form rebuilt because the SDK's does not survive undici's fetch), the SDK's own reconnect is
off and `hold` reconnects (a failed reconnect of the SDK's is thrown where nothing catches
it), rate limits are waited for by pine so that the wait ends with the source, and sockets
are cut by pine when the source stops. Two SDK internals are relied on, the `ws_message`
event and a throw from an `authenticated` listener: look at both when the SDK is upgraded,
and run `test/chat.test.ts`, which fails without each of these.
After a time without a connection the `slack` type asks for what was written meanwhile
(`catchUp`): only where it listens, and every message it finds goes through `written()`,
so the same filters and the same cap hold as for one it was told. What it could not look
at is said in the `gap` event (`missing`), never left out: a new reason why something was
not looked at goes there. The gap in the status line is fixed text and times.
A source that can be asked (`reads` on the type, `onRead` in the source, the agent's
`read_source`) decides what may be read as it decides where it sends: never more than it
was set up to listen to, checked in the type's own code whatever the call names (slack:
`listensTo`). `read_source` is class `look` and is not asked about. It is registered only in
the owner's own conversations, never for a run started from outside, and never for a
sub-agent. A new type that can be read keeps those checks.
A type that reads what people write (mail, slack, matrix, discord, zulip) is a watcher: never
`talks`, never `toOwner`, never `owner` in its plan. A sender line can be forged, and a
channel reaches other people. What it sends goes only where the owner listed (`sendTo`).
A new type is a program inside the daemon: `add_source_type` is the main agent's alone (never
registered for untrusted `~u` runs), asks the owner outside `bypass`, and runs
the copy pine took, not the agent's file. Keep all three.
An extension (`src/extensions.ts`) is a program inside the daemon in the same way, and
`add_extension`, `update_extension` and `remove_extension` keep the same three: the main
agent's alone (never registered for untrusted `~u` runs), put to the owner outside `bypass`
with what `propose` found (the pinned version; that it is a program), and
what runs is what pine installed into its own home (`<home>/packages`, `agents/<id>/packages`),
which no agent writes. A file an agent names has to lie in its workspace and is copied as files,
a link in it refused. A source is `npm:`, a git address on `https` or a path, checked to be
nothing git or npm could take for an option (`kindOf`, `GIT`). npm runs a package's install
scripts only when the owner's dialog said so (`scripts`). Nothing updates by itself, and
looking at the list never fetches anything. pi's own folder (`~/.pi`) is looked at for the
owner's Settings (`inPi`) and never loaded from: other programs write there.
`test/extensions.test.ts` fails without each of these.

## Rule 8: Web access never reaches the local network

The `http` source does only for an address
the owner confirmed as local; a public one goes through `publicOnlyAgent`. `mcp/web.ts` checks addresses when it
connects; `mcp/browser.ts` sends all browser traffic through its guard proxy, withholds the
Playwright tools in `ALWAYS_BLOCKED`, and restricts `UPLOAD_TOOLS` (`browser_file_upload`,
`browser_drop`) to owner conversations (`window: true`) with daemon path gating (`checkPath` +
protected-path `critical` classification in `src/agents.ts`/`src/actions.ts`). Browser downloads
in owner conversations are moved strictly from Playwright's scratch dir into daemon-owned
read-only `data/downloads/<agent>/` (pruned by `cleanup.scratchDays`). When Playwright MCP is
upgraded, list its tools again and add anything that runs code in the server or touches raw state.
The browser has no window unless the owner's conversation asks for one (`browser_show`,
`browser_hide` in `mcp/browser.ts`): the daemon says which sessions may (`window`, set where
the server is registered, never for a run started from outside), and the guard proxy and
the blocked tools are the same with a window as without.
A proxy carries only what a browser asks it to carry. What a browser sends without asking
(WebRTC's own UDP, QUIC, name lookups of its own) is switched off in the browser itself,
for every way pine starts one (`NO_WAY_AROUND` in `mcp/browser.ts`). The `live:` test
"reaches nothing nearby" in `test/browser.test.ts` listens on a UDP port for anything that
gets out: run it (`npm run test:live`) when Playwright MCP is upgraded, since the switches
are Chromium's and a new build can rename one.
The Pine app on this computer has the agent's browser itself: while it runs, the browser of an
owner's conversation is a set of tabs in the app's window (`desktop/electron/browser-host.ts`),
each a `WebContentsView` with a session of its own, sandboxed, with no preload and no way to the
app's page or its main process, laid over the panel beside the conversation. The owner uses the
page itself there. The app says where it is with its heartbeat (`/browser/embedded`, `host`,
only to this computer's pine), the daemon writes that into pine's data (`BrowserViews.host`,
read by the browser servers of an owner's conversations with a door: `hostFile`, `room`), and
`mcp/browser.ts` starts Playwright's server against it (`--cdp-endpoint`) instead of a Chromium
of its own, and moves back to that one when the app is gone (`move`: the page is opened again,
the logins go along when the browser that is left still answers). What Playwright talks to is a
browser made of each tab's own debugger, behind a WebSocket on the loopback with a word: it
reaches the tabs of the conversation the connection names and nothing else, never the app's own
page, where the owner answers pine's questions. Never turn on Chromium's remote debugging port
for the app instead. Every tab's session goes through the connecting server's guard proxy,
loopback included (`<-loopback>`), what goes around a proxy is switched off for the whole app
(`BROWSER_SWITCHES`, and each tab's WebRTC policy), a tab asks for no permission, routes
downloads only through Playwright's `Browser.setDownloadBehavior` (canceling otherwise) and goes to
nothing but `http(s)` by itself, and the blocked tools are the same. Since
the owner can act in that page at any time, every call of the agent's is guarded there as with
a window (`guarded`). Elsewhere (the phone, the web client, another machine's pine, pine
without the app) a UI that shows the browser gets it as pictures and hands back what the owner
did in them. The browser stays the one the agent has: the same process, the same guard proxy,
the same blocked tools, no window. `mcp/browser.ts` has a door for that (`startViewDoor`): a server on the loopback that
answers only who says the word it wrote into a file in pine's data (`viewFile`, which
`browserSession` hands to an owner's conversation and to nothing else: no run started from
outside, no sub-agent). The daemon goes through it for the control API alone
(`src/browser-view.ts`); no agent has a tool for it, and what the door says about a page (an
address, a title) is handed on as one line of text each. What the owner did is checked piece
by piece by the browser's server (`cleanOps`, `webAddress`) and goes into code of the server's
own as values (`OWNER_HAND`), or, for a single click, a key and plain letters, to Playwright's
own input tools as values: `browser_run_code_unsafe` is used by the server for this and
stays closed to the agent (`ALWAYS_BLOCKED`); the tools that act at a place in the picture
(`browser_mouse_*`) are the agent's as well, among its core tools, for what has no element to name. Never put text from a page, an agent or the owner into that code as code,
and never give the door a road that does more than look and act in the page. An address on
this computer that the owner types there is allowed for the conversation by it
(`browserOpen`: the control API is the owner); pine's control port is refused there too.
A link in an answer goes there by a click only when it is on the web: one on this computer
or the local network opens in the owner's own browser, and reaches the conversation's only
by the item of the link's menu that names the address it lets the agent reach
(`store.openLink`, `localAddress` in `desktop/src/text.ts`), since its words may be outside content.
Where that conversation's browser is not up, `browserOpen` brings its session up as a
message of the owner's would, without a turn (`wakeBrowser`): only for a conversation there
is, only as the owner's, and nothing else of the view starts anything. The addresses an
agent opened are kept for that view (`visit`, kv `visited:`): only a navigation that ended
well in an owner's conversation, so never one that was refused, as an address of the web
without a name and password (`keptAddress`), and handed on as lines of text that only the
owner's click opens.
`browser_input` follows the same queue and owner-hand check. The gate and the browser server
both check the individual tools behind each step (`browserInputTools`). A touch can be a tap,
drag or scroll. Both visual checks and captures require screenshots. The server validates the
whole plan before playback. Playwright's `--init-page` hook runs on the Node `Page` object,
not in page JavaScript. Only a Pine-generated number goes into the fixed script; the plan
and cancellation travel over child-process IPC. Never accept code, filenames, CDP methods,
other tabs or targets as input steps. In hosted tabs reuse the attached debugger, never open
a browser-wide debugging session. See [chrome.md](chrome.md#browser-input).

After the owner's hand was in the browser, the agent's next call is checked against what it
last saw, as with a window (`shared`, `guarded`). While such a UI says it is there
(`browserEmbedded`), the gate tells the browser's server before `browser_show`, which then
opens no window.
The `http` source with `render` looks at a page with the same browser, in a helper of its
own (`mcp/render.ts`, started by `rendered` in `src/watching.ts`), behind the same guard
proxy, loopback included, and with what goes around a proxy switched off (QUIC, WebRTC
outside the proxy, the browser's own name lookups). It has no tools. Of a source's options
it is handed an address, a selector and an attribute name, and those reach the page as
values, never as script. A local address is opened only where it is local by its own name
(`localTarget`), and then exactly that host and port, which the source writes into its own
folder in pine's data; a name that needs a lookup is refused together with `render`, also
with `local: true`, and so is pine's control port. A look counts only on the host that was
confirmed (`sameSite`). The helper gets none of the daemon's environment, is read one
bounded line from, and is gone with its browser when the look ends, whatever ends it
(`sweep` for a helper that had to be killed outright). Never give it a token or a header:
the browser would send it to every address the page loads from. It cannot go behind
`helperArgv()`, which has no network: like the browser server, what contains it is
Chromium's own sandbox and the proxy.
The browser has one exception, and it is the owner's: when an agent itself opens an address
that is local by its own name (`localTarget` in `src/net.ts`), or a DNS hostname matched by an
explicit per-host or domain-scoped `browser:local` rule (`isExplicitBrowserLocalRule` in
`src/permissions.ts`, such as `dashboard.example-tailnet.ts.net:443` or `*.ts.net:443` — never a
catch-all `*`, `*:*`, or `*:443` wildcard), outside `bypass` link-local and cloud metadata
addresses (`isMetadataHost`: `169.254.0.0/16`, `fe80::/10`, `fd00:ec2::254`,
`metadata.google.internal`, `metadata.goog`, `metadata`, `instance-data`) and pine's control
port are hard-blocked. Next, ordered `permissions` rules for
`("browser:local", target.key)` run (outside `bypass`, `deny` blocks, `allow` passes silently, `ask`
prompts even for loopback). Loopback hosts (`127.0.0.1`, `localhost`, `::1`, via
`isLoopbackHost`) auto-allow in `auto` mode unless an `ask` or `deny` rule says otherwise; LAN
and other private hosts (and `ask`-matched private DNS hostnames) ask once per `host:port` per
conversation (with `persist` to save a `browser:local` rule) unless allowed by `permissions` or
`bypass`. In `bypass`, local targets and explicitly matched private-DNS targets auto-allow
without blocking or prompting. Once allowed — or when the owner types a local or
private-resolving address into the Pine app's browser bar (`browserOpen`) —
`AgentManager.allowLocal` writes the host and port into pine's home, where the guard reads it
and no agent can write. In `mcp/browser.ts`, `vet()` ALWAYS resolves DNS first for every
hostname (even owner-approved local/private names — never bypassing DNS), hard-blocks EVERY
resolved IP against cloud metadata (`isMetadataHost`), pine's control port (`controlPort`,
stamped by `browserSession`), and loopback/unspecified addresses (`isLoopbackHost` /
`isUnspecifiedAddress`, unless the hostname itself is loopback), and `startGuardProxy()` connects
strictly through the vetted/pinned resolved IP(s) with zero second DNS lookup so DNS rebinding
cannot pivot to metadata, pine's control port, or loopback. Nothing a page reaches by itself is
asked about, and a run started from outside (`~u`) cannot ask and gets no `localFile`.
A login of the owner's vault gets into a page only through `browser_login` (`src/vault.ts`, `src/browser-login.ts`).
Connecting, unlocking and locking are control-API-only, and the master password goes to `bw` on a pipe, never in an
argument, an environment or a file. pine runs only the `bw` it downloaded itself, by a version and checksum in `src/vault.ts` (or, when
the owner updates it on a Mac, by GitHub's checksum and Bitwarden's signature), from
its own data, never one on the PATH that an agent could have replaced; `bw serve` answers on a socket pair, so nothing else can reach it. The agent names
fields, never values; the page's address picks the login (`loginFits`), from the vaults, folders and collections the owner turned on (none at first). The gate asks unless a
`browser:login` rule allows that site and account. The password goes to the browser's server sealed for a key only that
process has, once, and `mcp/browser-player.ts` checks site, frames and field again before each value. `withoutSecrets`
takes it out of every answer. No `browser_login` beside `browser_evaluate`, in a sub-agent or in a run from outside
(`test/vault.test.ts`).
The owner's own browser (Chrome, Brave, Edge with pine's extension: `extension/`, `mcp/chrome.ts`,
`src/chrome.ts`) is the one place where a browser of an agent's is not behind the guard, and it is the
owner's decision: it is their browser, with their logins and their network, and they said the agent may
work there. There is no guard proxy in it and none is to be pretended. What holds there instead: only an
owner's own conversation gets it (`chromeFile` from `browserSession`, never a run started from outside,
never a sub-agent), by the owner's setting (`defaults.browser`) or the agent's `browser_to_chrome`, which
asks nobody. The agent reaches the tabs of its conversation's tab group and no other tab: the ones it
opened and the ones the owner dragged in, and a tab dragged out or cancelled on the browser's own bar is
let go at once. The host (`mcp/chrome.ts`) is started by the browser for pine's extension alone
(`EXTENSION_IDS`, the browser's own check and the host's), its door is a WebSocket on the loopback with a
word kept in pine's data, it refuses whoever names an origin, and a tab's session has no say over other
tabs or the browser (`NOT_IN_A_TAB`). No login is carried into the owner's browser or out of it (`moveNow`
in `mcp/browser.ts`), the blocked tools are the same, and since the owner uses those tabs every call is
guarded as with a window. Cloud metadata addresses and pine's control port stay hard-blocked by
the gate, and a local address the agent opens itself still passes the same `localTarget` and
`permissions` checks there. Only the owner registers the host with the browsers
(`connectChrome`: Settings, `pine chrome install`; no tool), nothing is written before they did, and what
is written is fixed text and paths of pine's own. `test/chrome.test.ts` fails without each of these.

Attaching to a local Electron app or Chromium browser over CDP (`browser_attach` in `mcp/browser.ts`,
validated by `cdpTarget` in `src/net.ts` and `probeCdpEndpoint` in `mcp/browser.ts`) is restricted to
owner conversations in `auto` or `bypass` mode (never untrusted `~u` runs, never sandboxed `safe`/`manual`
runs; gated both by registration in `browserSession` and dynamically in `coreExtension`). Endpoints must
be strictly loopback (`127.0.0.1`, `localhost`, `::1`) with an explicit port, `http:` or `ws:/devtools/...`
only, no credentials or query/hash; Pine's own control port, guard proxy, browser host, Chrome host, and
view door ports are refused; `/json/version` is probed on literal loopback IPs only (`redirect: "error"`)
with `webSocketDebuggerUrl` pinned to the same loopback port and `/devtools/` path before Playwright
connects. `browser:cdp` permission rules govern `allow`/`ask`/`deny` outside `bypass`. `ALWAYS_BLOCKED`
and URL scheme checks remain enforced, no cookies or storage state are carried in or out, `hostPoll` never
overrides an active attachment, and detaching (`browser_to_pine` or `browser_close`) retires Playwright
without sending `browser_close` to the external app.

## Rule 9: The terminal UI shows where a link goes

Markdown is rendered with hyperlinks off, so a
link's target is printed next to its text, and `Linked` makes only printed `http(s)`
addresses clickable. Do not render agent output in a way that hides a link's target.

## Rule 10: The terminal UI is only a client

It uses the control API like the CLI; it must not reach
into the daemon, so that attached and embedded modes behave the same. What is changed about a
conversation, by the main agent or by the owner in any UI, reaches it as an event
(`pine/conversation`), and its tabs follow (`followed`): a tab opened that way never takes the
place of the one the owner is in. The functions that make the change say it themselves
(`pinSession`, `renameNow`, `removeSession` in `src/agents.ts`), so no caller has to remember
to, and a UI hears of its own change too and has to take that. The topic is one only pine
publishes on: the control API refuses it like every topic of pine's own (`RESERVED_TOPICS`,
`POST /events`), since a UI acts on it. The same event says that the owner gave a conversation another
folder or a worktree in another UI (`folder`, from `setFolder` in `src/agents.ts`). It names
the conversation and nothing else; where it works now, each UI asks the control API.
The desktop app (`desktop/`) is a client in the same way, and a stricter one: it does not
load pine's code and reads none of pine's files, the token included. It asks `pine service`
(`src/service.ts`) for a daemon and is told where it answers; from then on it uses the
control API. Whatever a settings page changes, the daemon changes, in `src/owner.ts`, with
the check and apply functions the main agent's tools use: do not give the app a way to
write a configuration file, and do not write a second check for the owner's hand. What the
app's page draws is content from outside (an answer can repeat a web page), so the page
holds no token and has no Node: `desktop/electron/main.ts` makes every call for it, takes
calls from the app's own page only, serves nothing but pictures, video and sound straight
from the daemon (`MEDIA`; where the page of an agent's browser is a picture, it is drawn by
`desktop/src/Browser.tsx` and never loaded into the app's page: the app's own browser is a view
of its own laid over it, rule 8), opens only `http(s)` addresses and only in the owner's browser,
and sets the policy that lets the page load nothing from the web. Text from an agent or a
tool is drawn by `desktop/src/markdown.tsx` (parsed, cleaned, links with their address
beside them, a picture on the web as a line to click) or as plain text, nowhere as HTML.
It renders with Streamdown, whose defaults are not safe here, and replaces three of them:
its cleaning rules (`CLEAN`), its link component and its image component. On every upgrade
of Streamdown read its defaults again and run `npm run desktop:test`.
`desktop/test/renderer-security.test.ts` is the pure-Node test for it; keep it failing without each of the three.
A view of the owner's (<home>/views, `src/views.ts`, docs/references/views.md) is the one script
the page runs that is not the app's, and it runs in the page's one frame (`desktop/view.html`,
`desktop/src/view-frame.ts`): sandboxed with `allow-scripts` and nothing else, so its origin is
nobody's, under a policy of its own that allows no address (`VIEW_CSP` in `desktop/electron/daemon.ts`;
the page's own policy allows that frame and no other). It is handed the state that
`desktop/src/view-state.ts` builds anew from an allow-list (names, modes, states, tool names: never a
prompt, an answer, a path, a tool's arguments, an event's text), and what it asks the panel to show or
open is checked against what the panel knows (`knownTarget`). Never add `allow-same-origin` or another
permission to the frame, never hand it the bridge, the token or text, and never let it import more
than `pine/view`. `desktop/test/renderer-security.test.ts` pins the view frame's `sandbox="allow-scripts"`,
`VIEW_CSP`, and isolation rules in pure Node; keep it failing without the sandbox. Only the desktop app's bridge says it can run a view (`AppState.views`);
the mobile app and the web client build no frame and show no view.
The terminal beside a conversation (`desktop/electron/terminal.ts`) is the owner's own shell,
run by the main process; the page only types into it. What an answer holds reaches it only by
the owner's press on a code block's Run button, and only a block whose every character shows
as itself (`desktop/src/runnable.ts`): nothing types into it by itself, and the preview has none.
How such a block went goes back to the conversation (`POST /agents/<id>/terminal`,
`terminalNotice` in `src/background.ts`) as a `notify` task in pine's words with the output
quoted, like a background command's end: only for blocks run with the button, never what the
owner typed, and the agent never waits for it.
The page in an ordinary browser (`npm run dev:preview` in `desktop/`, a development tool and
no part of the app) is held to the same: Vite's server (`desktop/scripts/preview.ts`) stands
where `main.ts` stands, holds the token and makes every call through the same module
(`desktop/electron/daemon.ts`), only for a POST of JSON from the page's own loopback origin,
and sends the same policy. The page's stand-in for the bridge (`desktop/src/preview-bridge.ts`)
exists only in that dev mode and in no build; `desktop/test/preview.test.ts` fails without
the check of the origin and the content type, and when the stand-in reaches a build.
The mobile app (`mobile/`) is another holder of the token, beside `main.ts` and the preview's
server, and is held to the same: its
native plugin (`mobile/android/.../PinePlugin.kt` on `mobile/core` on Android,
`mobile/ios/App/App/PinePlugin.swift` on `mobile/ios-core` on iOS) plays `main.ts`'s part.
It makes every call for the page through a channel of its SSH connection (no port on the
phone, where any app could reach it), serves the page only pictures, video and sound under
`MEDIA`'s rules (`mobile/core/.../Media.kt`), opens only `http(s)` addresses outside, lets
the page navigate nowhere, open no window and have no permission, and the page there carries
the same policy. The mobile bridge gives the page these things the preload does not, and
only these: `local: false` in `state()` (no machine of its own), `mediaBase` (the address
the plugin answers media at), `deviceKey` (the phone's public SSH key), `trustHostKey` (the
owner's press on "Trust this key", for the fingerprint shown), and for pairing (below)
`canPair` in `state()`, `pair`, `stopPairing`, `onPairLink`, `onShare`, `readSharedFile`,
`clearShare`, `setShareTargets` and `names` in the stored
preferences. Those hand text and staged share bytes and nothing more: `onPairLink` passes on a link the system
opened the app with and starts nothing, `onShare` delivers validated share metadata (`IncomingShare`) from an Android `ACTION_SEND`/`ACTION_SEND_MULTIPLE` intent or iOS `PineShare` App Group handoff (`pine://share?id=...`) without auto-sending, `readSharedFile`/`clearShare` accept only safe ids under the app-private share cache (20 MB cap, 10 files max), `setShareTargets` publishes only short labels/ids for Android Direct Share, outbound `share` (macOS Electron `ShareMenu`, iOS `UIActivityViewController`, Android `FileProvider` `ACTION_SEND`/`ACTION_SEND_MULTIPLE`, and Web Share API in the top document) validates payloads with `validateSharePayload` (`http(s)` URLs only, sanitized filenames, at most 10 files and 50 MB total, allowlisted daemon download paths only, never `filePaths` on mobile/web, and secret files excluded), `pair` is called only after the owner confirmed the
link in the page and the plugin reads it again before it uses the code, `stopPairing` ends
the pairing that is open, and `names` are the names paired computers gave, for the page to
show. The token and the phone's key never reach the page on any of them. A host key is
trusted only as the owner confirmed it in the page, exactly the fingerprint shown, and a
changed one is refused. `mobile/test/build.test.ts` fails when a build carries the other's
stand-in. What the WebView is kept from (permissions, `onCreateWindow`, a second window, file
access, navigation) no suite of `npm test` reaches: `npm run smoke` in `mobile/` proves each
as a named check, and is run before a release that changes `mobile/` or upgrades Capacitor.
On iOS the same holds with WebKit's names: `PineViewController.swift` wraps Capacitor's UI
delegate (camera, microphone and motion refused, `createWebViewWith` gives nothing and hands
only `http(s)` to Safari) and turns link previews and, in a release build, the inspector off;
`PinePlugin.swift`'s `shouldOverrideLoad` cancels every navigation off `capacitor://localhost`;
media come only through the `pine-media:` scheme under the same rules (`MediaScheme.swift`
on the core's `mediaRequest`), the one media origin of the iOS page's policy. The phone's key
is kept in the Keychain on this device only. `npm run smoke:ios` proves each as a named check.
The mobile app also pairs with the Pine app's access host (browser access, below), and the
same holds on that path. The data channel lives in the native plugin's core, never in the
WebView (`Peer.kt` behind `WebRtc`, Google's libwebrtc in `LibWebRtc.kt` on Android;
`Peer.swift` on libdatachannel on iOS), and only SSH runs over it, end to end; the token and
the phone's key stay native, and the phone signs in with the key it already has. A pairing
link, whether pasted, opened as an App Link (`https://pine-main.drcmda.workers.dev/` only, for the
release-signed APK, once the relay serves the statement) or as a `pine:` address
(`pine://pair?service=&id=&code=`, exactly those three), is handed to the page as text, read
by one parser on every side (`readPairLink` in `desktop/src/machines.ts`, `pairLink` in
`Paired.kt` and `Paired.swift`, all three replaying `mobile/cases/pair-links.json`), and starts
nothing until the owner's yes in the page; a service that is not Pine's own is named in that
question. The service is `https` and nothing else, checked before anything is reached
(`meetingService` in `Peer.kt`, `openPeer` in `Peer.swift`): the tests reach the access host's
`http` service through a route that only a test's constructor can pass, and a smoke run's TLS
front through an authority that only a debug build (Android's `debug-overrides`) or the smoke's
own simulator trusts. The computer's host key must be the link's machine id during key
exchange, before the phone's key is offered, and a paired computer is refused for good when it
presents another. The app has no scanner and asks for no camera on either system; on Android
the manifest asks for `INTERNET` and `ACCESS_NETWORK_STATE` (libwebrtc aborts without it) and
nothing else, and has the one App Link filter (`mobile/test/config.test.ts`). The cores' suites
prove pairing, refusals (another host key, a changed key, an `http` service, a malformed
link) and removal against the real access host on the JVM and the Mac; the smoke runs prove
it in the real apps, with every hardening check above unchanged.
The web client (`web/`) is the fourth holder of the token, beside `main.ts`, the preview's
server and the mobile app's native plugin, and is held to the same: its web bridge (`web/src/host.ts`) plays `main.ts`'s
part as the top-level document, and the page runs in an iframe sandboxed with scripts only,
under an opaque origin, so that what it draws reaches neither the bridge's IndexedDB, nor the
browser's key, nor the token. The bridge answers messages from that iframe's window alone,
only a method of the fixed list (`web/src/protocol.ts`), with its arguments checked one by one
as `main.ts` checks its IPC; never add `allow-same-origin`, or any other permission, to the
iframe. The browser's key is made non-extractable by WebCrypto and only its public half is ever
exported. A host key is trusted only as the owner confirmed it in the page, exactly the
fingerprint shown, before the key is offered, and a changed one is refused. The daemon is
reached through a direct-tcpip channel to the server's loopback and nowhere else, media come to
the page as bytes under `MEDIA`'s rules, and only `http(s)` addresses are opened, in a new tab
with `noopener`. The page carries the desktop page's policy and loads nothing from the web. The
relay (`web/relay`) sees neither key nor token: it carries SSH and nothing else, to public
addresses only, capped per client address, and keeps and logs nothing. To a Tailscale Funnel
name (`.ts.net`, on Funnel's ports alone) it connects by that name through TLS, the
certificate checked for it, after the name's addresses passed the same check. Its one way to the
loopback, `RELAY_ALLOW_LOOPBACK`, is the smoke's, given to `wrangler dev` on its command line;
`web/relay/test/loopback.test.ts` fails when a configuration that is deployed sets it. What no
suite of `npm test` reaches (the opaque origin, a message from another window, the token kept
from the page, a frame that navigates itself making the whole client start anew) `npm run smoke` in `web/` proves as named checks.
Browser access (`desktop/electron/access/`, `docs/adr/0004-browser-access.md`) lets a browser,
or the mobile app, paired at the computer that runs the Pine app reach that app's own pine, peer to peer
(the mobile app's side of it is the end of the mobile app's part above). The access server in the app's
main process is an SSH server with two permissions and no third: it answers the exact string of
`remoteCommand()` (compared, never run) with the service line of this computer's own daemon (its
token included, handed to a client that signed in, as `sshd` would hand it), and
opens direct-tcpip channels to exactly that line's loopback host and port. Every other request
(a shell, a pty, a subsystem, another command, another destination, a password,
keyboard-interactive) is refused, it accepts only Ed25519 keys paired at that computer, at most 8
connections at a time and 20 seconds to authenticate; do not widen it without a test that
shows why it is still safe. A key is paired only by the owner's Allow at the computer, after a
one-time code from the QR code (compared in constant time, consumed on first use) and four
digits shown on both sides; refused or expired, nothing is stored, and a removed device's
sessions are cut at once. The primary host waits at the owner's service only: `pine://pair?service=` opens a secondary host
(sharing the store, never announcing on Bonjour or accepting nearby requests) at a preview of the
web client alone, with Test services on (off by default, the owner's switch) and the origin exactly
one of `testServiceOf`'s; Allow there takes the device's four digits typed (compared in constant
time). An unused test pairing closes the secondary host when it ends; once paired, the secondary
host stays up beside the owner's service (which never changes) until Test services is turned off,
the service changes, or Pine stops, and removing a device cuts its sessions on both hosts
(`desktop/test/access-control.test.ts`). The host key is kept encrypted with the keychain (Electron's safe
storage), and a device's name is plain text of 60 characters at most. Direct WebRTC tries first
using STUN servers only (any TURN entry returned by the service is dropped). When a direct peer
link can't connect, the client upgrades to an end-to-end encrypted WebSocket tunnel
(`pine-relay-v1`, `src/access/relay-codec.ts`) through the connection service's `/meet/relay`
route: the Durable Object pairs the client and host sockets with a single-use token and forwards
binary frames (max 128 KiB) in memory with zero storage, while the client verifies
`SHA-256(hostBlob) === machineId` and the host's Ed25519 signature over both ephemeral X25519 keys
before deriving AES-256-GCM directional keys or sending any plaintext (preventing MITM even from a
compromised Worker). The pairing link
(`#pair=<machine id>.<code>`, in the fragment, which no server sees) is the second way a host
key is trusted in the web client, beside the owner's press on "Trust this key": the machine id
is the fingerprint of that computer's host key, accepted once, for the machine that link names alone,
never over a key kept for it already; the bridge takes it out of the address before anything
else (`takePairLink`). The data channel lives in the web bridge, never in the page's iframe,
and carries SSH end to end. On an iPhone or iPad the bridge asks, before it uses the code,
whether the Pine app or this browser pairs (`web/src/app-choice.ts`, drawn by the bridge's
document over the iframe); "Open in the Pine app" opens the `pine:` address and uses nothing.
The relay serves `/.well-known/assetlinks.json` only when `ANDROID_CERT_SHA256` is a list of
up to four SHA-256 fingerprints (the release key and Google Play's app signing key), for the
package `dev.pmndre.pine` alone (`web/relay/src/site.ts`). The Worker carries SSH for the relay (while `RELAY` is on: on in
the configuration of `wrangler.jsonc`, so on every channel's deployment, the official service included, where it is open to
anyone, capped per client address, SSH only and public addresses only; the page names it in the
SSH view, `relayLine` in `desktop/src/machines.ts`, so that the owner knows it is there) and, for meetings, small opaque messages (`web/relay/src/meet.ts`: at
most 64 of 16 KiB each, for 30 seconds), and keeps no storage: a computer waits under a machine id
only after it signed the service's challenge with that key, and the Durable Object's state is
its open sockets. The smoke proves pairing from end to end, and that the page's policy and its
iframe's sandbox are unchanged on that path.

The watch apps are clients of the phone's app, one step further out: a watch holds no key, no token
and no address, and what it sends is never a call of the control API but one of the requests
`WatchDesk` lists (`mobile/core`, `mobile/ios-core`; `mobile/cases/watch.json`, replayed by both).
The phone decides, not the watch: a yes is for once, never `always` or `persist`; a yes to a
request that needs something typed in, or that is longer than the watch shows, is refused; and a
conversation of outsiders (`~u`) is neither read nor written to.

## Rule 11: Only the owner opens a folder for a conversation, and looking at one runs nothing

`setFolder` in `src/agents.ts` is reached from the control API only; there is no tool for it.
It refuses pine's home, pine's code and other agents' workspaces in either direction, and a
run started by outside content does not get the folder. A task one agent hands to another
(`delegate`, without a thread) is done in the conversation's folder for that one run
(`TaskMeta.folder`); a conversation the other agent keeps never gets it that way. `src/workspace-view.ts` serves the
code pane: every path is resolved and must stay inside the folder, and `git` runs behind
`helperArgv()` without write access or network and with everything a repository's
configuration could make it start turned off. Keep new git calls on that `git()` helper.
Git in pine's own checkout (`pine update`, and `versionOf()` in `src/update.ts` reading the
release tag) is outside this rule: that repository is pine's code, which no agent writes.
A worktree (`src/worktrees.ts`) is a folder of the same kind: only the owner makes, merges,
updates and discards a conversation's own worktree, through the control API (`makeWorktree` and
the others in `src/agents.ts`; one that is nobody's any more is tidied as rule 17 says). A
sub-agent's or delegated task's worktree (`kind: "task"`, via `worktree` of `subagent` and
`delegate`) is made from the folder the owner opened for its conversation, belongs to that
conversation (`owner`), stays open on disk when changed so follow-up tasks can re-enter it, and
may be removed only by that conversation (`remove_worktree`, never touching a conversation's own
worktree or another conversation's). What a run in a worktree may touch of the repository's shared
git folder comes from pine's record of it (`gitRights`, `Roots.fixed`), never from a file in the
worktree, and goes into both sandboxes; ignored directories linked from `.worktreeinclude` are
verified real directories inside `repo` and granted read-only in `gitRights`, never writable.
pine's git calls for it run behind `helperArgv()` and replace every filter and merge driver
the repository names (`neutral`): its configuration is one an agent may have written. When the
owner creates or updates a conversation worktree whose base is a remote-tracking ref (e.g.
`origin/next`), `fetchRemoteBase()` runs a single best-effort hardened `git fetch` for that ref
behind `helperArgv([common], { network: true })` (still read-only everywhere outside `<common>`),
refusing any repository whose local `.git/config` sets executable or protocol overrides
(`core.sshCommand`, `core.askPass`, `core.gitProxy`, `credential.*.helper`, `remote.*.uploadpack`,
`remote.*.vcs`, `remote.*.proxy`, `protocol.*.allow`), locking protocols to an explicit allowlist,
and falling back to the cached local ref on failure.
Undo is the owner's in the same way (`AgentManager.undo` and `.redo`, `src/undo.ts`): the
control API only, no tool, and only a message the owner typed is taken back
(`ownerMessage`), never a run that outside content started. It is the one place where the
daemon's side writes a folder. `src/snapshots.ts` records the folder as git trees in a git
directory under `data/snapshots`, which no agent can write, and restores through the same
`git()` helper with `write` naming that directory and the folder: the sandbox keeps it
inside, not a path check. That git reads neither the folder's settings nor the owner's
(`GIT_CONFIG_GLOBAL`), and its `info/attributes` turns off filters and text conversion. A
restore sets only paths that two recorded trees differ in, through git, which does not
write through a link. Taking a message back puts the conversation's outside-content mark
and what the owner allowed it (`setRights`) back to what they were before that message,
never to more.
An editor in a UI saves a file of a conversation's folder through the control API
(`POST /agents/<id>/view/write`, `writeText` in `src/workspace-view.ts`): the owner's own
hand, no tool. The folder is one an agent writes in, so a path there is never taken at its
word. The bytes are put into place by `putInto`, a helper behind `helperArgv([folder])`
that writes a new file beside the target and moves it over it: the sandbox keeps the write
inside the folder whatever a path has become, and a link or a second name of a file
elsewhere is never written through. Without a sandbox it writes nothing. Do not write there
with `fs`, and do not add a second place that writes a folder for a UI.
For a conversation nothing was said in yet the request names the folder its owner chose
(`folder`, `viewRoot` in `src/agents.ts`): it passes the same check as opening it
(`folderProblem`), and counts only while the conversation has no folder of its own.
The file browser of pine's home (`POST /home/write`, `homeWrite` in `src/workspace-view.ts`) is
the same hand in another place, and writes only what `homeEdit` lists: a file in an agent's
workspace, or in `themes`, `views` and `skills` (through `writeText`, inside that folder and
nowhere else), and the files for all agents and the owner's rules for one agent (a fixed name,
taken away and made anew, never written through). All of it is text the owner's API changes
already, or that only looks and draws. pine's configuration is not on that list (rule 10: it
is changed where pine checks it), nor what pine keeps or runs, nor what holds a secret. A link
is what it points at, and no file is made. Add to the list only text of that kind, with a
test: `test/owner.test.ts` fails when a locked file or a link's target is written.
The file tree's changes (`POST /agents/<id>/view/files`, `changeFiles`: make, rename, copy,
move, delete) are the same place: the same route's checks, and `inFolder`, the helper
`putInto` runs in, with a fixed script of the shell per change and the names as its
arguments. A name is looked at for a clear refusal (`nameIn`: the folder it lies in, links
resolved, has to be inside), and its last part is acted on as it is, so that a link is
moved, copied (`cp -P`) or deleted itself and never what it points at. Nothing is put where
something already is. A new kind of change is one more script there, never a second road.
The one exception is `discard` (back to the last commit), which is git's own `restore` and
`clean`: through `git()` with `write` set to the folder and the repository's git directory. It is
refused, before anything changes, when the attributes of any file it would touch name a filter,
since restoring that file would run the program: each file in a folder is looked at, by the
attributes as they are and by those of the last commit. The restore itself runs with every filter
replaced (`neutral`), for attributes that change meanwhile, and never goes into a submodule.

## Rule 12: What an agent left running is found by the daemon, not reported by the agent

Every
shell command notes its process group before its sandbox starts (`Programs.note`, fixed
text that runs with the daemon's rights: nothing an agent wrote goes into it), in a file in
pine's home that no agent can write. A program is one of a conversation's when its group is
on that conversation's list and the shell that led the group is gone. `stop` ends only such
a group, for the control API and for the agent's `stop_program` alike: never a process id
somebody names.
A command the agent puts into the background (`background` on the shell tool) is started by
the daemon itself (`Programs.start`): the shell that waits for it is fixed text (`WATCH`),
the agent's command is one argument of the shell inside the conversation's sandbox, and the
group is noted from what the system said at the start. While that shell lives the command
counts as running, and it is known by its command line, which names the record pine keeps
in its home. Its output is the agent's file: the daemon reads the end of it through the
agent's sandbox (`tailOf` in `src/background.ts`) and hands it to the conversation as
quoted output inside a message of pine's own (`endedNotice`), in a `notify` task, which is
never taken for the owner's words. A run started from outside has no `background`
(the gate refuses it), and on Linux neither has a conversation that read outside content:
what `Guard` takes away after a command protects nothing while a command runs on.

## Rule 13: App control acts in the app that was named, and the owner said yes to that app

Outside `bypass`, the gate checks ordered `permissions` rules for `("computer", appName)` (or
`"screen"` for whole-screen captures) first. A `deny` blocks the app and an `allow` skips the
per-app prompt. Otherwise it asks once per app in a conversation, by the name in the call
(`appTarget` in `src/computer.ts`; the yes is kept in `AgentManager.grants`, like a local
address of the browser, and the prompt offers `persist` to save a permanent `computer` allow
rule to `agent.json`). `mcp/computer.ts` makes the name true: a reference has to belong to that
app, a position has to lie in one of its windows (`landsIn`), and it must have focus for
keyboard input. It never clicks, types or presses in the app pine itself runs in, nor in the Pine app
wherever it runs (`answersHere`: the helper's `host`, or the Pine app's bundle id, `PINE_APP`,
which the copy of Electron a checkout starts carries too), where the owner answers pine's
questions. That is pine's own place, not a list of forbidden apps: there is none, on purpose,
and none is to be added. The helper only does what it is told; a check that decides who may do
what belongs in `computer.ts`, where the tests reach it with a stand-in for the helper.

`app_input` has one target for the entire sequence. Steps cannot name a different app, pass
helper commands or leave keys or buttons held between calls. The gate checks the permissions
for the individual actions too (`appInputTools`). Windows touch requires all four pointer
permissions. The helper checks every contact before sending a frame and cancels outstanding
contacts if playback stops. `capture` and `waitForChange` require
`app_screenshot` permission and a window picture for the same process. Neither can select a
display. Only `capture` can run during a hold, inside the same native call. Helpers check
focus and pointer ownership during playback and release held inputs if interrupted. macOS
delivers keys to the named process, but routes pointer and trackpad events through the window
server. Windows and X11 route all input globally. Checking before dispatch can't rule out a simultaneous focus change.
Where there is no desktop it can act in (Linux under Wayland or without a display, any other system) the server is not
registered, and started by hand it offers nothing and says so.

## Rule 14: Boards preserve run trust, and nothing on a board stays taken

A post (`src/boards.ts`) carries the trust of the run that wrote it, a result that of the run
that settled it, and whatever shows a post to a run goes through `shown` in `src/tools.ts`:
`board_read`, the notes at the end of the other board tools' answers, the answer of a pool, and
a sub-agent the pool starts for a task, note, or rework (`Boards.rework`). A new place that
hands board text to a model goes through `shown`. An event of a board (`boardChanged` in
`src/agents.ts`, on `board/<name>/...`, a reserved topic) has the trust of what was written,
never more. The board tools are registered where `Profile.board` says so: in the owner's
conversations, and for a run from outside (`~u`) only where its agent's `untrusted` profile
opts in; such a run makes no board beyond its own conversation, and neither does a sub-agent.
Removing a shared board or item (`board_remove` with scope `"agent"` or `"global"`) asks the
owner in every mode. A task is held by a run of pine's, never by an agent's word: `boardsAfter`
settles
or gives back what a run still holds when it ends — except while that conversation has active
daemon-tracked `background: true` commands (`bgClaims`), in which case the claim transfers to the
follow-up wake turn and releases if stopped, reset, deleted, drained unsettled, or when `init`
gives back everything after a restart. Do not add a claim that outlives its daemon-tracked work,
and do not let a tool settle or update progress on a task for another run. Two things are no exception to that, since they touch nobody's claim: the owner's
hand through the control API, and the conversation that gave out the work closing a task of
its own board that no run holds (a question it can settle itself: `board_done`). A question on a
board is answered by whoever gave out the work, never by a sub-agent (`board_answer` refuses
one): workers of equal standing do not steer each other. A pool's sub-agents may outlive the
call that started them (it comes back when one asks) and the turn, but not their conversation:
`stopPool` ends them when it is stopped. A board holds
text and opens no file; whatever is kept by agent or by conversation goes with it
(`dropConversation`, `dropAgent` from `eraseAgent`, the renames). A UI is told on `pine/board`
which board changed and which post, by its number, how a task stands, and numeric-only progress
(`current`, `total`, `etaSec`), never a word of what
is on it (`label` and `unit` stay out of `pine/board`, `boardBrief`, and views); and a view of the owner's is told numbers, states, times, numeric progress, a board's name and who posted
a task (an agent's name or "you") and nothing else (`boards` in `desktop/src/view-state.ts`, from the
task list without texts that `boardBrief` makes). What a task says is shown by the panel under the
view when the view names a board and a task by their numbers (`knownTarget`, `BoardDetail` in
`desktop/src/View.tsx`): the app reads it from pine and draws it as text, and the view is told none of it. `test/boards.test.ts` and
`desktop/test/view-state.test.ts` fail without each of these.

## Rule 15: A file gets from one agent to another only as a copy that pine makes

Agents' workspaces
are closed to each other in both directions (`Roots.others`), and nothing the owner answers
opens one (`grantable`). A file crosses with a task (`files` of `delegate`) or with its answer
(`give_files`, which works only in a task another agent handed on), through `src/handover.ts`
and nowhere else. What is given is read as the giver's own read tool reads it (`Live.readFile`:
`checkPath`, then through the giver's sandbox), never by the daemon with its own rights on a
path an agent named. The copy is written inside the receiver's sandbox in the restricted
variant (`placeFiles`), into `inbox/from-<giver>-…/` of its workspace, so that a link there
leads nowhere the receiver could not write and nothing that is read as instructions is
written; a name that would be read as instructions gets another one (`copyNames`). Both are
for the owner's own conversations: a run started from outside has neither (`files` is not
declared to it and is refused, `give_files` is not registered), and a sub-agent gives no files.
What comes back follows the mark of the run that gave it, as its answer does (`absorb`), and
after outside content the task that asks for files is put to the owner like every delegation.
Do not give an agent a path into another agent's folders instead, do not open a workspace to
another agent, and do not add a second road for files. Every word an agent is told about
another agent's files says how files do cross (`BETWEEN_AGENTS` in `src/security.ts`): keep
that, the tool descriptions and the manual true to each other. For conversation artifacts, P2P A2A
tasks, and shared rooms, `give_files` streams disk-to-disk through the giver's sandbox
(`sandboxStreamOut`) into the scoped, SHA-256-verified, LRU-bounded staging store
(`src/artifacts.ts`, `src/a2a-artifacts.ts`) and materializes into a receiving owner-peer agent's
workspace strictly through `placeStagedFiles` (same restricted sandbox, `copyNames`, and `inbox/`
symlink check). `test/handover.test.ts`, `test/artifacts-security.test.ts`, and
`test/a2a-artifacts-security.test.ts` fail without each of these.

## Rule 16: A conversation goes from one agent to another only by the owner's hand, as a copy and a removal

`moveSession` in `src/agents.ts` is reached from the control API only (`POST /agents/<id>/move`);
there is no tool for it, and it is how the owner hands a conversation on, never a way for one agent
to reach another's. It is `branchFile` and `tasks.copy` into the other agent, then `removeSession`
of the original: no third road. What goes along is what a branch takes (what was said, the
folder the owner opened where `folderProblem` lets the other agent work there, the pin, the
name, and model or thinking overrides). What does not go along is whatever belonged
to the first agent or was granted to it there: conversation permissions and grants
(`AgentManager.grants`/`.allowed`), its frozen instruction files (`prefix:`: the other agent
begins with its own), and what was set up for the conversation alone, which
`removeSession` removes. The other agent then reads what the first one's tools returned: that
is the owner's decision, and every UI says so in the question before it moves anything. A
conversation of an outside run (`~u`), a stricter-mode delegated thread (`~`), one that is
working, and one in a worktree stay where they are. `test/conversations.test.ts` fails if a
`~u` thread moves or if conversation permissions carry over.

## Rule 17: pine removes by rule only where a file lies and how old it is say so, and a file in a workspace only when its agent released it

What goes by itself is set in `cleanup` in pine.json and in an agent's agent.json, through `SETTINGS`
and `checkAgentChange` like every setting. An agent changes its own with the `cleanup` tool, and the
main agent another agent's with that agent's own tool (`FOR_ANY_AGENT`): one road, the same check.
What keeps things longer or protects them (`protect`) holds at once; what lets pine delete sooner is
put to the owner in every mode, with outside content named, and refused in a run pine started by
itself, since it reaches what the agent cannot delete itself (its conversations, its sub-agents'
records, the files its sources received, read-only to it). Keep that asymmetry, and keep the lists
additive in the tool (`protect`/`unprotect`, `sweep`/`unsweep`): a whole new list from a small model
drops what it forgot. A protected path is never removed by anything: the sweeps by age leave it out
(`removeOld`'s `keep`), the review and `release_files` refuse it, and `remove` (the agent taking its own
files into its trash now, when asked) refuses it too. `remove` is for the agent's own workspace only;
for another agent's files there is `clean_workspace`. It covers: an agent's temp
folder, its caches, the workspace folders the owner named for it (`folders`: never the whole
workspace, its trash, or a folder its skills lie in), what waits in its trash, what its sources
received (`SourceApi.keepMs`: how long is the owner's, not an option a model sets), and in pine's own
home the folders of sub-agent runs, the event log and the log file. Every deletion in a folder an
agent writes in goes through `boxed` in `src/cleanup.ts`, a program of the system's behind
`helperArgv` that may write in that one folder, with its paths as arguments: never `fs` on a path
there, which a link could turn elsewhere. Where there is no sandbox the same is done in this process
without following a link, since every agent there has the owner's account already. An agent that is
working is left alone.
What else lies in a workspace only the agent knows the use of. Nobody is there to be asked when pine
tidies, so what stands in for the owner's yes is the owner's setting (`cleanup.tidy`) and four things
that pine itself checks, in `planClean`: the agent said the file can go, every conversation of the
owner's that used it said so too, the main agent named it, and nothing wrote or used it for `idleDays`.
Keep all four, and keep each where it is:
- The agent's word is `release_files`, noted by pine under the agent's name (kv `verdict:`, which
  `eraseAgent` and `renameAgent` carry) where the agent cannot write. It is registered in the owner's
  conversations only, never for a run started from outside or a sub-agent, and what was said in a
  conversation that had read outside content is noted as that and never goes without the owner. The
  main agent's telling that "the agent agreed" is never taken for it, and no tool lets the main agent
  release another agent's files.
- A conversation's word is the same `release_files`, noted with the conversation that spoke (`by` of a
  release; `waitingOn`): said there, or in a copy of it that pine asks (`workspace_files` with `ask`).
  The copy is a one-off run (`_t`, `TaskMeta.copyOf`) that begins with a copy of the conversation's
  file (`branchFile` into its own folder; the conversation's file is only read), carries the
  conversation's outside-content mark, and leaves nothing in the conversation or in the owner's list.
  A conversation that used the file after it spoke holds it again. A release said only after outside
  content does not take the place of one that was not; it counts as that conversation not holding the
  file. What outside content started (`~u`) is not asked and holds a file only by a recent use.
- The main agent's word is `clean_workspace`: its alone, class `setup`. A name that is not there is
  refused whole (a list written from memory does not pass), and so are the agent's own files, its skill
  folders (`ownIn`), what is in the trash and what the agent keeps. With `tidy` "ask", or `ask` on the
  call, the list is put to the owner as before; with "off" nothing is taken by anyone.
- Unused is a guess, and is said to be one in the manual: the last write, the system's last read
  (`Size.read`, which can only show a use, never the lack of one) and the agent's last naming of the
  file in its own tool calls and answers of the conversations that are kept (`doings`: never what a
  tool returned or what the agent was told). The review itself is no use (`REVIEW_TOOLS`, and what the
  run that released it did, from that run's start: `reviewOf` for reads, `namingOf` for what that
  conversation itself wrote); a use before that run counts, however shortly before. A file changed or used after its release is released no more, and one its memory,
  instructions or a schedule names stays. A released folder is checked file by file (`planClean`), so
  that a folder its instructions name as the place to write keeps its new files and loses its old.
What is taken is moved into the workspace's `.trash`, where it lay, for `trashDays`: that and the
agent's own release are what stand against a wrong guess. Do not let a tidying delete at once unless
the owner set that.
`workspace_files` hands the main agent names, sizes and ages, and reads no file there but the agent's
own four, for what they name. What it returns always marks the conversation: a name can come from a
page or a mail. That mark must not stop a tidying nobody watches, and it does not have to: when pine
asks an agent to go through its files (`ask`), the task is pine's own words and that agent's own file
names (`reviewAsk`), with nothing of the main agent's conversation in it, so it is no delegation and is
not put to the owner; and a marked main agent can make go only what the agent released unmarked. Never
put a word of the main agent's into that task. The main agent still opens no file of another agent's
(rule 15).
Nothing in a run pine starts by itself waits for the owner (`TaskMeta.unattended`): nobody is there,
and a question would hold the run for the approval timeout and stand in the owner's UI. There
`clean_workspace` refuses `ask` and an agent whose tidying asks, at once, with why.
pine starts a tidying itself every `cleanup.reviewDays` (`AgentManager.startReview`): a `notify` task
for the main agent, in pine's words with the names of agents, in a conversation of its own each time,
only for agents whose tidying asks nobody, and none at all where no workspace holds a file old enough.
When it is due is the scheduler's to say (`Scheduler.chore`, rule 3: the time it last ran is kept, and
it is looked at when pine has started and every hour, so a pine that was off catches up): do not give
it a clock of its own elsewhere.
A worktree that is nobody's (rule 11) is removed by pine only when its work is merged and nothing is
open in it. Folding one (`worktrees.finish`: what is open committed on its branch without ever
auto-staging untracked symlinks, the folder gone, the branch kept) is the owner's hand, or pine's
after `cleanup.worktreeDays`; discarding one with its work is the owner's alone. An owned sub-task
worktree (`task-worktree:` with `owner`) stays open while its conversation lives, is auto-removed
by `tidyWorktrees` once its commits are merged and clean (or removed by its conversation via
`remove_worktree`), and follows the same settle-or-orphan rule when its conversation is removed.
An unowned task worktree left behind by a stopped older pine is finished at the next tidying,
never while a task that runs or waits names it or its call is settling it (`gathering`). A note of
each worktree is kept while it is there (`task-worktree:`, `orphan:`). One git lists that this pine
has no note of may be another pine's, working in the same repository: no rule touches it, it is
only listed, and the owner's own hand settles it (`removeOrphan`). `test/cleanup.test.ts` fails
without each of these.

## Rule 18: An ACP program is the owner's choice, and it acts only through pine

Another vendor's agent
program (`src/acp.ts`), run as the model of an agent, is installed, signed in and removed only by
the owner's hand (`pine acp`, the control API: `src/acp-install.ts`), never by a tool, from the
registry entry pine checked (its sha256 before anything is unpacked; an npm package with its
scripts off unless the owner said so) or as a copied standalone local binary (`--local <path>`,
outside pine's home and agent workspaces, hashed and with macOS `codesign` status recorded / broken
signatures rejected; note copying drops `com.apple.quarantine`, and pine grants no sandbox access to
the source folder), into `<home>/acp/<id>/`, which no agent writes; what runs
is what `<home>/acp/acp.json` names, which only that hand writes. It runs behind `sandboxArgv()`
in every mode, with roots of its own (`harnessRoots`): its install folder read, its home
(`<home>/acp/<id>/home`) written, the network on, nothing else of pine's home and no agent's
workspace. pine offers it no file system and no terminal and refuses every permission it asks
for. What it may call is the bridge of its session, which lists the tools pi declared for that
conversation (`getCurrentTools` of the request) and runs none of them: a call ends the step,
and pi runs it through `tool_call` in `coreExtension` like any model's. A tool call of its own
that pine did not cause is reported in the answer, and any file access stays contained to the
harness's sandboxed home. Its sign-in stays in its home and pine never reads it. The bridge's
door is on the loopback, answers only the word of a session, and refuses a request that names
an `Origin`. `test/acp.test.ts` fails without each of these.

## Rule 19: Pine-to-Pine peers are mutually authenticated by Ed25519 and never elevate trust

A peer connection (`src/peer-protocol.ts`, `src/peer-pairing.ts`, `src/peer-transport.ts`,
`src/peers.ts`) identifies each pine by a persistent Ed25519 keypair in `data/peers/identity.json`
(mode `600`) whose `peerId` is the base64url SHA-256 of its RFC 8709 `ssh-ed25519` public key.
Daemon bearer tokens never cross a peer channel; every stream completes a mutual Ed25519
challenge-response bound to both nonces before any RPC frame is accepted. Pairing, permission
updates, and revocation are owner-only (`pine peer`, `/peers/*`, **Settings > Peers**; no agent
tool). Single-use invite URIs (`pine://peer#<service>.<peerId>.<secret>`) keep their 128-bit secret
in the `#` fragment, expire after TTL, and consume atomically on first constant-time match. Bonjour
LAN discovery advertises only `Pine <shortId>` (no hostname, username, or agent names — ADR 0005),
verifies a 4-digit SAS derived from both peer IDs and nonces, keeps **Allow** inert for 1 s, and
pauses after 3 refusals for 10 min. Direct SSH transport validates hostnames through `sshHost()` and
bridges `pine peer stdio` to a loopback bearer-authenticated `/peers/stdio` WebSocket.

Incoming peer calls enforce `peer.agents` allowlists, rolling hourly `rateLimit`, and `approval:
"ask"` before waking any local agent; revoking a peer closes live channels and rejects pending work
immediately. An `untrusted` peer always runs in `~u` under `agent.untrusted` (Rule 3 & Rule 4) and
cannot register `give_files` unless `peer.files` is `true`; file transfers always go through
sandboxed `handover.ts` (`inbox/from-.../` with instruction filenames renamed, Rule 15). Outgoing
`delegate("<agent>@<peer>")` never lets local `delegates: ["*"]` reach remote peers for non-main
agents, classifies as `send` for `untrusted` peers (`tell` for `owner`), and marks the caller with
outside content when an `untrusted` peer answers. In shared rooms, `a2a.artifact_read` scopes
every chunk read strictly to the caller's grant or conversation, cuts off immediately on grant
revocation, strips host `localPath` before projection, serves active MIME types (`text/html`,
`image/svg+xml`, JS) strictly as `Content-Disposition: attachment` + `application/octet-stream` +
`nosniff`, prompts owner approval above 256 MiB/file (512 MiB/batch) up to the 2 GiB hard cap,
and never accepts reverse file pushes or auto-materializes into `inbox/` unless both sides verify
`trust: "owner"` and `peer.files: true`.

A peer uses this pine's models (`src/peer-models.ts`) only where the owner lent them (`peer.models`,
empty by default for every trust, `modelLentTo()`), under `modelRate` and `MAX_LENT_CALLS`. The
sign-in never crosses: `enforceIncomingModelCall()` copies the options that may (`lentOptions()`), so a
request brings no key, header, environment or address, and a provider's error text is redacted. The
borrowing side reads model definitions field by field (`readLentModels()`). Borrowed models and ACP programs are never lent on. `/peers/update` refuses `access`, `models` and
`modelRate` on a request that came through a peer (`PEER_HEADER`, set by the receiving pine), and
withdrawing a model aborts its open calls.
A peer with access `models` passes one gate before any method (`enforcePeerAccess()`): an allowlist of
`ping`, `catalog` and `model.stream`, so a method added later is closed to it. `peerRights()` leaves it no
other right, whatever else is asked for; narrowing closes its open channels; pairing again by SSH, LAN or
invite does not widen it. It is kept in `data/peers/models-only.json`, not `peers.json`, because a pine from
before it gives whoever is in `peers.json` full access and refuses whom it does not find. `settleModel()` never chooses a borrowed model.
`test/peers-security.test.ts` and `test/a2a-artifacts-security.test.ts` fail without each of these.
