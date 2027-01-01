// Views: Pine ships two built-in internal views rendered directly by the app (`overview`, the default
// live sessions grid, and `agents`, the deep agent topology and operations view), plus custom scripts
// of the owner's in <home>/views (`office.ts` is the view "office"). `ui.view` in pine.json says which
// one the panel shows; `overview` when it names none, and none at all when it says "off": then the app
// shows no button for the panel. Pine's own script views (`office.ts`, `workshop.ts`) are kept up to
// date by `seedOwn`; built-in internal views are never stored in <home>/views and any legacy
// `overview.ts` left behind by an older Pine is retired cleanly on startup without clashing.
//
// The daemon never runs a script view. It reads the file, takes its TypeScript types away (Node's own
// `stripTypeScriptTypes`, which changes text and executes nothing) and hands the text to the app, which
// runs it in a frame of its own: sandboxed, without the app's bridge, without the network, told only
// the shape of pine (src/view-kit.ts). The folder lies in pine's home, which no agent writes.
//
// What a view imports, "pine/view", is src/view-kit.ts. pine keeps a copy of it in the folder
// (views/.pine/view.ts) and a tsconfig.json that points the owner's editor at it.

import fs from "node:fs";
import path from "node:path";
import { createHash } from "node:crypto";
import { stripTypeScriptTypes } from "node:module";
import { PINE_ROOT } from "./config.ts";

/** A view's name is its file's name: lowercase letters, digits, ".", "-" and "_". */
export const VIEW_ID = /^[a-z0-9][a-z0-9._-]{0,63}$/;
/** Larger than any view should be: a file this size is something else. */
const MAX_BYTES = 1_000_000;

export const viewsDir = (home: string) => path.join(home, "views");
const bundled = () => path.join(PINE_ROOT, "examples", "home", "views");
/** The module views import, as it ships: the TypeScript itself, in the checkout and in the package. */
const KIT = () => path.join(PINE_ROOT, "src", "view-kit.ts");
/** How to write a view, in the folder itself: what a coding agent opened there reads first. */
const GUIDE = "AGENTS.md";

const TSCONFIG = `{
	// For your editor: views import "pine/view", which pine keeps in .pine/view.ts.
	"compilerOptions": {
		"target": "ES2023",
		"module": "ESNext",
		"moduleResolution": "Bundler",
		"lib": ["ES2023", "DOM"],
		"strict": true,
		"noEmit": true,
		"allowImportingTsExtensions": true,
		"verbatimModuleSyntax": true,
		"paths": { "pine/view": ["./.pine/view.ts"] }
	},
	"include": ["*.ts", ".pine/view.ts"]
}
`;

/**
 * The guide to writing a view, AGENTS.md in the views folder. It is put there when there is none, and again
 * when what it describes has changed: pine's own guide, or the module views import. In between it is the
 * owner's: a file of theirs that was there before pine's, or a change they made to pine's, is left alone.
 * When the guide is written anew over such a file, theirs is kept beside it as AGENTS.before.md.
 * `.pine/guide.json` says which guide pine last had (`for`) and the text it last wrote (`wrote`), as hashes.
 * No agent of pine's reads the guide.
 */
function seedGuide(dir: string, kit: string): void {
	const from = path.join(bundled(), GUIDE);
	if (!fs.existsSync(from)) return;
	const now = fs.readFileSync(from, "utf8");
	const hash = (s: string) => createHash("sha256").update(s).digest("hex").slice(0, 16);
	const version = hash(`${now}\n${kit}`);
	const file = path.join(dir, GUIDE);
	const stampFile = path.join(dir, ".pine", "guide.json");
	let stamp: { for?: string; wrote?: string } = {};
	try {
		const v: unknown = JSON.parse(fs.readFileSync(stampFile, "utf8"));
		if (v && typeof v === "object" && "for" in v && typeof v.for === "string") {
			stamp.for = v.for;
			if ("wrote" in v && typeof v.wrote === "string") stamp.wrote = v.wrote;
		}
	} catch {}
	const lastWrite = stamp.wrote;
	const there = fs.existsSync(file) && fs.lstatSync(file).isFile() ? fs.readFileSync(file, "utf8") : undefined;
	const put = () => {
		fs.rmSync(file, { force: true });
		fs.writeFileSync(file, now, { mode: 0o600 });
		stamp.wrote = hash(now);
	};
	if (there === undefined) put();
	// The owner's own file, there before pine ever wrote one: it is left alone until the guide changes.
	else if (stamp.for !== undefined && stamp.for !== version && there !== now) {
		if (hash(there) !== stamp.wrote) fs.writeFileSync(path.join(dir, "AGENTS.before.md"), there, { mode: 0o600 });
		put();
	}
	if (stamp.for !== version || stamp.wrote !== lastWrite) {
		stamp.for = version;
		fs.writeFileSync(stampFile, `${JSON.stringify(stamp)}\n`, { mode: 0o600 });
	}
}

/**
 * pine's own views are pine's to keep up to date. A home is given each of them, and at every start one that
 * is in the folder is replaced when pine's has changed, so that a view that was redrawn reaches a home that
 * is there already. Whoever wants a view of pine's changed copies it under a name of their own.
 *
 * - `.pine/seeded.json` lists the files this home was given. A view pine comes with that is not on the list
 *   is written and put on it; one the owner took out is on the list and stays out. A folder from before the
 *   list was kept was given `office`, the one view pine had then.
 * - `.pine/views.json` says what pine last wrote under each name, as a hash. A file that is still that is
 *   replaced and nothing is kept. One the owner changed is kept as a view of its own beside it
 *   (`office-mine.ts`), so that their work is in the list of views and not gone. In a home from before these
 *   hashes pine cannot tell the two apart: the file is replaced and kept once in `.pine/replaced/`.
 * - Something of that name that is no plain file (a link, a folder) is the owner's doing and is left alone.
 */
function seedOwn(dir: string, fresh: boolean): ViewNews {
	const news: ViewNews = { added: [], kept: [] };
	const file = path.join(dir, ".pine", "seeded.json");
	let given: string[] | undefined;
	try {
		const v: unknown = JSON.parse(fs.readFileSync(file, "utf8"));
		if (Array.isArray(v) && v.every((x) => typeof x === "string")) given = v;
	} catch {}
	const had = given !== undefined;
	given ??= fresh ? [] : ["office.ts"];
	const stampFile = path.join(dir, ".pine", "views.json");
	let wrote: Record<string, string> | undefined;
	try {
		const v: unknown = JSON.parse(fs.readFileSync(stampFile, "utf8"));
		if (v && typeof v === "object" && !Array.isArray(v)) wrote = Object.fromEntries(Object.entries(v).filter(([, h]) => typeof h === "string")) as Record<string, string>;
	} catch {}
	const stamped = wrote !== undefined;
	wrote ??= {};
	const before = JSON.stringify(wrote);
	const hash = (b: Buffer) => createHash("sha256").update(b).digest("hex").slice(0, 16);
	const own = fs.existsSync(bundled()) ? fs.readdirSync(bundled()).filter((n) => /\.(ts|js)$/.test(n)).sort() : [];
	const seeded = new Set(given);
	// Retire files in <home>/views whose names moved into built-in internal views (e.g. legacy overview.ts).
	// Unmodified Pine-seeded copies are removed silently; owner-edited copies are preserved as <name>-mine.<ext>.
	for (const id of NATIVE_VIEWS) {
		for (const ext of [".ts", ".js"]) {
			const name = `${id}${ext}`;
			const to = path.join(dir, name);
			try {
				const stat = fs.lstatSync(to, { throwIfNoEntry: false });
				if (!stat || !stat.isFile()) {
					seeded.delete(name);
					delete wrote[name];
					continue;
				}
				const there = fs.readFileSync(to);
				const isLegacyPineOverview = name === "overview.ts" && there.subarray(0, 80).toString("utf8").startsWith("// overview: all of pine on one board, in words.");
				if ((stamped && wrote[name] === hash(there)) || (!stamped && isLegacyPineOverview)) {
					// Unmodified file originally seeded by Pine: retire silently so there is no clash on upgrade.
					fs.rmSync(to, { force: true });
				} else if (!stamped && seeded.has(name)) {
					// Pre-hash home that had Pine's seeded copy: archive once in .pine/replaced/ and retire.
					fs.mkdirSync(path.join(dir, ".pine", "replaced"), { recursive: true });
					fs.writeFileSync(path.join(dir, ".pine", "replaced", name), there, { mode: 0o600 });
					fs.rmSync(to, { force: true });
				} else {
					// Customized or owner-authored script sharing a built-in name: keep it beside it as <id>-mine.<ext>.
					let mine = `${id}-mine${ext}`;
					for (let n = 2; fs.existsSync(path.join(dir, mine)); n++) mine = `${id}-mine-${n}${ext}`;
					fs.writeFileSync(path.join(dir, mine), there, { mode: 0o600, flag: "wx" });
					fs.rmSync(to, { force: true });
					news.kept.push({ view: id, as: mine.replace(/\.(ts|js)$/, "") });
				}
				seeded.delete(name);
				delete wrote[name];
			} catch {}
		}
	}
	for (const name of own) {
		const to = path.join(dir, name);
		try {
			const stat = fs.lstatSync(to, { throwIfNoEntry: false });
			// Never replace an unreadable file as though it were missing. An intentional removal stays removed.
			if (stat ? !stat.isFile() : seeded.has(name)) continue;
			const there = stat && fs.readFileSync(to);
			const now = fs.readFileSync(path.join(bundled(), name));
			if (there && !there.equals(now)) {
				if (stamped && hash(there) !== wrote[name]) {
					// The owner's own version of it: a view of its own from now on.
					const [base, ext] = [name.replace(/\.(ts|js)$/, ""), name.slice(name.lastIndexOf("."))];
					let mine = `${base}-mine${ext}`;
					for (let n = 2; fs.existsSync(path.join(dir, mine)); n++) mine = `${base}-mine-${n}${ext}`;
					fs.writeFileSync(path.join(dir, mine), there, { mode: 0o600, flag: "wx" });
					news.kept.push({ view: base, as: mine.replace(/\.(ts|js)$/, "") });
				} else if (!stamped) {
					fs.mkdirSync(path.join(dir, ".pine", "replaced"), { recursive: true });
					fs.writeFileSync(path.join(dir, ".pine", "replaced", name), there, { mode: 0o600 });
				}
			}
			if (!there?.equals(now)) {
				// Beside it first and then moved over it: a view is never half written.
				const tmp = `${to}.${process.pid}.tmp`;
				fs.writeFileSync(tmp, now, { mode: 0o600 });
				fs.renameSync(tmp, to);
			}
			seeded.add(name);
			wrote[name] = hash(now);
			// A view this home did not have, in a home that was there before: news. (A new home is given all of them.)
			if (!there && !fresh && had) news.added.push(name.replace(/\.(ts|js)$/, ""));
		} catch {}
	}
	if (seeded.size !== given.length || !had) {
		fs.mkdirSync(path.dirname(file), { recursive: true });
		fs.writeFileSync(file, `${JSON.stringify([...seeded])}\n`, { mode: 0o600 });
	}
	if (JSON.stringify(wrote) !== before || !stamped) {
		fs.mkdirSync(path.dirname(stampFile), { recursive: true });
		fs.writeFileSync(stampFile, `${JSON.stringify(wrote)}\n`, { mode: 0o600 });
	}
	return news;
}

/**
 * What a start changed among the views that the owner would want to hear of: views of pine's that this home
 * did not have, and views the owner had changed, whose version was kept under another name (src/notices.ts).
 */
export interface ViewNews {
	added: string[];
	kept: Array<{ view: string; as: string }>;
}

export type ViewEntry = { id: string; native: true } | { id: string; file: string } | { id: string; file: string; problem: string };

/** Built-in views rendered directly by the Pine app (never stored in <home>/views or run in the script iframe). */
export const NATIVE_VIEWS = ["overview", "agents"] as const;
export type NativeViewId = (typeof NATIVE_VIEWS)[number];
export const isNativeView = (id: string): id is NativeViewId => (NATIVE_VIEWS as readonly string[]).includes(id);

/**
 * The first start of a home without a views folder: pine's own views go into it. At every start, a view
 * pine has that this home was never given is added and one pine has changed is replaced (`seedOwn`), the
 * module views import is brought up to date in .pine/, a tsconfig.json is put there if none is, and the
 * guide to writing a view (AGENTS.md, for the owner or a coding agent opened in the folder) if there is
 * none or what it describes has changed (`seedGuide`).
 */
export function seedViews(home: string): ViewNews {
	const dir = viewsDir(home);
	const fresh = !fs.existsSync(dir);
	if (fresh) fs.mkdirSync(dir, { recursive: true });
	const news = seedOwn(dir, fresh);
	const kit = path.join(dir, ".pine", "view.ts");
	const text = fs.readFileSync(KIT(), "utf8");
	if (!fs.existsSync(kit) || fs.readFileSync(kit, "utf8") !== text) {
		fs.mkdirSync(path.dirname(kit), { recursive: true });
		fs.writeFileSync(kit, text, { mode: 0o600 });
	}
	const tsconfig = path.join(dir, "tsconfig.json");
	if (!fs.existsSync(tsconfig)) fs.writeFileSync(tsconfig, TSCONFIG, { mode: 0o600 });
	seedGuide(dir, text);
	return news;
}

/** Every view available to the panel: built-in native views first, then scripts in the home's views folder. */
export function listViews(home: string): ViewEntry[] {
	const dir = viewsDir(home);
	const out: Array<{ id: string; file: string } | { id: string; file: string; problem: string }> = [];
	for (const name of fs.existsSync(dir) ? fs.readdirSync(dir).sort() : []) {
		const m = /^(.+)\.(ts|js)$/.exec(name);
		if (!m || name.startsWith(".") || name.endsWith(".d.ts")) continue;
		const id = m[1];
		if (isNativeView(id)) continue;
		const file = path.join(dir, name);
		if (!VIEW_ID.test(id)) {
			out.push({ id, file, problem: 'a view\'s file name is lowercase letters, digits, ".", "-" and "_", ending in .ts or .js' });
			continue;
		}
		try {
			const stat = fs.lstatSync(file);
			if (!stat.isFile()) out.push({ id, file, problem: "not a file" });
			else if (stat.size > MAX_BYTES) out.push({ id, file, problem: "too large for a view" });
			else out.push({ id, file });
		} catch (e) {
			out.push({ id, file, problem: (e as Error).message });
		}
	}
	// One name, one view: a .ts before a .js of the same name.
	const byId = new Map<string, ViewEntry>();
	for (const id of NATIVE_VIEWS) byId.set(id, { id, native: true });
	for (const v of out) {
		const prev = byId.get(v.id);
		if (!prev || (!("native" in prev) && v.file.endsWith(".ts") && !prev.file.endsWith(".ts"))) byId.set(v.id, v);
	}
	return [...byId.values()];
}

/** The view the panel shows when the owner has chosen none: the live grid of active and recent sessions. */
export const DEFAULT_VIEW = "overview";

/**
 * The view the panel shows: the one pine.json names; when it names none, or one that is gone, pine's default,
 * and the first there is where that is not in the folder; none for "off".
 */
export function viewInForce(chosen: string | undefined, list: ViewEntry[]): string | undefined {
	if (chosen === "off") return undefined;
	const usable = list.filter((v) => !("problem" in v));
	return (usable.find((v) => v.id === chosen) ?? usable.find((v) => v.id === DEFAULT_VIEW) ?? usable[0])?.id;
}

/** A view's code as the app runs it: JavaScript, its types taken away. Only a script view the folder lists. */
export function viewCode(home: string, id: string): { id: string; code: string } | { id: string; problem: string } {
	const v = listViews(home).find((x) => x.id === id);
	if (!v) return { id, problem: `there is no view "${id}" in ${viewsDir(home)}` };
	if ("native" in v) return { id, problem: `the view "${id}" is built into the Pine app` };
	if ("problem" in v) return { id, problem: v.problem };
	const text = fs.readFileSync(v.file, "utf8");
	if (!v.file.endsWith(".ts")) return { id, code: text };
	try {
		return { id, code: stripTypeScriptTypes(text, { mode: "strip" }) };
	} catch (e) {
		return { id, problem: `the view's TypeScript cannot be read: ${(e as Error).message.split("\n")[0]}. A view uses types that can be erased: no enum, no namespace, no parameter properties` };
	}
}
