# Pine-to-Pine peers

Connect your own pine machines — on the LAN, over SSH, or over the internet — so you can switch
between them, chat with remote agents, inspect their workspace in the panel, and let local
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

## Live references and guest sharing

Share the conversation in front live from **Share chat…** in the title bar's menu (`☰`, or `…`) (or
`POST /shares/invite`), including brand-new empty sessions before the first message. Every invite is
a reusable 24-hour P2P link (`https://<service>/#share=<peerId>.<secret>`) that stays valid until
it expires or you revoke it. Opening the link in a browser offers **Open in the Pine app**
(`pine://live#…`) or **Continue in this browser** before connecting, or you can paste the link
directly into a Pine chat. Each joining client receives its own revocable Ed25519 grant. No
accounts, friend lists, or peer permission sheets are needed, and **Settings > Pair** stays strictly
for your own machines.

| Mode (`role`) | What the recipient gets |
|---|---|
| `viewer` | Live read-only view of this conversation (`share.snapshot`, `share.media`, `share.event`). Opens as a guest tab under **Live · Shared with you** in Pine, or in any browser. |
| `chat` | Live shared chat room (`share.post`, `share.ask`, `share.agent_join`, `share.post_agent`, `share.upload_media`, `share.typing`, `share.seen`). Guests can chat directly, `@` any agent participating in the room (OS-sandboxed to its own workspace and skills, 30 direct requests/hour), and in Pine `@` their own local agents into the room so everyone can talk to them too. |
| `collaborator` | Everything in `chat`, plus read/write access to the room's boards, host-exposed `scope: "agent"` boards (`exposedBoards`), and room artifacts — without granting `trust: "owner"` or unsandboxed host tool execution. Collaborator writes are stamped server-side as `trust: "untrusted"` with a taint mark (`from collaborator (<device>)`); admin actions (creating boards, removing boards/items, mutating other participants' tasks) stay refused. |

Every agent stays scoped to the room:
- Your session's agent is in the room automatically. Mentioning another local agent (like `@cad`) adds it to the room roster for guests as well. Uninvited agents on your machine stay closed (`forbidden`).
- Room agents stay hot on plain chat messages (up to 4 hot agents per room, with a separate ambient rate cap) and default to `NO_REPLY` when a message is human banter or meant for someone else. Nothing shows a `Working...` spinner unless an agent actually starts replying. Mentioning `@agent` directly wakes that agent right away, and explicit `@mentions` in an agent's reply can hand the next turn to another room agent (capped at 14 automatic hops per human message, strictly sandboxed on any untrusted hop, and halted as soon as a human replies or hits Stop).
- When a guest talks to your agent (directly or on ambient chat), it runs in an isolated `share-<grantId>-<agent>~u` untrusted session inside the `restricted` OS sandbox (`safe` mode) with the agent's workspace tools (`read`, `grep`, `find`, `ls`, `write`, `edit`, and `bash` where an OS sandbox is available) confined to its own workspace, private sandbox home, and read-only own skills (`skills/` and `agent.skills`). Instruction files (`AGENTS.md`, `SOUL.md`, `TOOLS.md`), skills, and git hooks stay read-only; shell network, `sandbox.env`, extra host mounts, `USER.md`, `MEMORY.md`, shared `<home>/TOOLS.md`, other conversations, received source files, browser downloads, project folders, MCP servers, extensions, delegates, sub-agents, and approval prompts stay off.
- Starting a shared `chat` room automatically switches an `auto` or `bypass` conversation to `safe` mode (and caps other local host agents invoked in that room to the room's mode); you can switch it back to `auto` manually at any time. Only the agent's owner gets MCP servers, delegates, sub-agents, network access, and host folders. When a Pine guest `@`s one of their own local agents inside your room (for example, to clone a blueprint just shared in chat), it runs locally in `safe` mode on their machine with their approvals, posts its redacted reply into the room, and becomes available to you over the same P2P channel (OS-sandboxed to its own workspace and skills on their Pine).
- Media shared in agent replies, including tool-generated images from invited local or guest-brought agents (PNG, JPEG, GIF, WebP, MP4, WebM, MOV, MP3, WAV, OGG, FLAC, M4A, AIFF; up to 10 MB), transfers over P2P with magic-byte validation (`share.upload_media` / `share.media`), rejecting SVG and HTML. Live typing, `Sent` / `Seen` receipts, and `<agent> is working...` status sync across host and guests.

All live references run directly peer-to-peer over WebRTC (`pine-peer`) with mutual Ed25519 keys.
Redeemed rooms live in `data/shares/remote.json` (separate from `data/peers/peers.json`). Change any
non-owner guest's role live (`viewer`, `chat`, `collaborator`), expose or hide host `scope: "agent"`
boards for that room, remove an invited agent, revoke a guest, or stop sharing at any time from
**CodePanel > Participants** or `POST /shares/grant/update`, `POST /shares/room/boards`,
`POST /shares/agent/remove`, `POST /shares/grant/revoke`, and `POST /shares/stop`. Demoting a
collaborator immediately releases their remote board leases and pushes an updated `share.meta`.
Stopping ends access to every agent in that room right away. Untrusted (`~u`), ephemeral, and direct
peer conversations can't be shared.

### Owner-peer shared rooms and reverse A2A

When every active interactive (`chat` or `collaborator`) grant in a shared room belongs to a locally
paired peer (Ed25519-verified) with `trust: "owner"` and `approval: "auto"`, both daemons treat the
room as an **owner-peer room** (`ownerRoom: true`). Wire-supplied trust flags are ignored; trust is
derived strictly from local pairing state.

| Concept / Rule | Behaviour |
|---|---|
| `ownerRoom` | Room-wide reverse A2A gate: `true` only when at least one `chat`/`collaborator` grant is active and every active interactive grant belongs to a paired `trust: "owner"`, `approval: "auto"` peer. Enables real owner tools on reverse `a2a.send` turns. |
| Per-grant `boardAccess` | Board access is evaluated per grant (`owner` for paired owner-peer grants, `collaborator` for `role: "collaborator"` grants, `none` for `viewer` and plain `chat`). Adding a `collaborator` flips `ownerRoom` to `false` for reverse A2A security, while paired owner peers retain their own `owner` board access and active leases without interruption. |
| `viewer` vs external `chat` / `collaborator` | Read-only `viewer` grants do not downgrade an owner-peer room. Joining as a non-owner `chat` or `collaborator` flips `ownerRoom` to `false` immediately on the host, pushes `share.meta` to connected peers, and downgrades subsequent reverse A2A turns to sandboxed `~u`. Non-owner `chat` grants remain completely blocked from boards; `collaborator` grants get collaborator-scoped board access (`trust: "untrusted"`, taint-propagated). |
| `a2a.send` (reverse A2A) | In an owner-peer room, `@mention`ing a guest-brought agent (from the host or chained from an agent reply, including autonomous owner turns such as `ask_conversation`, schedules, and routes) calls reverse `a2a.send` asynchronously (`returnImmediately: true`, `keepAliveOnChannelClose`) with `trust: "owner"` and real tools on the remote peer, within the 14-hop chain cap. Supports grant-scoped `contextId` session reuse and `referenceTaskIds` (never crossing grants). |
| `share.meta` | Live per-grant push notification syncing the room roster (`agents`), `role`, `ownerRoom`, `ownerPeer`, `boardAccess`, and `exposedBoards` across connected peers. |

## Mentioning agents and boards with `@`

Type `@` in any chat composer (or live guest room) to address a local agent, a guest-brought agent
in the same room, or a board (`@board`, `@board:<name>`, `@board#<id>`, `@board:<name>#<id>`;
[boards.md](boards.md#mentioning-boards)) alongside files, designs, and conversations. Duplicate
agent names qualify as `@<agent>:<owner>` (for example `@dev:paul` vs `@main:antoine`). Sending
`@<agent> <message>` runs that agent and places its reply directly in the thread under its own
avatar and badge. When the conversation's owning agent runs, it sees recent guest and room-agent
turns since its last message, with external guest and remote-agent text marked as untrusted data.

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
| `<peer>.label` | — | What you call the computer. Without one, the app writes its address as a name. |
| `<peer>.access` | `full` | `full`, or `models` (kept in `data/peers/models-only.json`): it may only use shared models. |
| `<peer>.models` | `[]` | This pine's models the peer may use with this pine's sign-ins: `"*"`, `"provider/*"` or `"provider/model"`. |
| `<peer>.modelRate` | `0` | Rolling hourly cap on its model requests (`0` = unlimited). |
| `<peer>.files` | `false` | Allow sending and receiving file copies via sandboxed handover (`files`/`give_files`, chat attachments). |

## Names and addresses

A paired computer has a **name**, which you choose in any letters (`Living Room Mac`), and an **address**
made from it at pairing (`living-room-mac`): lowercase letters, digits and `-`. The app shows an agent of it by the agent's own name and
the computer's (`Pine Bot on Living Room Mac`), and a main agent without a name by the computer's alone. The address is what agents, `delegates`, permissions, commands and model names use
(`main@living-room-mac`). Changing the name (**Settings > Pair > (peer)**, `pine peer update <name> --rename`)
keeps the address, so nothing that uses it breaks. For another address, unpair and pair again.

## Access

Each computer decides what the other may do on it.

| Access | What the paired computer may do here |
|---|---|
| `full` | Everything its owner trust allows: agents, files, settings. The default, for your own computers. |
| `models` | Use the models you share with it, and nothing else: no agents, chats, files, settings or terminal. |

Choose it when pairing (the dialog, or `--access models` with `pine peer invite`, `join` and `add`) or later in
**Settings > Pair > (peer)**. Going to `models` closes its open connections at once; work it already started
in a conversation here goes on until you stop it. An SSH account on this computer is access of its own: this
setting does not limit it. Pairing over **Nearby** starts with `full`.

## Sharing models

A pine can let a paired pine use its models, for a computer that has no sign-in of its own. The
sign-in never leaves the computer that has it: the request goes over the peer connection, runs there,
and the answer streams back. Off until the owner turns it on, for each peer.

- **Share**: on the computer with the sign-in, **Settings > Pair > (peer) > Shared models**, one switch
  per provider, or `pine peer update <name> --models 'anthropic/*'` (`'*'` for all, `provider/model`
  for one, `none` to stop). It can only be set on that computer, not by the peer. No agent tool sets it.
  An SSH pairing is known only to the computer that made it: to share over SSH, pair from the one with the
  sign-in as well.
- **Use**: on the other computer the models are called `peer-<name>/<provider>/<model>` and are in the
  model menu under `Shared by <name>`. pine never picks one by itself.
- **Limit**: `--model-rate <n>` requests an hour (`0`: no limit), at most 8 at a time. One answer with
  tools takes several requests.
- **What to know**: the usage counts on the sharing computer's account, that computer must be on, and
  what the conversation holds passes through it (pine there keeps none of it). A provider's terms may
  not allow a personal subscription to be used by somebody else.
- **A computer that is not yours**: pair it with access `Models only` (above), or it can do here what you can.
  Whoever lends a model also decides what it answers, and so what an agent on it does: use the models of
  people you trust.
- **Not shared**: ACP programs, hidden providers, and models a pine itself borrows.
- **Stopping**: turning it off ends answers in progress. Both computers need a pine with this feature.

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
and appear alongside your normal conversations in the sidebar. The panel reflects the remote
agent's workspace (Files, Changes, Browser, and Agent details) over `/peers/proxy/<peer>/...`, while
keeping the local folder/worktree picker disabled. Transcripts are saved under `data/peers/chats/`
and pruned after `cleanup.conversationDays`.

What the remote agent asks with `question` is a card above the input there too, when both computers are
paired as `owner`. The question is open on both: a message of yours from either one answers it. Work a
peer's agent hands on by itself (`delegate`) answers nothing.

## CLI (`pine peer`)

| Command | What it does |
|---|---|
| `pine peer [list]` | List paired peers, connection state, trust, exposed agents, and cached remote roster. |
| `pine peer status` | Print this pine's `peerId`, P2P/LAN state, active invites, and paired peers (JSON). |
| `pine peer add <name> --ssh <host>` | Pair a remote pine over SSH (`--trust owner\|untrusted`, `--agents *\|a,b`, `--approval auto\|ask`, `--rate <n>`, `--files\|--no-files`). |
| `pine peer invite [--name <hint>]` | Create a single-use 10-minute `pine://peer#...` invite link (`--trust`, `--agents`, `--approval`, `--rate`, `--files`, `--ttl <sec>`). |
| `pine peer join <pine://peer#...>` | Accept a single-use invite link and pair over WebRTC P2P (`--name <name>`, `--trust`, `--agents`, `--approval`, `--rate`, `--files`). |
| `pine peer update <name>` | Change a peer's permission sheet (`--trust`, `--agents`, `--approval`, `--rate`, `--files\|--no-files`, `--ssh <host>`, `--models <list>\|none`, `--model-rate <n>`, `--access full\|models`, `--rename <what to call it>`). |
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
