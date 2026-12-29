# 0014: Native multi-channel WebRTC access transport and incremental sync

Status: accepted. Amends [ADR 0004](0004-browser-access.md) and [ADR 0001](0001-mobile-app.md).

## Context

ADR 0004 introduced peer-to-peer remote access to a Pine computer by running an SSH server (`ssh2`)
in Electron's main process over a single ordered WebRTC DataChannel (`ssh`), so the web and mobile
clients could reuse the `sshd` protocol (`pine service` + HTTP/1.1 `Connection: close` over
`direct-tcpip` channels).

In real mobile use (cellular, Tailscale VPN, app switching, and conversations with large tool
outputs), four structural limits of that design compounded into multi-minute `Reconnecting...`
loops and stalled conversation switches:

1. **Full-history dumps over WAN.** The client UI (`desktop/src/model.ts`) assumes a local loopback
   daemon: every conversation switch and reconnect fetches full `/tasks?limit=40` payloads
   (1-3+ MB uncompressed JSON) and catches up every open tab simultaneously, while never sending
   `Last-Event-ID` even though `/events/stream` already supports cursor replay.
2. **Protocol stacking and head-of-line blocking.** Every API call crosses `HTTP/1.1 Connection:
   close -> SSH direct-tcpip -> ssh2/sshj/NIOSSH -> 1 single ordered WebRTC DataChannel (SCTP) ->
   DTLS -> UDP`. Large responses and media saturate the single ordered stream and starve SSH's
   15-second keepalive, killing live sessions during normal conversation switches.
3. **Four competing mobile reconnect loops.** SSE retry counting (`Events`), background reconnect
   (`HeldRemote.again()`), lifecycle/backoff (`Pines.check/pause/fault`), and SSH/ICE teardown
   independently detect and react to drops, causing overlapping dials and wedged states.
4. **Electron hosting.** Running `AccessHost` in Electron's main process exposes it to macOS App
   Nap, adds a loopback TCP hop per request, duplicates `node-datachannel` / `/meet/` / Bonjour
   infrastructure already present in the daemon (`src/peer-transport.ts`), and cuts off paired
   devices whenever the desktop window/app is quit.

## Decision

We fix remote access at its architectural roots in four stacked stages, preserving all existing
paired Ed25519 device keys and `machineId` fingerprints (zero re-pairing) and keeping SSH intact
for `user@host` `sshd` machines.

### 1. Incremental sync and wire compression

- `GET /tasks` supports cursor parameters `after=<id>` (returning tasks with `id > after` plus any
  `pending`/`running` tasks) and `before=<id>` for pagination.
- `src/http.ts` gzip-compresses JSON responses `>= 4 KiB` when `Accept-Encoding: gzip` is present;
  Android, iOS, and Web clients advertise and decompress gzip within bounded memory limits.
- All event-stream clients subscribe with `?ids=1`, track the latest stored event `id`, and send
  `Last-Event-ID` on reconnect so missed events replay automatically.
- `desktop/src/model.ts` catches up idle loaded tabs via `after=<maxRootId>`, catches up only the
  active tab and running tabs immediately on reconnect, and defers idle background tabs until
  activated.

### 2. Native 2-channel Ed25519 WebRTC protocol (`pine-control` + `pine-bulk`)

Paired devices connect directly over two independent WebRTC DataChannels on the same
`PeerConnection`, with no SSH layer on WebRTC:

- **`pine-control`** (ordered, small frames):
  - Mutual Ed25519 challenge-response authenticating both the computer's host key (`machineId`)
    and the paired device's existing Ed25519 public key against a transcript bound to both nonces
    and protocol identifier `"pine-access-v2"`.
  - Dedicated application heartbeat (`ping`/`pong`, 3 s interval, 6 s timeout) isolated from bulk
    transfers.
  - Multiplexed control-API RPC (`req` -> `res` for responses `<= 48 KiB`, or `res_head` pointing
    to a `streamId` on `pine-bulk` for larger responses and media).
  - Native event subscription (`sub` with optional `after` cursor -> batched `ev` frames and
    `ev_gap` notices).
- **`pine-bulk`** (ordered, independent SCTP stream):
  - Binary framed chunks `[u32be streamId][u8 flags][payload]` carrying large JSON responses,
    downloads, and media without ever blocking `pine-control`.
- SCTP pacing (`sendBufferSize: 128 KiB`, `recvBufferSize: 512 KiB`, `maxBurst: 4`, `mtu: 1180`)
  and explicit transport backpressure prevent UDP burst collapse over cellular and Tailscale links.
- **Native pairing & clean cutover:** Pairing (`code` QR/link and `nearby` Bonjour, ADR 0005) runs
  natively over `pine-control` (`hello` -> signed `pair` -> host-signed `pair_code` -> `pair_end`),
  with zero `ssh2` on the host and no legacy `"ssh"` WebRTC DataChannel fallback. The daemon's
  bearer token never crosses the wire to the client.

### 3. Single-actor mobile and web session controller

Android (`mobile/core`), iOS (`mobile/ios-core`), and Web (`web/src`) speak the native 2-channel
protocol to paired computers through a single connection owner per machine with a monotonic
connection epoch, cooperative cancellation on background pause or OS network change, and
application-level `ping`/`pong` liveness instead of competing SSE/SSH/ICE timers.

### 4. Daemon-hosted Remote Access

Remote Access moves from `desktop/electron/access/` into `src/access/` inside the Pine daemon,
sharing one WebRTC/SCTP module with `src/peer-transport.ts`, dispatching control-API calls and
event subscriptions directly in-process, and exposing owner-only control-API routes so Electron
acts purely as a settings/pairing client (Rule 10). Existing Electron `access.bin` stores migrate
once into daemon-owned storage (`0600`) without breaking paired devices.

## Consequences

- Bulk transfers (transcripts, images, videos) can no longer starve keepalives or interactive UI
  requests on cellular or VPN links.
- Reconnecting after a brief app switch replays missed events by cursor and transfers near-zero
  bytes instead of multi-megabyte multi-tab reloads.
- Paired computers remain reachable headless and without macOS App Nap interference when the
  desktop app is closed.
- Real `user@host` SSH machines continue to use the existing SSH client path unchanged.

## Amendment: Automatic End-to-End Encrypted WebSocket Relay Fallback (`pine-relay-v1`)

Carrier-grade NATs (such as Starlink to 5G cellular) routinely block direct WebRTC peer connections.
Asking owners to provision and configure a manual TURN server broke zero-config pairing and
exposed complex networking jargon in Settings.

To make remote access, computer-to-computer peers, and live shared chats work reliably on any
network with zero setup:

- **Direct-first, automatic relay fallback:** Clients still try direct WebRTC first (STUN only).
  If WebRTC fails or doesn't open within the fallback window (~4.5 s), the client sends
  `{ t: "relay" }` over its existing `/meet/join` socket.
- **Stateless Worker pairing (`/meet/relay`):** The existing machine Durable Object issues a
  single-use 16-byte token, asks the waiting host to attach on `/meet/relay?id=<id>&r=<token>`,
  notifies both peers with `{ t: "relay_ready" }`, and forwards binary frames (up to 128 KiB)
  verbatim in memory with full DO hibernation and zero storage.
- **Host-pinned E2E encryption (`pine-relay-v1`):** Immediately after `relay_ready`, client and
  host perform an ephemeral X25519 ECDH handshake authenticated by the host's pinned Ed25519 key
  (`SHA-256(hostBlob) === machineId`, signed over `utf8("pine-relay-v1\n" + machineId + "\n") ||
  clientEphPub || hostEphPub`). The client verifies identity and signature before deriving
  directional HKDF-SHA256 / AES-256-GCM keys or transmitting any plaintext, guaranteeing
  forward secrecy and MITM resistance even against a compromised Worker.
- **Multiplexed channels:** Encrypted records carry `[u8 channel][u64be seq][ciphertext][16B tag]`
  with strict monotonic sequence checking, mapping `channel 0` to `pine-control` (or peer stream)
  and `channel 1` to `pine-bulk` across Node (`src/access/relay-tunnel.ts`), Web
  (`web/src/relay-tunnel.ts`), iOS (`RelayTunnel.swift`), and Android (`RelayTunnel.kt`).
- **TURN removed:** Manual TURN server settings, password storage, and UI have been removed.
