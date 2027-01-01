# pi behaviours pine depends on

Re-check with `npm run baseline` and `npm test` after upgrading `@earendil-works/pi-*`.

| pi behaviour | Pine mitigation |
|---|---|
| SDK sessions trust project by default | `SettingsManager.create(..., { projectTrusted: agent.trustWorkspace })` in `agents.ts` |
| Silent stream after headers hangs | `installModelTimeouts()` in `pine.ts` |
| `session.dispose()` leaves MCP servers running | Dispose through `AgentSessionRuntime` |
| Global `mcp.json` / session dirs in `~/.pi` | `PI_CODING_AGENT_DIR` -> `data/pi`; `registerMcpServer()` per session; explicit `sessionDir` |
| `bash` has no default timeout & kills on timeout | Gate caps `input.timeout` at `bashTimeoutSec`; `background` runs via `Programs.start` |
| `session.reload()` restarts MCP servers (drops browser) | Owner turns use `steady()` without reload; outside runs reload on mtime change |
| `AGENTS.md` / skills discovered in parent dirs / `~` | `agentsFilesOverride` (`instructionFiles()`) and `skillsOverride` restrict locations |
| `streamSimple` `onPayload` only runs if provider calls it | `src/acp.ts` keys by `sessionId` and calls `onPayload({ tools })` (no `messages`, so `steady`/`slotted` return early while `catalogue.ts` resolves families) |
| `prompt()` resolves on model error | `execute()` inspects last assistant message |
| `branch()` moves in memory only | `rewind()` in `undo.ts` appends `pine-undo` on closed session |
| Session writes via stored `sessionDir`/`sessionFile` | `renameNow` in `agents.ts` updates both (`test/rename-busy.test.ts`) |
| `SessionManager.continueRecent(cwd, sessionDir)` filters by header `cwd` | `continueSession()` in `agents.ts` opens the newest file with `SessionManager.open(..., cwd)` (`test/worktrees.test.ts`) |
| `tools: [...]` hides extension tools | Use `excludeTools` for built-ins instead |
| Provider-specific tool declaration shapes | `withDeclarations()` in `src/catalogue.ts` handles OpenAI/Anthropic/Gemini/Bedrock (`test/catalogue.test.ts`) |
| Default system prompt describes pi CLI | `systemPromptOverride` supplies `BASE_PROMPT`/`SHORT_PROMPT` |
| Runtime model list overlay from `pi.dev` | `PI_OFFLINE` in `startPine`; owner adds new models via `add_model` (`test/models.test.ts`) |
| `defaultModelPerProvider` not exported | `piDefaults()` in `src/models.ts` reads `core/model-resolver.js` with first-model fallback (`test/hatch.test.ts`) |
