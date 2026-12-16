# Pine-to-Pine peers

Connect your own pine machines — on the LAN, over SSH, or over the internet — so you can switch
between them, chat with remote agents, inspect their workspace in the code panel, and let local
agents delegate tasks across machines.

Every paired computer belongs to you with full access: all agents, automatic approval, unlimited
requests, and file transfers enabled. There is no guest mode or per-peer permission sheet to
configure.

## Pairing a peer

Pairing, renaming, and unpairing computers are owner-only actions via **Settings > Pair**,
`pine peer`, or the control API. No agent has a tool to add, change, or remove peers.

| Method | How it works |
|---|---|
| Single-use invite link | Host creates a 10-minute `pine://peer#<service>.<peerId>.<secret>` link/QR (secret stays in the URL fragment, consumed on first use). Joining pine pastes the link and connects over WebRTC P2P via the meeting relay. |
| Nearby (Bonjour LAN) | Enable **Visible on this network** (`peers.visible: true`). Pines advertise `_pine-peer._tcp` as `Pine <shortId>` only (no hostname, username, or agent list). Both sides compare a 4-digit SAS code; the Allow button stays inert for 1 s, and 3 refusals pause LAN pairing for 10 min. |
| Direct SSH | `pine peer add <name> --ssh <host>` (or **Pair > Computer** in **Settings > Pair**). Adding an SSH computer in the app saves it for switching and pairs it over `ssh <host> pine peer stdio`. |

## Switching to a paired computer

Any paired computer can be switched to directly in the Pine desktop app (via the sidebar machine
switcher or the command palette) without requiring SSH. The local daemon proxies authenticated
Control API calls and `/events/stream` SSE events over the mutual-Ed25519 `PeerChannel`
(`/peers/proxy/<name>/...`).

## Read-only conversation sharing

Share a single eligible conversation with any modern browser via a single-use 24 h P2P link
(`https://<service>/#share=<peerId>.<secret>`). Right-click a conversation in the sidebar and pick
**Copy Share Link** (or use `POST /shares/invite`). The guest browser pairs its own Ed25519 key over
WebRTC (`pine-peer`) and receives strictly scoped read-only `share.snapshot` / `share.media` /
`share.event` updates for that conversation alone — zero server storage, zero daemon tokens, and
immediate revocation via the conversation's `Shared` header pill or `POST /shares/grant/revoke`.
Untrusted (`~u`), ephemeral, and direct peer conversations cannot be shared.

## Peer settings (`pine.json` & `data/peers/peers.json`)

| Key | Default | Meaning |
|---|---|---|
| `peers.enabled` | `true` | Accept and initiate WebRTC P2P peer connections over the meeting service (`pine.json`). |
| `peers.visible` | `true` | Advertise and discover nearby pines on the local network when `peers.enabled` is on (`_pine-peer._tcp`, `pine.json`). |
| `peers.service` | `https://pine-main.drcmda.workers.dev` | HTTPS URL of the meeting service used for WebRTC SDP/ICE signaling (`pine.json`). |
| `<peer>.peerId` | — | 43-char base64url SHA-256 fingerprint of the peer's Ed25519 key (`data/peers/peers.json`). |
| `<peer>.publicKey` | — | Peer's `ssh-ed25519` public key (used for mutual Ed25519 challenge-response). |
| `<peer>.transport` | `"webrtc"` | `"webrtc"` (P2P / LAN) or `"ssh"` (direct `ssh <host> pine peer stdio`). |
| `<peer>.sshHost` | — | SSH destination when `transport: "ssh"` (validated by `sshHost()`). |
| `<peer>.trust` | `"untrusted"` | `"untrusted"` (runs incoming requests in `~u` sandbox with `agent.untrusted`) or `"owner"` (owner trust). |
| `<peer>.agents` | `[]` | Local agent IDs this peer may call (`["*"]` for all agents, or an explicit list). |
| `<peer>.approval` | `"ask"` | `"ask"` (queue owner approval in **Needs you** before running) or `"auto"` (run immediately). |
| `<peer>.rateLimit` | `20` | Rolling hourly cap on incoming requests (`0` = unlimited). |
| `<peer>.files` | `false` | Allow sending and receiving file copies via sandboxed handover (`files`/`give_files`, chat attachments). |

## Delegating to a remote agent

Call `delegate` with `<agent>@<peer>`, e.g. `delegate(agent: "dev@mm", task: "...")`.

- **Allowing remote delegation**: In `agent.json`, `delegates: ["*"]` stays strictly local for non-main
  agents. Add explicit remote patterns (`"dev@mm"`, `"*@mm"`, or `"*@*"`) to grant an agent access to
  remote peers. The `main` agent sees all paired peers in owner turns.
- **Discovery**: Reachable `<agent>@<peer>` targets appear automatically in `<pine-note>` under
  `Agents you can hand tasks to:` and via `pine_list(what: ["peers"])`.
- **Action classification**: Delegating to an `owner`-trust peer classifies as `tell`; delegating to an
  `untrusted` peer classifies as `send` and marks the caller's conversation with outside content when
  the reply returns.
- **Files**: When `files: true` is enabled on both sides, `delegate(..., files: [...])` and remote
  `give_files` transfer copies through `handover.ts` (`inbox/from-.../`, renaming instruction files).
- **Incoming sessions**: Remote requests run under the target agent in session
  `peer-<peer>[-<thread>]~u` (`untrusted`) or `peer-<peer>[-<thread>]` (`owner`). Approving a request
  with **Always allow peer `<name>`** switches that peer's `approval` to `"auto"`.

## Direct chat from the Pine app

Pick any remote `<agent>@<peer>` from the **Peers** group in the sidebar or new-chat **AgentPicker**.
Direct peer chats send messages straight to the remote peer (`POST /peers/chat` with `wait: false`,
streaming replies on `peer/chat-updated`) without invoking a local model, support file attachments,
and appear alongside your normal conversations in the sidebar. The code panel reflects the remote
agent's workspace (Files, Changes, Browser, and Agent details) over `/peers/proxy/<peer>/...`, while
keeping the local folder/worktree picker disabled. Transcripts are saved under `data/peers/chats/`
and pruned after `cleanup.conversationDays`.

## CLI (`pine peer`)

| Command | What it does |
|---|---|
| `pine peer [list]` | List paired peers, connection state, trust, exposed agents, and cached remote roster. |
| `pine peer status` | Print this pine's `peerId`, P2P/LAN state, active invites, and paired peers (JSON). |
| `pine peer add <name> --ssh <host>` | Pair a remote pine over SSH (`--trust owner\|untrusted`, `--agents *\|a,b`, `--approval auto\|ask`, `--rate <n>`, `--files\|--no-files`). |
| `pine peer invite [--name <hint>]` | Create a single-use 10-minute `pine://peer#...` invite link (`--trust`, `--agents`, `--approval`, `--rate`, `--files`, `--ttl <sec>`). |
| `pine peer join <pine://peer#...>` | Accept a single-use invite link and pair over WebRTC P2P (`--name <name>`, `--trust`, `--agents`, `--approval`, `--rate`, `--files`). |
| `pine peer update <name>` | Change a peer's permission sheet (`--trust`, `--agents`, `--approval`, `--rate`, `--files\|--no-files`, `--ssh <host>`). |
| `pine peer remove <name>` | Revoke a peer immediately and close any open channel. |
| `pine peer refresh [name]` | Re-fetch remote agent rosters from connected peers. |
| `pine peer stdio` | Run by `ssh <host> pine peer stdio` to bridge stdin/stdout to the local daemon's `/peers/stdio` endpoint. |

## Security summary

- **Identity**: Persistent Ed25519 key in `data/peers/identity.json` (mode `600`); daemon bearer
  tokens never cross peer connections.
- **Untrusted isolation**: `trust: "untrusted"` runs strictly in `~u` with `agent.untrusted` tools
  and OS sandbox; `give_files` is only registered when `files: true`.
- **Rate limits & revocation**: Enforced per peer in the daemon before waking any agent; revoking a
  peer tears down live channels and rejects pending requests immediately.
