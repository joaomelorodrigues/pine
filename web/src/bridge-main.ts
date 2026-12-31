// The top-level document of the web client: the web bridge, and the page in an iframe sandboxed
// with scripts only. The bridge holds the browser's key, the SSH connection and the daemon's token;
// the page, under an opaque origin, reaches none of them and asks by message (serve.ts).
import { chooseApp, chooseConversationApp, chooseShareApp, choiceView, computerAddress, conversationChoiceView, onIosDevice, shareChoiceView } from "./app-choice.ts";
import type { ShareSupport } from "../../desktop/electron/share.ts";
import { isDesktopBrowser } from "../../desktop/src/machines.ts";
import { webBridge } from "./host.ts";
import { idbStore } from "./idb-store.ts";
import { takeConversationLink, takePairLink, takeSharedId, takeShareLink } from "./pairing.ts";
import { offerNative, peerStream } from "./peer.ts";
import { serve } from "./serve.ts";
import { guestShareBridge } from "./share-client.ts";
import { connect, relayStream } from "./ssh.ts";
import { unsupported } from "./supported.ts";

declare const __PINE_WEB_VERSION__: string;

/** The relay of this deployment, for a host and port: the same host, at /ssh. */
function relay(host: string, port: number) {
	const url = new URL("ssh", location.href);
	url.protocol = location.protocol === "https:" ? "wss:" : "ws:";
	url.search = new URLSearchParams({ host, port: String(port) }).toString();
	return relayStream(url.toString());
}

/**
 * The deployment's configuration: the servers that help a peer connection, and whether the relay
 * carries SSH. `null` for a 404, which a deployment without the meeting service answers; any other
 * failure (a 429 of the rate limiter, a 5xx, the network) throws, so that it is read again.
 */
async function config(): Promise<unknown> {
	const answer = await fetch(new URL("meet/config", location.href), { signal: AbortSignal.timeout(5000) });
	if (answer.status === 404) return null;
	if (!answer.ok) throw new Error(`The service's configuration could not be read (${answer.status}).`);
	return answer.json();
}

function save(name: string, blob: Blob) {
	const a = document.createElement("a");
	a.href = URL.createObjectURL(blob);
	a.download = name;
	setTimeout(() => URL.revokeObjectURL(a.href), 60_000);
	a.click();
}

async function main() {
	// Before anything else: strip any pairing or share secret out of the URL fragment immediately.
	const share = takeShareLink(location, (url) => history.replaceState(history.state, "", url));
	const sharedId = share.link || share.problem ? undefined : takeSharedId(location);
	const { link, problem } = share.link || share.problem || sharedId ? {} : takePairLink(location, (url) => history.replaceState(history.state, "", url));
	const conv = share.link || share.problem || sharedId || link || problem ? {} : takeConversationLink(location, (url) => history.replaceState(history.state, "", url));
	if (problem) console.warn(problem);
	if (conv.problem) console.warn(conv.problem);
	const said = await unsupported(crypto.subtle);
	if (said) {
		const p = document.createElement("p");
		p.className = "unsupported";
		p.textContent = said;
		document.body.append(p);
		return;
	}
	const isGuestShare = Boolean(share.link || share.problem || sharedId);
	const shareSupport: ShareSupport | undefined =
		!isGuestShare && typeof navigator.share === "function"
			? {
					files: (() => {
						try {
							return typeof navigator.canShare === "function" && typeof File !== "undefined" && navigator.canShare({ files: [new File(["x"], "probe.txt", { type: "text/plain" })] });
						} catch {
							return false;
						}
					})(),
				}
			: undefined;
	const bridge = isGuestShare
		? guestShareBridge({
				store: idbStore(),
				peer: (peerId) => peerStream(peerId, { service: location.href, config, label: "pine-peer" }),
				shareLink: share.link,
				shareProblem: share.problem,
				sharedId,
				chooseShare: share.link ? (link) => chooseShareApp(link, location.href, shareChoiceView(document), (url) => location.assign(url)) : undefined,
				onShareId: (id) => {
					const u = new URL(location.href);
					u.hash = "";
					u.search = new URLSearchParams({ shared: id }).toString();
					history.replaceState(history.state, "", u.toString());
				},
				userAgent: navigator.userAgent,
				serviceHost: location.host,
				version: __PINE_WEB_VERSION__,
				open: (url) => void window.open(url, "_blank", "noopener,noreferrer"),
				hidden: () => document.visibilityState === "hidden",
				save: (name, text) => save(name, new Blob([text], { type: "text/plain;charset=utf-8" })),
				saveBytes: (name, data, type) => save(name, new Blob([data], { type })),
			})
		: webBridge({
		connect,
		store: idbStore(),
		relay,
		// A paired computer, peer to peer: native `pine-access-v2` channels over WebRTC.
		peerNative: (id) => offerNative(id, { service: location.href, config }),
		pairLink: link,
		conversationLink: conv.conversation,
		// On an iPhone or iPad a link opens the browser, never the app: the owner chooses before the code is used.
		choose: onIosDevice(navigator.userAgent, navigator.maxTouchPoints) ? (pairing) => chooseApp(pairing, location.href, choiceView(document), (url) => location.assign(url)) : undefined,
		// Launches pine://conversation/... on explicit click/Enter (avoiding Chromium's user-gesture block on async redirects).
		chooseConversation: (ref, hasMachine) =>
			chooseConversationApp(
				ref,
				{ hasMachine },
				conversationChoiceView(document, ref, hasMachine),
				(url) => location.assign(url),
			),
		userAgent: navigator.userAgent,
		config,
		serviceHost: location.host,
		clipboard: (text) => navigator.clipboard.writeText(text),
		share: typeof navigator.share === "function" ? (title, text) => navigator.share({ title, text }) : undefined,
		shareSupport,
		shareNative: shareSupport
			? async (item) => {
					const files = item.files?.map((f) => new File([Uint8Array.from(f.data)], f.name, { type: f.mime }));
					const data: ShareData = {
						...(item.title ? { title: item.title } : {}),
						...(item.text ? { text: item.text } : {}),
						...(item.url ? { url: item.url } : {}),
						...(files?.length ? { files } : {}),
					};
					if (files?.length && typeof navigator.canShare === "function" && !navigator.canShare({ files })) {
						throw new Error("This browser cannot share that file type.");
					}
					try {
						await navigator.share(data);
						return "shared";
					} catch (e) {
						if (e instanceof Error && e.name === "AbortError") return "dismissed";
						throw e;
					}
				}
			: undefined,
		version: __PINE_WEB_VERSION__,
		// A new tab that gets no handle on this document, and is not told where it was opened from.
		open: (url) => void window.open(url, "_blank", "noopener,noreferrer"),
		// From this document, the top one: the browser asks the owner before it hands the address to the app.
		openApp: isDesktopBrowser(navigator.userAgent, navigator.maxTouchPoints) ? () => location.assign(computerAddress(location.origin)) : undefined,
		hidden: () => document.visibilityState === "hidden",
		save: (name, text) => save(name, new Blob([text], { type: "text/plain;charset=utf-8" })),
		saveBytes: (name, data, type) => save(name, new Blob([data], { type })),
	});
	const frame = document.createElement("iframe");
	// Scripts and nothing else: no same origin (so no storage of the bridge's), no popups, no top navigation, no forms.
	frame.setAttribute("sandbox", "allow-scripts");
	// Let `<video>` players enter fullscreen on a click (requires a user gesture; never widens sandbox).
	frame.setAttribute("allow", "fullscreen");
	frame.allowFullscreen = true;
	frame.title = "Pine";
	serve(bridge, window, () => frame.contentWindow);
	// A connection being made again is tried at once when the network is back or the tab is looked at again,
	// and paused at once when hidden so a sleeping tab parks instead of freezing mid-backoff.
	window.addEventListener("online", () => bridge.wake());
	window.addEventListener("focus", () => bridge.wake());
	document.addEventListener("visibilitychange", () => bridge.wake());
	window.addEventListener("pageshow", (e) => e.persisted && bridge.wake());
	// The page is loaded once. A frame that loads anything again was navigated by what it drew:
	// the whole client starts anew, so that nothing is told to another document in its place.
	let loads = 0;
	frame.addEventListener("load", () => {
		if (++loads > 1) location.reload();
	});
	frame.src = "page/";
	document.body.append(frame);
}

void main();
