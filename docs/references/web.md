# The web client

Runs the Pine app interface ([desktop.md](desktop.md)) directly in a browser with nothing to install. It reaches your pine either:

- **Over SSH** through the relay (any internet-reachable SSH host, or a tailnet host exposed via Tailscale Funnel).
- **Paired by QR code** with a computer running the Pine desktop app over a direct peer-to-peer WebRTC tunnel (no SSH setup; same flow as the phone app, [mobile.md](mobile.md#pairing-with-a-computer-that-runs-the-pine-app)).

The official service at `https://pine-main.drcmda.workers.dev` hosts the web client, SSH relay, and meeting service, and is the Pine app's default ("Deploying it" for self-hosting).

## Using it

| Topic | Detail |
|---|---|
| Supported browsers | Chrome 137+, Firefox 130+, or Safari 17+ (WebCrypto Ed25519 required; unsupported browsers are told so) |
| First screen | Shows QR pairing and an **Or connect to a server over SSH** link (starts on SSH if a `user@host` machine is already saved). Deployments with only one service enabled show only that option |
| Browser SSH key | Generates a non-extractable Ed25519 key in WebCrypto stored in IndexedDB for this origin. Copy/share the public key into `~/.ssh/authorized_keys` on SSH servers. Neither you nor page scripts can export the private key; no other key works |
| Adding an SSH machine | `user@host` or `user@host:port` (up to **20 machines** total, paired + SSH combined). The relay blocks private, loopback, link-local, Tailscale (`100.64.0.0/10`), and Cloudflare IP ranges |
| Host key pinning | Shows the server's `SHA256:…` fingerprint before sending auth; verify with `ssh-keygen -lf /etc/ssh/ssh_host_ed25519_key.pub`. Changed keys are refused until you forget and re-add the machine |
| Disconnect / Forget | **Disconnect** closes the connection but keeps the machine and host key; **Forget** removes both (in **Settings > Pair**; Disconnect also in the sidebar footer) |
| Local storage | Key, machines, host keys, active machine, and UI preferences stay in this browser's site data only; clearing site data creates a new key |
| Wake & reconnect | Listens to `online`, `focus`, `visibilitychange`, and `pageshow` (bfcache). Pauses retry loops while hidden so sleeping tabs park instead of burning backoff. On wake, restarts stale dials (≥ 5 s hidden), probes live connections with `/health` for half-open sockets, and reconnects with backoff (**1 s** doubling to **30 s**), keeping conversations visible across the first **3 quiet attempts** before showing the gate. Reconnecting reloads conversations and catches up open tabs |
| Touch input | On touch screens, `Enter` inserts a new line; tap **Send** (or press `Cmd/Ctrl+Enter`) to send |
| Links & media | Links open in a new tab with `noopener,noreferrer` and full URL shown; images, video (with fullscreen), and audio play as in the desktop app |
| Sharing | Uses the browser's native Web Share API (`navigator.share`, plus file sharing when `navigator.canShare({ files })` is supported) for messages, links, media, non-secret files, and conversations; hidden in browsers without Web Share |
| Not available | Local daemon, integrated terminal, voice dictation, local folder picker, and starting/updating pine |

If a connected pine has no model, **Onboarding** opens against that machine ([desktop.md](desktop.md#onboarding-getting-started)).

SSH connection errors on the start screen:

| Message | Check |
|---|---|
| `The relay did not open a connection` | Target address is public; relay rate limit (**20 connections/minute** per IP) |
| `could not be reached on port …` | Host is online, `sshd` listens on that port, firewall allows it |
| `answers …, but not with SSH` | Wrong port |
| `did not answer through Tailscale Funnel` | Machine is online and Funnel is enabled for that port |
| `did not accept this browser's key` | Browser's public key is in that user's `~/.ssh/authorized_keys` |
| `pine is not installed … / too old` | Run `pine update` on the server; `pine` must be on the login shell's `PATH` |
| `pine … is not answering` | Check `pine status` or restart the daemon there |

## A machine on a tailnet

The relay blocks Tailscale CGNAT addresses (`100.64.0.0/10`) like all non-public ranges. Publish `sshd` through **Tailscale Funnel** at `<machine>.<tailnet>.ts.net` — the relay verifies the TLS certificate for that hostname and tunnels SSH end to end inside TLS.

| Step | Command / detail |
|---|---|
| Enable | `tailscale funnel --bg --tls-terminated-tcp=10000 tcp://localhost:22` |
| Machine address | `user@<machine>.<tailnet>.ts.net:10000` (check name with `tailscale funnel status`) |
| Allowed Funnel ports | `443`, `8443`, and `10000` only; other ports on `.ts.net` are refused |
| Disable | `tailscale funnel --tls-terminated-tcp=10000 off` or `tailscale funnel reset` |
| SSH hardening | Funnel exposes `sshd` publicly — enforce key-only auth (`PasswordAuthentication no` in `sshd_config`) |

## A computer paired by QR code: a browser with no SSH to set up

Enable **Phones & browsers** in **Settings > Pair** in the Pine desktop app and click **Add a device** ([desktop.md](desktop.md#browser-access-a-browser-with-no-ssh-to-set-up)). Browser and computer then talk peer to peer; the meeting service only relays setup signaling.

| Feature | Detail |
|---|---|
| Official service | `https://pine-main.drcmda.workers.dev` (shows QR pairing, **Get the Pine app**, **Open Pine on this computer** on desktop browsers, and an SSH link) |
| Pairing code | Scan the QR code or open the copied link. Confirm the matching **4 digits** before clicking **Allow**. Single-use, expires in **2 minutes**, and stripped from the address bar immediately so history/bookmarks never keep it |
| `Open Pine on this computer` | On a desktop browser, asks the local Pine app (when Browser access is on) to open a pairing link in your default browser. Against a preview (`pine-next`, `pine-pr-*`, or `localhost`), enable `Test services` in Pine first ([desktop.md](desktop.md#for-contributors)). LAN mDNS discovery is mobile-only ([mobile.md](mobile.md#a-computer-on-this-network)) |
| iOS Safari prompt | Scanning opens Safari, which asks **Open in the Pine app** (`pine:` URL) or **Continue in this browser**; whichever pairs first consumes the single-use code |
| Identity & name | Host key fingerprint rides in the pairing link and is pinned for that computer alone (a link never overwrites an existing fingerprint). Rename/Forget live in **Settings > Pair**; only **Remove** in the Pine desktop app revokes access |
| `Add to Home screen` | Suggested once after first pairing on Android (installed PWA keeps its key); skipped on iOS (standalone web apps get separate storage and would require re-pairing) |

### When a paired computer does not answer

| Message | Action |
|---|---|
| `<name> does not answer: it is off, asleep, or Pine is closed` | Wake the computer and open Pine with remote connections enabled in **Settings > Pair > Advanced** |
| `Could not connect to <name> from this network` | Direct and relayed paths both failed; check network connectivity or switch networks while Pine retries |
| `The connection service is over its limits for now` | Wait a minute (20 requests/min per IP) |
| `The connection service could not be reached` | Check network connectivity or service status |
| `This browser (or phone) is no longer known to <name>` | Device was removed in Pine or lost its site data/key; pair again |
| `This pairing link has expired or was used already` | Generate a new QR code on the computer |
| `Your computer refused this browser (or phone)` | Denied on the computer or digits mismatched; pair again |
| `The computer that answered is not the one this pairing link names` | Host key mismatch; nothing was trusted; pair again |

## Architecture and privacy

One Cloudflare Worker serves all three parts from one origin with `observability: false` (no logs) and zero conversation visibility:

| Component | Isolation & limits |
|---|---|
| Web bridge & sandboxed frame | The top-level bridge holds the WebCrypto key, SSH/WebRTC transport, and daemon token. The UI runs inside `<iframe sandbox="allow-scripts" allow="fullscreen">` under an opaque origin, talking only via a strict message protocol. If the iframe ever navigates/reloads, the outer bridge reloads the page so nothing goes to a replaced document |
| SSH relay (`/ssh`) | Proxies raw SSH bytes (verifies `SSH-2.0-` / `SSH-` handshake) to checked public IPs and Tailscale Funnel `.ts.net` hosts only. SSH runs inside the browser, so the relay sees neither keys nor tokens. Rate limit: **20 connections/minute** per IP (shared with `/meet/*`). No state or logs |
| Connection service (`/meet/*`) | One Durable Object per machine ID (verified by host-key challenge signature). Relays WebRTC signaling (at most **64 messages** of **16 KiB** within **30 seconds** per handshake) and, when a direct peer link can't connect, pairs two WebSockets in memory at `/meet/relay` (single-use token, binary frames up to **128 KiB**, zero storage, no logs) carrying `pine-relay-v1` end-to-end encrypted traffic (`X25519 + HKDF-SHA256 + AES-256-GCM`, authenticated by the computer's pinned Ed25519 host key). Serves STUN URLs only (`ICE`, default `stun:stun.cloudflare.com:3478`) |

For paired computers, Pine uses its native two-channel protocol (`pine-control` for multiplexed API calls/events + `pine-bulk` for streaming media and large payloads with `bulk_ack` flow control, mutual Ed25519 authentication, and zero daemon tokens on the client; see [ADR 0014](../adr/0014-native-access-transport.md)), trying direct WebRTC first and falling back automatically to the end-to-end encrypted `/meet/relay` WebSocket tunnel when direct NAT traversal fails. The Remote Access host runs inside the Pine daemon itself (`<home>/data/access/`), so paired phones and browsers stay connected even when Pine Desktop is closed; Pine's control API stays closed to the network.

## Deploying it

1. Run `npm install` in `web/` and `web/relay/`.
2. Build the client: `npm run build` in `web/` (outputs `web/dist`).
3. Deploy the Worker: `npx wrangler deploy --name <yours>` in `web/relay/`.

Your deployment serves all three parts at `https://<yours>.<account>.workers.dev`. Set that URL in Pine's **Settings > Pair > Advanced** (`Connection service`). Keys and paired computers are origin-scoped, so re-pair after moving addresses.

| Worker variable | Meaning |
|---|---|
| `RELAY` | `"on"` enables `/ssh` (default in `wrangler.jsonc`); any other value disables it |
| `ICE` | STUN server list returned by `GET /meet/config` (default `stun:stun.cloudflare.com:3478`; only `urls` is forwarded) |
| `ANDROID_CERT_SHA256` | Comma-separated Android signing cert SHA-256 fingerprints (up to 4) served at `/.well-known/assetlinks.json` for App Links |
| `RELAY_ALLOW_LOOPBACK` | Set `RELAY_ALLOW_LOOPBACK=1` only on local/private dev runs (`wrangler dev`) to let `/ssh` reach loopback addresses; ignored unless the relay itself is served on `localhost`, a private/tailnet IP, or `.ts.net` (public deployments always refuse loopback) |

Contributor details and CI preview deployments: [docs/dev/web.md](../dev/web.md).
