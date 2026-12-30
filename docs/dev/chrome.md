# The owner's own browser

What an owner reads is in [mcp.md](../references/mcp.md), "Your own browser". This is how it is
built.

## The parts

| Part | Where | What it does |
|---|---|---|
| The extension | `extension/` | Manifest v3, plain JavaScript, no build step. A service worker (`background.js`) and a popup that says whether pine is connected. It makes a tab group per conversation, attaches `chrome.debugger` to the tabs of that group, forwards protocol commands and events, and draws the agent's pointer (through the debugger too, in a world of the page that is the pointer's alone). It decides nothing |
| The host | `mcp/chrome.ts` | Started by the browser for the extension (native messaging), over stdin and stdout. A WebSocket on the loopback that Playwright's server connects to with `--cdp-endpoint`, as it connects to the Pine app's `browser-host.ts`: a browser made of one conversation's tabs |
| Registration | `src/chrome.ts` | Writes the native messaging manifest into each browser's folder (the registry on Windows), a launcher into `<home>/chrome/host`, and a copy of the extension into `<home>/chrome/extension`. Only when the owner asks; a start of pine refreshes it |
| The browser server | `mcp/browser.ts` | `browser_to_chrome`, `browser_to_pine`, and the move (`moveNow`). Reads where the host is from `<data>/chrome/host.json`, which the host rewrites every five seconds |

## Browser input

`browser_input` and `app_input` share `mcp/input-schema.ts` and the bounded planner in
`mcp/computer-input.ts`. They don't share a driver. `mcp/browser-input.ts` resolves key names
and checks viewport coordinates. `mcp/browser-player.ts` runs in Playwright's Node process
through `--init-page`. The browser relay uses a fixed call with a numeric ID to select the
current `Page`. It sends the plan and cancellation over IPC. Never expose the script runner
to the model or install the player in the web page.

Playwright handles the keyboard and mouse. For pen, touch and visual scale, standalone Chromium
provides a tab CDP session. Both hosts refuse the browser-wide attach that Playwright requests
when creating one. `hostedSession` borrows the page's existing main-frame client instead. This
is a private Playwright API: check it after upgrades, along with the JSON result format. Never
detach that client. Only the standalone session belongs to the player.

Verify on a disposable page in all three modes. Record trusted keyboard, pointer, wheel and touch
events on a `touch-action: none` canvas. Outside it, check the page's `visualViewport.scale`
after a pinch, a `zoom` and a reset. Cancel a held modifier, then press a key to check the release.
Electron disables visual zoom by default, so `attachTab` enables it on each web tab only.

## The protocol between host and extension

JSON messages in the browser's framing (a 32-bit length, then the bytes). A message from the
host that is longer than the browser takes (1 MB) goes in base64 pieces (`framed`), which the
extension joins. Both sides say `hello` with `PROTOCOL`; raise it in both files when a message
changes meaning.

| From the host | Answer |
|---|---|
| `enter {room, title}` | `tabs`: the tabs of the room's groups, each attached, with its `targetInfo` |
| `open {room, title, url, newWindow?}` | A new tab in the group (made with its first tab), attached and in the background; with `newWindow: true`, opens in a fresh foreground window with its own group |
| `close {tabId}` | The tab is closed |
| `leave {room}` | Detached from every tab of the room. Nothing is closed; the host sends `clear` after `TABS_KEPT_MS` unless the conversation comes back |
| `clear {room}` | The tabs pine opened for the room are closed. The owner's stay |
| `cdp {tabId, sessionId?, method, params}` | `result` or `error` |

| From the extension | Meaning |
|---|---|
| `cdp {tabId, sessionId?, method, params}` | An event of a tab, or of a frame or worker in it |
| `joined {room, tabId, targetInfo}` | The owner dragged a tab into the room's group |
| `away {tabId}`, `back {tabId, targetInfo}` | Chrome took the tab while it is still in the group, and it is attached again. Only to a host whose `hello` says `holds: true`; others get `gone` |
| `gone {tabId}` | Closed, dragged out, or cancelled on the browser's bar |

A background tab is hidden and stops drawing, which stalls Playwright's clicks. The extension
sends `Emulation.setFocusEmulationEnabled` on attach and after each main-frame navigation, which
keeps the page awake without bringing it to the front.

Downloads in Pine in Chrome rely on per-tab `Page.downloadWillBegin` and `Page.downloadProgress`
events already emitted by `chrome.debugger` (no `downloads` extension permission is added).
`mcp/chrome.ts` bridges them to root `Browser.download*` events and notifies a loopback hook in
`mcp/browser.ts`, which locates the completed file in the browser's Downloads folder (avoiding
macOS TCC stalls in the browser-spawned native host) and copies it into Playwright's artifact
folder so `mcp/browser.ts` can move it into `data/downloads/<agent>/`.

## A tab that Chrome takes away

Chrome detaches `chrome.debugger` from a tab (`target_closed`) as soon as the page shows a frame of another extension, and
refuses to attach until it is gone. A password manager's menu at a field is such a frame, so a click into a login form is
enough. Nothing in the protocol prevents it.

- The extension says `away` and tries again until it may attach. Behind another tab the page loses the focus with the debugger
  and a menu closes by itself. In front, and only when the agent acted in the tab within the glow's time, another tab is put in
  front for a moment.
- Before it wakes the page (`awake` gives it the focus back), it takes the focus off the field (`unfocus`): the menu would open
  again and Chrome would take the tab again, for ever. The field gets it back right before the next key (`refocus`).
- To Playwright the page stays the same one. The host holds its commands (`hold`, `toTab`), and when the tab is back gives the new
  session what the old one was prepared with (`PREPARES`) and says that the scripts' worlds are new (`resume`). Element references
  hold, but Playwright has to look once: `mcp/browser.ts` does that and repeats the call.
- The elements keep their reference numbers and Playwright's script, new in the page, would count from 1 again. So the host makes
  it keep the count in the script's world (`COUNTS`). After an upgrade of Playwright, check that its script still says `++lastRef`.
- A panel that waits for the owner ("Save this login?") stays, also over a reload. After a few seconds the agent goes on in a copy
  of the tab (`goOnInCopy`), at most three in a row, and the owner keeps the one with the panel.

## The id and the key

`extension/manifest.json` has a `key`, so an extension loaded from a folder has the id in
`EXTENSION_IDS` (`mcp/chrome.ts`). The private half is not in the repository. A store gives the
extension an id of its own, at the moment the item is made and before any review: the Chrome Web
Store's is `pgfllnbofabjfobfgpejjlombgfpolba`, the second entry of `EXTENSION_IDS`.

## Publishing

The Chrome Web Store is the one store that matters: Brave, Vivaldi and Arc install from it, Edge
too once other stores are allowed, and Chrome on macOS and Windows installs an extension from
nowhere else. The store's own pages cannot be operated by an extension, so the developer console
is used by hand.

| Step | How |
|---|---|
| Account | Developer console > Account: the publisher name is `pmndre`. Names are not reserved there: a publisher is told apart by a verified site, so verify `pmnd.re` (it asks for the site in Google Search Console) for the mark beside the name |
| Pack | `node scripts/extension.mjs` writes `build-extension/pine-extension-<version>.zip`: the folder without the manifest's `key` and without `PRIVACY.md` |
| First upload | Developer console > New item > the zip. The item's id is in its address |
| Tell pine | Add that id to `EXTENSION_IDS` (`mcp/chrome.ts`) and set `STORE` (`src/chrome.ts`) to `https://chromewebstore.google.com/detail/<id>`. Release pine: an installed pine registers the new id with the browsers at its next start |
| Listing | The texts below, and at least one picture of 1280×800 without transparency (a page an agent works in, with its pointer). The privacy policy is `https://pine.pmnd.re/privacy/`: the text of `extension/PRIVACY.md` as a page of pine's website (`site/privacy/index.html` in pmndre/pine-website), since the store's check does not reach a file on GitHub. Change both together |
| Review | Submit. `debugger` gets a closer look: days, sometimes weeks. The extension asks for no site (no host permission, no `scripting`, no `tabs`): what it does in a page, the pointer included, goes through the debugger, and the store's notice about broad host permissions stays away. Keep it so |
| An update | Raise `version` in the manifest (and `PROTOCOL` in both files when a message changes meaning), pack, upload, submit |

`STORE` is set since the extension went public (28 November 2026, version 0.1.2). With it, the app's Settings row and `pine chrome` offer the store instead of the
folder, and pine offers the extension once at a start, in every UI (the notice `own-browser` in
`src/notices.ts`), while a browser is there and the extension does not answer.
`PINE_CHROME_STORE` stands in for `STORE` in a test.

### The listing

| Field | Text |
|---|---|
| Name | Pine |
| Summary | Lets your pine agents work in this browser: in a tab group of their own, with the tabs you put there. |
| Category | Developer Tools |
| Language | English |
| Single purpose | Lets the AI agents of pine, a program the user runs on their own computer, operate browser tabs: the tabs of a tab group the extension makes for them, and the tabs the user drags into that group. |
| `debugger` | The extension's purpose is to let the user's own agent read and operate web pages. It attaches the debugger only to tabs inside pine's tab groups, and uses the DevTools protocol to read the page, take pictures of it, send clicks and keys, exactly as an automated browser does, and draw a pointer that shows the user where the agent clicks. |
| `tabGroups` | To create and name a tab group for each conversation, and to notice when the user drags a tab into it or out of it. |
| `nativeMessaging` | To talk to pine, which runs on the user's own computer. This is the extension's only connection: it contacts no server. |
| `storage` | To remember, while the browser runs, which tab group belongs to which conversation and which tabs the agent opened. |
| `alarms` | To look for pine again every half minute when it was not running. |
| Remote code | No. All code is in the package. |
| Data usage | Website content: yes (the content of tabs in pine's groups is passed to pine on the user's own computer). Everything else: no. Not sold, not used for anything but the single purpose, not used for creditworthiness or lending. |

Description:

```text
Pine is a program you run on your own computer: AI agents that work for you, in conversations and on events. This extension lets those agents work in your browser.

An agent normally browses in a browser of pine's own, which has none of your logins and which some sites refuse. With this extension it can work in your browser instead:

• A tab group per conversation. The agent sees and uses the tabs of its group and no other tab.
• Drag a tab into the group to hand it to the agent. Drag it out to take it back.
• The agent works in the background, behind the tab you are using. A pointer labelled "pine" shows where it clicks.
• The browser shows "Pine started debugging this browser" while an agent is attached. Cancel there takes every tab back at once.

The extension talks only to pine on your own computer. It has no server, no analytics and no remote code.

It needs pine: https://github.com/pmndre/pine
In the Pine app, open Settings > General > Your own browser and press Connect. In a terminal: pine chrome install. Then say to an agent "use my browser".
```

## Trying it

`npm run test:live` runs the `live:` test of `test/chrome.test.ts`: the real extension in the
Chromium Playwright has, in a profile of its own. By hand, in your own browser: `node src/cli.ts
chrome install`, load `~/.pine/chrome/extension` at `chrome://extensions`, and tell an agent to
use your browser. The extension's worker logs at `chrome://extensions` > Pine > "service worker".
An extension loaded from the folder reloads itself when pine brought a newer version.
