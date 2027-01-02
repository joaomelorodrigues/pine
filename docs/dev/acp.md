# ACP programs inside

How an Agent Client Protocol program runs as a model (`src/acp.ts`, `src/acp-install.ts`,
`mcp/acp-bridge.ts`). What owners read is [docs/references/acp.md](../references/acp.md); why it is
built this way is [ADR 0008](../adr/0008-acp-programs-as-models.md); the rule is 18 in AGENTS.md.

## The parts

| Part | Where |
|---|---|
| The installed programs | `<home>/acp/acp.json` (`AcpFile`): name, version, install folder, command and arguments, models, sign-in methods, `toolPatienceSec`; `idleMinutes` for all |
| A provider of pi's per program | `AcpHost.register`: `registerProvider("acp-<id>", { api: "pine-acp", streamSimple, models })`, called by `AgentManager.init` and `reloadModels`. `default` is always a model; the rest come from the program's option of category `model`, asked by `probe`. Registered with `reasoning: true` so the agent's thinking level reaches the program's `thought_level` option (`pickEffort`) |
| JSON-RPC, a line each | `Rpc`, both ways over the child's stdin and stdout |
| One process per program | `AcpHost.proc`/`start`: `sandboxArgv(..., network = true)` with `harnessRoots`, HOME its home, stopped after `idleMinutes` without a prompt, a held call, or a released tool still running |
| A session per conversation | `sessionFor`: found by pi's `options.sessionId` (`AgentManager.acpConversation` looks the Live up); `session/new` with the conversation's folder as `cwd` (a name only: the sandbox does not open it) and the bridge as its one MCP server |
| A step | `step`: new user words become `session/prompt`; results answer held calls; `consume` passes text and thinking on until a call (`toolUse`) or the end of the prompt |
| The bridge | `serve`/`mcp`: one HTTP door on the loopback, `/mcp/<word>` per session, `tools/list` from `getCurrentTools` resolved via `options.onPayload({ tools })` (no `messages`, so `steady()`/`slotted()` stay HTTP-only while `catalogue.ts` supplies real family schemas), `tools/call` held as a tool call of the step |
| Install, remove, sign in | `src/acp-install.ts`, for `pine acp` and `/acp/*` in `src/http.ts` |

## Lining up two loops

pi calls `streamSimple` once per step; the program runs its whole turn inside one `session/prompt`.
What the program says goes into a queue (`Sess.queue`); a step reads from it. A prompt has a number
(`Sess.seq`), and the end of a prompt that is not the current one, or that was stopped, is skipped.

- A call of one of pine's tools is held (`Held`). Calls that come within 40 ms end one step together.
- A call pine has not answered `patienceOf(entry)` seconds later (the program's `toolPatienceSec`
  less 30, or 80% when it is a minute or less) is answered as still running and noted in
  `Sess.released`; its result goes into the next prompt as a message of pine's (`Sess.late`), or a
  new prompt is sent at once when the program has ended its turn meanwhile.
- pi's abort signal is watched for the whole run (`watched`): a stop between steps cancels the
  program's turn and answers what is held with "Stopped by the owner".
- A session remembers how many messages it was given and their roles and times (`seen`, `print`),
  along with its last reported context window (`context`), cumulative cost (`cost`), and a
  fingerprint of the declared tool set (`toolsPrint`). A conversation whose beginning no longer
  matches (undo, a branch, a move, another program) gets a new session, and the first prompt carries
  the conversation so far as text (`transcript`). When the declared tool set changes while a session
  is idle (a slow MCP server finishes connecting, or a server is added/removed), pine saves the
  session note, closes the handle, and reopens it via `session/resume` (or `session/new` where
  resume is unsupported) with a fresh bridge URL so the program re-lists `tools/list`. Because
  `listChanged` is `false`, MCP servers with `exposure: "deferred"` (or `"deferred"` entries in
  `toolExposure`) are normalized to `"direct"` family routers on ACP sessions (`toPiMcp(..., { acp: true })`),
  and `tool_search` is omitted.
- Official ACP usage (`usage_update` `used`/`size`/`cost` and `PromptResponse.usage` including
  `thoughtTokens`) flows into pi's message usage and `AcpHost.context()`/`currency()`: `contextOf()`
  uses the program's real `size` for display while `contextWindow` stays `100_000_000` so pi never
  auto-compacts ACP conversations. Cumulative `usage_update.cost` is turned into per-step deltas so
  `getSessionStats().cost` matches the program's total across turns and resumes.

pi's `onPayload` is called with `{ tools }` only (no `messages`), so `catalogue.ts` resolves family
schemas and shortened declarations while `steady()` and `slotted()` return early.

## The stand-in

`test/support/acp-agent.mjs` speaks ACP and is scripted by `<<ACP {"steps":[...]}>>` in a prompt
(its header lists the steps). It writes what it was told to `record.jsonl` in its HOME, which the
tests read from `<home>/acp/<id>/home/`. `ACP_STANDIN_NO_SYSTEM=1` makes it take no system prompt,
`ACP_STANDIN_STDIO=1` says it starts MCP servers itself (the stand-in speaks only HTTP to the
bridge, so that path has no test yet). `PINE_ACP_REGISTRY` (tests only) names a registry file.

## Adding a program pine offers

Add its registry id to `OFFERED` in `src/acp-install.ts` with its vendor and how long it waits for
an MCP call. Install it by hand, sign in, and run one turn with one tool call; look in pine's log
for lines about tools of its own.

## What the real programs expect

Found on Claude Agent 0.114.0 (`@agentclientprotocol/claude-agent-acp`), and kept in the stand-in
(`test/support/acp-agent.mjs`), which refuses what it refuses:

- `systemPrompt` of `session/new` is `{ mode, content: [text blocks] }`, with a mode its capability
  lists (`sessionCapabilities.systemPrompt.mode.override` or `.append`). A string is "Invalid params".
- `cwd` has to be a folder it can read: a session starts in its own home, never the conversation's
  folder, which its sandbox closes.
- Its sign-in methods are listed only for a client with `clientCapabilities.auth.terminal`. The
  subscription's is `--cli auth login --claudeai`, run as the program with those arguments.
- Claude Code keeps its sign-in in the Keychain through the `security` command and falls back to
  `~/.claude/.credentials.json` when that fails. Behind the sandbox it fails, so the sign-in, run
  there too, is a file in the program's home, which the program reads when it works.
- Without a sign-in a prompt is refused with `Authentication required`.
- Claude Code connects to its MCP servers, and lists their tools, while `session/new` is still open:
  the bridge's door knows a session's word and its tools before `session/new` returns (`early`),
  else it answers 404 and Claude Code says `ENDPOINT_NOT_FOUND` and goes on without pine's tools.
- A session is opened as a model and nothing more by `_meta` on `session/new` (`PLAIN` in
  `src/acp.ts`): `disableBuiltInTools`, and `claudeCode.options`, which the adapter hands to the SDK's
  `query()` (`tools: []`, `settingSources: []`, `strictMcpConfig`, `allowedTools: ["mcp__pine"]`, and
  in `env` `ENABLE_TOOL_SEARCH=false`, `ENABLE_CLAUDEAI_MCP_SERVERS=false`,
  `CLAUDE_CODE_DISABLE_CLAUDE_MDS=1`, `CLAUDE_CODE_DISABLE_AUTO_MEMORY=1`). Without them Claude Code
  declares its own tools, puts pine's behind `ToolSearch`, and brings the signed-in account's
  connectors, skills, agent types and e-mail into the conversation. Other programs ignore these keys.
- Its notices (an MCP server that did not start, a fallback to another model after a refusal) are
  quoted into its answer as `> **Title:** ...` unless the client has
  `clientCapabilities.session.notices`; pine has it, takes them as `notice` updates and logs them.

- It can resume a session (`sessionCapabilities.resume`): `session/resume` takes `sessionId`, `cwd`,
  `mcpServers`, `systemPrompt` and `_meta` (`PLAIN` again) and answers without a session id. pine notes
  each conversation's session in `<home>/acp/<id>/sessions.json` (the 200 newest; how many messages it
  heard and a print of them), and resumes it only where the conversation's first messages still give
  that print, else (undo, branch, move) it tells the conversation again. A failed resume falls back to
  `session/new`.
- Its usage limits come in `usage_update` as `_meta["_claude/rateLimit"]` (`status`, `rateLimitType`,
  `resetsAt` in seconds, `utilization` 0 to 1), and a prompt refused at a limit fails with -32603 and
  `data.errorKind: "rate_limit"`, `data.rateLimit`. pine takes only those values (`limitOf`), keeps
  the last one per program in memory (`AcpHost.limit`) and hands it to `GET /acp`.

Found on Google Antigravity 1.5.2 (`agy_acp_server.par`):

- It signs in over ACP (`authenticate` with `oauth-personal`), not in a terminal: it prints "Open the
  following link to authenticate ..." with the Google address to stderr, tries to open a browser
  (which does not get out of its sandbox), and listens on a loopback port for the browser to come back.
  For a UI pine reads its stderr like a terminal's output, so the address reaches the dialog; the
  stand-in's `authenticate` does the same, and its test sends the browser's way back through the sandbox.
- Without a Keychain it keeps the sign-in in a file of its home (`.gemini/`). Spilled large tool outputs land in
  `.gemini/<id>/brain/<session>/.system_generated` and lazy pine MCP schemas land in `.gemini/<id>/mcp/pine` (or under
  `.gemini/antigravity-cli/` when Google's native `antigravity` CLI runs `antigravity acp` without `--app-data-dir`);
  `readableDirs()` opens those directories read-only for that session alone. Installing the native CLI via
  `pine acp add antigravity-acp --local <path>` passes `acp --process-per-session --app-data-dir antigravity-acp` by
  default so it shares `.gemini/antigravity-acp/` with the legacy `.par`.
- Its own tools (`run_command`, `view_file`, `edit_file`, `search_web`, `finish` and the others) are turned off on
  the legacy `.par` server by `_meta.antigravity.enabledTools: []` on `session/new` and `session/resume` (an allowlist;
  empty is none). Pine omits server-wide `eagerMcpServers: ["pine"]` because Antigravity enforces a shared ~20k-token
  (~55–64 KB) customization budget and silently evicts the largest eager tools when exceeded. Instead, `listAcpTools()`
  attaches per-tool `_meta: { "antigravity/alwaysLoad": true }` up to `ANTIGRAVITY_EAGER_BUDGET` (30 KB) in priority
  order (including on early `tools/list` calls via `AcpHost.early`), so everyday tools stay eager while oversized tools
  (`media`, `pine_agents`, large custom MCPs) load lazily via `call_mcp_tool`.
- Native `agy acp` (1.5.25+) ignores `enabledTools: []` and `disableBuiltInTools: true`, leaving its built-in tools
  (`search_web`, `read_file`, `run_command`, `swarm`, `schedule`, `list_resources`, `read_resource`, etc.) declared
  alongside `mcp_pine_*`, and runs several of them (including `search_web`) without sending
  `session/request_permission`. On startup (`isNativeAntigravityCli`), pine installs a managed `PreToolUse` hook
  (`pine-block-builtins`) into `<harnessHome>/.gemini/config/hooks.json` (after symlink checks) whose RE2 matcher skips
  `mcp_pine_*` with zero overhead, allows lazy `call_mcp_tool` only for server `pine`, and returns `{"decision":"deny"}`
  for every other tool via pure POSIX `sh` builtins. Pine also appends a short tools-only rule to Antigravity's
  appended system prompt (`openParams` / `systemFallback`) permitting `mcp_pine_*` and `call_mcp_tool` for server `pine`
  while forbidding built-ins so the model doesn't waste turns calling blocked tools.
- It lists no `sessionCapabilities.systemPrompt`. The native CLI (1.5.26) lists
  `agentCapabilities._meta.antigravity.systemPrompt.append` instead: pine then hands its prompt in
  `_meta.antigravity.systemPrompt.append` (beside `PLAIN`) on `session/new` and `session/resume`, where the model
  takes it after Antigravity's own, rather than as the first words of the first prompt. A resume replaces it.
- It asks `session/request_permission` before calling a tool of an MCP server, titled `<server>_<tool>`
  (`pine_manual`), `Run mcp_<server>_<tool>?` (`Run mcp_pine_manual?`), or for lazy tools `call_mcp_tool` /
  `Run call_mcp_tool?` / `MCP Tool <tool>` (with `name: "call_mcp_tool"`, `kind: "execute"`, and
  `rawInput: { ServerName: "pine", ToolName, Arguments }`). `pineTool()` lets eager pine titles through only
  for declared pine tools (including extension names with `.` or `:`), and `pineLazyTool()` allows `kind: "execute"`
  strictly for structural `call_mcp_tool` calls to server `"pine"` with a valid `ToolName` and no shell fields
  (rejecting other servers, built-in `run_command` calls, mismatched titles, or missing `ServerName`). The call then
  goes to pine's bridge `mcp()`, which enforces Rule 4 (`sess.tools`) and returns a helpful family-tool hint when the
  model called a member action (such as `browser_navigate`) directly instead of its family tool (`browser`). Every
  other permission is refused.
- It ends a turn with stop reason `refusal` when its quota is used up (its `QUOTA_EXHAUSTED`), and for nothing
  else: `REFUSAL_MEANS` in `src/acp.ts` says so in the error, with "quota exceeded", which pi does not retry.
- It announces a call of one of pine's tools (`pine_bash`, or lazy `call_mcp_tool` with `ServerName: "pine"`) that may
  never reach the bridge (a call beside the one that ended the step). `toolDone` checks `pineTool()` with the
  announced `rawInput` so those are not mistaken for tools of its own.
- After pine refuses `session/request_permission` for one of its own tools, it sends `tool_call_update` with
  `status: "failed"` for the same `toolCallId` (native Antigravity CLI transitions `in_progress` -> `failed`
  with a `"permission check failed ... user denied permission"` output without running the tool). `toolDone` skips
  an announced call marked `refused` when it ends `failed` without entering `in_progress`, or on `antigravity*`
  harnesses when the post-`in_progress` failure carries Antigravity's permission-denied output, so a refused call
  is not re-noted as used or tainted while an ignored refusal that actually ran still is.
- Native Antigravity CLI rejects nonexistent tool names (like a typo'd `mcp_pine_schedules` instead of
  `mcp_pine_pine_schedules`) and schema-invalid `call_mcp_tool` or non-exec arguments before running anything.
  Those arrive as `status: "failed"` with a plain-string `rawOutput` (`unknown tool: "<name>" — check spelling`
  or bulleted `invalid arguments:\n- ...`). `isInvalidToolCallUpdate()` skips those unexecuted rejections on
  `antigravity*` harnesses so pine doesn't inject a bogus "used a tool of its own" notice. Failed `execute` or
  `fetch` tools, mismatched names, and refused calls still get reported.
- Its Go toolbox builder validates every MCP tool's JSON Schema with RE2 and rejects the entire toolbox if any tool
  advertises an ECMAScript-only regex `pattern` or `patternProperties`, or nullable JSON Schema 2020-12 shapes it
  doesn't support. `sanitizeAcpSchema()` strips `pattern` and `patternProperties`, collapses `type: ["<T>", "null"]`
  to `type: "<T>"`, and strips `{ type: "null" }` branches from `anyOf`/`oneOf` on `tools/list`, while pi still
  validates `tool.parameters` against the full original schema when a tool is called.
- External MCP tool results carrying `image` content blocks (e.g. `read` on a PNG/JPEG, `browser_take_screenshot`,
  `app_screenshot`, MCP media servers) pass through Antigravity's `(*providerToolWrapper).offloadMedia`, which writes
  them to `.system_generated/steps/<N>/media_%d.<ext>` and replaces the block with `[Resource offloaded to ...]`.
  Because built-in `view_file` is disabled (`enabledTools: []`), the model cannot inspect offloaded images, whereas
  images sent in `session/prompt` go straight to the model. On native Go `antigravity*` CLI harnesses (`acp`
  subcommand, excluding legacy Python `agy_acp_server` / `.par` binaries which reject overlapping prompts with
  `Concurrent receive_steps() calls are not supported`) with `promptCapabilities.image`, pine strips `image` blocks
  from held MCP tool results (and from steered user messages carrying images) and delivers them via a concurrent
  steering `session/prompt` sent just before answering the held MCP call(s), waiting briefly for the superseded prompt
  to hand off its lease while preserving its token usage.
- Internal executor, execution, connection-lost, and backend API failures arrive as ordinary `agent_message_chunk` text
  followed by `stopReason: "end_turn"` rather than a JSON-RPC error: fatal toolbox-build or executor-setup failures as
  `⚠ agent executor error: ...` or `⚠ failed to construct executor: ...`, dropped local-harness connections as
  `Agent connection was lost and could not be re-established: ...`, native CLI status lines as
  `⚠ <STATUS> (code <N>): ...`, proxy/stream failures as `Agent execution error: ...` (often multi-line with HTTP
  headers), and bare Google RPC messages (such as `Requested entity was not found.`, `No capacity available for model ...`,
  `User location is not supported for the API use.`, or `Individual quota reached. ...`) stripped by `agy_acp_server`'s
  `format_execution_error`. `harnessExecutorError()` catches these on `antigravity*` harnesses when no thinking or tool
  calls occurred, and `normalizeHarnessError()` shapes the error text for `stopText()` and pi's retry classifier
  (`isRetryableAssistantError`): quota blocks are tagged `quota exceeded` so pi never retries them, account/geo blocks
  fail without closing the session, and transient upstream failures (including a first pre-stream `NOT_FOUND`) restore
  `sess.undo` so pi retries on the same open session. A second consecutive `NOT_FOUND` on the same session drops the
  resume pointer and closes it so the next retry opens fresh, just like fatal executor errors.

Found on OpenCode 2.2.5 / 2.4.4 (`opencode acp`):

- OpenCode v2 defaults to allowing every built-in tool (`read`, `edit`, `shell`, `webfetch`, `websearch`, …) and
  wrapping client-supplied MCP servers in Code Mode (`execute`). Passing `OPENCODE_CONFIG_CONTENT` when starting
  the ACP server (`OPENCODE_PLAIN_ENV` in `src/acp.ts`, not during `login`) with `permissions` denying `*` (which
  also turns Code Mode off) and allowing `pine_*` turns its own tools off and exposes pine's bridge tools directly,
  without modifying the owner's `opencode.json`.
- OpenCode attaches client-supplied `mcpServers` to the session's `cwd` directory rather than to the session itself,
  replacing any existing server with the same name (`pine`) in that directory. `sessionCwd()` gives each conversation
  a deterministic folder of its own under `<home>/acp/opencode/home/cwds/` (`PER_SESSION_CWD`), so concurrent
  conversations and sub-agents never overwrite each other's bridge and `session/resume` passes the same `cwd`
  OpenCode requires. Empty folders whose sessions are no longer in `sessions.json` or active are removed by `pruneCwds`.
- Its `opencode-login` terminal auth method (`opencode acp --login`) runs an interactive provider picker that refuses
  to run without a TTY. `OFFERED.opencode.terminalLogin` makes `AcpSignIns.start` answer `step: "terminal"` at once
  (and any other program that exits complaining about needing an interactive terminal transitions to `step: "terminal"`),
  so Settings shows `pine acp login opencode` to run in a terminal.
- Its `model` option values include a slash (`provider/model`, e.g. `anthropic/claude-sonnet-5-5`), which `resolveModel`
  splits on the first `/` (`acp-opencode/<provider>/<model>`).

Found on Cursor 2026.12.23 (`cursor-agent acp`), with a legacy Pro+ account:

- The registry gives no `sha256` for its archives. `OFFERED.cursor.pin` holds a version, its archives and the
  checksums pine's authors took from `downloads.cursor.com`; `pinned()` puts it in the entry's place, and keeps the
  version and archive of an entry that has a checksum. Both start with the pin's arguments and environment, as `--local` does. To move to a newer version: the URL from the registry, `shasum -a 256` of each
  archive, and a run with a real account.
- Its one ACP method, `cursor_login`, only uses a sign-in that is there. The sign-in itself is `cursor-agent login`
  (`signInArgs`), which prints an address and waits; no code is pasted. `AcpHost.start` sends `authenticate` after
  `initialize`, as the program's own error message asks.
- `AGENT_CLI_CREDENTIAL_STORE=file` keeps the sign-in in its home, since its sandbox has no Keychain.
- Cursor documents no switch that turns its own tools off over ACP. `ensureCursorHooks` writes a `preToolUse` hook that denies every tool not
  named `MCP:<tool>`, and `start` refuses to run it when that file cannot be written. The denial works, but the
  program reports the denied call as `completed` with nothing that says so: pine then notes a tool of its own as used
  and marks the conversation, which errs on the safe side. `CURSOR_TOOLS_ONLY` in the first prompt keeps it from trying.
- `session/new` is refused with "Workspace Trust Required" unless it is started with `--trust`. The folder is its own
  empty home, and `--trust` approves no tool (`--yolo` and `-f` would).
- It announces a tool of an MCP server as `MCP: tool`, names it in an update (`pine: read`), and asks permission as
  `pine-read: read`. `pineTool` knows the last two.
- It gives up on an MCP call that takes too long (100 s did, with -32001 "Request timed out"); with `toolPatienceSec`
  60 pine answers before that and a command of 80 s worked.
- Its model ids carry options in brackets (`claude-haiku-4-5[thinking=true]`), and choosing one with
  `session/set_config_option` changes the model that answers. The runs show as "Included" in the account's usage.
- It puts a socket under `~/.cursor/projects/`, or in `/tmp/.cursor` when that path is too long for one. The sandbox
  closes `/tmp`, so a pine home with a long path cannot run it.
- It has no `session/resume`: after a restart the conversation is retold.

## Not done yet

- Turning the own tools off for programs other than Claude Agent, Antigravity, OpenCode and Cursor (Gemini CLI, Codex): there
  they are refused (no capability, every permission refused) and held by the sandbox.
- `uvx` packages.
