# The phone app

**Pine** for Android (8+, API 26+) and iOS/iPadOS (17+, arm64) brings the Pine desktop interface ([desktop.md](desktop.md)) to phones and tablets in light or dark mode, in the system's font on an iPhone and in Inter, its closest free match, on Android. No daemon runs on the phone: the native app talks to pine's control API on another machine over SSH, or over a direct peer-to-peer WebRTC tunnel carrying SSH when paired with the Pine desktop app.

## Getting it

Releases live at <https://github.com/pmndre/pine/releases/latest>.

| Distribution | Platform | Notes |
|---|---|---|
| `Pine-<version>.apk` | Android 8+ | Sideload directly; newer APKs update in place, keeping machines and key |
| Pine Remote (App Store) | iOS / iPadOS 17+ | Free at <https://apps.apple.com/app/id6841558109>. Identical to TestFlight and shares its Keychain key, but may lag TestFlight during App Store review |
| TestFlight link | iOS / iPadOS 17+ | On every GitHub release page. No computer, Developer Mode, or 7-day renewal; builds expire after 90 days (replaced by updates) |
| `Pine-<version>.ipa` | iOS / iPadOS 17+ | Unsigned IPA uploaded manually when available. Sign with your own Apple ID via AltStore or Sideloadly, trust the developer cert in **Settings > General > VPN & Device Management**, and enable **Settings > Privacy & Security > Developer Mode**. Free Apple IDs expire every 7 days (paid accounts last 1 year) |

## Screens

| Screen | What it holds |
|---|---|
| List of agents | Where the app opens. On top Pine's menu (its logo: Events, Files, Vault, Settings, Manual, machines), **Expand all chats**, the search, **Attention** and `+`. The `+` beside an agent starts a conversation with it, and the arrow shows those it has. A section's name folds it and then counts its agents. Hold an agent or a conversation for its menu |
| Chat | The arrow (or Android's back button) goes back to the list; its number counts the other conversations with something for you. The middle names the agent and the conversation. `…` is the chat's menu, with the **Code panel**. `+` beside the message opens a row to attach files and to change folder, model and mode. `…` beside a message has reply, react, copy, quote and the rest |

## The phone's key

On first launch, the app generates one **Ed25519** SSH key on the device (encrypted with Android Keystore on Android; device-only Keychain on iOS; never included in backups and never exported). View, copy, or share the public key in **Settings > Pair** ("This device's key").

- Pairing exchanges the key automatically.
- For SSH machines, append the public key to `~/.ssh/authorized_keys` on the target user (`echo 'ssh-ed25519 AAAA… pine' >> ~/.ssh/authorized_keys`). Passwords and imported keys are not supported.
- On iOS, Keychain items belong to the signing Apple ID/team. App Store and TestFlight share the same key; switching between TestFlight/App Store and a self-signed sideloaded IPA generates a new key. Update `~/.ssh/authorized_keys` and re-pair desktop computers when the key changes.

## Pairing with a computer that runs the Pine app

Pairing needs no SSH server setup, IP address, or manual key copy. Once paired, the phone connects directly peer-to-peer whenever possible and automatically falls back to an end-to-end encrypted WebSocket relay through the connection service on strict mobile or carrier NAT networks.

1. In the Pine desktop app, click **Pair > Phone or browser** in **Settings > Pair** (or choose **Pine > Add a device** from the menu bar, [desktop.md](desktop.md#pairing-a-device)).
2. Scan the QR code with your phone's camera, or tap **Copy link** and paste it into `Pairing link` on the first screen.
3. Review the confirmation prompt (it names the meeting service if it is not Pine's default) and tap **Pair**.
4. Verify the **4-digit code** matches on both screens, then click **Allow** on the computer. Tapping **Cancel** saves nothing.
5. The computer is added to your machines list and connects immediately.

| Detail | Behaviour |
|---|---|
| `Pairing link` | Accepts `https://<service>/#pair=…` or `pine://pair?…`; anything else is refused. Codes work once for **2 minutes** |
| Device name | Sent as `"Pine on <model>"` (e.g. `"Pine on iPhone"`), sanitized to at most **60 characters** |
| Host identity | The link carries the computer's host key fingerprint, checked before offering the phone's key; a mismatched key is refused now and later |
| Meeting service | Default `https://pine-main.drcmda.workers.dev` or your own `https` deployment ([web.md](web.md#deploying-it)), stored per computer |
| Machine cap | Up to **20 machines** total (`paired` and `user@host` combined) |

### A computer on this network

While the pairing screen is open, the app discovers nearby computers on the same LAN running the Pine desktop app with **Browser access** and **Visible on this network** enabled (`_pine._tcp` mDNS, [desktop.md](desktop.md#without-scanning-a-code)).

| Detail | Behaviour |
|---|---|
| `On this network` | Lists each host as `Pine` + first 6 characters of its key fingerprint (never its name), plus `Through <host>` for custom meeting services |
| Tapping one | Requests pairing without a QR code; both screens show 4 digits. The mDNS announcement (fingerprint, `https` service, random nonce rotating every **5 minutes**) is untrusted — identity is verified through the meeting service |
| Rate limits | One refusal pauses nearby requests for **30 seconds**; **3 refusals in 10 minutes** hide the computer for **1 hour** (use a QR code instead) |
| `Local Network` | iOS prompts once; if denied, enable **Settings > Pine > Local Network**. Android needs no extra prompt. Guest/office Wi-Fi with client isolation blocks discovery |

### How the link reaches the app

The app does not bundle a camera scanner or request camera permission; your system camera reads the QR code.

| Platform | Behaviour |
|---|---|
| Android (`App Links`) | `https://pine-main.drcmda.workers.dev/.well-known/assetlinks.json` is configured with pine's release signing key (`ANDROID_CERT_SHA256`), so scanning a link from the official service opens the release Pine APK directly. Custom deployments and debug/checkout builds open the browser instead (or paste into `Pairing link`) |
| iOS / iPadOS (`pine:`) | Scanning opens Safari, which offers **Open in the Pine app** (`pine://pair?service=…&id=…&code=…`) or **Continue in this browser** ([web.md](web.md#a-computer-paired-by-qr-code-a-browser-with-no-ssh-to-set-up)). Whichever pairs first consumes the single-use code |

### Reconnecting and removing a paired computer

| Behaviour | Detail |
|---|---|
| Background & wake | Locking the phone or backgrounding pauses retries and nearby browsing; work keeps running on the computer. When **Read aloud** is active, audio playback and the live stream stay active while locked (with lock-screen Stop controls; iOS auto-stops after 15 minutes idle). Otherwise, returning to the foreground probes the active connection and reconnects automatically without re-pairing, keeping your conversations visible across the first transient reconnect attempts before showing the gate screen, then reloading conversations and catching up open tabs |
| Retry backoff | Paired connections retry transient failures starting at **1 second**, doubling up to **30 seconds**, while that computer is selected. Stops immediately on final errors ("no longer known" or changed key) |
| `Forget` | In **Settings > Pair**, removes the computer from the phone only. Revoke access on the computer under **Settings > Pair > Devices > Remove** (cuts off the phone immediately) |
| Encrypted relay | Automatic fallback through the connection service when strict mobile networks block direct peer-to-peer ([desktop.md](desktop.md#automatic-encrypted-relay-fallback)); no setup needed |

Connection error messages match the web client ([web.md](web.md#when-a-paired-computer-does-not-answer)). On a phone, "no longer known" can also mean the device key changed (e.g. switching between TestFlight and a sideloaded IPA). When direct WebRTC is blocked by carrier NAT, Pine switches automatically to the end-to-end encrypted relay with no extra setup.

## Adding an SSH machine

Open **Settings > Pair** (or tap **Or connect to a server over SSH**), enter `user@host` or `user@host:port` (username required), and tap **Add**.

- **Needs:** the phone's public key in `~/.ssh/authorized_keys`, an initialized pine home (`pine init`), a pine version with `pine service` (`pine update` if older), and network reachability (on iOS, allow **Local Network** for LAN hosts).
- **Host key verification:** first connection displays the server's `SHA256` fingerprint; compare with `ssh-keygen -lf /etc/ssh/ssh_host_ed25519_key.pub` on the server and tap **Trust this key** to pin it to that host and port. A changed host key is refused until you forget and re-add the machine.
- **Reachability:**

| Network | Address |
|---|---|
| Same Wi-Fi | Local IP or mDNS (`you@192.168.1.20`, `you@mac.local`); enable **System Settings > General > Sharing > Remote Login** on macOS |
| VPN | Tailscale, ZeroTier, or WireGuard (`you@my-mac`). Tailscale SSH (keyless) is not supported — use Tailscale as the transport with the phone's SSH key (browsers use Tailscale Funnel instead, [web.md](web.md#a-machine-on-a-tailnet)) |
| Public server | Public hostname/IP with SSH reachable |

Switch machines at the bottom of the sidebar. If a connected pine has no model, **Onboarding** opens against that machine ([desktop.md](desktop.md#onboarding-getting-started)).

## Sharing with Pine

- **Into Pine**: Share text, links, screenshots, images, or files from other apps directly into Pine via the system share sheet on both Android and iOS/iPadOS.
- **From Pine**: Share messages, images (including annotated lightbox exports), video/audio, non-secret workspace and home files, Markdown conversations (`/share [full]` or sidebar context menu), and Markdown links out to other apps via the native iOS/iPadOS (`UIActivityViewController`, popover-anchored on iPad) or Android (`FileProvider` `ACTION_SEND` / `ACTION_SEND_MULTIPLE` with rich `ClipData` previews) share sheet (up to **10 files**, **50 MB** total).

| Detail | Behaviour |
|---|---|
| Destination picker | Sharing to Pine opens a searchable picker to route the content to the **current conversation**, a **new conversation** for any agent, or an **existing conversation** (excluding untrusted `~u` conversations) |
| Direct Share (Android) | Recent conversations and agents are published as Android Direct Share shortcuts so you can tap a target directly in the system share sheet and skip the picker |
| Composer staging | Shared text is appended to the draft and shared files are attached (up to **10 files**, **20 MB** each). Nothing is auto-sent — review or add instructions before sending |
| Permissions & storage | Shared files are copied into an app-private cache (App Group container on iOS via the `PineShare` extension) and removed once attached or after **1 hour**; no extra Android or iOS permissions are requested |

## Push notifications

Tap a notification to switch to the machine that sent it and open its conversation. For SSH connections, connect to each machine once after updating the app and daemon so the phone can remember its notification ID. Browser access can stay off. When a notification cannot be matched to a saved machine, Pine warns you and leaves the current conversation alone.

Pine delivers end-to-end encrypted system notifications to Android (FCM HTTP v1) and iOS/iPadOS (APNs HTTP/2) through the stateless meeting relay. After connecting for the first time, Pine shows a one-time opt-in banner above the composer; you can also toggle them anytime in **Settings > General > System notifications**.

| Detail | Behaviour |
|---|---|
| End-to-end encryption | Every alert, dismissal, and Android Live Update payload is sealed by your daemon (`X25519 + HKDF-SHA256 + AES-256-GCM`) to the phone's device key and decrypted natively (`PineMessagingService` on Android, `PineNotifyService` on iOS). The relay holds zero tokens, zero keys, and logs no bodies |
| Inline actions | **Approvals** offer `Allow`, `Always here` (omitted for Hard Red Lines / tainted sessions), and `Deny` after device unlock. **Questions** offer up to 3 quick-choice buttons plus inline text reply; **finished turns** offer inline reply. Actions travel E2E-sealed and Ed25519-signed over the paired host's relay socket (falling back to opening Pine if the Mac is offline) |
| Smart suppression | Finished/error alerts are silenced while Pine Desktop is focused; approvals and questions wait 8 seconds before pushing to mobile. Resolving an alert on Desktop, TUI, or Telegram sends a silent `dismiss` push to clear the phone banner |
| Fewer notifications | **Settings > General > Appearance > Phone notifications** set to **Only what needs you** keeps permission requests, questions and errors, and drops finished answers and live progress, on every phone (`ui.phoneAlerts`). To silence one agent altogether, hold it in the list and choose **Mute notifications** |
| Live progress | **iOS Live Activities** (Lock Screen & Dynamic Island) and **Android 16 Live Updates** (`Notification.ProgressStyle` for 1 promotable run, styled `Notification.BigTextStyle` for 2+ promotable runs) consolidate promotable owner runs (`todo`, `goal`, `swarm`, `approval`, `question`) into **at most one promoted live card per host** (including runs already active when a phone registers). Plain working turns (> 5 s without steps or attention) stay excluded from promoted slots and never duplicate promoted runs (shown separately in a quiet collapsible `Silent` group on Android, one clickable child per session; omitted on iOS until `done`). Because Apple delivers Live Activity pushes directly to SpringBoard without passing through the Notification Service Extension, iOS Live Activities carry only minimal non-sensitive telemetry (agent name, initials, step count, timer — never prompts, commands, or answers) |

## On the watch

Pine on a Wear OS watch (Wear OS 3 or later) or an Apple Watch (watchOS 10 or later) reaches your pine through Pine on the phone it is paired with. Pair the phone first; the watch needs no setup of its own.

| On the watch | What it does |
|---|---|
| At the top | Your own name and logo for the app, where you set them (**Settings > General > Appearance > Branding**) |
| *Agent* needs you | Permission requests and questions. A request shows what the agent says, what Pine sees and the command; answer **Allow** or **Deny** (a dangerous one asks twice). **Always allow** is only on the phone and the computer, as is a yes to a request that needs something typed in or is too long for the watch |
| Agents | Tap one to open its latest chat, as plain text, with **Reply**. **Chats** below it lists that agent's other chats, newest first, and starts a new one |
| Message, Reply | Speak or type with the watch's own input. The words are shown first, on a screen of their own, and go out when you tap **Send**. Go back without sending and they wait behind **Draft** |

- **The phone has to be near** (or reachable by the watch) and to reach your computer. Its app may be closed; the first answer then takes a few seconds.
- **Notifications** on the watch are the phone's own, shown there by the system.
- **Wear OS** has an APK of its own, installed on the watch, from the same build as the phone's app (same app id and signing key, or the two cannot talk). The **Apple Watch** app comes inside the iPhone app.
- **Security:** no key, token or address is on the watch. It keeps the names of your agents and your brand, so that it opens at once; what is said in chats is never written there. It can ask the phone only for the things above.

## Mobile input and limits

- **Enter key:** In multiline inputs on iOS and Android, `Enter` inserts a **new line** instead of sending. Tap **Send** (or press `Cmd+Enter` on iOS/iPadOS with a hardware keyboard; `Ctrl+Enter` on Android). Hardware keyboard shortcuts use `⌘` on iOS/iPadOS and `Ctrl` on Android.
- **Back navigation:** On Android, the system back button closes open dialogs, sheets, or menus before leaving the app. On iOS, dismiss sheets with their close button.
- **Voice dictation:** Tap the microphone button (or run `/voice [language]`) to toggle dictation, or press and hold (> 300 ms) for push-to-talk. Speech is recognised strictly on the device (Android 12+ on-device `SpeechRecognizer`; iOS on-device `SFSpeechRecognizer`) and never sent automatically — releasing push-to-talk leaves the transcribed text in the composer draft, with a live level strip and `Undo`/`Redo` above the composer. Starting dictation silences active Read Aloud without turning continuous mode off.
- **Default digital assistant (Android):** Pine registers for `ACTION_ASSIST`, so you can choose it under **Settings > Apps > Default apps > Digital assistant app**. Long-pressing the power button or swiping from a bottom corner opens Pine and starts on-device dictation into the composer draft (never auto-sent).
- **Read aloud & lock-screen playback:** Tap **Read aloud** in the conversation header (exclusive to one conversation per device) to stream replies sentence-by-sentence via on-device text-to-speech (`TextToSpeech` on Android, `AVSpeechSynthesizer` on iOS) or an optional on-device neural voice pack (**Supertonic 2** / **Supertonic 3**, downloaded on demand in **Settings > General > Speech voice**, SHA-256-verified, capped at 300 MB in app-private storage and excluded from iCloud backup on iOS, 100% offline with automatic fallback to OS TTS), plus remote messages (with a speaker prefix), `Question` cards, and a short alert when an approval waits. Tap **Read aloud** on any message bubble for one-shot playback. Playback continues with the screen locked via a lock-screen media session (iOS auto-stops after 15 minutes idle); tapping Stop or Pause on the lock screen or a headset ends playback.

- **Wake word (opt-in):** Enable **Wake word** in **Settings > General > App** (also offered once above the composer after using dictation; `Hey Pine` by default, or `Pine`) to listen on-device via `sherpa-onnx` (`Zipformer KWS 3M`, ~31 MB SHA-256-verified download, ~5.5 MB on disk in app-private storage, excluded from iCloud backup on iOS) while Pine is open in the foreground. Saying the phrase stops wake capture, releases the microphone cleanly, and starts dictation (never auto-sent). Listening pauses automatically while dictating, while Read Aloud is speaking, or when the app moves to the background.
- **Not included on mobile:** Local daemon ("This Mac"), daemon restart, `pine` CLI, integrated terminal / Run button, local folder picker, in-app updates, `~/.ssh/config`, `ssh-agent`, jump hosts, and password auth.

## Security and privacy

The page follows desktop security rules ([desktop.md](desktop.md#what-the-app-is-careful-about)):

| Safeguard | Detail |
|---|---|
| Native key & token isolation | The Ed25519 key, X25519 push key, daemon token, SSH client, and WebRTC transport stay in native code (Kotlin/libwebrtc on Android, Swift/libdatachannel on iOS) — never exposed to the web view. Nothing listens on the phone for other apps. The meeting/push relay never sees keys, tokens, or plaintext alert bodies |
| Locked-down WebView | Loads no external URLs, blocks popups, file access, camera/mic/geolocation prompts, and navigation away. `http(s)` links open in the system browser; media is served by the native layer; photos attach through the system file picker |
| Minimal permissions | Android declares `INTERNET`, `ACCESS_NETWORK_STATE`, `FOREGROUND_SERVICE` / `FOREGROUND_SERVICE_MEDIA_PLAYBACK` (output-only lock-screen Read Aloud playback, no runtime prompt), and requests `POST_NOTIFICATIONS` / `POST_PROMOTED_NOTIFICATIONS` (only when you enable notifications) and `RECORD_AUDIO` (only when you use the microphone to dictate or enable Wake word). iOS declares `UIBackgroundModes: audio` (no prompt) and requests `Local Network` when discovering/connecting to LAN machines, notification permission only when enabled, and Microphone / Speech Recognition only when you use the microphone to dictate or enable Wake word |
| Zero telemetry | No analytics, crash reports, ads, accounts, or tracking identifiers (Firebase Analytics and auto-init stay disabled). All stored state stays on the device; deleting the app removes it. Full policy: [privacy.md](../privacy.md) |

Contributor build, test, and release docs: [docs/dev/mobile.md](../dev/mobile.md).
