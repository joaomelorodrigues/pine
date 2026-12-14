# 0009: Pine-to-Pine peers

Status: accepted.

## Context

An owner often runs more than one pine — a laptop, a quiet desktop or Mac mini on the LAN, a
remote server over SSH — or wants to let a colleague's or friend's pine delegate tasks to a specific
agent without exposing pine's control API, SSH accounts, or bearer tokens. Existing pairing mechanisms
connect thin UI clients (phone or browser) to one daemon as the owner (`docs/adr/0004-browser-access.md`,
`docs/adr/0005-pairing-from-nearby-devices.md`); they do not connect two autonomous daemons with
bounded per-peer trust, exposed agent lists, or agent-to-agent delegation.

## Decision

**One unified peer model, no human-vs-machine split.** Every paired pine — whether another machine
of the owner's or someone else's pine — is stored under the same `PeerRecord` in
`data/peers/peers.json` (with global `peers.{enabled,visible,service}` toggles in `pine.json`)
and edited on one permission sheet (**Settings > Peers**):

- `trust`: `"untrusted"` (default) or `"owner"`. Controls how incoming runs execute (`~u` sandboxed
  with `agent.untrusted` vs owner trust) and how outgoing delegations classify (`send` vs `tell`).
- `agents`: local agent IDs the peer may reach (`["*"]` or an explicit list; `[]` by default when
  joining an invite as `untrusted`, `["*"]` when `owner`).
- `approval`: `"ask"` (default for `untrusted`, surfaces in **Needs you** with a persistent
  `"Always allow peer <name>"` option that flips `approval` to `"auto"`) or `"auto"` (default for
  `owner`).
- `rateLimit`: rolling hourly cap on incoming requests (`20`/h default for `untrusted`, `0` =
  unlimited for `owner`).
- `files`: boolean (`false` default for `untrusted`, `true` for `owner`) gating file handovers
  (`files`/`give_files` and direct-chat attachments) via sandboxed `handover.ts`.

**Mutual Ed25519 authentication, zero bearer tokens on the wire.** Each pine generates a persistent
Ed25519 keypair in `<home>/data/peers/identity.json` (mode `600`). Its `peerId` is the 43-character
base64url SHA-256 of the 51-byte RFC 8709 `ssh-ed25519` public-key blob — matching the exact key
format expected by `web/relay/src/meet.ts` (`/meet/host`, `/meet/join`) without adding `ssh2` or
changing the relay. Every peer channel completes an explicit mutual Ed25519 challenge-response
(`hello` -> `auth` -> `ready`) bound to both nonces before any RPC frame is accepted.

**Three transports, one framing & RPC layer.**
1. **WebRTC P2P** (`node-datachannel` in `optionalDependencies`, graceful SSH-only fallback): uses
   `/meet/host` and `/meet/join` for SDP/ICE rendezvous over HTTPS, then switches to a direct
   encrypted SCTP DataChannel.
2. **Bonjour LAN** (`_pine-peer._tcp`, `bonjour-service`): advertises only `Pine <shortId>` (no
   hostname, username, or agent names — ADR 0005), pairs over a direct TCP socket with a 4-digit SAS
   code derived from both peer IDs and both nonces, a 1-second inert `Allow` button, and a 3-refusal
   10-minute auto-pause.
3. **Direct SSH** (`ssh <host> pine peer stdio`): validates `<host>` with `sshHost()` from
   `src/remote.ts` and bridges stdin/stdout to the remote daemon's loopback bearer-authenticated
   `/peers/stdio` WebSocket.

**Single-use P2P invites with secret in `#` fragment.** `pine://peer#<service>.<peerId>.<secret>`
keeps the 128-bit pairing secret in the URI fragment (never sent to HTTP servers/logs), expires
after 10 minutes, and is consumed atomically on first valid verification using constant-time
comparison.

**Uniform agent & UI integration.**
- Outgoing delegation reuses `delegate(agent: "<agent>@<peer>", ...)`. Local wildcard `delegates: ["*"]`
  never leaks to remote peers for non-main agents; remote access requires explicit patterns
  (`"dev@mm"`, `"*@mm"`, `"*@*"`), while `main` sees paired peers in owner turns. Reachable remote
  agents are appended synchronously to the existing `<pine-note>` line `Agents you can hand tasks to:`
  to preserve prompt-cache stability.
- Direct owner chat reuses `AgentPicker` (adding an optional **Peers** section in the sidebar header
  and draft welcome card) and opens a `peer-chat` tab that calls `POST /peers/chat` directly with
  zero local model turns and persists transcripts under `data/peers/chats/` (bounded by
  `cleanup.conversationDays`).
- Incoming peer requests run under the target local agent in `peer-<peer>[-<thread>][~u]` sessions,
  appear in the regular sidebar (no dedicated peer group), and surface approvals in **Needs you**.
- Pairing, permission edits, revocation, and direct chat are owner-only control-API/CLI actions
  (no agent tool can add, modify, or revoke peers).

## Consequences

- Zero changes to `web/relay/`; existing meeting relays work out of the box.
- `node-datachannel` is optional: hosts without a prebuilt binary still run SSH and LAN peers cleanly.
- Revoking a peer closes active channels immediately, rejects future handshakes, and clears pending
  approvals for that peer.
- Untrusted peers cannot widen capabilities, read host files outside `agent.untrusted`, or bypass
  `handover.ts` file staging and instruction-filename renaming.

## Future Work (Phase 3)

Explicitly out of scope for this ADR and tracked as follow-up work:

- **Shared real-time human + agent rooms** across multiple paired pines.
- **Agent `clone` / `pull`** to copy an agent's persona, skills, or workspace snapshot from a peer.
- **Distributed `boards`** synchronized across peer daemons for multi-machine swarms.
- **Remote local models** forwarding inference requests to a peer's local model server (e.g. llama.cpp
  on a Mac mini).
