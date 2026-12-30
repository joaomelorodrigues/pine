import { spawn } from "node:child_process";
import crypto from "node:crypto";
import fsSync from "node:fs";
import * as fsp from "node:fs/promises";
import path from "node:path";
import { createEditToolDefinition, createReadToolDefinition, createWriteToolDefinition, defineTool } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";
import { easeCodingArgs } from "./catalogue.ts";
import { bin, tilde } from "./security.ts";

const MAX_HINT_FILE_BYTES = 1_000_000;
const MAX_HINT_LINES = 25;
const MAX_HINT_CHARS = 2_000;
const EDIT_NOT_FOUND_RE = /^Could not find (?:the exact text|edits\[(\d+)\]) in /;

function normLine(line: string): string {
	return line.trim().replace(/\s+/g, " ");
}

function lineTokens(line: string): string[] {
	return line.match(/[a-zA-Z0-9_]+/g) ?? [];
}

function lineSimilarity(a: string, b: string): number {
	if (!a || !b) return 0;
	if (a === b) return 1;
	if (a.includes(b) || b.includes(a)) {
		const ratio = Math.min(a.length, b.length) / Math.max(a.length, b.length);
		return Math.min(a.length, b.length) >= 6 ? Math.max(0.5, ratio) : ratio;
	}
	const ta = lineTokens(a);
	const tb = lineTokens(b);
	if (!ta.length || !tb.length) return 0;
	const setB = new Set(tb);
	let hit = 0;
	for (const tok of ta) if (setB.has(tok)) hit++;
	const union = new Set([...ta, ...tb]).size;
	return union ? hit / union : 0;
}

/**
 * Find the closest matching line window in `fileText` when an `edit` oldText fails to match
 * verbatim, returning a numbered snippet so the model can fix whitespace or stale context
 * in one step instead of blindly re-reading the file.
 */
export function findClosestEditMatch(fileText: string, oldText: string, displayPath?: string): string | undefined {
	if (!fileText || !oldText) return undefined;
	const fileLines = fileText.replace(/\r\n?/g, "\n").split("\n");
	if (fileLines.length > 1 && fileLines[fileLines.length - 1] === "") fileLines.pop();
	const needleLines = oldText.replace(/\r\n?/g, "\n").split("\n");
	const nonEmptyNeedle = needleLines.map(normLine).filter(Boolean);
	if (!nonEmptyNeedle.length || !fileLines.length) return undefined;

	const fNorm = fileLines.map(normLine);
	const needleExact = new Map<string, number[]>();
	const needleTokenIdx = new Map<string, number[]>();
	for (let k = 0; k < nonEmptyNeedle.length; k++) {
		const line = nonEmptyNeedle[k];
		const arr = needleExact.get(line);
		if (arr) arr.push(k);
		else needleExact.set(line, [k]);
		for (const tok of new Set(lineTokens(line))) {
			if (tok.length < 3) continue;
			const tArr = needleTokenIdx.get(tok);
			if (tArr) tArr.push(k);
			else needleTokenIdx.set(tok, [k]);
		}
	}

	const candidates = new Set<number>();
	for (let i = 0; i < fNorm.length; i++) {
		const offsets = needleExact.get(fNorm[i]);
		if (!offsets) continue;
		for (const off of offsets) candidates.add(Math.max(0, i - off));
		if (candidates.size >= 400) break;
	}
	if (candidates.size < 40) {
		for (let i = 0; i < fNorm.length; i++) {
			if (!fNorm[i]) continue;
			for (const tok of lineTokens(fNorm[i])) {
				const offsets = needleTokenIdx.get(tok);
				if (!offsets) continue;
				for (const off of offsets) candidates.add(Math.max(0, i - off));
				if (candidates.size >= 400) break;
			}
			if (candidates.size >= 400) break;
		}
	}
	if (!candidates.size && fileLines.length <= 400) {
		for (let i = 0; i < fileLines.length; i++) candidates.add(i);
	}
	if (!candidates.size) return undefined;

	const spanLen = Math.max(needleLines.length + 2, 3);
	let bestScore = 0;
	let bestStart = 0;
	let bestEnd = 0;
	for (const start of candidates) {
		const end = Math.min(fileLines.length, start + spanLen);
		let total = 0;
		let cursor = start;
		let firstHit = -1;
		let lastHit = start;
		for (const nLine of nonEmptyNeedle) {
			let bestLineScore = 0;
			let bestPos = -1;
			for (let j = cursor; j < end; j++) {
				const sim = lineSimilarity(fNorm[j], nLine);
				if (sim > bestLineScore) {
					bestLineScore = sim;
					bestPos = j;
					if (sim === 1) break;
				}
			}
			if (bestLineScore < 0.5) {
				for (let j = start; j < cursor; j++) {
					const sim = lineSimilarity(fNorm[j], nLine) * 0.8;
					if (sim > bestLineScore) {
						bestLineScore = sim;
						bestPos = j;
					}
				}
			}
			total += bestLineScore;
			if (bestPos >= 0 && bestLineScore >= 0.35) {
				if (firstHit < 0) firstHit = bestPos;
				lastHit = Math.max(lastHit, bestPos);
				if (bestPos >= cursor) cursor = bestPos + 1;
			}
		}
		let score = total / nonEmptyNeedle.length;
		if (fNorm[start] === nonEmptyNeedle[0]) score += 0.05;
		if (score > bestScore) {
			bestScore = score;
			bestStart = firstHit >= 0 ? firstHit : start;
			bestEnd = Math.max(bestStart, lastHit);
		}
	}

	if (bestScore < 0.35) return undefined;

	const ctxStart = Math.max(0, bestStart - 2);
	const desiredEnd = Math.min(fileLines.length - 1, Math.max(bestEnd + 2, ctxStart + needleLines.length + 1));
	const ctxEnd = Math.min(desiredEnd, ctxStart + MAX_HINT_LINES - 1);
	const width = String(ctxEnd + 1).length;
	const shown: string[] = [];
	let chars = 0;
	let clipped = ctxEnd < desiredEnd;
	for (let i = ctxStart; i <= ctxEnd; i++) {
		const formatted = `${String(i + 1).padStart(width, " ")} | ${fileLines[i]}`;
		if (shown.length > 0 && chars + formatted.length + 1 > MAX_HINT_CHARS) {
			clipped = true;
			break;
		}
		shown.push(formatted);
		chars += formatted.length + 1;
	}
	const lastShown = ctxStart + shown.length;
	const header = displayPath ? `Closest match in ${displayPath} (lines ${ctxStart + 1}-${lastShown}):` : `Closest match (lines ${ctxStart + 1}-${lastShown}):`;
	return `${header}\n${shown.join("\n")}${clipped ? "\n[... snippet truncated ...]" : ""}`;
}

function withEditHints(tool: any, cwd: string, readText: (absolutePath: string) => Promise<string | undefined>): any {
	const prev = tool.execute;
	return {
		...tool,
		execute: async (id: string, params: any, signal: AbortSignal | undefined, onUpdate: any, ctx: any) => {
			try {
				return await prev(id, params, signal, onUpdate, ctx);
			} catch (err) {
				const msg = err instanceof Error ? err.message : String(err);
				const m = msg.match(EDIT_NOT_FOUND_RE);
				const rawPath = typeof params?.path === "string" ? params.path.trim() : "";
				if (!m || !rawPath) throw err;
				const idx = m[1] !== undefined ? Number(m[1]) : 0;
				const oldText = Array.isArray(params?.edits) ? params.edits[idx]?.oldText : params?.oldText;
				if (typeof oldText !== "string" || !oldText) throw err;
				try {
					const absPath = path.resolve(cwd, tilde(rawPath.replace(/^@/, "")));
					const fileText = await readText(absPath);
					const hint = fileText ? findClosestEditMatch(fileText, oldText, rawPath) : undefined;
					if (hint) throw new Error(`${msg}\n\n${hint}`);
				} catch (hintErr) {
					if (hintErr instanceof Error && hintErr.message.startsWith(`${msg}\n\n`)) throw hintErr;
				}
				throw err;
			}
		},
	};
}

function withCodingAliases(tool: any): any {
	const prev = tool.prepareArguments;
	return {
		...tool,
		prepareArguments: (args: unknown) => {
			const eased = easeCodingArgs(tool.name, args);
			return prev ? prev(eased) : eased;
		},
	};
}

/** Unsandboxed read, write, and edit tools with coding-argument aliasing. */
export function plainFileTools(cwd: string, enabled: string[]): any[] {
	const readHint = async (absPath: string) => {
		const stat = await fsp.stat(absPath);
		if (stat.size > MAX_HINT_FILE_BYTES) return undefined;
		return await fsp.readFile(absPath, "utf8");
	};
	const tools: Record<string, () => any> = {
		read: () => withCodingAliases(createReadToolDefinition(cwd)),
		write: () => withCodingAliases(createWriteToolDefinition(cwd)),
		edit: () => withCodingAliases(withEditHints(createEditToolDefinition(cwd), cwd, readHint)),
	};
	return enabled.filter((name) => tools[name]).map((name) => tools[name]());
}

/**
 * File tools whose every read and write happens inside the agent's sandbox.
 *
 * pi's own file tools run in the daemon process. Checking a path first and opening it afterwards
 * leaves a gap: a shell command can swap a file for a symlink in between. Here the operating
 * system applies the same policy to file tools as to shell commands, so there is nothing to race.
 */
export interface SandboxFs {
	/** What to put in front of the command that is about to run so that it runs inside the agent's sandbox. */
	prefix(): string[];
	cwd: string;
	env(): NodeJS.ProcessEnv;
	/**
	 * Where the sandbox cannot forbid making a protected file (Linux, see `sandboxGuard`): taken
	 * before a write, and `restore` after it removes what the write may not have made. A guard that
	 * could not look through the whole tree says so (`uncertain`), and then no write happens: one that
	 * cannot be checked is refused, not allowed.
	 */
	guard?(): { restore(): string[]; uncertain(): string | undefined } | undefined;
}

const MAX_READ = 50 * 1024 * 1024;
const MAX_OUT = 40_000;

export function sandboxExec(fs: SandboxFs, argv: string[], opts: { stdin?: string | Buffer; signal?: AbortSignal; maxBytes?: number; timeoutMs?: number } = {}): Promise<{ code: number; stdout: Buffer; stderr: string; truncated: boolean }> {
	return new Promise((resolve, reject) => {
		if (opts.signal?.aborted) return resolve({ code: 1, stdout: Buffer.alloc(0), stderr: "aborted", truncated: false });
		// Empty where the call meets no sandbox ("auto" and "bypass" mode): the program runs as it is.
		const jail = fs.prefix();
		// The programs are named by where they lie on this system, never looked up on a PATH an agent could shape.
		const argv0 = [...jail, bin(path.basename(argv[0])), ...argv.slice(1)];
		const child = spawn(argv0[0], argv0.slice(1), { cwd: fs.cwd, env: fs.env(), stdio: ["pipe", "pipe", "pipe"] });
		const max = opts.maxBytes ?? MAX_READ;
		const chunks: Buffer[] = [];
		let size = 0;
		let truncated = false;
		let stderr = "";
		child.stdout.on("data", (d: Buffer) => {
			if (truncated) return;
			if (size + d.length > max) {
				truncated = true;
				if (size < max) chunks.push(d.subarray(0, max - size));
				child.kill("SIGKILL");
			} else {
				chunks.push(d);
				size += d.length;
			}
		});
		child.stderr.setEncoding("utf8").on("data", (s: string) => {
			if (stderr.length < 4000) stderr += s.slice(0, 4000 - stderr.length);
		});
		const stop = () => child.kill("SIGKILL");
		const timer = setTimeout(stop, opts.timeoutMs ?? 60_000);
		opts.signal?.addEventListener("abort", stop, { once: true });
		const cleanup = () => {
			clearTimeout(timer);
			opts.signal?.removeEventListener("abort", stop);
		};
		child.on("error", (e) => {
			cleanup();
			reject(e);
		});
		child.once("close", (code) => {
			cleanup();
			resolve({ code: code ?? (truncated ? 0 : 1), stdout: Buffer.concat(chunks), stderr, truncated });
		});
		child.stdin.on("error", () => {});
		child.stdin.end(opts.stdin ?? "");
	});
}

/**
 * Stream a command's stdout inside the agent's sandbox directly to `destPath` on disk (O(64 KiB) RAM),
 * computing SHA-256 and sniffing the first 64 bytes on the fly. Enforces `maxBytes` hard cap.
 */
export function sandboxStreamOut(
	sfs: SandboxFs,
	argv: string[],
	destPath: string,
	opts: { maxBytes: number; signal?: AbortSignal; timeoutMs?: number },
): Promise<{ code: number; bytes: number; sha256: string; head: Buffer; stderr: string; exceeded: boolean }> {
	return new Promise((resolve, reject) => {
		if (opts.signal?.aborted) {
			return resolve({ code: 1, bytes: 0, sha256: "", head: Buffer.alloc(0), stderr: "aborted", exceeded: false });
		}
		const jail = sfs.prefix();
		const argv0 = [...jail, bin(path.basename(argv[0])), ...argv.slice(1)];
		const out = fsSync.createWriteStream(destPath, { mode: 0o600, flags: "wx" });
		const child = spawn(argv0[0], argv0.slice(1), { cwd: sfs.cwd, env: sfs.env(), stdio: ["ignore", "pipe", "pipe"] });
		const hash = crypto.createHash("sha256");
		const headChunks: Buffer[] = [];
		let headLen = 0;
		let bytes = 0;
		let exceeded = false;
		let stderr = "";
		let settled = false;
		let childDone = false;
		let childCode = 1;
		let streamDone = false;
		let writeErr: Error | undefined;

		const cleanup = () => {
			clearTimeout(timer);
			opts.signal?.removeEventListener("abort", stop);
		};
		const unlinkQuiet = () => {
			try {
				fsSync.unlinkSync(destPath);
			} catch {}
		};
		const maybeFinish = () => {
			if (settled || !childDone || !streamDone) return;
			settled = true;
			cleanup();
			if (writeErr) {
				unlinkQuiet();
				reject(writeErr);
				return;
			}
			if (exceeded || childCode !== 0 || opts.signal?.aborted) {
				unlinkQuiet();
			}
			resolve({
				code: childCode,
				bytes,
				sha256: hash.digest("hex"),
				head: Buffer.concat(headChunks).subarray(0, 64),
				stderr,
				exceeded,
			});
		};
		const stop = () => {
			try {
				child.kill("SIGKILL");
			} catch {}
			out.destroy();
		};
		const timer = setTimeout(stop, opts.timeoutMs ?? 5 * 60_000);
		opts.signal?.addEventListener("abort", stop, { once: true });

		out.on("error", (err) => {
			writeErr = err;
			try {
				child.kill("SIGKILL");
			} catch {}
			streamDone = true;
			maybeFinish();
		});
		out.on("close", () => {
			streamDone = true;
			maybeFinish();
		});

		child.stdout.on("data", (d: Buffer) => {
			if (exceeded || writeErr) return;
			if (bytes + d.length > opts.maxBytes) {
				exceeded = true;
				try {
					child.kill("SIGKILL");
				} catch {}
				out.destroy();
				return;
			}
			bytes += d.length;
			hash.update(d);
			if (headLen < 64) {
				const slice = d.subarray(0, 64 - headLen);
				headChunks.push(slice);
				headLen += slice.length;
			}
			if (!out.write(d)) {
				child.stdout.pause();
				out.once("drain", () => {
					if (!exceeded && !writeErr) child.stdout.resume();
				});
			}
		});
		child.stdout.on("end", () => {
			if (!exceeded && !writeErr) out.end();
		});
		child.stderr.setEncoding("utf8").on("data", (s: string) => {
			if (stderr.length < 4000) stderr += s.slice(0, 4000 - stderr.length);
		});
		child.on("error", (err) => {
			if (settled) return;
			settled = true;
			cleanup();
			out.destroy();
			unlinkQuiet();
			reject(err);
		});
		child.once("close", (code) => {
			childDone = true;
			childCode = code ?? 1;
			if (exceeded || writeErr) out.destroy();
			else if (!out.writableEnded) out.end();
			maybeFinish();
		});
	});
}

/**
 * Stream a file on disk into a sandboxed command's stdin (O(64 KiB) RAM) so large artifacts can be
 * placed inside a receiver's restricted sandbox without buffering the entire file in memory.
 */
export function sandboxStreamIn(
	sfs: SandboxFs,
	argv: string[],
	srcPath: string,
	opts: { signal?: AbortSignal; timeoutMs?: number } = {},
): Promise<{ code: number; stderr: string }> {
	return new Promise((resolve, reject) => {
		if (opts.signal?.aborted) return resolve({ code: 1, stderr: "aborted" });
		const jail = sfs.prefix();
		const argv0 = [...jail, bin(path.basename(argv[0])), ...argv.slice(1)];
		const child = spawn(argv0[0], argv0.slice(1), { cwd: sfs.cwd, env: sfs.env(), stdio: ["pipe", "ignore", "pipe"] });
		const src = fsSync.createReadStream(srcPath);
		let stderr = "";
		let settled = false;
		const stop = () => {
			src.destroy();
			try {
				child.kill("SIGKILL");
			} catch {}
		};
		const timer = setTimeout(stop, opts.timeoutMs ?? 5 * 60_000);
		opts.signal?.addEventListener("abort", stop, { once: true });
		const cleanup = () => {
			clearTimeout(timer);
			opts.signal?.removeEventListener("abort", stop);
		};
		child.stderr.setEncoding("utf8").on("data", (s: string) => {
			if (stderr.length < 4000) stderr += s.slice(0, 4000 - stderr.length);
		});
		child.stdin.on("error", () => {});
		src.on("error", (err) => {
			if (settled) return;
			settled = true;
			cleanup();
			try {
				child.kill("SIGKILL");
			} catch {}
			reject(err);
		});
		child.on("error", (err) => {
			if (settled) return;
			settled = true;
			cleanup();
			src.destroy();
			reject(err);
		});
		child.once("close", (code) => {
			if (settled) return;
			settled = true;
			cleanup();
			src.destroy();
			resolve({ code: code ?? 1, stderr });
		});
		src.pipe(child.stdin);
	});
}

function explain(file: string, stderr: string): Error {
	if (/Operation not permitted|Permission denied|Read-only file system|Device or resource busy/.test(stderr)) return new Error(`${file}: not permitted. Your file access is limited to your workspace.`);
	if (/No such file or directory/.test(stderr)) return Object.assign(new Error(`ENOENT: no such file or directory, open '${file}'`), { code: "ENOENT" });
	if (/Is a directory/.test(stderr)) return Object.assign(new Error(`EISDIR: ${file} is a directory`), { code: "EISDIR" });
	return new Error(`${file}: ${stderr.trim().split("\n")[0] || "operation failed"}`);
}

export function sniffImage(head: Buffer): string | null {
	if (head.length >= 8 && head.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return "image/png";
	if (head.length >= 3 && head[0] === 0xff && head[1] === 0xd8 && head[2] === 0xff) return "image/jpeg";
	if (head.length >= 6 && ["GIF87a", "GIF89a"].includes(head.subarray(0, 6).toString("latin1"))) return "image/gif";
	if (head.length >= 12 && head.subarray(0, 4).toString("latin1") === "RIFF" && head.subarray(8, 12).toString("latin1") === "WEBP") return "image/webp";
	return null;
}

const text = (s: string) => ({ content: [{ type: "text" as const, text: s }], details: undefined as any });
const clip = (s: string) => (s.length > MAX_OUT ? `${s.slice(0, MAX_OUT)}\n[output cut at ${MAX_OUT} characters; narrow the search]` : s);

/** read, write, edit, grep, find and ls, all executed inside the sandbox. */
export function sandboxedFileTools(fs: SandboxFs, enabled: string[]): any[] {
	const readFile = async (file: string, editing = false) => {
		const r = await sandboxExec(fs, ["/bin/cat", "--", file]);
		// The edit tool writes back the entire buffer. A partial read would silently discard the rest.
		if (editing && r.truncated) throw new Error(`${file} exceeds the ${MAX_READ / 1024 / 1024} MiB edit limit. Use a tool that can process the whole file.`);
		if (r.code !== 0 && !r.truncated) throw explain(file, r.stderr);
		return r.stdout;
	};
	/** A call that writes. What it made although the run may not make it is gone again afterwards, and the call fails. */
	const writing = async (file: string, argv: string[], stdin?: string) => {
		const guard = fs.guard?.();
		// A tree too large to look through cannot be checked before or after the write, so the write does not happen:
		// the guard says why, and the answer reads like every other refusal here rather than like a failure of the command.
		const vouched = () => {
			const why = guard?.uncertain();
			if (why) throw new Error(`${file}: not permitted. ${why} A conversation that has not read outside content can write here.`);
		};
		vouched();
		let r: Awaited<ReturnType<typeof sandboxExec>>;
		let gone: string[] = [];
		try {
			r = await sandboxExec(fs, argv, { stdin });
		} finally {
			gone = guard?.restore() ?? [];
		}
		// The look taken after the write may be the one that ran out of folders.
		vouched();
		if (gone.length) throw explain(file, "Operation not permitted");
		if (r.code !== 0) throw explain(file, r.stderr);
	};
	const writeFile = (file: string, content: string) => writing(file, ["/bin/sh", "-c", '"$1" > "$2"', "sh", bin("cat"), file], content);
	// Opening the file is the only check that tells "missing" from "not permitted".
	const readable = async (file: string) => {
		const r = await sandboxExec(fs, ["/usr/bin/head", "-c", "1", "--", file], { maxBytes: 16 });
		if (r.code !== 0) throw explain(file, r.stderr || "No such file or directory");
	};
	const writable = async (file: string) => {
		await readable(file);
		const r = await sandboxExec(fs, ["/bin/test", "-w", file]);
		if (r.code !== 0) throw explain(file, "Permission denied");
	};
	// "~" is the owner's home, as pi's read, write and edit take it.
	const resolve = (p: string | undefined) => path.resolve(fs.cwd, tilde(p && p.length ? p : "."));
	const tools: Record<string, () => any> = {
		read: () =>
			createReadToolDefinition(fs.cwd, {
				operations: {
					readFile,
					access: readable,
					detectImageMimeType: async (file) => sniffImage((await sandboxExec(fs, ["/usr/bin/head", "-c", "16", "--", file])).stdout),
				},
			}),
		write: () =>
			createWriteToolDefinition(fs.cwd, {
				operations: {
					writeFile,
					mkdir: (dir) => writing(dir, ["/bin/mkdir", "-p", "--", dir]),
				},
			}),
		edit: () =>
			withEditHints(
				createEditToolDefinition(fs.cwd, { operations: { readFile: (file) => readFile(file, true), writeFile, access: writable } }),
				fs.cwd,
				async (absPath) => {
					const buf = await readFile(absPath);
					return buf.length <= MAX_HINT_FILE_BYTES ? buf.toString("utf8") : undefined;
				},
			),
		ls: () =>
			defineTool({
				name: "ls",
				label: "ls",
				description: "List the entries of a directory. Directories end with /.",
				parameters: Type.Object({ path: Type.Optional(Type.String({ description: "Directory, default: your workspace" })), limit: Type.Optional(Type.Number({ description: "Maximum entries, default 500" })) }),
				execute: async (_id, p, signal) => {
					const dir = resolve(p.path);
					const r = await sandboxExec(fs, ["/bin/ls", "-1Ap", "--", dir], { signal, maxBytes: 2_000_000 });
					if (r.code !== 0) throw explain(p.path ?? ".", r.stderr);
					const entries = r.stdout.toString("utf8").split("\n").filter(Boolean);
					const limit = Math.max(1, Math.min(Number(p.limit) || 500, 5000));
					return text(entries.length ? entries.slice(0, limit).join("\n") + (entries.length > limit ? `\n[${entries.length - limit} more entries]` : "") : "(empty directory)");
				},
			}),
		find: () =>
			defineTool({
				name: "find",
				label: "find",
				description: "Find files by name. The pattern is a glob such as *.md or src/*.ts; .git and node_modules are skipped.",
				parameters: Type.Object({ pattern: Type.String(), path: Type.Optional(Type.String({ description: "Directory to search, default: your workspace" })), limit: Type.Optional(Type.Number({ description: "Maximum results, default 200" })) }),
				execute: async (_id, p, signal) => {
					const dir = resolve(p.path);
					const match = p.pattern.includes("/") ? ["-path", `*${p.pattern.replace(/^\.?\//, "")}`] : ["-name", p.pattern];
					const r = await sandboxExec(fs, ["/usr/bin/find", dir, "(", "-name", ".git", "-o", "-name", "node_modules", ")", "-prune", "-o", ...match, "-print"], { signal, maxBytes: 4_000_000 });
					signal?.throwIfAborted();
					const lines = r.stdout.toString("utf8").split("\n").filter(Boolean).map((f) => path.relative(dir, f) || ".");
					if (!lines.length && r.code !== 0 && r.stderr) throw explain(p.path ?? ".", r.stderr);
					const limit = Math.max(1, Math.min(Number(p.limit) || 200, 2000));
					return text(lines.length ? clip(lines.slice(0, limit).join("\n") + (lines.length > limit ? `\n[${lines.length - limit} more results]` : "")) : "no files found");
				},
			}),
		grep: () =>
			defineTool({
				name: "grep",
				label: "grep",
				description: "Search file contents with a regular expression. Returns file:line:text. .git and node_modules are skipped.",
				parameters: Type.Object({
					pattern: Type.String({ description: "Regular expression (extended syntax)" }),
					path: Type.Optional(Type.String({ description: "File or directory, default: your workspace" })),
					glob: Type.Optional(Type.String({ description: "Only files whose name matches, for example *.md" })),
					ignoreCase: Type.Optional(Type.Boolean()),
					literal: Type.Optional(Type.Boolean({ description: "Treat the pattern as plain text" })),
					context: Type.Optional(Type.Number({ description: "Lines of context around each match" })),
					limit: Type.Optional(Type.Number({ description: "Maximum output lines, default 200" })),
				}),
				execute: async (_id, p, signal) => {
					const target = resolve(p.path);
					const args = ["-rnI", p.literal ? "-F" : "-E", "--exclude-dir=.git", "--exclude-dir=node_modules"];
					if (p.ignoreCase) args.push("-i");
					if (p.glob) args.push(`--include=${p.glob}`);
					if (Number(p.context) > 0) args.push("-C", String(Math.min(Number(p.context), 20)));
					const r = await sandboxExec(fs, ["/usr/bin/grep", ...args, "-e", p.pattern, "--", target], { signal, maxBytes: 4_000_000 });
					signal?.throwIfAborted();
					if (r.code > 1 && !r.stdout.length) throw explain(p.path ?? ".", r.stderr);
					const prefix = target.endsWith(path.sep) ? target : target + path.sep;
					const lines = r.stdout.toString("utf8").split("\n").filter(Boolean).map((l) => (l.startsWith(prefix) ? l.slice(prefix.length) : l));
					const limit = Math.max(1, Math.min(Number(p.limit) || 200, 2000));
					return text(lines.length ? clip(lines.slice(0, limit).join("\n") + (lines.length > limit ? `\n[${lines.length - limit} more lines]` : "")) : "no matches");
				},
			}),
	};
	return enabled.filter((name) => tools[name]).map((name) => withCodingAliases(tools[name]()));
}
