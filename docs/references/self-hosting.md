# Running everything yourself

pine itself always runs on your computer. This page is about the rest: a phone that reaches it, and
is told when an agent needs you, with nothing in between that somebody else runs. You need a machine
that is always on and runs Docker (a NAS, a small server, the computer itself) and a VPN into your
own network, such as WireGuard, OpenVPN or Headscale.

| Part | By default | Run by you |
|---|---|---|
| The phone finds the computer | The meeting service at `pine-main.drcmda.workers.dev` introduces them | SSH over your VPN: no service at all ([below](#the-phone-reaches-the-computer)) |
| Notifications | The same service hands them, sealed, to Google (FCM) or Apple (APNs) | An ntfy server ([below](#phone-notifications-through-ntfy)) |
| The web client | Served by the same service | Your own deployment ([web.md](web.md#deploying-it)) |
| Models | The provider you signed in to | A model server of yours ([setup.md](setup.md)) |

## Phone notifications through ntfy

[ntfy](https://ntfy.sh) is a free, open-source notification server with an app for Android (Play Store
and F-Droid) and iOS. pine sends it what it would send its own phone app: permission requests,
questions, errors and finished answers. **Settings > General > Appearance > Phone notifications** set to **Only what needs you** drops
the finished answers here too. A request that is answered elsewhere disappears from the phone. On
Android a tap opens the conversation in the Pine app.

### 1. The server

A Compose project (on a Synology: Container Manager > Project > Create). Put the address your phone
will use, the server's in the VPN, in `NTFY_BASE_URL`:

```yaml
services:
  ntfy:
    image: binwiederhier/ntfy
    container_name: ntfy
    command: serve
    restart: unless-stopped
    environment:
      NTFY_BASE_URL: http://10.8.0.1:8093
      NTFY_AUTH_FILE: /var/lib/ntfy/auth.db
      NTFY_CACHE_FILE: /var/lib/ntfy/cache.db
      NTFY_AUTH_DEFAULT_ACCESS: deny-all
      NTFY_ENABLE_LOGIN: "true"
    volumes:
      - ntfy-data:/var/lib/ntfy
    ports:
      - "8093:80"
volumes:
  ntfy-data:
```

`deny-all` matters: without it anybody who reaches the server reads and writes every topic.

### 2. An account and a token

In a terminal of the container (`docker exec -it ntfy sh`), with a name of your own for `me`. The first
command asks for a password, the last prints a token (`tk_…`):

```sh
ntfy user add me
ntfy access me 'pine-*' rw
ntfy token add me
```

### 3. pine and the phone

1. In the Pine app, **Settings > General > Appearance > Your own notification server > Connect…**: the topic's
   address (`http://10.8.0.1:8093/pine-alerts`, any name that starts with `pine-`) and the token.
2. In the ntfy app on the phone, under Settings, set the default server and add the user `me` with its
   password. Then subscribe to `pine-alerts`.
3. **Send test** in the Pine app.

| Good to know | Detail |
|---|---|
| Out of the house | The phone gets notifications while it reaches the server: keep the VPN on. What it missed arrives when it is back, for up to 12 hours (`NTFY_CACHE_DURATION`) |
| Battery | Without Google the ntfy app keeps a connection of its own open, and Android shows a small permanent notification for it |
| iPhone | Apple lets no app listen in the background. ntfy's own service can wake the phone without seeing the text: `NTFY_UPSTREAM_BASE_URL: https://ntfy.sh` |
| Who can read them | The server: the text is not sealed as it is for pine's own app. `http://` is accepted for addresses in your own network or VPN only; a server on the internet needs `https://` |
| Both ways at once | Pine's own notifications go on beside it. Turn off **System notifications** in the phone app not to be told twice |
| Where it is kept | The address as `ui.ntfy` in `pine.json`, the token as `NTFY_TOKEN` in `.env`. Only you can set them, in the app or with the control API; agents cannot |
| `the server does not let this token write to that topic` | The topic's name does not fit the rule given to `ntfy access`, or no token was given |
| `the server could not be reached` | The computer that runs pine is not in the VPN, or the port differs |

## The phone reaches the computer

The phone app speaks SSH by itself. With a VPN the computer has an address the phone can reach, and
no service introduces them.

1. On the computer, turn on its SSH server. macOS: **System Settings > General > Sharing > Remote
   Login**, for your user only.
2. In the phone app, **Or connect to a server over SSH** (later: **Settings > Pair**). Copy the phone's
   key from there into `~/.ssh/authorized_keys` on the computer.
3. Add `you@<the computer's address in the VPN>`, compare the fingerprint and trust it.

More in [mobile.md](mobile.md#adding-an-ssh-machine). Once it works, **Browser access** in the Pine
app (**Settings > Pair**) can be off: then the computer no longer registers with the meeting service.
