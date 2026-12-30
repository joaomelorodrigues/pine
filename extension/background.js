// pine in the owner's own browser (Chrome, Brave, Edge and their relatives).
//
// A conversation of pine's gets a tab group here. Its agent works in the tabs of that group and in
// no other: the ones it opened and the ones the owner dragged in. A tab that is dragged out again,
// or whose "Cancel" the owner pressed on Chrome's own bar, is the owner's alone from then on.
//
// This worker decides nothing. It is a pair of hands for pine's host (mcp/chrome.ts), a program
// that Chrome starts by its registered name and nobody else can talk to (native messaging): the
// host says which tab to open, attach to or close, and which command of the DevTools protocol goes
// to which tab; this worker carries it out with chrome.debugger and hands back what came of it.
// It keeps no key, reaches no address by itself and never touches a tab outside pine's groups.

const HOST = "dev.pmndre.pine";
/** What host and extension have to agree on. A host that speaks another is not listened to. */
const PROTOCOL = 1;
const COLOR = "green";

/** The port to pine's host, while there is one. */
let port;
/** The host answered, and speaks this protocol. */
let connected = false;
/** Why there is no connection, in Chrome's own words. */
let why = "";
/** The tabs this worker is attached to: tabId -> the conversation whose group it is in. */
const tabs = new Map();
/** The conversations whose browser is here now: room -> { title }. */
const rooms = new Map();
/** Tabs this worker is putting into a group itself: their move is not the owner's. */
const pending = new Set();
/**
 * Tabs that Chrome took from this worker while they are still in their group: tabId -> the conversation. It does that as soon as
 * a page shows a frame of another extension, such as a password manager's menu at a field, and lets nobody attach until it is gone.
 */
const away = new Map();
/** The host holds such a tab (`away`, `back`) rather than taking it for closed. An older one is told `gone`. */
let holds = false;
/** Copies of tabs (`goOnInCopy`), with how many came before: a panel that follows into each is not run away from for ever. */
const copies = new Map();
const MAX_COPIES = 3;
/** Tabs whose field lost the focus when they came back: it gets it again before the next key. */
const blurred = new Set();
/** Messages of the host that came in pieces: id -> the pieces so far. */
const parts = new Map();

// What outlives this worker while the browser runs: which group is whose (room -> group), and
// which tabs pine opened itself (tab -> room). Those it closes again; the owner's it never closes.
let groups = {};
let mine = {};
const ready = chrome.storage.session.get(["groups", "mine"]).then((kept) => {
	groups = kept.groups && typeof kept.groups === "object" ? kept.groups : {};
	mine = kept.mine && typeof kept.mine === "object" && !Array.isArray(kept.mine) ? kept.mine : {};
});
const save = () => void chrome.storage.session.set({ groups, mine }).catch(() => {});

const text = (e) => {
	const said = e instanceof Error ? e.message : String(e);
	// chrome.debugger says what the protocol said, as JSON.
	try {
		const inner = JSON.parse(said);
		if (typeof inner?.message === "string") return inner.message;
	} catch {}
	return said;
};

function send(message) {
	try {
		port?.postMessage(message);
	} catch {}
}

function brand() {
	const names = (navigator.userAgentData?.brands ?? []).map((b) => b.brand);
	return names.find((n) => !/chromium|not.?a.?brand/i.test(n)) ?? "Chromium";
}

// ---- the connection to pine --------------------------------------------------------------------

function connect() {
	if (port) return;
	let p;
	try {
		p = chrome.runtime.connectNative(HOST);
	} catch (e) {
		why = text(e);
		return;
	}
	port = p;
	p.onMessage.addListener((m) => void fromHost(p, m));
	p.onDisconnect.addListener(() => {
		const said = chrome.runtime.lastError?.message ?? "";
		if (port !== p) return;
		port = undefined;
		connected = false;
		why = said;
		parts.clear();
		void releaseAll();
	});
	send({ ev: "hello", protocol: PROTOCOL, version: chrome.runtime.getManifest().version, agent: navigator.userAgent, browser: brand() });
}

async function fromHost(source, m) {
	if (source !== port) return;
	if (m?.part) {
		// A message larger than Chrome takes from a host in one piece.
		const { id, i, n, data } = m.part;
		const have = parts.get(id) ?? [];
		have[i] = data;
		parts.set(id, have);
		if (have.filter((x) => x !== undefined).length < n) return;
		parts.delete(id);
		const bytes = Uint8Array.from(atob(have.join("")), (c) => c.charCodeAt(0));
		m = JSON.parse(new TextDecoder().decode(bytes));
	}
	if (m?.ev === "hello") return void hello(m);
	if (!connected || typeof m?.id !== "number") return;
	// A new host numbers its requests from the start. Never send it a previous host's reply.
	const reply = (answer) => {
		if (source === port) send({ id: m.id, ...answer });
	};
	try {
		// Hand commands to the tab in order, without waiting for storage.
		if (m.do === "cdp") return reply(await command(source, m));
		await ready;
		if (source === port) reply(await request(m));
	} catch (e) {
		reply({ error: text(e) });
	}
}

async function hello(m) {
	if (m.protocol !== PROTOCOL) {
		why = "This extension and pine are of different versions. Update both.";
		port?.disconnect();
		port = undefined;
		connected = false;
		return;
	}
	connected = true;
	why = "";
	holds = m.holds === true;
	// An extension loaded from pine's own folder: when pine brought a newer one, load it.
	const version = chrome.runtime.getManifest().version;
	if (typeof m.extension !== "string" || m.extension === version) return;
	const self = await chrome.management.getSelf().catch(() => undefined);
	if (self?.installType !== "development") return;
	const { reloaded } = await chrome.storage.local.get("reloaded");
	if (reloaded === m.extension) return;
	await chrome.storage.local.set({ reloaded: m.extension });
	chrome.runtime.reload();
}

/** One command of the DevTools protocol, to a tab of pine's (or a frame or worker inside one). */
async function command(source, m) {
	const room = tabs.get(m.tabId);
	if (room === undefined) throw new Error("No tab with given id");
	if (blurred.has(m.tabId) && !m.sessionId) {
		if (KEYS.test(m.method)) await refocus(m.tabId);
		else if (m.method === "Input.dispatchMouseEvent" && m.params?.type === "mousePressed") blurred.delete(m.tabId);
	}
	if (!m.sessionId && STEER.test(m.method)) steer(m.tabId, m.method === "Input.dispatchMouseEvent" ? (m.params ?? {}) : undefined);
	const target = m.sessionId ? { tabId: m.tabId, sessionId: m.sessionId } : { tabId: m.tabId };
	const mask = !m.sessionId && m.method === "Page.captureScreenshot" && worlds.has(m.tabId);
	if (mask) {
		await maskOverlay(m.tabId, true);
		if (port !== source || tabs.get(m.tabId) !== room) throw new Error("No tab with given id");
	}
	try {
		const result = await chrome.debugger.sendCommand(target, m.method, m.params ?? {});
		return { result: result ?? {} };
	} finally {
		if (mask && port === source && tabs.get(m.tabId) === room) void maskOverlay(m.tabId, false);
	}
}

async function request(m) {
	if (m.do === "enter") return { tabs: await enter(String(m.room), String(m.title ?? "pine")) };
	if (m.do === "open") return open(String(m.room), String(m.title ?? "pine"), typeof m.url === "string" ? m.url : "about:blank", m.newWindow === true);
	if (m.do === "close") return close(m.tabId);
	if (m.do === "leave") return leave(String(m.room));
	if (m.do === "clear") return clear(String(m.room));
	throw new Error(`unknown request ${m.do}`);
}

// ---- a conversation's group --------------------------------------------------------------------

const rawGroupIds = (v) => (Array.isArray(v) ? v.filter(Number.isInteger) : Number.isInteger(v) ? [v] : []);

/** The live groups of a conversation, oldest first (pruning any the owner closed). */
async function groupsOf(room) {
	const raw = rawGroupIds(groups[room]);
	if (!raw.length) return [];
	const live = [];
	for (const id of raw) {
		try {
			await chrome.tabGroups.get(id);
			live.push(id);
		} catch {}
	}
	if (live.length !== raw.length || !Array.isArray(groups[room])) {
		if (live.length) groups[room] = live;
		else delete groups[room];
		save();
	}
	return live;
}

const roomOfGroup = (groupId) => Object.keys(groups).find((room) => rawGroupIds(groups[room]).includes(groupId));

/** Attaches to a tab. Nothing when Chrome does not let anybody attach there (its own pages, the web store). */
async function attach(tabId, room, again = away.has(tabId)) {
	try {
		await chrome.debugger.attach({ tabId }, "1.3");
	} catch (e) {
		if (!/already attached/i.test(text(e))) return undefined;
	}
	try {
		const { targetInfo } = await chrome.debugger.sendCommand({ tabId }, "Target.getTargetInfo");
		if (again) await unfocus(tabId);
		tabs.set(tabId, room);
		away.delete(tabId);
		await awake(tabId);
		return targetInfo;
	} catch {
		await chrome.debugger.detach({ tabId }).catch(() => {});
		return undefined;
	}
}

/**
 * A tab that is not in front is hidden: its page stops drawing, and a click that waits for the page
 * to hold still waits for ever. With this the page stays awake behind the owner's own tab, so the
 * agent works without taking the front.
 */
const awake = (tabId) => chrome.debugger.sendCommand({ tabId }, "Emulation.setFocusEmulationEnabled", { enabled: true }).catch(() => {});

/** What needs the field it is meant for to have the focus. */
const KEYS = /^Input\.(insertText|dispatchKeyEvent|imeSetComposition)$/;

/**
 * Before the page is woken again (`awake` gives it the focus back): a field that still has it would call the other extension's
 * menu once more, and Chrome would take the tab again, and so on for ever.
 */
async function unfocus(tabId) {
	const had = await inWorld(tabId, `(() => {
		let e = document.activeElement;
		for (let inner; (inner = e?.shadowRoot?.activeElement ?? sameOrigin(e)?.activeElement); ) e = inner;
		function sameOrigin(f) { try { return f?.contentDocument; } catch {} }
		globalThis.pineField = undefined;
		if (!e || e === e.ownerDocument.body || e === e.ownerDocument.documentElement) return false;
		globalThis.pineField = e;
		e.blur();
		return true;
	})()`).catch(() => false);
	if (had) blurred.add(tabId);
	else blurred.delete(tabId);
}

async function refocus(tabId) {
	blurred.delete(tabId);
	// Not where the page or the agent chose another field meanwhile.
	await inWorld(tabId, `(() => {
		const e = globalThis.pineField;
		const now = e?.ownerDocument.activeElement;
		if (e?.isConnected && (!now || now === e.ownerDocument.body)) e.focus({ preventScroll: true });
	})()`).catch(() => {});
}

/** Chrome took a tab. The host is told, and the tab comes back as soon as Chrome lets it. */
async function pause(tabId, room) {
	const kept = await chrome.tabs.get(tabId).catch(() => undefined);
	if (!holds || !kept || kept.groupId !== (await groupOf(room))) return gone(tabId);
	if (!tabs.delete(tabId)) return;
	away.set(tabId, room);
	worlds.delete(tabId);
	drawing.delete(tabId);
	send({ ev: "away", tabId });
	// Whether the agent brought this about just now, and not the owner's own hand in the same tab.
	const agents = (glowing.get(tabId) ?? 0) > Date.now();
	let front;
	for (let wait = 50, n = 0; away.get(tabId) === room && rooms.has(room); wait = Math.min(wait * 1.5, 1000), n++) {
		await new Promise((r) => setTimeout(r, wait));
		if (away.get(tabId) !== room || !rooms.has(room)) break;
		// Behind another tab the page has lost the focus with the debugger, and such a menu closes. In front it stays.
		if (n === 3 && agents) front = await stepBack(tabId);
		if (n === 8) await front?.();
		const targetInfo = await attach(tabId, room);
		if (!targetInfo) {
			// A panel that waits for the owner ("Save this login?") is no menu: it stays, also when the page is loaded again.
			if (n === 9 && agents && (await goOnInCopy(tabId, room))) return;
			continue;
		}
		await front?.();
		// Dragged out or closed while it was attached to.
		if (tabs.get(tabId) === room) send({ ev: "back", tabId, targetInfo });
		return;
	}
	await front?.();
}

/**
 * The agent goes on in a copy of the tab, which Chrome makes with the page's address, history and session. The one with the
 * panel stays as it is for the owner to answer, and is closed with the agent's other tabs if it was one of them.
 */
async function goOnInCopy(tabId, room) {
	const tab = await chrome.tabs.get(tabId).catch(() => undefined);
	const before = copies.get(tabId) ?? 0;
	if (!tab || before >= MAX_COPIES) return false;
	const [front] = await chrome.tabs.query({ windowId: tab.windowId, active: true });
	const copy = await chrome.tabs.duplicate(tabId).catch(() => undefined);
	if (!copy) return false;
	pending.add(copy.id);
	try {
		// Chrome puts a copy in front. The owner keeps what they were looking at.
		if (front && front.id !== tabId) await chrome.tabs.update(front.id, { active: true }).catch(() => {});
		const groupId = await groupOf(room);
		if (groupId !== undefined && copy.groupId !== groupId) await chrome.tabs.group({ tabIds: [copy.id], groupId });
		mine[copy.id] = room;
		copies.set(copy.id, before + 1);
		const targetInfo = away.get(tabId) === room && rooms.has(room) ? await attach(copy.id, room) : undefined;
		if (!targetInfo) {
			delete mine[copy.id];
			await chrome.tabs.remove(copy.id).catch(() => {});
			return false;
		}
		send({ ev: "joined", room, tabId: copy.id, targetInfo });
		// The browser server takes a moment to know the new one. Without any tab left it would open an empty one.
		await new Promise((r) => setTimeout(r, 1000));
		const own = mine[tabId];
		gone(tabId);
		if (own !== undefined) mine[tabId] = own;
		save();
		return true;
	} finally {
		pending.delete(copy.id);
	}
}

/** Puts another tab in front for a moment, if this one is. Answers how to put it back, which it does once, and not where the owner went elsewhere. */
async function stepBack(tabId) {
	const tab = await chrome.tabs.get(tabId).catch(() => undefined);
	if (!tab?.active) return undefined;
	const beside = (await chrome.tabs.query({ windowId: tab.windowId })).filter((t) => t.id !== tabId);
	const near = beside.sort((a, b) => Math.abs(a.index - tab.index) - Math.abs(b.index - tab.index))[0];
	const other = near ?? (await chrome.tabs.create({ windowId: tab.windowId, url: "about:blank", active: false }).catch(() => undefined));
	if (!other || !(await chrome.tabs.update(other.id, { active: true }).catch(() => undefined))) return undefined;
	let done = false;
	return async () => {
		if (done) return;
		done = true;
		const now = await chrome.tabs.get(other.id).catch(() => undefined);
		if (now?.active) await chrome.tabs.update(tabId, { active: true }).catch(() => {});
		if (!near) await chrome.tabs.remove(other.id).catch(() => {});
	};
}

/** A conversation's browser is here from now on: every tab of its group is its agent's. */
async function enter(room, title) {
	rooms.set(room, { title });
	const found = [];
	for (const groupId of await groupsOf(room)) {
		for (const tab of await chrome.tabs.query({ groupId })) {
			const targetInfo = await attach(tab.id, room);
			if (targetInfo) found.push({ tabId: tab.id, targetInfo });
		}
	}
	return found;
}

/** A normal browser window to open a tab in, or undefined when none exists. */
async function normalWindowId() {
	const focused = await chrome.windows.getLastFocused({ windowTypes: ["normal"] }).catch(() => undefined);
	if (focused?.type === "normal") return focused.id;
	const all = await chrome.windows.getAll({ windowTypes: ["normal"] }).catch(() => []);
	return all.find((w) => w.type === "normal")?.id;
}

/**
 * Adds a tab to a group (creating one when groupId is undefined). Chrome can reject tabs.group
 * with "Tabs can only be moved to and from normal windows." on a window that has never been
 * focused or is still activating; focus the window and retry once.
 */
async function groupTab(tabId, groupId, windowId) {
	const opts = groupId === undefined ? { tabIds: [tabId], createProperties: { windowId } } : { tabIds: [tabId], groupId };
	try {
		return await chrome.tabs.group(opts);
	} catch (e) {
		if (!/normal windows/i.test(text(e))) throw e;
		await chrome.windows.update(windowId, { focused: true }).catch(() => {});
		await new Promise((r) => setTimeout(r, 150));
		return await chrome.tabs.group(opts);
	}
}

/** A new tab in the conversation's group, which is made with its first tab. Never in front unless a new window is opened. */
async function open(room, title, url, newWindow = false) {
	const existing = await groupsOf(room);
	let groupId = newWindow ? undefined : existing[0];
	let windowId;
	if (groupId !== undefined) windowId = (await chrome.tabGroups.get(groupId)).windowId;
	else if (!newWindow) windowId = await normalWindowId();
	let tab;
	if (windowId === undefined) {
		// Either a dedicated foreground window was requested, or no normal window exists at all (on a Mac, after the last one was closed).
		// Always focus a newly created window: Chrome rejects chrome.tabs.group() on a focused:false window until it has been activated.
		const created = await chrome.windows.create({ url: "about:blank", type: "normal", focused: true });
		windowId = created.id;
		tab = created.tabs?.[0] ?? (await chrome.tabs.query({ windowId }))[0] ?? (await chrome.tabs.create({ windowId, url: "about:blank", active: false }));
	} else tab = await chrome.tabs.create({ windowId, url: "about:blank", active: false });
	pending.add(tab.id);
	try {
		if (groupId === undefined) {
			groupId = await groupTab(tab.id, undefined, windowId);
			await chrome.tabGroups.update(groupId, { title, color: COLOR });
			groups[room] = [...existing, groupId];
		} else await groupTab(tab.id, groupId, windowId);
		mine[tab.id] = room;
		save();
		const targetInfo = await attach(tab.id, room);
		if (!targetInfo) throw new Error("the browser did not let pine use the new tab");
		if (url !== "about:blank" && /^https?:/i.test(url)) await chrome.tabs.update(tab.id, { url });
		return { tabId: tab.id, targetInfo };
	} catch (e) {
		delete mine[tab.id];
		if (groupId !== undefined && !existing.includes(groupId)) {
			const rest = rawGroupIds(groups[room]).filter((id) => id !== groupId);
			if (rest.length) groups[room] = rest;
			else delete groups[room];
			save();
		}
		await chrome.tabs.remove(tab.id).catch(() => {});
		throw e;
	} finally {
		pending.delete(tab.id);
	}
}

async function close(tabId) {
	if (!tabs.has(tabId) && !away.has(tabId)) throw new Error("No tab with given id");
	tabs.delete(tabId);
	away.delete(tabId);
	delete mine[tabId];
	save();
	await chrome.tabs.remove(tabId).catch(() => {});
	return {};
}

/** A conversation's browser is here no longer (it rests, or pine stopped). Its group and every tab stay; nobody is attached. */
async function leave(room) {
	rooms.delete(room);
	for (const [tabId, of] of [...away]) if (of === room) away.delete(tabId);
	for (const [tabId, of] of [...tabs]) {
		if (of !== room) continue;
		await clearOverlay(tabId);
		tabs.delete(tabId);
		await chrome.debugger.detach({ tabId }).catch(() => {});
	}
	return {};
}

/** The agent is done with its browser here: the tabs pine opened for this conversation are closed. The owner's stay. */
async function clear(room) {
	const gids = new Set(await groupsOf(room));
	for (const [id, of] of Object.entries(mine)) {
		if (of !== room) continue;
		const tabId = Number(id);
		delete mine[id];
		gone(tabId);
		const tab = await chrome.tabs.get(tabId).catch(() => undefined);
		if (tab && gids.has(tab.groupId)) {
			await chrome.tabs.remove(tabId).catch(() => {});
		}
	}
	save();
	return {};
}

/** pine is gone: nothing stays attached. The groups and their tabs stay as they are. */
async function releaseAll() {
	rooms.clear();
	away.clear();
	for (const tabId of [...tabs.keys()]) {
		await clearOverlay(tabId);
		tabs.delete(tabId);
		await chrome.debugger.detach({ tabId }).catch(() => {});
	}
}

/** A tab is no longer pine's. */
function gone(tabId) {
	glowing.delete(tabId);
	worlds.delete(tabId);
	drawing.delete(tabId);
	if (mine[tabId] !== undefined) {
		delete mine[tabId];
		save();
	}
	blurred.delete(tabId);
	const was = away.delete(tabId);
	if (tabs.delete(tabId) || was) send({ ev: "gone", tabId });
}

chrome.debugger.onEvent.addListener((source, method, params) => {
	if (source.tabId === undefined || !tabs.has(source.tabId)) return;
	// A page from another site is another process: it is kept awake like the one before it.
	if (!source.sessionId && method === "Page.frameNavigated" && !params?.frame?.parentId) {
		blurred.delete(source.tabId);
		copies.delete(source.tabId);
		worlds.delete(source.tabId);
		void awake(source.tabId);
		if ((glowing.get(source.tabId) ?? 0) > Date.now()) steer(source.tabId);
	}
	// The pointer's own world is this worker's business alone: the host hears of what the page has without pine.
	if (method === "Runtime.executionContextCreated" && params?.context?.name === WORLD) return;
	send({ ev: "cdp", tabId: source.tabId, ...(source.sessionId ? { sessionId: source.sessionId } : {}), method, params });
});

chrome.debugger.onDetach.addListener((source, reason) => {
	if (source.tabId === undefined || source.sessionId || !tabs.has(source.tabId)) return;
	if (reason === "target_closed") return void pause(source.tabId, tabs.get(source.tabId));
	gone(source.tabId);
	// The owner pressed Cancel on Chrome's bar: the tab is theirs alone again, and says so by leaving the group.
	if (reason === "canceled_by_user") void chrome.tabs.ungroup(source.tabId).catch(() => {});
});

chrome.tabs.onRemoved.addListener((tabId) => {
	copies.delete(tabId);
	gone(tabId);
});

// The owner drags a tab into a conversation's group, or out of it.
chrome.tabs.onUpdated.addListener(async (tabId, change) => {
	if (change.groupId === undefined || pending.has(tabId)) return;
	await ready;
	const room = roomOfGroup(change.groupId);
	const was = tabs.get(tabId) ?? away.get(tabId);
	if (was !== undefined && was !== room) {
		gone(tabId);
		await chrome.debugger.detach({ tabId }).catch(() => {});
	} else if (mine[tabId] !== undefined && mine[tabId] !== room) {
		delete mine[tabId];
		save();
	}
	if (room === undefined || !rooms.has(room) || tabs.has(tabId) || away.has(tabId)) return;
	const targetInfo = await attach(tabId, room);
	if (targetInfo) send({ ev: "joined", room, tabId, targetInfo });
});

chrome.tabGroups.onRemoved.addListener(async (group) => {
	await ready;
	const room = roomOfGroup(group.id);
	if (room === undefined) return;
	const rest = rawGroupIds(groups[room]).filter((id) => id !== group.id);
	if (rest.length) groups[room] = rest;
	else delete groups[room];
	save();
});

// ---- the pointer & steering glow ---------------------------------------------------------------

/** The world the overlay is drawn in: apart from the page's own scripts, and from the ones the agent's browser server runs there. */
const WORLD = "pine-pointer";
/** CDP methods that actively steer a page (takeover & input, not read-only snapshots or screenshots). */
const STEER = /^(Input\.(dispatchMouseEvent|dispatchKeyEvent|dispatchTouchEvent|insertText)|Emulation\.setPageScaleFactor|Page\.(navigate|navigateToHistoryEntry|reload|handleJavaScriptDialog))$/;
/** How long the pmndre green viewport glow lingers after the last steering command, in milliseconds. */
const GLOW_MS = 5500;
/** tabId -> that world in the page the tab shows now. */
const worlds = new Map();
/** tabId -> the drawing under way: one after the other, so that the pointer and glow end where the last event put them. */
const drawing = new Map();
/** tabId -> epoch ms until which the glow stays active across navigations. */
const glowing = new Map();

function queueOverlay(tabId, args) {
	const encoded = args.map((value) => ({ value }));
	const next = (drawing.get(tabId) ?? Promise.resolve()).then(() => draw(tabId, encoded)).catch(() => {});
	drawing.set(tabId, next);
	return next;
}

/**
 * Lights up the pmndre green (#5de4c7) viewport glow and, for mouse events, moves the agent's pointer.
 * Drawn through the debugger the tab is attached to already, so the extension needs no access to sites of its own.
 */
function steer(tabId, mouse) {
	glowing.set(tabId, Date.now() + GLOW_MS);
	const hasMouse = mouse && typeof mouse.x === "number" && typeof mouse.y === "number" && /^mouse(Moved|Pressed)$/.test(String(mouse.type));
	void queueOverlay(tabId, [GLOW_MS, null, hasMouse ? mouse.x : null, hasMouse ? mouse.y : null, hasMouse ? mouse.type === "mousePressed" : null]);
}

/** Temporarily hides the overlay during Page.captureScreenshot so screenshots never show the glow or pointer. */
function maskOverlay(tabId, hidden) {
	return queueOverlay(tabId, [null, hidden, null, null, null]);
}

async function clearOverlay(tabId) {
	glowing.delete(tabId);
	if (worlds.has(tabId)) await queueOverlay(tabId, [0, null, null, null, null]);
	worlds.delete(tabId);
	drawing.delete(tabId);
}

async function draw(tabId, args) {
	if (!tabs.has(tabId)) return;
	const call = (executionContextId) => chrome.debugger.sendCommand({ tabId }, "Runtime.callFunctionOn", { functionDeclaration: PAINT, executionContextId, arguments: args, silent: true });
	const known = worlds.get(tabId);
	if (known !== undefined) {
		try {
			return await call(known);
		} catch {
			// The tab shows another page now: the world went with the one before.
		}
	}
	const { frameTree } = await chrome.debugger.sendCommand({ tabId }, "Page.getFrameTree");
	const { executionContextId } = await chrome.debugger.sendCommand({ tabId }, "Page.createIsolatedWorld", { frameId: frameTree.frame.id, worldName: WORLD });
	worlds.set(tabId, executionContextId);
	await call(executionContextId);
}

/** Runs an expression in that world of the page's. */
async function inWorld(tabId, expression) {
	const { frameTree } = await chrome.debugger.sendCommand({ tabId }, "Page.getFrameTree");
	const { executionContextId: contextId } = await chrome.debugger.sendCommand({ tabId }, "Page.createIsolatedWorld", { frameId: frameTree.frame.id, worldName: WORLD });
	return (await chrome.debugger.sendCommand({ tabId }, "Runtime.evaluate", { expression, contextId, returnByValue: true })).result?.value;
}

/**
 * Runs in the page, in a world of its own (WORLD). The glow and pointer are pictures and nothing else:
 * they take no click, are no part of what the agent reads of the page, and fade when nothing moves.
 */
function paint(glowMs, mask, x, y, pressed) {
	const SVG = "http://www.w3.org/2000/svg";
	let c = globalThis.pinePointer;
	if (typeof mask === "boolean") {
		if (c && c.host.isConnected) c.host.style.visibility = mask ? "hidden" : "";
		return;
	}
	if (!c || !c.host.isConnected) {
		if (glowMs === 0 && typeof x !== "number") return;
		const host = document.createElement("div");
		host.setAttribute("aria-hidden", "true");
		host.style.cssText = "all:initial;position:fixed;left:0;top:0;width:0;height:0;z-index:2147483647;pointer-events:none";
		const root = host.attachShadow({ mode: "closed" });
		// A style sheet made in script: a page's own policy may forbid a style element, and has no say over this.
		const sheet = new CSSStyleSheet();
		sheet.replaceSync(
			"@keyframes pine-pulse{0%,100%{opacity:1}50%{opacity:.72}}" +
				".g{position:fixed;inset:0;pointer-events:none;box-sizing:border-box;border:2.5px solid rgba(93,228,199,.92);box-shadow:inset 0 0 12px 2px rgba(93,228,199,.45),inset 0 0 36px 8px rgba(93,228,199,.22);opacity:0;transition:opacity 240ms ease}" +
				".g.on{opacity:1;animation:pine-pulse 2.2s ease-in-out infinite}" +
				".p{position:fixed;left:0;top:0;opacity:0;transition:transform 160ms cubic-bezier(.2,.8,.2,1),opacity 300ms;will-change:transform;pointer-events:none;filter:drop-shadow(0 1px 2px rgba(0,0,0,.35))}" +
				".n{position:absolute;left:14px;top:16px;padding:1px 6px;border-radius:8px;background:#1b1e28;color:#5de4c7;border:1px solid rgba(93,228,199,.6);font:600 11px/16px system-ui,sans-serif;white-space:nowrap}" +
				".r{position:fixed;left:0;top:0;width:28px;height:28px;margin:-14px 0 0 -14px;border-radius:50%;border:2px solid #5de4c7;opacity:0;pointer-events:none}",
		);
		root.adoptedStyleSheets = [sheet];
		const glow = document.createElement("div");
		glow.className = "g";
		const el = document.createElement("div");
		el.className = "p";
		const svg = document.createElementNS(SVG, "svg");
		svg.setAttribute("width", "18");
		svg.setAttribute("height", "22");
		svg.setAttribute("viewBox", "0 0 18 22");
		const arrow = document.createElementNS(SVG, "path");
		arrow.setAttribute("d", "M1.5 1.5v16l4.3-3.9 2.9 6.4 2.7-1.2-2.9-6.3h5.9z");
		arrow.setAttribute("fill", "#5de4c7");
		arrow.setAttribute("stroke", "#1b1e28");
		arrow.setAttribute("stroke-width", "1.5");
		arrow.setAttribute("stroke-linejoin", "round");
		svg.append(arrow);
		const name = document.createElement("span");
		name.className = "n";
		name.textContent = "pine";
		el.append(svg, name);
		const ring = document.createElement("div");
		ring.className = "r";
		root.append(glow, el, ring);
		document.documentElement.append(host);
		c = globalThis.pinePointer = { host, glow, el, ring, timer: 0, glowTimer: 0 };
	}
	if (typeof glowMs === "number") {
		clearTimeout(c.glowTimer);
		if (glowMs <= 0) {
			c.glow.classList.remove("on");
			c.el.style.opacity = "0";
		} else {
			c.glow.classList.add("on");
			c.glowTimer = setTimeout(() => c.glow.classList.remove("on"), glowMs);
		}
	}
	if (typeof x === "number" && typeof y === "number") {
		c.el.style.transform = `translate(${x}px,${y}px)`;
		c.el.style.opacity = "1";
		if (pressed) {
			c.ring.style.transform = `translate(${x}px,${y}px)`;
			c.ring.animate([{ opacity: 0.9, scale: "0.3" }, { opacity: 0, scale: "1.4" }], { duration: 420, easing: "ease-out" });
		}
		clearTimeout(c.timer);
		c.timer = setTimeout(() => (c.el.style.opacity = "0"), 5000);
	}
}

const PAINT = paint.toString();

// ---- what the popup asks -----------------------------------------------------------------------

chrome.runtime.onMessage.addListener((m, _sender, reply) => {
	if (m?.ask === "connect") connect();
	if (m?.ask !== "state" && m?.ask !== "connect") return;
	void ready.then(async () => {
		const list = [];
		for (const room of Object.keys(groups)) {
			for (const groupId of await groupsOf(room)) {
				const group = await chrome.tabGroups.get(groupId).catch(() => undefined);
				const inGroup = await chrome.tabs.query({ groupId }).catch(() => []);
				list.push({ title: group?.title || "pine", tabs: inGroup.length, working: rooms.has(room) });
			}
		}
		reply({ connected, why, groups: list });
	});
	return true;
});

// ---- staying connected -------------------------------------------------------------------------

// pine may start after the browser did: look again now and then. An open port keeps this worker awake.
chrome.alarms.create("pine", { periodInMinutes: 0.5 });
chrome.alarms.onAlarm.addListener((alarm) => alarm.name === "pine" && connect());
chrome.runtime.onStartup.addListener(connect);
chrome.runtime.onInstalled.addListener(connect);
connect();
