# Source types

All 22 built-in event source types: options, defaults, events, send/read support, and platform limits. Common keys (`trust`, `start`, `agents`, `enabled`), subscriptions, `when` filters, `.env` secrets, and custom `sourceTypes` modules are in [sources.md](sources.md).

The 7 everyday types (`folder`, `mqtt`, `webhook`, `ftp`, `telegram`, `http`, `command`) expose full option schemas in `add_source`; the other 15 appear there by summary and are detailed here and under `source-type#<name>`. In option tables below, **req** = required, **secret** = stored in `.env` (kept out of config, logs, and model context).

## Which type for what

| Type | Mode | Send / Read | Reports |
|---|---|---|---|
| `folder` | Push | — | New/changed files once writes settle |
| `mqtt` | Push | Send | Broker topic messages; optional device control via `publish` |
| `webhook` | Push | — | Incoming `POST /hook/<name>` on pine's control port |
| `ftp` | Push | — | Upload-only FTP drop (cameras, doorbells, scanners) |
| `telegram` | Push | Talks, Send, Files | Private owner chat, replies, approvals, outside-run questions |
| `http` | Poll | — | Page, CSS element, regex, or JSON field changes; `down`/`up` |
| `command` | Poll / Push | — | Command output/exit changes, or live lines (`follow`) |
| `feed` | Poll | — | New RSS 2.0, RSS 1.0, Atom, or JSON Feed entries |
| `calendar` | Poll | — | Added, changed, or removed iCalendar (`.ics`) entries |
| `stream` | Push | — | SSE or WebSocket push messages; `down`/`up` |
| `mail` | Push | Send | New IMAP mail (IDLE, read-only) and optional SMTP send |
| `slack` | Push | Send, Read, Files | Socket Mode messages, reactions, edits, pins, joins, commands, gaps |
| `matrix` | Push | Send | Unencrypted Matrix room messages and DMs via `/sync` |
| `discord` | Push | Send | Discord Gateway server messages and DMs |
| `zulip` | Push | Send | Zulip channel messages and DMs via `/events` |
| `smtp` | Push | — | Receive-only local SMTP drop (NAS, UPS, printer, router) |
| `syslog` | Push | — | Remote UDP/TCP syslog lines matching severity or regex |
| `onvif` | Push | — | ONVIF PullPoint camera detections (motion, person, tamper, doorbell) |
| `modbus` | Poll | — | Read-only Modbus TCP register/coil changes |
| `serial` | Push | — | Read-only serial port lines (macOS, Linux) |
| `presence` | Poll | — | LAN hosts and mDNS/Bonjour services joining or leaving |
| `system` | Push | — | Host sleep, lock, power, network, disks, and named apps |

### Looking again and again

Polling types (`http`, `command`, `feed`, `calendar`, `modbus`, `presence`):
- First poll sets the baseline and emits nothing; no-change polls emit nothing and wake no model.
- Failed polls are not events; backoff doubles per consecutive failure up to 15 min (or `every`, if longer) with ±10% jitter, resetting on success. Polls for one source never overlap.
- `pine sources`, `/sources`, and `sources` show last poll time, failure count/reason, or a short safe value (number or single word).

## Which type for which service

| Service or device | Type | Notes |
|---|---|---|
| GitHub releases, YouTube, podcasts, blogs, Reddit, arXiv, HN | `feed` | e.g. `https://github.com/<owner>/<repo>/releases.atom` |
| GitHub pushes, issues, PRs | `webhook` | Direct webhook, or `smee.io` relay + `stream` behind NAT |
| Prices, versions, status pages, GraphQL | `http` | `match`, `select`, `path`, `values`, `render`, or `method: "POST"` |
| Home Assistant | `stream`, `mqtt`, `webhook` | WebSocket API, MQTT broker, or webhook automation |
| Zigbee, Z-Wave, 3D printers | `mqtt` | `zigbee2mqtt`, `zwave-js-ui`, Bambu LAN mode, OctoPrint/Klipper |
| ntfy, Gotify, Signal (`signal-cli`), Mastodon, Bluesky | `stream` | See `## Stream` |
| Gmail, iCloud, Fastmail, Proton Bridge, custom IMAP | `mail` | IMAP + app password (or Bridge login) |
| Outlook.com, Hotmail, Microsoft 365 | `mail` | `"signIn": "microsoft"` (device code OAuth) |
| Google Calendar, iCloud, Outlook, Nextcloud | `calendar` | iCal / `.ics` subscription URL |
| Synology, QNAP, TrueNAS, Proxmox, UniFi, UPS, printer | `smtp` | Point device e-mail alerts at pine |
| Camera motion/person/doorbell alerts | `onvif` | ONVIF account; pair with `ftp` for snapshots |
| Logs, Docker, Kubernetes, journald, Redis, NATS, Kafka | `command` | `follow: true` (macOS/Windows) or `every` polling (Linux) |

### What there is no type for

| Need | Instead |
|---|---|
| Fire at a time (e.g. 10 min before a meeting) | Schedules ([events.md](events.md)): agent calls `add_schedule` on `calendar` events |
| Bluetooth sensors | MQTT bridge (Theengs Gateway, OpenMQTTGateway) + `mqtt` |
| iMessage, WhatsApp | None (Signal works via `signal-cli` + `stream`) |
| KNX, HomeKit, Matter | Home Assistant via `mqtt` or `stream` |
| Custom protocol | Custom `.ts` module under `sourceTypes` ([sources.md](sources.md)); `main` can add one |

## Folder

Watches a directory and emits once a new or changed file stops growing. Grants the agent read access to `dir` when outside its workspace.

| Option | Type | Default | Description |
|---|---|---|---|
| `dir` | string, req | — | Directory to watch (`~` and config-relative paths allowed). Cannot be in pine's home except the agent's workspace. |
| `mask` | string | — | Case-insensitive filename globs, comma-separated outside `{}`: `"*.pdf"`, `"*.{png,jpg}"`, `"report-??.csv"`. |
| `pattern` | string | — | Case-insensitive regex on full path (`"/src/.*\\.ts$"`). |
| `ignore` | string | VCS/deps/temp | Case-insensitive regex skipped on relative path. Default skips `.git`, `.hg`, `.svn`, `node_modules`, `.build`, `DerivedData`, `__pycache__`, `.venv`, `.DS_Store`, and `~`, `.swp`, `.tmp`, `.part`, `.crdownload`. |
| `recursive` | boolean | `true` | Watch subdirectories. |
| `settle` | string | `"1.5s"` | Unchanged wait before emitting. Use subscription `debounce` to batch bursts. |

**Event:** `added` — `{ path, file, size, images? }`.
- Images (`.jpg`/`.jpeg`/`.png`/`.webp`/`.gif`) < 10 MB populate `images`. Empty files wait 2 extra settle rounds, then emit with `size: 0`. Symlinks outside `dir` are ignored.
- On watcher errors (deleted dir, `inotify` limit), status shows the error code and retries with 1 s–60 s backoff.

## MQTT

Subscribes to an MQTT broker and optionally publishes to allowlisted topics (`sends`).

```json
"printer": { "type": "mqtt", "url": "mqtts://192.168.1.50:8883", "username": "bblp", "password": "${BAMBU_ACCESS_CODE}", "topics": ["device/+/report"], "insecureTls": true, "minInterval": "30s", "trust": "owner" }
```

| Option | Type | Default | Description |
|---|---|---|---|
| `url` | string, req | — | `mqtt://`, `mqtts://`, `ws://`, or `wss://` broker URL. |
| `topics` | string \| string[], req | — | Topic filter(s) (comma-separated string or array), e.g. `["zigbee2mqtt/+"]`. |
| `publish` | string[] | none | Topic patterns allowed for `send` (`["zigbee2mqtt/+/set"]`). Listen-only if omitted. |
| `username` | string | — | Broker username. |
| `password` | string, secret | — | Password, access code, or token. |
| `clientId` | string | `pine-<name>-<pid>` | Explicit client ID. |
| `minInterval` | string | — | Drop messages on the same topic arriving sooner than this (e.g. `"30s"`). |
| `insecureTls` | boolean | `false` | Accept self-signed/unverifiable TLS certificates. |

**Event:** `message` — `{ topic, value }` (parsed JSON or UTF-8 text; `""` if > 256 KB).
**Send:** `{"topic": "lamp/set", "message": "on", "retain": false, "qos": 0}` (`text` alias for `message`; `qos` `0`/`1`/`2`). Refuses wildcards (`+`, `#`) and topics outside `publish`.

## Webhook

Accepts `POST /hook/<name>` (or `/hook/<name>@<agent>`) on pine's control API (`http` in `pine.json`).

| Option | Type | Default | Description |
|---|---|---|---|
| `secret` | string, secret | 24-byte random | Required unless `open: true`. Verified via `Authorization: Bearer <secret>` or HMAC-SHA256 in `X-Hub-Signature-256` / `X-Signature` (optional `sha256=`). |
| `open` | boolean | `false` | Accept unauthenticated requests. Only for private/local ports. |

**Event:** `received` — `{ body, headers }` (`body` is parsed JSON or `{ text }`; `headers` keeps only `content-type`, `user-agent`, `x-github-event`, `x-github-delivery`, `x-event-type`, `x-event-key`, `x-request-id`).
Control API binds `127.0.0.1` by default (use a proxy/tunnel for internet callers). Returns `404` without an active subscriber.

## FTP

Upload-only plain FTP server for cameras, doorbells, and scanners. Listing, reading, editing, and deleting are disabled.

| Option | Type | Default | Description |
|---|---|---|---|
| `port` | number, req | — | Listening port (`1–65535`), e.g. `2121`. |
| `user` | string | `"device"` (`add_source`) | Login username. Required in manual JSON. |
| `password` | string, secret | random (`add_source`) | Min 8 chars. Required in manual JSON. |
| `host` | string | `"0.0.0.0"` | Bind address. |
| `allow` | string[] | any | Client IPs or trailing-dot prefixes (`["192.168.1.40", "192.168.2."]`). |
| `pasvPorts` | number[] | ephemeral | Passive data ports `[from, to]`, both in `1–65535`, lowest first. |
| `maxFileMb` | number | `50` | Max upload size in MB (above `0`, up to `500`). |
| `keepDays` | number | `cleanup.receivedDays` (7) | Retention days under `data/sources/<name>/files/`. |

**Event:** `upload` — `{ file, path, size, from, images? }` (`file` = device path, `path` = pine's stored path; images < 10 MB populate `images`).
Pine discards empty or interrupted uploads without emitting `upload`. Use passive mode (`PASV`/`EPSV`) over plain FTP. Limits: 20 connections, 120 s control timeout, 20 s data timeout, disconnect after 3 bad logins.

## Telegram

Private owner chat over a Telegram bot (`talks`, `toOwner`, `sends`, `files`). Outbound long polling (`getUpdates`, 25 s timeout) — no open port.

**Setup and pairing:** Enter the `@BotFather` token in pine's dialog so it never passes through a model. Without `allow`, pair your account once:
1. Write anything to the bot in Telegram.
2. The bot replies with a six-digit pairing code.
3. Pine prompts on your computer naming the account — enter the six-digit code there.

Only the paired account is heard; strangers get no answer, and denied accounts are not prompted again. Recreate the source to pair a different account.

| Option | Type | Default | Description |
|---|---|---|---|
| `token` | string, secret, req | — | Bot token from `@BotFather` (`/newbot`), `<digits>:<token>`. |
| `allow` | number[] | pairing | Positive integer user IDs only, not group or channel IDs. A nonempty list overrides pairing. The first ID receives proactive messages, approvals and questions. |
| `approvals` | boolean | `true` | Relay approval requests (Allow / Deny / Always buttons) and outside-run agent questions. Skips approvals requiring typed `inputs`. |
| `apiBase` | string | `https://api.telegram.org` | Custom Bot API server (`https://`, or `http://` on localhost). |

**Event:** `message` — `{ text, name, username, chatId, messageId, images? }`. Private chats only (groups ignored). Incoming photos ≤ 10 MB are saved in `media/` (cleaned by `cleanup.receivedDays`, default 7 days) and attached in `images`.
- **Send:** `{"text": "...", "chatId": ...}` + optional workspace `file` (≤ 50 MB: photos ≤ 10 MB via `sendPhoto`, video via `sendVideo`, audio via `sendAudio`, else `sendDocument`; captions ≤ 1024 chars, longer text sent first). Because `toOwner` is true, `send` is not blocked after outside content and refuses non-owner chats.
- **Formatting:** Markdown converts to Telegram HTML (split at 4000 chars) with visible link URLs (`text (url)`). Approval/pairing prompts stay plain text. Default 10 s subscription `throttle` does not apply unless explicitly set.
- **Approval commands:** With `approvals` enabled, any paired or allowed user can send `/allow` or `/deny` by itself for a single open request. For multiple requests, include the eight-character lowercase hex ID (e.g. `/deny deadbeef`). Extra text makes the message a chat reply, not a decision.
- **Relayed questions:** When `approvals` is `true`, `question` calls from outside runs (schedules, events, Telegram) show numbered options and tap buttons (no buttons for `multiSelect` — reply with a number or text). Replies to that message route to the asking conversation; other messages route normally. Agent-scoped bots carry only that agent's approvals/questions; global bots carry all.
- **Conflict (`409`):** Only one consumer may poll a bot token. Stop the other daemon/script or `/revoke` the token in `@BotFather`.

## HTTP

Polls a URL and reports changes to a page, CSS element, regex match, or JSON field(s), plus `down`/`up` events.

| Option | Type | Default | Description |
|---|---|---|---|
| `url` | string, req | — | `https://` or `http://` URL (no embedded user/password). |
| `every` | string | `"5m"` | Poll interval. Min `"30s"` (min `"2m"` with `render: true`). |
| `path` | string | — | Single JSON dot-path (`"data.price"`, `"items.0.state"`). |
| `values` | object | — | 1–20 named JSON paths (`{"price": "data.price"}`); keys match `^[A-Za-z][A-Za-z0-9_-]{0,39}$`. |
| `match` | string | — | Multiline regex; first group (or full match) watched. Checks visible text first, then raw HTML. |
| `select` | string | — | CSS selector (max 300 chars); watches first matched element's text. |
| `attr` | string | — | With `select`: read this attribute instead of text (`"content"`, `"data-price"`). |
| `render` | boolean | `false` | Open in pine's headless browser each poll. Incompatible with `path`, `values`, `method: "POST"`, `body`, `headers`, `token`, `tokenHeader`, `local: true`. |
| `method` | string | `"GET"` | `"GET"` or `"POST"` only. |
| `body` | string | — | With `POST`: body (max 20,000 chars); auto-sets `application/json` if starting with `{`/`[`. No secrets. |
| `headers` | object | — | Extra headers; refuses `authorization`, `proxy-authorization`, `cookie`. |
| `token` | string, secret | — | Sent as `Authorization: Bearer <token>` (or `tokenHeader`) to the confirmed host only. |
| `tokenHeader` | string | `"authorization"` | Custom header for `token` (`"x-api-key"`, `"cookie"`). |
| `local` | boolean | `false` | Allow non-obvious LAN hostname (`nas.home`). Not needed for private IPs, `localhost`, `.local`. |

Use at most one of `path`, `values`, `match`, `select`; otherwise full visible text (up to 200,000 chars) is line-diffed.

| Event | Payload | When |
|---|---|---|
| `changed` | `{ url, value, previous, number?, previousNumber? }` | `path`, `match`, or `select` |
| `changed` | `{ url, values, previous, changed }` | `values` (`changed` lists moved keys) |
| `changed` | `{ url, added, removed, more? }` | Full page (up to 30 added/removed lines) |
| `down` | `{ url, error, looks }` | Once after 3 consecutive failed polls |
| `up` | `{ url }` | First successful poll after `down` |

- **Selectors (no `render`):** tags, `*`, `#id`, `.class`, `[attr]`, `[attr=val]`, `~=`, `^=`, `$=`, `*=`, `|=`, combinators (` `, `>`), commas. No `:`, `+`, or `~`.
- **`render: true`:** launches pine's browser (`pine browser-install`) with an empty profile, waits up to 5 s for `networkidle`, and closes. Full CSS works in `select`; `match` runs on visible text (200,000-char cap). Max 2 concurrent browsers globally; 45 s timeout. Scripts run behind the guard proxy (internet + exact local `host:port` if URL is explicitly local, never pine's control port; [security.md](security.md)).
- **Numbers:** `changed` adds `number`/`previousNumber` for numeric/currency values (`"$1,299.00"`, `"-3,5 °C"`, `"1.299,00 €"` -> `1299`). With one separator + 3 digits, `.` groups thousands next to `€`/`EUR`/`zł`/`PLN`/`Kč`/`CZK`/`kr`/`DKK`/`SEK`/`NOK`, decimal elsewhere. Versions (`1.2.3`), dates, times yield no `number`.
- **Limits:** 1 MB body, 20 s timeout, 5 same-host redirects (`http:` -> `https:` upgrade allowed), conditional `GET` via `ETag`/`Last-Modified` (`304`). Cross-host redirects fail.

## Command

Runs bash in the agent's `safe`-mode sandbox (even in `auto`; global sources run as `main`). Does not run without an OS sandbox.

| Option | Type | Default | Description |
|---|---|---|---|
| `run` | string, req | — | Bash command line (max 2000 chars), cwd = agent workspace. |
| `every` | string | `"1m"` | Poll interval (min `"5s"`). Incompatible with `follow`. |
| `match` | string | — | Regex; first group (or full match) becomes `value`. In `follow`, non-matching lines drop. |
| `timeout` | string | `"30s"` | Per-run timeout in poll mode (min `"1s"`). Incompatible with `follow`. |
| `follow` | boolean | `false` | Keep running and emit each line. **Not on Linux** (use polling, `syslog`, or `webhook`). |
| `perMinute` | number | `30` | With `follow`: rate limit (`1–600`); excess in `dropped`. |

| Event | Payload | Mode |
|---|---|---|
| `changed` | `{ command, code, previousCode?, value, previous }` | Poll with `match` |
| `changed` | `{ command, code, previousCode?, added, removed, more? }` | Poll without `match` (200,000-char cap, 30 diff lines) |
| `line` | `{ command, line, value?, dropped? }` | `follow: true`; ANSI/control stripped, clipped at 2000 chars (host cuts at 4000); `value` = `match` or parsed JSON |
| `ended` | `{ command, code?, error?, ran }` | `follow: true` (`ran` in s); restarts with `250ms`–`5m` backoff; repeated `< 5s` exits emit once |

## Feed

Polls RSS 2.0, RSS 1.0 (RDF), Atom, or JSON Feed URLs and emits new entries.

| Option | Type | Default | Description |
|---|---|---|---|
| `url` | string, req | — | Feed document URL (HTML pages fail). |
| `every` | string | `"15m"` | Poll interval (min `"1m"`). |
| `match` | string | — | Regex on `title` or `summary` (`"security\|CVE"`). |
| `headers` | object | — | Extra headers (refuses `authorization`, `proxy-authorization`, `cookie`). |
| `token` | string, secret | — | Bearer token (or `tokenHeader`) sent to confirmed host only. |
| `tokenHeader` | string | `"authorization"` | Custom header for `token`. |
| `local` | boolean | `false` | Allow non-obvious LAN hostname. |

**Event:** `entry` — `{ feed, title, link, id, published?, author?, summary, media?, more? }`.
- Up to 10 new entries/poll, oldest first (if >10, newest 10 with `more` on last). Deduplicates by `id` -> `link` -> `title+published` hash, remembering current entries + 500 departed entries.
- Limits: 1 MB body, 20 s timeout, 5 same-host redirects, `ETag`/`Last-Modified`. Clipped: `summary` 1500, `title` 300, `author` 200, `link`/`media` 1000 chars.
- Common URLs: GitHub (`/<owner>/<repo>/releases.atom`), YouTube (`/feeds/videos.xml?channel_id=<id>`), Reddit (`/r/<name>/.rss`), HN (`hnrss.org/frontpage`), arXiv (`export.arxiv.org/rss/<cat>`), Mastodon (`/@<name>.rss`), status pages (`/history.atom`).

## Calendar

Polls an iCalendar (`.ics`) URL and reports added, changed, or removed entries. Does not fire when an event begins — add a schedule (`add_schedule`) for reminders.

| Option | Type | Default | Description |
|---|---|---|---|
| `url` | string, req | — | `https://`, `http://`, `webcal://`, or `webcals://` (normalized to `https://`). |
| `every` | string | `"15m"` | Poll interval (min `"1m"`). |
| `ahead` | string | `"60d"` | Lookahead window for non-repeating entries (min `"1h"`). Active `RRULE` entries are tracked regardless of `ahead`. |
| `headers` | object | — | Extra headers (refuses `authorization`, `proxy-authorization`, `cookie`). |
| `token` | string, secret | — | Bearer token (or `tokenHeader`). |
| `tokenHeader` | string | `"authorization"` | Custom header for `token`. |
| `local` | boolean | `false` | Allow non-obvious LAN hostname. |

| Event | Payload | When |
|---|---|---|
| `added` | `{ calendar, uid, summary, start, end?, allDay?, zone?, location?, description?, repeats?, more? }` | New entry within `ahead` (or repeating) |
| `changed` | Same + `was: { summary, start, end?, location? }` | `summary`, `start`, `end`, or `location` changed (description alone ignored) |
| `removed` | `{ calendar, uid, summary, start, more? }` | Future entry removed or `STATUS:CANCELLED` (past entries drop silently) |

- `start` is UTC ISO (`...Z`), local time + `zone` (`TZID`), or `YYYY-MM-DD` with `allDay: true` (`end` = inclusive last day). `RRULE` stays unexpanded in `repeats`; `RECURRENCE-ID` overrides track separately under the same `uid`.
- Limits: 8 MB body (truncation fails poll), 5000 active entries, 20 events/poll (`more` on last). Private `.ics` URLs are stored in config, not `.env`.

## Stream

Holds one SSE or WebSocket connection and emits pushed messages.

```json
"door": { "type": "stream", "url": "ws://homeassistant.local:8123/api/websocket", "token": "${HA_TOKEN}", "hello": [{ "type": "auth", "access_token": "{{token}}" }, { "id": 1, "type": "subscribe_trigger", "trigger": { "platform": "state", "entity_id": "binary_sensor.front_door" } }], "path": "event.variables.trigger.to_state.state", "changed": true }
```

| Option | Type | Default | Description |
|---|---|---|---|
| `url` | string, req | — | `https://` (SSE) or `wss://` (WebSocket). `http://`/`ws://` local only. |
| `kind` | `"sse"` \| `"websocket"` | from scheme | Override protocol (e.g. WebSocket on `https://`). |
| `hello` | any | — | WebSocket only: message or list (strings/objects, max 8000 chars JSON) sent on open; `{{token}}` interpolated. |
| `token` | string, secret | — | Sent as `Authorization: Bearer <token>` (omitted when `hello` uses `{{token}}`, unless `tokenHeader` is set). |
| `tokenHeader` | string | `"authorization"` | Custom header for `token` (`"x-gotify-key"`). |
| `headers` | object | — | Connection headers (refuses `authorization`, `proxy-authorization`, `cookie`). |
| `event` | string | — | SSE only: emit only this `event:` name. |
| `path` | string | — | JSON dot-path extracted per message; messages without it drop. |
| `match` | string | — | Regex after `path`; capture group replaces `value`. |
| `changed` | boolean | `false` | Emit only when `value` differs from last emitted. |
| `perMinute` | number | `30` | Rate limit (`1–600`); excess in `dropped`. |
| `local` | boolean | `false` | Allow non-obvious LAN hostname. |

| Event | Payload | When |
|---|---|---|
| `message` | `{ value, event?, id?, previous?, dropped? }` | Matching message (`value` clipped to 4000 chars) |
| `down` | `{ url, error }` | Once after 3 failed connection attempts |
| `up` | `{ url }` | Reconnected after `down` |

- Reconnect: 1 s (50 ms loopback) doubling to 5 min, resets after 30 s connected. Messages > 256 KB dropped. WS pings every 45 s; SSE reconnects after 5 min silence, sends `Last-Event-ID`, follows ≤ 5 same-host/protocol redirects.
- Recipes: **ntfy** (`.../sse`, `event: "message"`, `path: "message"`), **Gotify** (`wss://.../stream`, `tokenHeader: "x-gotify-key"`), **signal-cli** (`http://127.0.0.1:8080/api/v1/events`, `event: "receive"`, `path: "envelope"`), **Mastodon** (`.../api/v1/streaming/user`, `event: "notification"`), **Bluesky Jetstream** (`wss://jetstream2.us-east.bsky.network/subscribe?...`, `path: "commit.record.text"`), **smee.io** (`https://smee.io/<ch>`, `path: "body"`), local control panels ([interfaces.md](interfaces.md)).

## Mail

Watches an IMAP mailbox via IDLE (NOOP fallback) and optionally sends via SMTP (`sends`). Read-only (`EXAMINE` + `BODY.PEEK[]`): never marks read, moves, or deletes.

| Option | Type | Default | Description |
|---|---|---|---|
| `user` | string, req | — | Mailbox username (usually e-mail address). |
| `host` | string | `outlook.office365.com` with `signIn` | IMAP hostname alone (no scheme/port/path). Required without `signIn`. |
| `password` | string, secret | prompted | Account or app password. Incompatible with `signIn`. |
| `signIn` | string | — | `"microsoft"` for Outlook.com, Hotmail, Live, Microsoft 365 (`XOAUTH2`). |
| `clientId` | string | — | With `signIn`: Microsoft Entra Application (client) GUID. Not secret. |
| `tenant` | string | `"common"` | With `signIn`: `"common"`, `"consumers"`, `"organizations"`, or org domain/ID. |
| `security` | string | `"tls"` | `"tls"` (993), `"starttls"` (143), or `"none"` (143, local only). Pine rejects other values even in hand-edited config. |
| `port` | number | `993` (`143` for `starttls`/`none`) | IMAP port. |
| `mailbox` | string | `"INBOX"` | Server folder name (`"[Gmail]/All Mail"`). |
| `from` | string[] | any | Claimed sender address or `@domain`. Filter only (senders can be forged). |
| `subject` | string | — | Case-insensitive subject regex (AND-ed with `from`). |
| `maxMb` | number | `10` | Max attachment size in MB (max `50`). |
| `keepDays` | number | `cleanup.receivedDays` (7) | Attachment retention days under `data/sources/<name>/files/`. |
| `sendTo` | string[] | none | Allowed recipients, one bare email address per entry. Listen-only if omitted. |
| `smtpHost` | string | `smtp.office365.com` with `signIn` | SMTP hostname. Required with `sendTo` (unless `signIn`). |
| `smtpPort` | number | `465` (`587` with `signIn`) | SMTP port (`465` TLS, `587` STARTTLS). |
| `sender` | string | `user` | One bare `From:` address. Set this if `user` isn't an email address and you want to send mail. |
| `insecureTls` | boolean | `false` | Accept self-signed certificates (e.g. Proton Bridge). |
| `local` | boolean | `false` | Allow non-obvious LAN hostname. |

**Event:** `mail` — `{ from, fromName?, to, subject, date?, text, attachments, images?, cut? }`.
- `text` clipped to 6000 chars; `attachments` = `{ file, path?, type, size }`; up to 4 images < 10 MB in `images`; `cut: true` if message exceeded `ceil(maxMb * 1.4) + 2 MB`. Catches up to 200 messages after downtime. Always outside content (`pine check` flags `trust: "owner"`).
- **Send:** `{"to": "me@example.com", "subject": "...", "text": "..."}` (plain text, no attachments; `to` optional if 1 in `sendTo`; `subject` defaults to `"A message from your agent"`).
- **Providers:** Gmail (`imap.gmail.com`/`smtp.gmail.com`, app password), iCloud (`imap.mail.me.com`/`smtp.mail.me.com:587`, app password), Fastmail (`imap.fastmail.com`/`smtp.fastmail.com`, app password), Proton Bridge (`127.0.0.1:1143` `starttls` + `insecureTls` / SMTP `1025`), GMX (`imap.gmx.net`/`mail.gmx.net`), WEB.DE (`imap.web.de`/`smtp.web.de`), mailbox.org (`imap.mailbox.org`/`smtp.mailbox.org`), Posteo (`posteo.de`).

### Microsoft sign-in (Outlook and Microsoft 365)

Outlook.com, Hotmail, Live, and Microsoft 365 disable IMAP passwords. Sign in to an Outlook mailbox with `"signIn": "microsoft"` and a free app at `entra.microsoft.com`:
1. **App registrations -> New registration:** match `tenant` account type, no redirect URI; copy **Application (client) ID** (`clientId`).
2. **Authentication:** turn on **Allow public client flows**.
3. **API permissions -> Office 365 Exchange Online -> Delegated:** add `IMAP.AccessAsUser.All` (and `SMTP.Send` for `sendTo`).

On first start, pine shows `https://microsoft.com/devicelogin` and a code (~15 min TTL) in a dialog and status. Tokens are stored in pine's database, refreshed automatically, and deleted when the source is removed.

## Slack

Socket Mode connection to one Slack workspace (`sends`, `reads`, `files`). Never `trust: "owner"`. Use a user token (`xoxp-`) to see everything you see, or a bot token (`xoxb-`) for invited channels. `"me"` is the token's account; own posts are ignored unless `from` includes `"me"`.

| Option | Type | Default | Description |
|---|---|---|---|
| `appToken` | string, secret, req | — | App-level token (`xapp-...`) with `connections:write`. |
| `token` | string, secret | prompted if needed | Bot (`xoxb-...`) or user (`xoxp-...`) token (no `xoxe-`). Needed for channel names, `"me"`, display names, files, history, `sendTo`. |
| `events` | string[] | `["message"]` | `"message"`, `"reaction"`, `"edit"`, `"member"`, `"channel"`, `"pin"`, `"command"`, `"other"`. |
| `channels` | string[] | all visible | Channel IDs (`C`/`G`/`D...`) or names (`"ops"`, needs `token`). |
| `mentions` | string[] | — | User IDs (`U...`), `"me"`, `"here"`, `"channel"`, `"everyone"`, or user group IDs (`S...`). |
| `keywords` | string[] | — | Case-insensitive words (messages and edits). |
| `from` | string[] | — | User/bot IDs (or `"me"`) that always count, bypassing other filters. |
| `dms` | boolean | `true` | Report DMs without mention/keyword match. |
| `bots` | boolean | `false` | Report other apps/integrations (`bot: true`). Own app never reported. |
| `ignore` | string[] | — | User/bot IDs (or `"me"`) always ignored. |
| `sendTo` | string[] | none | Channel (`C`/`G`/`D...`) and user (`U...`, DM) IDs allowed for `send` (names refused). Needs `token`. |
| `perMinute` | number | `60` | Rate limit (`1–600`); excess in `dropped`. |
| `history` | boolean | `true` | With `token`: enables `read_source`, thread `context`, and disconnect catch-up. |
| `context` | number | `3` | Earlier thread messages attached to thread replies (`0–10`, includes root). |
| `maxMb` | number | `10` | Max fetched file size in MB (max `50`). Needs `token`. |
| `keepDays` | number | `cleanup.receivedDays` (7) | Retention days for fetched files. |
| `apiBase` | string | `https://slack.com/api` | Custom Slack API (`https://`, or `http://` on localhost). |

**Filter order:** drop own app & `ignore` -> drop bots unless `bots: true` -> accept `from` -> accept DMs if `dms: true` -> require `channels` (if set) and `mentions` OR `keywords` (if set, messages/edits).

| `events` | Event | Payload |
|---|---|---|
| `"message"` | `message` | `{ text, user, userName?, channel, channelName?, kind, ts, thread?, reply?, bot?, why, mention?, keyword?, from?, context?, files?, images?, late?, dropped? }` |
| `"reaction"` | `reaction` | `{ reaction, added, user, userName?, channel, channelName?, ts, author?, authorName?, dropped? }` |
| `"edit"` | `edited`, `deleted` | `edited`: `{ text, previous?, user, userName?, channel, channelName?, kind, ts, why, mention?, keyword?, from?, dropped? }`; `deleted`: `{ channel, channelName?, ts, previous?, dropped? }` |
| `"member"` | `joined`, `left` | `{ user, userName?, channel?, channelName?, dropped? }` (no `channel` = workspace join) |
| `"channel"` | `channel` | `{ what, channel, channelName?, dropped? }` (`created`, `renamed`, `archived`, `unarchived`, `deleted`) |
| `"pin"` | `pin` | `{ added, channel, channelName?, ts?, user, userName?, dropped? }` |
| `"command"` | `command` | `{ command, text, user, userName?, channel, channelName?, dropped? }` (acks `"Passed on."`) |
| `"other"` | `event` | `{ type, data, dropped? }` (`data` clipped at 4000 chars) |
| always | `gap` | `{ text, from, to, seconds, found, looked, complete, missing? }` |

In `message`: `kind` is `"dm"`/`"group"`/`"channel"`; `why` lists `"dm"`/`"mention"`/`"keyword"`/`"from"`/`"channel"`; ≤ 10 `files`, ≤ 4 `images` (< 10 MB). Interactivity (buttons/modals) is not reported.
**Send:** `{"channel": "C0123OPS", "text": "...", "thread": "<ts>"}` (text ≤ 39,000 chars; optional `file`; `channel` optional with 1 `sendTo`; `U...` sends DM; `{"channel": "...", "ts": "<ts>", "react": "eyes"}` adds reaction). `<!channel>`/`<!here>`/`<!everyone>` defanged to `@...`.

### Reading what was written before

`read_source` reads history only in listened conversations (read-only, taints conversation): `{"channel": "C0123ABCD", "limit": 20, "before": "<ts>"}` (`limit` 1–50; `U...` opens DM via `im:write` if unseen; `"thread": "<ts>"` reads a thread). Disabled by `"history": false`.

### Making the Slack app

At `api.slack.com/apps`: create app from scratch -> enable **Socket Mode** -> create app-level token (`connections:write`) -> add **Event Subscriptions** (bot or user events) -> add **OAuth & Permissions** scopes -> install (reinstall after changes).

| Feature | Events | Scopes |
|---|---|---|
| Messages, bots, edits | `message.channels`, `message.groups`, `message.im`, `message.mpim` | `channels:history`, `groups:history`, `im:history`, `mpim:history` |
| Bot mentions only | `app_mention` | `app_mentions:read` |
| Reactions / pins | `reaction_added`/`_removed`, `pin_added`/`_removed` | `reactions:read`, `pins:read` |
| Members / channel changes | `member_joined_channel`/`_left_channel`, `team_join`, `channel_*`, `group_*` | `channels:read`, `groups:read`, `users:read` |
| Slash commands | Configure under **Slash Commands** | `commands` |
| Names / files / catch-up | — | `users:read`, `channels:read`, `groups:read`, `im:read`, `mpim:read`, `files:read` |
| Send / DM / react / files | — | `chat:write` (`chat:write.public`), `im:write`, `reactions:write`, `files:write` |

### Gaps and catch-up

On reconnect (with `token` and `history: true`), pine backfills missed messages oldest-first with `late: true`. Outages ≥ 60 s emit `gap` first (`< 60 s` catches up quietly across ≤ 40 conversations). Pine checks up to 10 threads per conversation and one page of replies per thread. When `complete: false`, `missing` reports skipped threads or replies, missing scopes, no `token` or `history: false`, >200 conversations, >200 messages/conversation, rate limits, or reactions/edits (not backfillable).

## Matrix

Long-polls `/sync` (30 s timeout) on a Matrix homeserver (`sends`). Encrypted rooms (`m.room.encrypted`) cannot be read and are counted in status.

| Option | Type | Default | Description |
|---|---|---|---|
| `homeserver` | string, req | — | Homeserver URL (`https://matrix.org`; `http://` local only). |
| `token` | string, secret, req | — | Account access token (Element: Settings -> Help & About -> Advanced). |
| `rooms` | string[] | all joined | Room IDs (`!abc:server`), not `#alias`. |
| `mentions` | string[] | — | User IDs (`@user:server`) to match. |
| `keywords` | string[] | — | Case-insensitive words (OR-ed with `mentions`). |
| `ignore` | string[] | — | User IDs ignored (own account always ignored). |
| `sendTo` | string[] | none | Room IDs (`!...`) allowed for `send`. Listen-only if omitted. |
| `local` | boolean | `false` | Allow non-obvious LAN hostname. |

**Event:** `message` — `{ text, user, room, roomName?, kind, id, mention?, keyword?, dropped? }` (`kind`: `"dm"`/`"room"`).
**Send:** `{"room": "!abc:example.org", "text": "..."}` (`room` optional if 1 in `sendTo`; ≤ 30,000 chars).
Cap: 60/min; backfills ≤ 50 events/room via saved `since` token; skips edits (`m.replace`).

## Discord

Connects to the Discord Gateway WebSocket as a bot (`sends`). IDs are numeric snowflakes (Developer Mode -> Copy ID); names refused.

| Option | Type | Default | Description |
|---|---|---|---|
| `token` | string, secret, req | — | Bot token from `discord.com/developers/applications` (Bot -> Reset Token). |
| `channels` | string[] | all readable | Channel IDs. |
| `guilds` | string[] | all servers | Server IDs. |
| `mentions` | boolean | `false` | In servers, only messages mentioning the bot. |
| `keywords` | string[] | — | In servers, case-insensitive words (OR-ed with `mentions`). |
| `dms` | boolean | `true` | Report DMs to the bot. |
| `bots` | boolean | `false` | Report other bots and webhooks (own messages ignored). |
| `sendTo` | string[] | none | Channel IDs allowed for `send`. Listen-only if omitted. |
| `apiBase` | string | `https://discord.com/api/v10` | Custom Discord API (`https://`, or `http://` on localhost). |

Gateway and resume URLs must use `wss://`, match the API host and port, and contain no credentials. With `discord.com`, pine also accepts `*.discord.gg` on the default port. A local `http://` API can use `ws://` on the same host and port.

**Event:** `message` — `{ text, user, userName, channel, channelName?, guild?, guildName?, kind, id, mention?, keyword?, files?, dropped? }` (`kind`: `"channel"`/`"dm"`; `files` = up to 10 `{ name, type, size }` descriptors, not downloaded).
**Send:** `{"channel": "123456789012345678", "text": "..."}` (`channel` optional if 1 in `sendTo`; auto-splits at 2000 chars; disables mass mentions).
Requires **Message Content Intent** under Bot -> Privileged Gateway Intents (else close `4014`). Emits message types `0` and `19` only. Cap: 60/min.

## Zulip

Long-polls `/api/v1/events` (60 s timeout) on a Zulip organization (`sends`).

| Option | Type | Default | Description |
|---|---|---|---|
| `site` | string, req | — | Organization URL (`https://example.zulipchat.com`; `http://` local only). |
| `email` | string, req | — | Bot email (Settings -> Bots -> Add a bot). |
| `key` | string, secret, req | — | Bot API key. |
| `streams` | string[] | all public | Channel names. DMs count regardless. |
| `mentions` | boolean | `false` | Only messages mentioning the bot (not `@all`; bot must subscribe to channel). |
| `keywords` | string[] | — | Case-insensitive words (OR-ed with `mentions`). |
| `ignore` | string[] | — | Sender emails ignored (bot's own always ignored). |
| `sendTo` | string[] | none | Channel names allowed for `send`. Listen-only if omitted. |
| `local` | boolean | `false` | Allow non-obvious LAN hostname. |

**Event:** `message` — `{ text, user, name, stream, topic, kind, id, mention?, keyword?, dropped? }` (`kind`: `"dm"`/`"stream"`).
**Send:** `{"stream": "general", "topic": "pine", "text": "..."}` (`stream` optional if 1 in `sendTo`; `topic` defaults to `"pine"`; ≤ 30,000 chars).
Cap: 60/min. Expired queues (`BAD_EVENT_QUEUE_ID`) re-register from now without backfill.

## SMTP

Receive-only plain SMTP drop for devices that alert by e-mail (NAS, UPS, printer, router, cron). Never relays.

| Option | Type | Default | Description |
|---|---|---|---|
| `port` | number, req | — | Listening port, e.g. `2525` (`< 1024` often needs root). |
| `user` | string | `"device"` (`add_source`) | Login username (`AUTH PLAIN`/`LOGIN`). Cannot be set without `password`. |
| `password` | string, secret | random (unless `allow` alone) | Min 8 chars. Omit with `allow` for no-auth devices. |
| `allow` | string[] | any authed client | Client IPs or `.`/`:`-terminated prefixes. Required without `password`. |
| `host` | string | `"0.0.0.0"` | Bind address. |
| `to` | string[] | any | Accepted recipients (others rejected `550`). |
| `maxMb` | number | `10` | Max message size in MB (max `50`). |
| `keepDays` | number | `cleanup.receivedDays` (7) | Retention days under `data/sources/<name>/files/`. |

**Event:** `mail` — `{ from, fromName?, to, subject, text, attachments, images?, client }` (`client` = real IP; `text` ≤ 6000 chars; ≤ 4 images < 10 MB).
Plain SMTP only (no TLS/STARTTLS). Limits: 20 connections, 60 s idle timeout, disconnect after 3 bad logins, ≤ 20 recipients/message, 30 messages/min (`451`).

## Syslog

Receives remote syslog lines from routers, firewalls, switches, access points, and NAS boxes.

| Option | Type | Default | Description |
|---|---|---|---|
| `port` | number, req | — | Listening port, e.g. `5514` (`514` often needs root). |
| `host` | string | `"0.0.0.0"` | Bind address. |
| `protocol` | string | `"udp"` | `"udp"`, `"tcp"`, or `"both"`. |
| `allow` | string[] | anyone | Sender IPs or `.`/`:`-terminated prefixes (recommended: syslog has no auth). |
| `match` | string | — | Regex on message text. |
| `severity` | string | `"warning"` | Minimum severity: `emerg`, `alert`, `crit`, `err`, `warning`, `notice`, `info`, `debug` (aliases: `emergency`/`panic`, `critical`, `error`, `warn`, `information`/`informational`). |
| `perMinute` | number | `20` | Rate limit (`1–600`); excess in `dropped`. |

**Event:** `line` — `{ host, app?, severity, facility, message, from, time?, dropped? }` (`from` = real IP; `host` = claimed; `message` ≤ 2000 chars).
Parses RFC 5424 and RFC 3164 (unparsed lines = `notice`/`user`). Max line 8 KB; UDP splits up to 20 lines/packet; TCP accepts newline or RFC 6587 octet-counted frames (20 connections, 1 h idle). Add a subscription `throttle` (e.g. `"5m"`) for bursts.

## ONVIF

Pulls detections from ONVIF cameras/NVRs (Profile S/T) via HTTP PullPoint subscription. Read-only; camera never connects back to pine.

| Option | Type | Default | Description |
|---|---|---|---|
| `host` | string, req | — | Camera IP/hostname (no `http://` or port). |
| `user` | string, req | — | ONVIF account username. |
| `password` | string, secret, req | — | Password (sent as WS-UsernameToken SHA-1 digest). |
| `port` | number | `80` | ONVIF port (`80` Hikvision/Dahua/Axis, `8000` Reolink/Dahua, `2020` Tapo, `8080`/`8899` others). |
| `path` | string | `"/onvif/device_service"` | ONVIF device service path. |
| `topics` | string[] | all | Up to 20 case-insensitive topic substrings (`["Motion", "Person", "Tamper"]`). |
| `perMinute` | number | `20` | Rate limit (`1–120`); excess in `dropped`. |
| `local` | boolean | `false` | Allow non-obvious LAN hostname. |

**Event:** `event` — `{ topic, source, data, time?, active?, dropped? }` (`source`/`data`: ≤ 12 `SimpleItem` pairs; `active`: sole boolean in `data`).
Syncs clock via `GetSystemDateAndTime`, holds a 600 s lease renewed at 300 s, pulls with 30 s timeout, suppresses `Initialized` baseline. No snapshots (use `ftp`). HTTP only; HTTP-Digest-only auth unsupported (enable WS-UsernameToken).

## Modbus

Polls a Modbus TCP device using read-only function codes 1–4.

```json
"battery": { "type": "modbus", "host": "192.168.1.60", "unit": 100, "every": "1m", "read": [{ "name": "soc", "address": 843 }, { "name": "power", "address": 842, "type": "i16", "step": 200 }] }
```

| Option | Type | Default | Description |
|---|---|---|---|
| `host` | string, req | — | Device IP/hostname. |
| `read` | object[], req | — | 1–32 register/coil entries (fields below). |
| `port` | number | `502` | Modbus TCP port (SolarEdge uses `1502`). |
| `unit` | number | `1` | Unit/slave ID (`0–255`). |
| `every` | string | `"30s"` | Poll interval (min `"2s"`). |
| `local` | boolean | `false` | Allow non-obvious LAN hostname. |

| `read[]` field | Type | Default | Description |
|---|---|---|---|
| `name` | string, req | — | Unique name (`^[A-Za-z][A-Za-z0-9_.-]{0,39}$`). |
| `address` | number, req | — | 0-based register (`0–65535`; subtract `40001`/`30001` or `1` from 1-based maps). |
| `kind` | string | `"holding"` | `"holding"` (FC3), `"input"` (FC4), `"coil"` (FC1, bool), `"discrete"` (FC2, bool). |
| `type` | string | `"u16"` | `"u16"`, `"i16"`, `"u32"`, `"i32"`, `"f32"` (32-bit = 2 registers; ignored for coils/discretes). |
| `scale` | number | `1` | Non-zero multiplier (`0.1` for tenths). |
| `step` | number | — | Minimum delta from last reported value before re-emitting. |
| `words` | string | `"be"` | 32-bit word order: `"be"` (high first) or `"le"` (low first). |

**Event:** `changed` — `{ name, value, previous }` (one per moved register). One TCP connection per poll (5 s timeout).

## Serial

Reads newline-delimited lines from a serial port (Arduino, ESP32, P1 meter, GPS). Read-only 8N1 raw mode (`cat` + `stty`). **macOS and Linux only** (on Windows, use WSL with `usbipd`).

| Option | Type | Default | Description |
|---|---|---|---|
| `port` | string, req | — | `/dev/cu.*` on macOS (`/dev/tty.*` auto-maps to `/dev/cu.*`), `/dev/ttyUSB0`, `/dev/ttyACM0`, `/dev/ttyS0`, `/dev/rfcomm0`, or `/dev/serial/by-id/...` on Linux. Terminals refused. |
| `baud` | number | `9600` | `300`, `600`, `1200`, `2400`, `4800`, `9600`, `19200`, `38400`, `57600`, `115200`, `230400`, `460800`, `921600`. |
| `match` | string | — | Regex filter; first group (or match) becomes `value` (parsed as number if numeric). |
| `changed` | boolean | `false` | Emit only when `value` (or `line`) changes. |
| `perMinute` | number | `30` | Rate limit (`1–600`); excess in `dropped`. |

**Event:** `line` — `{ port, line, value?, previous?, dropped? }` (without `match`, `value` is parsed JSON/number; lines read up to 4096 bytes, clipped to 1000 chars).
Unplugged devices retry with 1 s–60 s backoff. Linux needs port permission (group `dialout`).

## Presence

Polls private LAN hosts and/or mDNS/Bonjour services for arrivals and departures. Requires `hosts`, `services`, or both.

| Option | Type | Default | Description |
|---|---|---|---|
| `hosts` | object | — | 1–32 `name -> private IP or .local` entries (`^[A-Za-z0-9][A-Za-z0-9_-]{0,39}$`). Public IPs refused. |
| `services` | string[] | — | Up to 16 mDNS types (`_<name>._tcp` / `_udp`), e.g. `["_airplay._tcp", "_ipp._tcp", "_googlecast._tcp", "_hap._tcp"]`. |
| `every` | string | `"30s"` | Poll interval (min `"10s"`). |
| `away` | string | `"10m"` | Silence before `left` (must be ≥ `every`). |

| Event | Payload | When |
|---|---|---|
| `arrived` | `{ name, address?, service?, awayFor? }` | Appears (`awayFor` = seconds absent) |
| `left` | `{ name, address?, service?, lastSeen }` | Silent for `away`, or explicit mDNS goodbye / `dns-sd` remove |

- Probes hosts via ICMP `ping` + TCP ports `7`, `80`, `62078` (1.5 s timeout; `ECONNREFUSED` counts as present). Fails poll instead of emitting `left` if this machine has no private IPv4 LAN interface and zero hosts answer.
- mDNS uses `/usr/bin/dns-sd -B` on macOS, UDP `5353` (`224.0.0.251`, 1.2 s listen) elsewhere; tracks ≤ 500 services, prunes oldest departed past 200 entries. Give phones a DHCP reservation and disable Private Wi-Fi Address; Linux `.local` needs Avahi + `nss-mdns`.

## System

Host OS events on **macOS, Linux, and Windows** via a platform helper. Startup state is baseline (emits nothing). No macOS privacy grants needed.

| Option | Type | Default | Description |
|---|---|---|---|
| `watch` | string[] | all 5 | `"sleep"`, `"lock"`, `"power"`, `"network"`, `"volumes"` (need at least one or `apps`). |
| `apps` | string[] | none | Up to 30 apps. macOS: name or bundle ID (`"us.zoom.xos"`). Windows: process name (with/without `.exe`). **Refused on Linux.** |
| `battery` | number | `20` | Percent (`1–99`) for `battery-low` on battery. Resets on mains or above `battery + 5`. |

| Event | Payload | Category | Platform notes |
|---|---|---|---|
| `sleeping`, `woke` | `{}` | `sleep` | macOS, Linux (`logind`), Windows |
| `display-off`, `display-on` | `{}` | `sleep` | macOS, Windows only |
| `locked`, `unlocked` | `{}` | `lock` | macOS, Linux (`logind`), Windows (`WTS`) |
| `power` | `{ on, percent? }` | `power` | `on`: `"ac"`, `"battery"`, `"ups"` (Linux/Windows: `"ac"`/`"battery"` only). Supply change only |
| `battery-low` | `{ percent }` | `power` | Once per discharge at `≤ battery` |
| `network` | `{ online, via? }` | `network` | `via`: `"wifi"`, `"ethernet"`, `"cellular"`, `"other"` |
| `mounted`, `unmounted` | `{ name, path? }` | `volumes` | Volume names are outside text |
| `app-started`, `app-quit` | `{ app, bundle? }` | `apps` | macOS, Windows only |

- **macOS:** compiles `system.swift` with `swiftc` once (`xcode-select --install`; prebuilt in Pine app).
- **Linux:** runs `system-linux.ts` via Node + `/usr/bin/gdbus` (`libglib2.0-bin`/`glib2`) for `systemd-logind`, `UPower`, `NetworkManager`/`systemd-networkd`; polls `/proc/self/mounts` every 2 s for `/media`, `/run/media`, `/mnt`, and shares (`cifs`, `smb3`, `nfs`, `nfs4`, `fuse.sshfs`, `davfs`, `fuse.rclone`). Missing services show in status without blocking others.
- **Windows:** compiles `system.cs` via .NET Framework 4 `csc.exe` once (prebuilt in Pine app). `ups` reports as `ac`; disks use label or drive letter; `apps` polls every 2 s. WSL lacks lock and battery events.
