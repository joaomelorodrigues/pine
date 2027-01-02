import assert from "node:assert/strict";
import path from "node:path";
import { test } from "node:test";
import { chapter, chapters, createManual, loadManual, lookUp, partsOf, pineManual, showRead, showSearch, stem } from "../src/manual.ts";
import { harness, mockMsg } from "./support/harness.ts";

const DOCS = path.resolve(import.meta.dirname, "../docs");

test("manual: a file is cut into a part per heading and a part per row that describes a named thing", () => {
	const parts = partsOf(
		"demo",
		"---\nname: demo\n---\n\n# Demo\n\nIntro.\n\n## Keys\n\n| Key | Default | Meaning |\n|---|---|---|\n| `bashTimeoutSec` | `300` | Longest shell command. |\n| plain | x | not a named thing |\n\n```md\n## not a heading\n```\n\n### Deeper\n\nText.\n\n## Keys\n\nAgain.\n",
	);
	assert.deepEqual(parts.map((p) => [p.id, p.kind, p.path.join(" › ")]), [
		["demo", "section", "Demo"],
		["demo#keys", "section", "Demo › Keys"],
		["demo#keys/bashtimeoutsec", "row", "Demo › Keys › bashTimeoutSec"],
		["demo#deeper", "section", "Demo › Keys › Deeper"],
		["demo#keys-2", "section", "Demo › Keys"],
	]);
	assert.equal(parts[2].text, "`bashTimeoutSec`\nDefault: `300`\nMeaning: Longest shell command.");
	assert.ok(parts[1].text.includes("## not a heading"), "a heading inside a code block is text");
	assert.deepEqual(parts[1].children, ["demo#deeper"]);
	assert.deepEqual(["subscribes", "subscribed", "subscribing", "subscribe"].map(stem), ["subscrib", "subscrib", "subscrib", "subscrib"]);
	assert.deepEqual(["schedules", "scheduled", "scheduling", "policies", "boxes"].map(stem), ["schedul", "schedul", "schedul", "policy", "box"]);
});

test("manual: search finds stable landmark chapters, supports reading, pagination and suggestions", () => {
	const manual = createManual(loadManual(DOCS));
	assert.ok(manual.parts.length > 100, `${manual.parts.length} parts`);

	const top = (q: string, n = 6) => manual.search(q, n).hits.map((h) => h.id);
	const landmarks: Array<[string, RegExp]> = [
		["telegram pairing code", /^source-types#telegram$/],
		["bashTimeoutSec", /^configuration#/],
		["sandbox safe manual auto bypass", /^security($|#)/],
		["clear taint untaint outside content", /^(security|tui)($|#)/],
		["event source subscribe", /^sources($|#)/],
		["schedule cron route", /^events($|#)/],
		["mcp server oauth", /^mcp($|#)/],
		["cleanup workspace trash", /^cleanup($|#)/],
		["ephemeral sessions trash", /^cleanup($|#)/],
		["acp claude code gemini", /^acp($|#)/],
		["opencode model", /^acp($|#)/],
		["delegate subagent", /^agents($|#)/],
		["talk to another thread", /^agents#talking-to-another-conversation$/],
		["ask another conversation", /^agents#talking-to-another-conversation$/],
		["reference another conversation chip", /^(agents|desktop|api)($|#)/],
		["start a new conversation", /^(agents#talking-to-another-conversation|setup#conversations-and-tabs|setup#conversations-collaboration-and-utilities\/start_conversation)$/],
		["create another conversation", /^(agents#talking-to-another-conversation|setup#conversations-and-tabs|setup#conversations-collaboration-and-utilities\/start_conversation)$/],
		["re-enter subagent worktree", /^coding($|#)/],
		["node_modules worktreeinclude", /^coding($|#)/],
		["remove_worktree", /^(coding|setup)($|#)/],
		["desktop app", /^desktop($|#)/],
		["system tray icon linux windows", /^desktop($|#)/],
		["design flyer artboard annotate", /^design($|#)/],
		["design export pdf png", /^design($|#)/],
		["design tokens dtcg oklch figma variables", /^design($|#)/],
		["designDays cleanup", /^(cleanup|configuration)($|#)/],
		["canvas interactive html playground widget", /^canvas($|#)/],
		["window.pine state presence cursors", /^canvas($|#)/],
		["lightbox slideshow filmstrip", /^desktop($|#)/],
		["mermaid flowchart diagram", /^desktop($|#)/],
		["sidebar curved straight flush rail", /^desktop($|#)/],
		["github pr ci branch stack", /^desktop($|#)/],
		["changes since base worktree branch", /^(desktop|coding)($|#)/],
		["events trace causal", /^(api|events)($|#)/],
		["whenBusy steer reply route", /^(events|api|sources)($|#)/],
		["acp local binary", /^(acp|commands)($|#)/],
		["relay loopback tailscale", /^web($|#)/],
		["windows wsl sandbox", /^(security|operations|stack)($|#)/],
		["action classes gate order", /^security($|#)/],
		["saved permissions allowlist denylist", /^security#saved-permissions/],
		["always allow persist approval rule", /^(security|commands|api)($|#)/],
		["hard red lines irreversible sudo force push", /^security($|#)/],
		["cloud metadata imds loopback browser", /^security($|#)/],
		["attach electron remote-debugging-port cdp", /^mcp($|#)/],
		["pine approve --persist", /^commands#/],
		["pine permissions remove allow deny", /^(security|commands)($|#)/],
		["GET /permissions POST /permissions", /^api($|#)/],
		["install pi extension npm", /^extensions($|#)/],
		["board swarm check verify", /^boards($|#)/],
		["GET /questions answer cancel", /^api#questions/],
		["queued slot position in line", /^(api|desktop|tui)($|#)/],
		["custom view panel script", /^views($|#)/],
		["operate desktop app click accessibility", /^computer($|#)/],
		["computer use", /^computer#computer-use/],
		["pinch zoom or swipe in the browser", /^mcp#browser-input/],
		["move the mouse without clicking", /^computer#tools\/app-move$/],
		["type a search query in Blender", /^computer#blender-search/],
		["hold Z for the pie menu", /^computer#blender-pie-menu/],
		["hover and orbit in Blender with the middle mouse button", /^computer($|#)/],
		["numpad keys", /^computer($|#)/],
		["pinch zoom with a touchpad", /^computer($|#)/],
		["multitouch gesture with two fingers on Windows", /^computer($|#)/],
		["pen pressure and stylus tilt", /^computer($|#)/],
		["crop a screenshot to see a small control", /^computer($|#)/],
		["wait for a region to change and settle before typing", /^computer($|#)/],
		["slow typing", /^computer($|#)/],
		["iphone android pairing qr", /^mobile($|#)/],
		["skill slash command", /^(desktop|tui|agents)($|#)/],
		["mute disable agent notifications", /^(configuration|setup|desktop|tui)($|#)/],
		["pair another pine p2p invite link", /^peers($|#)/],
		["delegate remote agent ssh bonjour peer", /^peers($|#)/],
		["owner peer shared room trust downgrade viewer chat", /^peers#owner-peer-shared-rooms-and-reverse-a2a/],
		["reverse a2a mention chaining paired machines", /^peers#owner-peer-shared-rooms-and-reverse-a2a/],
		["distributed room board shared room transparent routing", /^boards#distributed-room-boards/],
		["remote board lease release disconnect grace", /^boards#distributed-room-boards/],
		["share.board_mutate", /^boards#distributed-room-boards\/share-board-mutate$/],
		["mention board item composer @board", /^boards#mentioning-boards/],
	];
	const missed = landmarks.filter(([q, want]) => !top(q).some((id) => want.test(id))).map(([q]) => `${q} → ${top(q).join(", ")}`);
	assert.deepEqual(missed, []);

	// Named key rows and unmatched/stop-word searches.
	const key = manual.search("bashTimeoutSec").hits[0];
	assert.match(key.line, /`bashTimeoutSec`/);
	assert.ok(showSearch(manual, ["zzzqqq"]).length > 0 && !/cannot/i.test(showSearch(manual, ["zzzqqq"]).replace(/not mean pine cannot/i, "")));
	assert.equal(manual.search("the of and").hits.length, 0);

	// Reading: full section, single row pointer, child list, pagination, short id, and close suggestions.
	const read = showRead(manual, ["source-types#telegram"]);
	assert.ok(read.startsWith("## source-types#telegram"), read.slice(0, 80));
	assert.match(showRead(manual, ["configuration#tools-and-extensions/bashtimeoutsec"]), /configuration#tools-and-extensions/);
	assert.match(showRead(manual, ["sources"]), /sources#a-first-example/);

	const long = createManual(partsOf("long", `# Long\n\n${Array.from({ length: 300 }, (_, i) => `Paragraph ${i} of a long part.\n`).join("\n")}`));
	assert.match(showRead(long, ["long"]), /^## long[\s\S]*page 1 of 2[\s\S]*long@2\)$/);
	assert.match(showRead(long, ["long@2"]), /page 2 of 2[\s\S]*Paragraph 299 of a long part\.$/);
	assert.match(showRead(manual, ["telegram"]), /^## source-types#telegram/, "unique tail id resolves directly");
	assert.match(showRead(manual, ["source-types#telegramm"]), /source-types#telegram/, "near match suggested for unknown id");
	assert.match(manual.contents(), /^pine:[\s\S]*\nsources:/);
});

test("manual: every agent gets the manual tool (including local source types) instead of embedding docs in the prompt", async (t) => {
	const h = await harness({
		pine: { main: "main", sourceTypes: { bell: "./sources/bell.ts" } },
		files: { "sources/bell.ts": `export const type = { summary: "a doorbell on the network", options: { type: "object", properties: { url: { type: "string", description: "its address" } }, required: ["url"] } };\nexport default function () {}\n` },
		agents: { main: {} },
	});
	t.after(() => h.close());
	const call = (args: any) => ({ name: "manual", args });
	await h.pine.agents.run({
		agent: "main",
		prompt: mockMsg([{ tools: [call({ search: "telegram pairing code" }), call({ search: ["doorbell", "bashTimeoutSec"] }), call({ read: "source-types#telegram" }), call({})] }]),
		trust: "owner",
	});
	const [one, two, read, all] = h.toolResults().slice(-4);
	assert.match(one, /source-types#telegram/);
	assert.match(two, /source-type#bell[\s\S]*a doorbell on the network[\s\S]*url/);
	assert.match(two, /configuration#/);
	assert.ok(read.startsWith("## source-types#telegram"));
	assert.ok(all.includes("pine:") && all.includes("sources:"));
	const req = h.mock.state.requests[0];
	assert.ok(h.toolsOffered(req).includes("manual"));
	assert.ok(!h.system(req).includes("<name>pine</name>"), "manual is not embedded in the system prompt");
	assert.ok(h.system(req).length < 5200, `fixed system prompt stays small: ${h.system(req).length}`);
});

test("manual: chapters, chapter lookup, path traversal rejection, and lookUp", () => {
	const manual = pineManual(DOCS);
	const list = chapters(manual);
	assert.equal(list[0].id, "pine", "index comes first");
	assert.equal(list[1].id, "overview", "chapters follow index order");
	assert.equal(new Set(list.map((c) => c.id)).size, list.length);
	assert.ok(list.find((c) => c.id === "sources")!.sections.some((x) => x.id === "sources#a-first-example"));

	const sources = chapter(manual, "sources")!;
	assert.equal(sources.sections[0].level, 1);
	assert.ok(sources.sections.slice(1).every((x) => x.level === 2 || x.level === 3));
	assert.ok(sources.sections.every((x) => x.id === "sources" || x.id.startsWith("sources#")));
	assert.equal(chapter(manual, "../package"), undefined, "chapter ids cannot traverse paths");
	assert.equal(chapter(manual, "sources#a-first-example"), undefined, "a section id is not a chapter");

	const hits = lookUp(manual, "schedule cron");
	assert.ok(hits.some((h) => h.chapter === "events"));
	const notifyHits = lookUp(manual, "mute autonomous agent notifications");
	assert.ok(notifyHits.some((h) => h.chapter === "agents" && h.section === "agents#background-notifications"));
	const row = lookUp(manual, "bashTimeoutSec").find((h) => h.row);
	assert.ok(row, "named key row is found");
	assert.ok(chapter(manual, row!.chapter)!.sections.some((x) => x.id === row!.section));
	assert.ok(lookUp(manual, "open file viewer markdown").some((h) => h.chapter === "setup" || h.chapter === "desktop"), "plain-language file viewer lookup finds setup/desktop docs");
	assert.ok(lookUp(manual, "hide provider openrouter").some((h) => h.chapter === "configuration" || h.chapter === "setup"), "plain-language provider hiding lookup finds docs");
	const permHits = lookUp(manual, "pine permissions");
	assert.ok(permHits.some((h) => h.chapter === "security"), "pine permissions finds security chapter");
	assert.ok(permHits.some((h) => h.chapter === "commands" && h.row), "pine permissions finds commands row");
});

test("manual: control API serves chapters and search behind auth and rejects path traversal", async (t) => {
	const h = await harness({ pine: { http: { port: 0 } }, agents: { main: {} } });
	t.after(() => h.close());
	const base = `http://127.0.0.1:${h.pine.http!.port}`;
	const get = async (url: string, token = h.pine.token) => {
		const res = await fetch(base + url, { headers: { authorization: `Bearer ${token}` } });
		return { status: res.status, body: (await res.json()) as any };
	};
	const list = await get("/manual");
	assert.equal(list.status, 200);
	assert.equal(list.body[0].id, "pine");
	const one = await get("/manual/chapter?id=overview");
	assert.equal(one.status, 200);
	assert.ok(one.body.sections?.length > 0);
	assert.equal((await get("/manual/chapter?id=..%2F..%2Fpackage.json")).status, 404);
	const found = await get(`/manual/search?q=${encodeURIComponent("telegram pairing")}`);
	assert.equal(found.status, 200);
	assert.ok(found.body.some((x: any) => x.chapter === "source-types"));
	assert.equal((await get("/manual", "wrong")).status, 401);
});
