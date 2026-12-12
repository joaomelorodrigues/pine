import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { parseEnv } from "node:util";

// pine's .env file holds the secrets the configuration refers to as ${NAME}. A secret that reaches
// pine through a tool call (a broker's password, say) is put here, not into pine.json or an
// agent.json, so that the configuration files never hold one.

const fileOf = (home: string) => path.join(home, ".env");

/** Extract the variable name assigned by an .env line (including `export KEY=val` and whitespace around `=`), matching `util.parseEnv`. */
const assignment = /^(\s*(?:export\s+)?)([A-Z][A-Z0-9_]*)(?=\s*=)/;
const envLineName = (line: string): string | undefined => assignment.exec(line)?.[2];

/** How a value is written so that it reads back exactly as it is. */
function quoted(value: string): string {
	if (/[\r\n]/.test(value)) throw new Error("a secret cannot contain a line break");
	for (const form of [value, `'${value}'`, `"${value}"`, `\`${value}\``]) if (parseEnv(`X=${form}`).X === value) return form;
	throw new Error("this value cannot be stored in the .env file (it mixes every kind of quote)");
}

/** Set entries in .env, replacing ones of the same name. The file stays readable by its owner only. */
export function setEnv(home: string, entries: Record<string, string>): void {
	const names = new Set(Object.keys(entries));
	if (!names.size) return;
	for (const name of names) if (!/^[A-Z][A-Z0-9_]*$/.test(name)) throw new Error(`"${name}" is not a usable name for an .env entry`);
	const lines = Object.entries(entries).map(([name, value]) => `${name}=${quoted(value)}`);
	const kept = fs.existsSync(fileOf(home))
		? fs
				.readFileSync(fileOf(home), "utf8")
				.split("\n")
				.filter((line) => {
					const k = envLineName(line);
					return !k || !names.has(k);
				})
		: [];
	while (kept.length && !kept.at(-1)!.trim()) kept.pop();
	fs.writeFileSync(fileOf(home), `${[...kept, ...lines].join("\n")}\n`, { mode: 0o600 });
	fs.chmodSync(fileOf(home), 0o600);
}

/** Take entries out of .env again. */
export function unsetEnv(home: string, names: string[]): void {
	if (!names.length || !fs.existsSync(fileOf(home))) return;
	const drop = new Set(names);
	const lines = fs.readFileSync(fileOf(home), "utf8").split("\n");
	const kept = lines.filter((line) => {
		const k = envLineName(line);
		return !k || !drop.has(k);
	});
	if (kept.length !== lines.length) {
		fs.writeFileSync(fileOf(home), kept.join("\n"), { mode: 0o600 });
		fs.chmodSync(fileOf(home), 0o600);
	}
}

/**
 * The name pine gives a secret it keeps for a source ("SOURCE") or an MCP server ("MCP") in .env:
 * the thing's name, the agent it belongs to (none for one of all agents) and the option.
 * When any component contains separator characters (`_`, `-`, etc.) that could collide across
 * global/agent boundaries (e.g. global `foo_a` vs agent `a`'s `foo`), append a short deterministic
 * hash of the exact tuple so distinct scopes never share the same .env key.
 */
export function secretName(kind: "SOURCE" | "MCP", name: string, agentId: string | undefined, option: string): string {
	const base = `PINE_${kind}_${[name, ...(agentId ? [agentId] : []), option].join("_").replace(/[^A-Za-z0-9]+/g, "_").toUpperCase()}`;
	const ambiguous = /[^A-Za-z0-9]/.test(name) || (agentId !== undefined && /[^A-Za-z0-9]/.test(agentId)) || /[^A-Za-z0-9_]/.test(option);
	if (!ambiguous) return base;
	const tag = crypto.createHash("sha256").update(JSON.stringify([kind, name, agentId ?? null, option])).digest("hex").slice(0, 8).toUpperCase();
	return `${base}_${tag}`;
}

/** Give entries of .env other names, keeping their values (an agent that was renamed). */
export function renameEnv(home: string, pairs: Array<[from: string, to: string]>): void {
	if (!pairs.length || !fs.existsSync(fileOf(home))) return;
	for (const [, to] of pairs) if (!/^[A-Z][A-Z0-9_]*$/.test(to)) throw new Error(`"${to}" is not a usable name for an .env entry`);
	const map = new Map(pairs);
	const text = fs.readFileSync(fileOf(home), "utf8");
	// Only replace the name. Leave values, whitespace and CRLF endings untouched.
	const renamed = text.split("\n").map((line) => line.replace(assignment, (_, prefix, name) => prefix + (map.get(name) ?? name))).join("\n");
	if (renamed === text) return;
	fs.writeFileSync(fileOf(home), renamed, { mode: 0o600 });
	fs.chmodSync(fileOf(home), 0o600);
}
