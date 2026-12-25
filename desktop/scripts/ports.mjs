// The ports of this checkout's previews and dev server.
//
// Several checkouts of pine (git worktrees) run on one Mac at once, each with its previews. Fixed
// ports had them attach to each other's page and daemon, so each checkout gets ports of its own,
// from its path: the same every time for one checkout, most likely different for another. They
// lie between 5200 and 5902, away from Vite's 5173 and Storybook's 6006. Two checkouts rarely get
// the same ones; when they do, the second preview refuses to start (its port is strict) and says
// so, and $PORT picks another: it always wins.
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";

const checkout = path.resolve(import.meta.dirname, "..", "..");

/** This checkout's ports: the throwaway preview, the preview on ~/.pine beside it, and `npm run dev`'s page. */
export function ports() {
	let where = checkout;
	try {
		where = fs.realpathSync(checkout);
	} catch {
		// as it is
	}
	const hash = createHash("sha256").update(where).digest().readUInt32BE(0);
	// A hash into 176 blocks of four ports: two checkouts rarely share a block, and never part of one.
	const base = 5200 + 4 * (hash % 176);
	return { preview: base, home: base + 1, dev: base + 2 };
}
