// Data sanitization and IPC validation invariants for window state (electron/window-layout.ts).
import assert from "node:assert/strict";
import { test } from "node:test";
import {
	cleanActiveTabRef,
	cleanBounds,
	cleanCodeDock,
	cleanDockItem,
	cleanEnvSidebar,
	cleanEnvSidebars,
	cleanNewWindowOptions,
	cleanTabDrag,
	cleanTabDragEnd,
	cleanTabs,
	cleanWindowLayout,
	cleanWindows,
	fitBounds,
	MAX_WINDOWS,
	sidebarOf,
	withEnvSidebar,
} from "../electron/window-layout.ts";
import * as dock from "../src/dock.ts";
import { defaultCodeDock, focusCodeTab, mergeCodeGroup, resizeCodeDock, resolveCodeDock, restoreCodeDock, splitCodeTab } from "../src/code-dock.ts";

test("cleanBounds validates dimensions, rounds finite numbers, and drops invalid coordinates", () => {
	assert.equal(cleanBounds(null), undefined);
	assert.equal(cleanBounds("nope"), undefined);
	assert.equal(cleanBounds({ width: 300, height: 400 }), undefined);
	assert.equal(cleanBounds({ width: 400, height: 200 }), undefined);
	assert.equal(cleanBounds({ width: Number.NaN, height: 500 }), undefined);
	assert.deepEqual(cleanBounds({ width: 1280.4, height: 820.6 }), { width: 1280, height: 821 });
	assert.deepEqual(cleanBounds({ x: -120.4, y: 40.6, width: 800, height: 600 }), { x: -120, y: 41, width: 800, height: 600 });
	assert.deepEqual(cleanBounds({ x: "bad", y: Number.POSITIVE_INFINITY, width: 500, height: 400 }), { width: 500, height: 400 });
});

test("cleanTabs drops invalid entries, deduplicates by agent:session, and caps at 50", () => {
	assert.deepEqual(cleanTabs(null), []);
	assert.deepEqual(
		cleanTabs([
			null,
			{ agent: "", session: "main" },
			{ agent: "main", session: "" },
			{ agent: "main", session: "main" },
			{ agent: "main", session: "main" },
			{ agent: "scout", session: "s1" },
		]),
		[
			{ agent: "main", session: "main" },
			{ agent: "scout", session: "s1" },
		],
	);
	const many = Array.from({ length: 60 }, (_, i) => ({ agent: "a", session: `s${i}` }));
	assert.equal(cleanTabs(many).length, 50);
});

test("cleanWindowLayout sanitizes defaults, clamps active index, filters bad fields, and validates dock trees", () => {
	assert.equal(cleanWindowLayout(null), undefined);
	assert.equal(cleanWindowLayout({ tabs: [{ agent: "a", session: "b" }], active: -3 })?.active, 0);
	assert.equal(cleanWindowLayout({ tabs: [{ agent: "a", session: "b" }], active: 99 })?.active, 0);
	assert.equal(cleanWindowLayout({ tabs: [{ agent: "a", session: "b" }], active: 1.5 })?.active, 0);

	const cleaned = cleanWindowLayout({
		host: "box",
		tabs: [{ agent: "main", session: "main" }, { agent: "scout", session: "main" }],
		active: 99,
		order: ["view", "invalid", "code", "view"],
		widths: { sidebar: 260, code: 10 },
		folded: ["g1", "", "g1", "x".repeat(401), "g2"],
		dock: {
			kind: "split",
			dir: "row",
			sizes: [3, 1, "x"],
			children: [
				{ kind: "group", items: [{ agent: "main", session: "main" }, { agent: "", session: "x" }, "terminal", { agent: "scout", session: "s1" }], front: 2 },
				{ kind: "group", items: ["code"] },
				{ kind: "nonsense" },
			],
		},
	});
	assert.equal(cleaned?.active, 1);
	assert.deepEqual(cleaned?.order, ["view", "code"]);
	assert.deepEqual(cleaned?.widths, { sidebar: 260 });
	assert.deepEqual(cleaned?.folded, ["g1", "g2"]);
	assert.deepEqual(cleaned?.dock, {
		kind: "split",
		dir: "row",
		sizes: [0.75, 0.25],
		children: [
			{ kind: "group", items: [{ agent: "main", session: "main" }, { agent: "scout", session: "s1" }] },
			{ kind: "group", items: ["code"] },
		],
	});
	assert.equal(cleanWindowLayout({ tabs: [], dock: { kind: "split", dir: "row", sizes: [], children: [] } })?.dock, undefined);
	assert.equal(cleanWindowLayout({ tabs: [], dock: "row" })?.dock, undefined);
});

test("cleanWindows falls back unknown hosts to local and enforces the window cap", () => {
	assert.deepEqual(cleanWindows("not-an-array", []), []);
	const cleaned = cleanWindows(
		[
			null,
			{ host: "known-box", bounds: { x: 10, y: 20, width: 1000, height: 700 }, layout: { host: "known-box", tabs: [{ agent: "main", session: "main" }], active: 0 } },
			{ host: "removed-box", bounds: { x: 50, y: 60, width: 900, height: 600 }, layout: { host: "removed-box", tabs: [{ agent: "remote", session: "s1" }], active: 0, noTab: true } },
		],
		["known-box"],
	);
	assert.equal(cleaned.length, 2);
	assert.equal(cleaned[0].host, "known-box");
	assert.deepEqual(cleaned[0].layout?.tabs, [{ agent: "main", session: "main" }]);
	assert.equal(cleaned[1].host, undefined);
	assert.equal(cleaned[1].layout?.host, undefined);
	assert.deepEqual(cleaned[1].layout?.tabs, []);
	assert.equal(cleaned[1].layout?.noTab, false);

	const many = Array.from({ length: MAX_WINDOWS + 5 }, (_, i) => ({ bounds: { x: i * 10, y: i * 10, width: 800, height: 600 } }));
	assert.equal(cleanWindows(many, []).length, MAX_WINDOWS);
});

test("cleanNewWindowOptions, cleanTabDrag, and cleanTabDragEnd sanitize IPC payloads", () => {
	assert.equal(cleanNewWindowOptions(undefined), undefined);
	assert.equal(cleanNewWindowOptions({}), undefined);
	assert.equal(cleanNewWindowOptions({ host: "" }), undefined);
	assert.equal(cleanNewWindowOptions({ tab: { agent: "", session: "s1" } }), undefined);
	assert.deepEqual(cleanNewWindowOptions({ host: "box", tab: { agent: "main", session: "s1" }, moveFrom: true }), {
		host: "box",
		tab: { agent: "main", session: "s1" },
		moveFrom: true,
	});

	const attachments = Array.from({ length: 60 }, (_, i) => ({ name: `f${i}.txt`, size: i + 1, data: "abc" }));
	const quotes = [
		{ id: 1, tab: "main:main", text: "ok", source: { task: 4, part: "answer" as const } },
		{ id: 2, tab: "main:main", text: "bad", source: { task: 0, part: "answer" as const } },
		...Array.from({ length: 25 }, (_, i) => ({ id: i + 10, tab: "main:main", text: `q${i}`, source: { task: i + 1, part: "prompt" as const } })),
	];
	const res = cleanNewWindowOptions({ draft: { draft: "hello", attachments: [{ name: "bad", size: -1, data: "x" }, ...attachments], quotes } });
	assert.equal(res?.draft?.attachments.length, 50);
	assert.equal(res?.draft?.quotes?.length, 20);
	assert.ok(!res?.draft?.quotes?.some((q) => q.text === "bad"));
	assert.equal(cleanNewWindowOptions({ draft: { draft: 42, attachments: [] } }), undefined);

	assert.equal(cleanTabDrag(null), undefined);
	assert.equal(cleanTabDrag({ tab: { agent: "", session: "s" } }), undefined);
	assert.deepEqual(cleanTabDrag({ tab: { agent: "scout", session: "s1", extra: 1 }, draft: { draft: 5 } }), { tab: { agent: "scout", session: "s1" } });
	assert.deepEqual(cleanTabDragEnd({ outside: "yes", alone: 1 }), { outside: false, alone: false });
	assert.deepEqual(cleanTabDragEnd({ outside: true, alone: true, x: 10.6, y: -4 }), { outside: true, alone: true, x: 11, y: -4 });
	assert.deepEqual(cleanTabDragEnd({ outside: true, x: Infinity, y: 1 }), { outside: true, alone: false });
});

test("cleanWindowLayout keeps lens and per-agent grouped, sorted, and filtered views and drops invalid keys", () => {
	const cleaned = cleanWindowLayout({
		tabs: [],
		lens: "search" as unknown as "all",
		grouped: {
			all: "folder,time",
			"all:dev": "agent,folder,time",
			"automations:main": "none",
			work: "kind,agent",
			"bad:dev": "folder",
			"all:": "folder",
			[`all:${"a".repeat(61)}`]: "folder",
			search: "none",
			automations: "a,b,c,d,e",
		},
		sorted: { all: "name:up", "all:dev": "active,last:down", "other:dev": "name:up" },
		filtered: { all: ["unread"], "all:dev": ["working", "pinned"], "bad:x": ["unread"], "all:": ["unread"] },
	});
	assert.equal(cleaned?.lens, undefined);
	assert.deepEqual(cleaned?.grouped, { all: "folder,time", "all:dev": "agent,folder,time", "automations:main": "none", work: "kind,agent" });
	assert.deepEqual(cleaned?.sorted, { all: "name:up", "all:dev": "active,last:down" });
	assert.deepEqual(cleaned?.filtered, { all: ["unread"], "all:dev": ["working", "pinned"] });
});

test("cleanBounds keeps maximized/fullScreen flags and fitBounds clamps off-screen windows", () => {
	assert.deepEqual(cleanBounds({ x: 10, y: 20, width: 1000, height: 700, maximized: true }), { x: 10, y: 20, width: 1000, height: 700, maximized: true });
	assert.deepEqual(cleanBounds({ x: 10, y: 20, width: 1000, height: 700, fullScreen: true, maximized: "yes" }), { x: 10, y: 20, width: 1000, height: 700, fullScreen: true });

	const primary = { x: 0, y: 0, width: 1440, height: 900 };
	const external = { x: 1440, y: 0, width: 1920, height: 1080 };
	// Visible on second monitor: left untouched.
	assert.deepEqual(fitBounds({ x: 1600, y: 100, width: 1000, height: 700 }, [primary, external]), { x: 1600, y: 100, width: 1000, height: 700 });
	// External monitor unplugged: clamped into primary workArea while preserving flags.
	assert.deepEqual(fitBounds({ x: 2000, y: 1200, width: 1600, height: 1000, maximized: true }, [primary]), { x: 0, y: 0, width: 1440, height: 900, maximized: true });
});

test("cleanWindowLayout persists non-chat dock items, activeItem, codeView, codeFiles, settings, and scroll with strict sanitization", () => {
	assert.equal(cleanDockItem("settings"), "settings");
	assert.equal(cleanDockItem("files"), "files");
	assert.equal(cleanDockItem("events"), "events");
	assert.equal(cleanDockItem("manual"), "manual");
	assert.equal(cleanDockItem("unknown"), undefined);
	assert.equal(cleanActiveTabRef("code"), undefined);
	assert.equal(cleanActiveTabRef("settings"), "settings");
	assert.deepEqual(cleanActiveTabRef({ agent: "dev", session: "s1" }), { agent: "dev", session: "s1" });

	const cleaned = cleanWindowLayout({
		tabs: [{ agent: "main", session: "main" }],
		active: 0,
		activeItem: "settings",
		code: true,
		codeView: "terminal",
		codeFiles: { "main:main": "src/app.ts", home: "AGENTS.md", bad: "a\0b", "": "x", toolong: "x".repeat(401) },
		settings: { section: "agents", agent: "dev" },
		scroll: { sidebar: 120.4, "chat:main:main": 450, "file:main:main:src/app.ts": 88, zero: 0, neg: -10, huge: 99_999_999, "bad\0": 50 },
		dock: {
			kind: "split",
			dir: "row",
			sizes: [0.6, 0.4],
			children: [
				{ kind: "group", items: [{ agent: "main", session: "main" }, "settings", "files"], front: 1 },
				{ kind: "group", items: ["events", "manual", "code"], front: 0 },
			],
		},
	});
	assert.equal(cleaned?.activeItem, "settings");
	assert.equal(cleaned?.codeView, "terminal");
	assert.deepEqual(cleaned?.codeFiles, { "main:main": "src/app.ts", home: "AGENTS.md" });
	assert.deepEqual(cleaned?.settings, { section: "agents", agent: "dev" });
	assert.deepEqual(cleaned?.scroll, { sidebar: 120, "chat:main:main": 450, "file:main:main:src/app.ts": 88 });
	assert.deepEqual(cleaned?.dock, {
		kind: "split",
		dir: "row",
		sizes: [0.6, 0.4],
		children: [
			{ kind: "group", items: [{ agent: "main", session: "main" }, "settings", "files"], front: 1 },
			{ kind: "group", items: ["events", "manual", "code"], front: 0 },
		],
	});

	// Invalid codeView and settings are dropped.
	const bad = cleanWindowLayout({ tabs: [], codeView: "nope", settings: { section: "BAD SECTION!", agent: "x".repeat(61) } });
	assert.equal(bad?.codeView, undefined);
	assert.equal(bad?.settings, undefined);

	// Unknown host strips host-specific tabs, dock, codeFiles, settings.agent, and scroll, while keeping chrome.
	const [stripped] = cleanWindows(
		[
			{
				host: "gone-box",
				layout: {
					host: "gone-box",
					tabs: [{ agent: "dev", session: "main" }],
					active: 0,
					activeItem: { agent: "dev", session: "main" },
					codeView: "changes",
					codeFiles: { "dev:main": "README.md" },
					settings: { section: "agents", agent: "dev" },
					scroll: { sidebar: 200, "chat:dev:main": 300 },
					dock: { kind: "group", items: [{ agent: "dev", session: "main" }, "settings"] },
				},
			},
		],
		[],
	);
	assert.equal(stripped.host, undefined);
	assert.equal(stripped.layout?.activeItem, undefined);
	assert.equal(stripped.layout?.dock, undefined);
	assert.equal(stripped.layout?.codeFiles, undefined);
	assert.equal(stripped.layout?.scroll, undefined);
	assert.deepEqual(stripped.layout?.settings, { section: "agents" });
	assert.equal(stripped.layout?.codeView, "changes");
});

test("cleanEnvSidebars, sidebarOf, and withEnvSidebar isolate per-environment sidebar config while keeping window chrome", () => {
	assert.equal(cleanEnvSidebar(null), undefined);
	assert.equal(cleanEnvSidebars("nope", []), undefined);

	const cleaned = cleanEnvSidebars(
		{
			"": {
				lens: "work",
				shown: ["dev", "dev", ""],
				grouped: { all: "time", "all:dev": "agent", "bad:dev": "folder" },
				sorted: { "all:dev": "name:up" },
				filtered: { "all:dev": ["working", "bad!"] },
				folded: ["section:all:agent:main", "section:all:agent:main"],
				pinned: ["project:/tmp/app"],
				named: { "/tmp/app": "App" },
				colored: { "project:/tmp/app": "#46B29D", "agent:dev": "#9c77d4", bad: "red", "null\0key": "#5c8dd6" },
			},
			studio: { lens: "all", folded: [] },
			removed: { lens: "automations", shown: ["ops"], folded: [] },
			"local:/tmp/other-home": { shown: ["dev"], folded: ["g1"] },
		},
		["studio"],
	);
	assert.deepEqual(cleaned, {
		"": {
			lens: "work" as const,
			shown: ["dev"],
			grouped: { all: "time", "all:dev": "agent" },
			sorted: { "all:dev": "name:up" },
			filtered: { "all:dev": ["working"] },
			folded: ["section:all:agent:main"],
			pinned: ["project:/tmp/app"],
			named: { "/tmp/app": "App" },
			colored: { "project:/tmp/app": "#46b29d", "agent:dev": "#9c77d4" },
		},
		studio: { lens: "all" as const, folded: [] },
		"local:/tmp/other-home": { shown: ["dev"], folded: ["g1"] },
	});

	assert.ok(cleaned);
	const localChrome = {
		sidebar: true,
		aside: false,
		view: true,
		codeView: "changes" as const,
		widths: { sidebar: 290, code: 420 },
		...sidebarOf(cleaned[""]),
	};
	// Switching chrome to another environment replaces sidebar fields while keeping window widths and panel state.
	const studioChrome = withEnvSidebar(localChrome, cleaned.studio);
	assert.equal(studioChrome.sidebar, true);
	assert.equal(studioChrome.view, true);
	assert.equal(studioChrome.codeView, "changes");
	assert.deepEqual(studioChrome.widths, { sidebar: 290, code: 420 });
	assert.equal(studioChrome.lens, "all");
	assert.equal(studioChrome.shown, undefined);
	assert.equal(studioChrome.grouped, undefined);
	assert.equal(studioChrome.colored, undefined);
	assert.deepEqual(studioChrome.folded, []);

	// Replacing with no saved sidebar yields fresh sidebar defaults without leaking the previous env.
	const freshChrome = withEnvSidebar(localChrome, undefined);
	assert.deepEqual(freshChrome.widths, { sidebar: 290, code: 420 });
	assert.equal(freshChrome.shown, undefined);
	assert.deepEqual(freshChrome.folded, []);
});

test("cleanCodeDock and code-dock helpers enforce global uniqueness across splits", () => {
	assert.equal(cleanCodeDock(null), undefined);
	assert.equal(cleanCodeDock({ kind: "group", items: ["not-a-tool"] }), undefined);

	// Duplicate tool names across sibling split groups are deduplicated and empty groups collapse.
	const cleaned = cleanCodeDock({
		kind: "split",
		dir: "column",
		sizes: [3, 1, 1],
		children: [
			{ kind: "group", items: ["browser", "files", "bogus"], front: 0 },
			{ kind: "group", items: ["browser", "terminal"], front: 1 },
			{ kind: "group", items: ["terminal"] },
		],
	});
	assert.equal(cleaned?.kind, "split");
	assert.equal(cleaned.dir, "column");
	assert.deepEqual(cleaned.children, [
		{ kind: "group", items: ["browser", "files"], front: 0 },
		{ kind: "group", items: ["terminal"] },
	]);
	assert.ok(Math.abs(cleaned.sizes[0] - 0.75) < 1e-9);
	assert.ok(Math.abs(cleaned.sizes[1] - 0.25) < 1e-9);

	// Splitting moves the tool rather than duplicating it, and focusing keeps it in its split group.
	const base = defaultCodeDock("browser");
	const g0 = dock.groupsOf(base)[0];
	const split = splitCodeTab(base, g0.id, "bottom", "terminal");
	const splitGroups = dock.groupsOf(split);
	assert.equal(splitGroups.length, 2);
	assert.deepEqual(splitGroups[1].items, ["terminal"]);
	assert.equal(dock.itemsOf(split).filter((i) => i === "terminal").length, 1);

	const focused = focusCodeTab(split, "terminal");
	assert.equal(dock.groupsOf(focused).length, 2);
	assert.equal(dock.groupHolding(focused, "terminal")?.id, splitGroups[1].id);
	assert.equal(dock.itemsOf(focused).filter((i) => i === "terminal").length, 1);

	// Resolving onto a conversation without terminal hides its group without mutating the saved split.
	const live = resolveCodeDock(split, ["participants", "canvas", "design"], "participants");
	assert.equal(dock.groupsOf(live).length, 1);
	assert.deepEqual(dock.groupsOf(live)[0].items, ["design", "canvas", "participants"].sort((a, b) => ["design", "canvas", "participants"].indexOf(a) - ["design", "canvas", "participants"].indexOf(b)));
	assert.equal(new Set(dock.itemsOf(live)).size, dock.itemsOf(live).length);

	// Merging a split restores all its tools into the surviving group without losing any.
	const merged = mergeCodeGroup(split, splitGroups[1].id);
	assert.equal(dock.groupsOf(merged).length, 1);
	assert.ok(dock.itemsOf(merged).includes("terminal"));
	assert.equal(new Set(dock.itemsOf(merged)).size, dock.itemsOf(merged).length);

	// Restore deduplicates across groups and resizeCodeDock updates split shares cleanly.
	const restored = restoreCodeDock({
		kind: "split",
		dir: "row",
		sizes: [1, 1],
		children: [
			{ kind: "group", items: ["changes", "browser"], front: 0 },
			{ kind: "group", items: ["browser", "terminal"], front: 1 },
		],
	});
	assert.equal(dock.itemsOf(restored).filter((i) => i === "browser").length, 1);
	assert.equal(restored.kind, "split");
	const resized = resizeCodeDock(restored, restored.id, restored.children.map((c) => c.id), [0.3, 0.7]);
	assert.equal(resized.kind, "split");
	assert.ok(Math.abs(resized.sizes[0] - 0.3) < 1e-6);
});
