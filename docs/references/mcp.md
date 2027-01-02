# MCP servers, web search and the browser

MCP servers expose external tools to agents. pine bundles four: `web` (search and page fetching), `commands` (typed fixed commands), `browser` (guarded Playwright browser or your own Chrome/Brave/Edge), and `computer` (operating apps on this computer).

## Adding and managing servers

Tell an agent to connect a remote URL or local command; it calls `add_mcp_server` (name: `[A-Za-z0-9_-]{1,40}`). Scope defaults to the current conversation unless you ask for the agent (`scope: "agent"` also promotes a conversation-scoped server); only `main` can add global servers. You confirm outside `bypass` mode, and in **every** mode (including `bypass`) when `secrets` are requested so secret values go straight from pine's dialog into `.env` (`PINE_MCP_*`), never through the model. After adding, pine starts a follow-up turn automatically with the new tools—no restart needed.

- Local servers added by agents must be a single executable with arguments (shell operators `|&;<>`$()` are rejected), run with `"sandboxed": true` in the using agent's sandbox (refused if a sandboxed agent has no OS sandbox), and do not inherit the daemon's environment.
- Agent-added servers default to `"approve": "tainted"` (legacy compatibility value; use `"approve": "always"` or saved `permissions` rules when calls should prompt) and `"taints": false`. Set `"taints": true` if the server returns untrusted external content so `download` never attaches its auth `headers`.
- `remove_mcp_server` removes the entry and deletes any `PINE_MCP_*` `.env` keys created for it.
- `/mcp`, `pine mcp list`, and `mcp_servers` show scope, target, and connection status. Tool details in [setup.md](setup.md).

From the shell ([commands.md](commands.md)):

| Command | Purpose |
|---|---|
| `pine mcp list` | Lists configured servers, assigned agents, and connection state |
| `pine mcp add <name> <https-url> [flags]` | Adds a remote server (`http://` allowed only on `localhost`, `127.0.0.1`, `[::1]`). Flags: `--agent id`, `--description text`, `--taints`, `--approve always\|tainted`, `--exposure direct\|codemode\|deferred\|hidden`, `--timeout seconds` |
| `pine mcp approve <name> <never\|tainted\|always> [flags]` | Changes a server's approval rule live. Flags: `--allow-tools t1,t2\|none`, `--agent id` |
| `pine mcp add <name> [--agent id] -- <cmd> [args...]` | Adds a local stdio server (runs unsandboxed unless `"sandboxed": true` is set) |
| `pine mcp remove <name> [--agent id]` | Removes a server and its managed `.env` keys |
| `pine mcp login <name>`, `pine mcp logout <name>` | Runs OAuth sign-in in your browser or clears stored tokens |

CLI changes apply immediately to a running daemon; manual JSON edits need `pine check` and a restart.

### A page a sandboxed program opens

Sandboxed servers and commands cannot launch your browser directly, so pine puts its own `open` / `xdg-open` shim first on `PATH` and in `BROWSER`. Valid `http`/`https` URLs (max 4,096 chars, no credentials, no whitespace or control chars; max 5/min per program) are forwarded to pine to open in your browser. Outside runs open nothing; sandboxed commands need `sandbox.network` to reach pine. In `auto`/`bypass` there is no sandbox and the OS `open` runs directly.

| Name | Meaning |
|---|---|
| `open_link` | Approval prompt shown before pine opens a URL requested by a sandboxed program in `manual` mode |

## Signing in (OAuth)

When a remote server returns unauthorized, sign in once via `pine mcp login <name>`, `/mcp login <name>`, Settings > MCP servers > Sign in, or the main agent's `sign_in_mcp_server` tool (main agent only, confirms first, remote `https` servers only). Tokens are stored and refreshed in `data/pi/mcp-auth.json` (closed to agents); `pine mcp logout <name>` clears them. Pre-registered OAuth clients accept an `oauth` object (`clientId`, `clientSecret`, `callbackPort`, `clientName`, `clientRegistration`). Static tokens need no login: `"headers": { "Authorization": "Bearer ${TOKEN}" }`.

## Global and per-agent scoping

`mcp` in `pine.json` is global; `mcp` in `agent.json` is per agent. Your personal pi `mcp.json` does not affect pine.

```json
"mcp": {
  "web":  { "pine": "web", "agents": ["scout"] },
  "docs": { "url": "https://mcp.example.com/mcp", "headers": { "Authorization": "Bearer ${DOCS_TOKEN}" }, "agents": ["main", "gonzo"] }
}
```

| Key | Effect |
|---|---|
| `agents` | On a global server: agent ids that receive it. Default `["*"]` |
| `globalMcp` | In `agent.json`: `true` (default, all matching global servers), `false` (none), or an explicit list like `["web"]` (overrides `agents`) |
| Same name in `agent.json` | Overrides the global server of that name (unless `"enabled": false`) |
| `enabled` | `false` disables the server |

`pine check` lists effective servers per agent.

## Server entry keys

| Key | Meaning |
|---|---|
| `command`, `args`, `env`, `cwd` | Local stdio server; each conversation spawns its own process |
| `url`, `headers` | Remote streamable HTTP server. `headers` also attach to `download` for exact URLs returned by that server in the same conversation (never on redirects or `taints: true` servers) |
| `exposure` | `direct` (default), `codemode` (single scripting tool), `deferred` (searchable), or `hidden` |
| `toolExposure` | Per-tool override map, e.g. `{ "delete_*": "hidden" }` |
| `description` | One-line summary shown to agents |
| `timeout` | Per-call timeout in seconds (default `60`) |
| `pine` | Bundled server: `"web"`, `"browser"`, `"commands"`, or `"computer"` (configured via `options`) |
| `sandboxed` | Runs the local server inside the using agent's sandbox. Set by `add_mcp_server`; omitted means owner process rights |
| `session` | Conversation key for conversation-scoped servers (removed with the conversation) |
| `taints` | Marks a server as an outside source for [downloads](security.md#other-boundaries). Defaults to `true` for bundled `web` and `browser`, `false` for `computer`, `commands` and other servers. Reading a result doesn't change an owner conversation's trust |
| `approve` | `"never"` (default), `"tainted"` (legacy compatibility value; acts like `"never"` on owner chats since they don't taint), or `"always"` (every call asks outside `bypass`). Use `"always"` or saved `permissions` rules to prompt |
| `allowTools` | Legacy compatibility list of raw MCP tool names or globs exempted from `"tainted"` (ignored when `approve` is `"always"`) |

Tools with `readOnlyHint` do not prompt unless `"approve": "always"`, and are the only MCP tools allowed in `plan` mode ([security.md](security.md)).

## How agents see tools and remote files

In owner conversations each server is exposed as one grouped tool named after the server (`-` becomes `_`; collisions with pine tool names get a `mcp_` prefix), except `web` (`mcp__web__search`, `mcp__web__fetch`). Outside runs and `approve` rules use `mcp__<server>__<tool>`. Server instructions are truncated to 2,048 characters.

- Images in tool results are displayed automatically; do not re-embed them.
- Remote file paths live on the server's machine; fetch download links with `download`, then show media with `![caption](path)`.
- Downloads matching the server's exact origin (`scheme://host:port`) skip confirmation; auth `headers` attach only to exact URLs returned by that server in the current conversation (cleared on `/reset` or restart).

Telegram and MQTT are sending event sources, not MCP servers ([sources.md](sources.md)).

## Bundled: web

Searches the web and fetches pages. `pine init` enables it for all agents.

| Tool | Behaviour |
|---|---|
| `mcp__web__search(query, count?, engine?, freshness?)` | Searches with `brave`, `keenable`, or `duckduckgo`. `count`: `1`–`20` (default `8`). `freshness`: `day`, `week`, `month`, `year`. Supports `"exact"`, `site:example.com`, `-word`. Opens with a pine line naming the engine used and alternatives |
| `mcp__web__fetch(url, max_chars?, start?)` | Fetches page text. `max_chars`: `500`–`100000` (default `20000`); `start` paginates. Public `http`/`https` only (no credentials, max 6 redirects, blocks private/local/link-local IPs) |

### Search engines

| Engine | Key | Returns | Best for |
|---|---|---|---|
| `brave` | Required (`BRAVE_API_KEY`; Brave Search API, billed with free monthly credit) | Title, URL, snippet + up to 2 extra passages (capped 500 chars), age | Recent news (`freshness`), exact names/errors, rare pages, multilingual queries |
| `keenable` | Optional (`KEENABLE_API_KEY`; free public tier: 1,000 req/hr per IP) | Title, URL, matching passage (up to 500 chars), publish date | Plain-language questions, research, recency checks |
| `duckduckgo` | None | Title, URL, short snippet (no dates) | Quick fallback; rate-limits rapid consecutive queries |

Default engine precedence when `engine` is omitted: entry's `options.engine` -> `defaults.search` -> `brave` (if key set) -> `keenable` (if key set or `options.keenable: true`) -> `duckduckgo`. Change the default via `set_setting` (`defaults.search`) or Settings > MCP servers > Web search.

### Adding a Brave or Keenable key

Keys live in `.env` (`BRAVE_API_KEY`, `KEENABLE_API_KEY`) and are shared across all bundled `web` servers with no restart. Set them via the main agent (`sign_in` / `sign_out` with `brave` or `keenable`), `pine login brave` / `pine logout brave` (or `keenable`), or Settings > MCP servers > Web search. pine validates the key with one direct request (no redirects) to `api.search.brave.com` or `api.keenable.ai`.

- Never read a key pasted in chat—always invoke `sign_in` so it goes through pine's dialog (and advise rotating an exposed key).
- Do not install a separate Brave/Keenable MCP server; the bundled `web` server uses the keys directly.
- Key consoles: `https://api-dashboard.search.brave.com` and `https://app.keenable.ai/console/api-keys`. Only `main` accepts keys.

### Web options

| Option | Default | Meaning |
|---|---|---|
| `engine` | `defaults.search` | Default engine (`brave`, `keenable`, `duckduckgo`) for this entry |
| `braveApiKey`, `keenableApiKey` | pine's stored key | Per-entry API keys |
| `keenable` | `false` | Use Keenable by default when `defaults.search` and `engine` are unset |
| `allowHosts`, `denyHosts` | all, none | Host allow/deny lists (subdomains included) for `fetch` and `html.duckduckgo.com` |
| `allowPrivate` | `false` | Allow private/local addresses without blocking (keep `false`) |
| `maxBytes`, `maxUrlLength`, `timeoutMs` | `2097152` (2 MB), `2000`, `20000` | Max response bytes, max URL length, request timeout |
| `userAgent` | Desktop Safari | `User-Agent` header |

## Bundled: commands

Exposes fixed commands as typed tools without giving the agent a shell. Arguments are passed as an argv array, never through a shell, and each call runs in its own process group (killed on timeout or session close).

```json
"tools": { "pine": "commands", "agents": ["house"], "options": { "commands": {
  "printer_status": {
    "description": "Current state of the Bambu printer as JSON",
    "run": ["/opt/homebrew/bin/mosquitto_sub", "-h", "192.168.1.50", "-t", "device/{{serial}}/report", "-C", "1", "-W", "5"],
    "params": { "serial": { "description": "Printer serial", "pattern": "[0-9A-Z]{15}" } },
    "timeoutSec": 10
  }
} } }
```

| Key | Meaning |
|---|---|
| `description` | Tool description for the model |
| `run` | Executable and argument array; `{{name}}` substitutes a parameter |
| `params.<name>` | `type` (`string`, `number`, `boolean`), `description`, `enum`, `pattern` (full-string regex), `default`, `required` (default `true`). Rejects NUL bytes and values starting with `-` unless `type: "number"`, `pattern`, or `enum` is set |
| `timeoutSec` | Seconds before killing the process group (default `30`) |
| `cwd`, `env` | Working directory (default: conversation's) and extra environment variables |
| `sandbox` | `true` runs inside the agent's sandbox (default `false`) |
| `maxOutput` | Max returned characters (default `30000`) |

Set `"approve": "always"` (or add a saved `permissions` `ask` rule) if any command should ask before running.

## Bundled: browser

Guarded Playwright MCP browser for JS-heavy pages, clicks, forms, and logins (`pine init` and `pine update` install Chromium; `pine browser-install` re-fetches it).

The 25 core tools (`tools: "core"`): `browser_navigate`, `browser_navigate_back`, `browser_snapshot`, `browser_find`, `browser_click`, `browser_type`, `browser_fill_form`, `browser_press_key`, `browser_input`, `browser_select_option`, `browser_hover`, `browser_wait_for`, `browser_tabs`, `browser_handle_dialog`, `browser_file_upload`, `browser_drop`, `browser_close`, `browser_take_screenshot`, `browser_console_messages`, plus free-coordinate pointer tools for canvases/maps: `browser_mouse_move_xy`, `browser_mouse_click_xy`, `browser_mouse_drag_xy`, `browser_mouse_down`, `browser_mouse_up`, `browser_mouse_wheel`. Snapshots cap at 24,000 characters (`browser_find` searches longer pages).

| Option | Default | Meaning |
|---|---|---|
| `headed` | `false` | Start with a visible window in every conversation |
| `profile` | none | Persistent profile folder for cookies/logins (treat like a credential) |
| `images` | `true` | `false` omits image payloads from screenshots |
| `tools` | `"core"` | `"core"` (25 tools), `"all"` (all non-blocked), or an explicit list |
| `block` | `[]` | Extra tool names to withhold |
| `allowHosts`, `denyHosts` | none | Allowed/denied hosts (subdomains included) |
| `allowPrivate` | `false` | Allow all local/private addresses without asking (keep `false`) |
| `browser` | `chromium` | Installed channel such as `chrome` or `msedge` |
| `executablePath`, `viewport`, `caps`, `extraArgs` | none | Forwarded to Playwright MCP (`"caps": "storage"` with `"tools": "all"` enables cookie/storage tools) |

The guard proxy blocks loopback, private, and link-local addresses (unless owner-approved), blocks `file:`, serializes parallel calls, and launches Chromium with QUIC, non-proxied WebRTC UDP, browser DNS resolution/prefetch, and pings disabled. Always blocked: `browser_run_code_unsafe`, `browser_install`, `browser_storage_state`, `browser_set_storage_state`.

- **Uploads (`browser_file_upload`, `browser_drop`):** available in owner conversations only (never in outside runs). If `browser_file_upload` is unavailable, pine cancels the file chooser without selecting a file so the agent can keep using the tab. Relative and `~` paths are resolved against the conversation folder, checked against the agent's read roots (prompting in sandboxed modes when outside the workspace), pine's own secrets/config stay closed outside `bypass`, and protected host credentials (`~/.ssh`, `~/.aws`, etc.) ask for confirmation outside `bypass`.
- **Downloads:** files downloaded in Pine's browser, the Pine app's embedded browser, or Pine in Chrome are saved read-only under `data/downloads/<agent>/` (pruned after `cleanup.scratchDays`) and reported with their path in the tool result. Copy a downloaded file into your workspace if you need to edit it.

### Password vault: signing in without seeing the password

Settings > **Vault** connects Bitwarden or Vaultwarden (`https` only; on a Mac a certificate of your own works once its authority is trusted in Keychain Access). The first time, pine downloads Bitwarden's own program (`bw`, about 46 MB, checked by its checksum) into its home; a `bw` of yours is not used. On a Mac the Vault page says when there is a newer version, and **Update** installs it once Bitwarden's signature on it was checked; elsewhere a newer one comes with pine. You type the master password there; pine does not keep it. The vault stays open until you lock it or pine stops, and has to be unlocked after each start. Pine then lists the vaults (your own and each organisation's), folders and collections of the account, all off; agents can use the logins of those you turn on and no others; logins with "master password re-prompt" are left out.

`mcp__browser__browser_login(username?, password?, submit?, login?)` signs in on the open page. `username`, `password` and `submit` are references from the page text, never the values. A page that asks for the username first takes two calls. `login` names one where several fit.

- Owner conversations only, never sub-agents or outside runs, and only where `browser_evaluate` is not available. A conversation that was open when the vault was connected gets the tool the next time it starts.
- You are asked with the site and the account; **Always allow** saves a `browser:login` rule for that agent, site and account. Scheduled runs need such a rule.
- A login is offered on its saved host and hosts below it, with the same scheme and port. Without `https` only on this computer. A field in a frame of another site is refused, and so is a password field that shows its text.
- pine sends the form and empties the password field if the page kept it. The password is replaced by `[password]` in everything the browser tells the agent.
- Not covered: two-step codes, captchas and passkeys (yours to give, with `browser_show`), new logins, Windows. After signing in, the agent can do what the account can, so leave out banks. A site sees what is typed into it.

### Browser input: shortcuts, holds and gestures

Use `browser_press_key` for a single key or shortcut, such as `Shift+Tab` or `ControlOrMeta+a`. `ControlOrMeta` means Command on Mac and Control elsewhere. For a Shift-click on an element, use `browser_click` with `modifiers: ["Shift"]`. These act on the web page, not the address bar, browser menus or desktop.

Use `browser_input` for a sequence in the current tab. In the `browser` tool, give `tool: "browser_input"` and `steps`. With separate tools, call `mcp__browser__browser_input` with just `steps`. For example, to hold Shift during a middle-button drag:

```json
{"steps": [
  {"type":"move", "x":300, "y":240},
  {"type":"keyDown", "key":"shift"},
  {"type":"down", "button":"middle"},
  {"type":"moveBy", "dx":120, "dy":40, "durationMs":300},
  {"type":"up", "button":"middle"},
  {"type":"keyUp", "key":"shift"}
]}
```

Start a path with `move` using `x,y` from the top left of a **visible-page** screenshot in CSS pixels. Use `move` again for an absolute point or `moveBy` for a relative one. Set `durationMs` to trace the path. Get the full schema with `find_tools` and `names: "browser_input"`.

| Step | How to use it |
|---|---|
| `key` | `keys: "ctrl+shift+s Enter"` presses a shortcut, then Enter. Optional `holdMs`, `repeatMs` and `intervalMs`. For holds use `keyDown`, `keyRepeat` and `keyUp` with one `key` each. Use `Backspace` and `Delete` for backward and forward deletion |
| `text` | Insert literal text at the caret after releasing all keys and buttons. Set `delayMs` to insert one character at a time |
| `click` | `button`: left, middle or right. Use `count` for double or triple clicks and `holdMs` for a long press. For a pen stroke, use `down` with `pressure` (0–1), vary pressure and `tiltX`/`tiltY` (−1 to 1) on moves, then `up` |
| `scroll` | `direction`, `amount`, `unit` (line, tick or pixel). For a smooth wheel pan use `pan` with `dx,dy` in pixels, positive right and down |
| `pinch` | After `move`, give `magnification: 0.5` to spread two fingers by 50%, or `-0.25` to move them closer. `rotate` takes `degrees` (positive counterclockwise). `smartZoom` double-taps with one finger |
| `swipe` | `direction` follows the finger (up, down, left or right). Set `distance` in pixels (default 120). Use `durationMs` for swipe, pinch, rotate or pan (default 240) |
| `touch` | Give all fingers as `contacts: [{"id":1,"x":80,"y":150},{"id":2,"x":240,"y":150}]`. Move the same IDs with `durationMs`. Omit a finger to lift it. End with `contacts: []` |
| `zoom` | Set the tab's visual scale directly: `{"steps":[{"type":"zoom","scale":2}]}` magnifies the page. Range 1–5, reset with 1. This doesn't change the browser's zoom setting. Use `browser_input` for coordinates while magnified |
| `capture` | Take a screenshot, even during a hold. After release, `waitForChange` waits for `x,y,width,height` to change from the start of the sequence or previous check and settle. `timeoutMs` defaults to 2,000. Both need screenshots enabled. For a timed pause use `wait` with `ms` |

Pine's Chromium, embedded tabs and Chrome extension send touch events. The site decides what they do: pinching a map may zoom the map instead of the page. Check the result before the next edit. A visual change doesn't tell you what changed.

Release all keys, buttons and fingers in the same call. Limits: 256 steps, 12 seconds of planned input, three captures. The individual tools' permissions and block lists still apply. If playback stops, look again before retrying. Earlier steps may have taken effect.

### Showing the window

| Tool | Behaviour |
|---|---|
| `mcp__browser__browser_show` | Opens a visible window on the host screen (same page and cookies) so you can log in, solve a captcha, or watch |
| `mcp__browser__browser_hide` | Closes the window while keeping the session and cookies alive |

- In the Pine app, the browser renders beside the chat ([desktop.md](desktop.md)); `profile`, `headed`, `browser`, `executablePath`, and `viewport` do not apply there.
- Switching tabs or navigating yourself redirects the agent there and skips its acting call so your page is not overwritten.
- Showing or hiding reloads the page (unsaved form input is lost; cookies persist). Logins last until reset/restart (or permanently with `profile`).
- Unavailable in outside runs or headless environments; remove with `"block": ["browser_show", "browser_hide"]`.

### Your own browser (Chrome, Brave, Edge)

Agents can work directly inside your running browser—Chrome (Stable/Beta/Canary), Chromium, Brave, Edge, Vivaldi, or Arc (macOS)—using pine's native messaging host (`dev.pmndre.pine`, stored under `<home>/chrome/` and refreshed on daemon start) and extension.

| Control | Behaviour |
|---|---|
| Setup (once) | Settings > General > **Your own browser** > Connect, or `pine chrome install`, then install the **Pine** extension from the Chrome Web Store (`https://chromewebstore.google.com/detail/pgfllnbofabjfobfgpejjlombgfpolba`). Restart the browser if already running |
| `pine chrome` | Shows registered browsers and live extension status. `pine chrome install` registers; `pine chrome remove` unregisters and cleans `<home>/chrome/` |
| `mcp__browser__browser_to_chrome` | Switches to Pine in Chrome: opens a tab group inside your running browser where your logins and auth are already present. Pass `newWindow: true` when you ask for a separate foreground window |
| `mcp__browser__browser_to_pine` | Switches back from Pine in Chrome or an attached CDP app (`browser_attach`) to Pine's built-in Playwright browser; closes agent-opened Chrome tabs, leaves yours and attached CDP apps open |
| `defaults.browser` | `"chrome"` starts owner conversations in your browser whenever the extension is running; `"pine"` (default) starts in Pine's built-in browser |
| `defaults.closeBrowserTabs` | `true` (default) closes the tabs agents opened in your browser once they are done; `false` leaves them open. In the app: **Settings > Tools & Web > Browser > Close tabs agents opened** |

- In owner conversations, Pine tells the agent whether Pine in Chrome is connected and which browser is active. When connected, agents use Pine's built-in browser for localhost, dev servers, app debugging, and local MCP or preview services, and switch to Pine in Chrome for remote websites, logged-in portals, shopping, and normal browsing. When not connected, agents use Pine's built-in browser directly.

- Each conversation gets a tab group `pine · <session or agent>` (name truncated to 28 chars) in your last active window. Pass `newWindow: true` on `browser_to_chrome` or `browser_tabs` (`action: "new"`) to open a tab in its own foreground browser window instead. The agent sees only tabs in its groups and can open only `http:`, `https:`, or `about:blank` URLs.
- Drag a tab into the group to share it; drag it out to revoke access. The agent works in the background with an in-page pointer labeled `pine` (your real cursor never moves) and a pmndre green (`#5de4c7`) viewport border while actively steering a page. Pine's embedded browser and `browser_show` windows show the same glow, and it hides during screenshots.
- Chrome displays "Pine started debugging this browser" while attached; clicking Cancel detaches all agent tabs immediately, and closing the tab group keeps it closed. Idle conversations detach.
- Agents close the tabs they opened when a task is done, except a page you asked to see or have to finish. What is left closes 2 hours after the conversation went idle, and an empty group goes with it. Tabs you dragged in are never closed; drag a tab out of the group to keep it. `defaults.closeBrowserTabs` turns this off.
- Another extension that opens a menu or panel in a page (a password manager at a login form) makes Chrome cut pine off from that tab. Pine goes on by itself once the menu closes. If a panel stays, such as "Save this login?", the agent goes on in a copy of the tab and leaves the first one to you.
- Uses your live logins with **no** guard proxy. Owner conversations only (never outside runs or sub-agents). Falls back to pine's browser when the browser or extension is unavailable.

### Attaching to a local Electron app or browser (CDP)

Agents in owner conversations (`auto` or `bypass` mode) can attach directly to any local Electron app or Chromium browser launched with `--remote-debugging-port=<port>` (including forwarded SSH or `adb forward` ports) so all `browser_*` tools operate on its real windows, preload, and IPC without stealing focus.

| Tool | Behaviour |
|---|---|
| `mcp__browser__browser_attach` | Attaches to a loopback CDP endpoint (`port: 9222`, `endpoint: "http://127.0.0.1:9222"`, or `ws://127.0.0.1:9222/devtools/...`). Call `browser_to_pine` (or `browser_close`) to detach without closing the target app |

- **Loopback only**: accepts `127.0.0.1`, `localhost`, and `::1` with an explicit port. Probes `/json/version` on loopback and validates `webSocketDebuggerUrl` before attaching; refuses Pine's own control, browser host, Chrome host, and view ports.
- **Mode & permissions**: unavailable in untrusted runs and sandboxed modes (`safe`, `manual`). Control with `browser:cdp` permission rules (`allow`, `ask`, `deny` against `host:port`, e.g. `127.0.0.1:9222` or `*`).
- **No leakage**: cookies and storage state are never carried into or out of an attached app, and detaching leaves the target app running untouched.

### Local addresses

Opening a local URL via `browser_navigate` prompts you once per `host:port` (no `request_access` needed) and holds for the conversation and its sub-agents until reset or restart (`localhost:5173` and `127.0.0.1:5173` prompt separately).

- **Prompted automatically**: `localhost`, `*.localhost`, `*.local`, `*.internal`, and private IPs.
- **Private-resolving DNS hostnames** (such as `*.ts.net`, `*.home.arpa`, or split-horizon intranet DNS): blocked by default. Allow specific hosts with an explicit `browser:local` permission rule (for example `dashboard.example-tailnet.ts.net:443` or `*.ts.net:443` with `allow` or `ask`, never a catch-all `*`) or by opening the URL yourself in the Pine app's browser bar.
- **DNS rebinding guard**: even for allowed hostnames, the guard proxy resolves DNS first, checks every resolved IP against cloud metadata, pine's control port, and loopback (unless the hostname itself is loopback), and connects using the vetted IP directly.
- Sub-requests (such as a WebSocket) to another local host fail until that address is allowed or opened once with `browser_navigate`.
- Pine's control port and cloud metadata endpoints stay blocked. `bypass` skips prompts; outside runs and sub-agents can't prompt.

## Bundled: computer

`"computer": { "pine": "computer" }` operates desktop apps on macOS, Windows and Linux/X11 in owner conversations. In `auto`, Pine normally asks once per app. In `bypass`, it doesn't ask. See [computer.md](computer.md) for accessibility controls, screenshots, keyboard and pointer gestures, and `app_input` examples.
