// Renders a standalone HTML design artboard offline to PDF or PNG via the `mcp/design-export`
// helper program (Playwright headless Chromium with all network connections refused).
import { execFile, spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { EXT, PINE_ROOT } from "./config.ts";
import { errText } from "./util.ts";

export type DesignExportFormat = "pdf" | "png";

export const isDesignExportFormat = (v: unknown): v is DesignExportFormat => v === "pdf" || v === "png";

export interface DesignExportResult {
	name: string;
	mime: string;
	bytes: Buffer;
}

const EXPORT_TIMEOUT = 30_000;
const EXPORT_ANSWER = 64 * 1024;
const MAX_EXPORT_BYTES = 50 * 1024 * 1024;
const EXPORT_AT_ONCE = 2;

/**
 * For tests: a program that speaks the one-line JSON protocol of `mcp/design-export.ts` in its
 * place, plus a shorter timeout, so unit tests run without launching a real browser.
 */
export const designExporting: { program?: string[]; timeoutMs?: number } = {};

let exportBusy = 0;
const exportQueue: Array<() => void> = [];

function exportTurn(signal?: AbortSignal): Promise<() => void> {
	return new Promise((resolve, reject) => {
		if (signal?.aborted) return reject(new Error("stopped"));
		const go = () => {
			signal?.removeEventListener("abort", cancel);
			exportBusy++;
			let released = false;
			resolve(() => {
				if (released) return;
				released = true;
				exportBusy--;
				exportQueue.shift()?.();
			});
		};
		const cancel = () => {
			const idx = exportQueue.indexOf(go);
			if (idx >= 0) exportQueue.splice(idx, 1);
			reject(new Error("stopped"));
		};
		if (exportBusy < EXPORT_AT_ONCE) return go();
		exportQueue.push(go);
		signal?.addEventListener("abort", cancel, { once: true });
	});
}

/** Builds the safe output filename (`flyer.html` -> `flyer.pdf` / `flyer.png`). */
export function exportFileName(file: string, format: DesignExportFormat): string {
	const base = path.posix.basename(file.replace(/\\/g, "/")).replace(/[\0-\x1f\x7f]/g, "").trim();
	const stem = base.replace(/\.html?$/i, "").replace(/^\.+$/, "") || "design";
	return `${stem}.${format}`;
}

const clamp = (n: number, min: number, max: number) => Math.max(min, Math.min(max, n));

function runExportHelper(
	job: { input: string; output: string; format: DesignExportFormat; width: number; height: number; scale: number },
	scratch: string,
	signal?: AbortSignal,
): Promise<void> {
	const limit = designExporting.timeoutMs ?? EXPORT_TIMEOUT;
	const program = designExporting.program ?? [process.execPath, path.join(PINE_ROOT, "mcp", `design-export${EXT}`)];
	return new Promise((resolve, reject) => {
		if (signal?.aborted) return reject(new Error("stopped"));
		// Pass only the minimal environment Chromium needs to start — never daemon secrets.
		const env: Record<string, string> = { TMPDIR: scratch };
		const keep = [
			"HOME",
			"PATH",
			"PLAYWRIGHT_BROWSERS_PATH",
			...(process.platform === "win32" ? ["SystemRoot", "windir", "PATHEXT", "USERPROFILE", "LOCALAPPDATA", "APPDATA"] : []),
		];
		for (const k of keep) if (process.env[k]) env[k] = process.env[k]!;
		if (process.platform === "win32") env.TEMP = env.TMP = scratch;

		const child = spawn(program[0], program.slice(1), {
			cwd: scratch,
			env,
			stdio: ["pipe", "pipe", "ignore"],
			detached: true,
			windowsHide: true,
		});
		let out = Buffer.alloc(0);
		let failure: Error | undefined;
		let hard: NodeJS.Timeout | undefined;

		const group = (sig: NodeJS.Signals) => {
			if (process.platform === "win32") {
				if (child.pid) {
					execFile(
						path.join(process.env.SystemRoot ?? "C:\\Windows", "System32", "taskkill.exe"),
						["/PID", String(child.pid), "/T", ...(sig === "SIGKILL" ? ["/F"] : [])],
						{ windowsHide: true },
						() => {},
					);
				}
				return;
			}
			try {
				process.kill(-child.pid!, sig);
			} catch {
				// already gone
			}
		};

		const end = (why: Error) => {
			failure ??= why;
			if (hard || !child.pid) return;
			group("SIGTERM");
			hard = setTimeout(() => group("SIGKILL"), 1000);
		};

		const timer = setTimeout(
			() => end(new Error(`design export did not finish within ${Math.round(limit / 100) / 10} s`)),
			limit + Math.min(3000, limit),
		);
		const stopped = () => end(new Error("stopped"));
		signal?.addEventListener("abort", stopped, { once: true });

		const settle = () => {
			clearTimeout(timer);
			clearTimeout(hard);
			signal?.removeEventListener("abort", stopped);
			if (hard) group("SIGKILL");
			if (failure) return reject(failure);
			let answer: any;
			try {
				answer = JSON.parse(out.toString("utf8").split("\n")[0]);
			} catch {
				// invalid JSON
			}
			if (!answer || typeof answer !== "object" || Array.isArray(answer)) {
				return reject(new Error(out.length ? "the browser gave an answer that cannot be read" : "the browser ended without an answer"));
			}
			if (answer.ok !== true) {
				const msg = typeof answer.error === "string" && answer.error.trim() ? answer.error.replace(/\s+/g, " ").trim().slice(0, 300) : "design export failed";
				return reject(new Error(msg));
			}
			resolve();
		};

		child.stdout.on("data", (d: Buffer) => {
			if (failure) return;
			out = Buffer.concat([out, d]);
			if (out.length > EXPORT_ANSWER) end(new Error("the browser answered with more than expected"));
		});
		child.stdin.on("error", () => {});
		child.on("error", (e) => {
			failure ??= new Error(`pine's browser could not be started (${errText(e)})`);
		});
		// Node also emits close after a failed spawn.
		child.once("close", settle);
		child.stdin.end(`${JSON.stringify({ ...job, timeout: limit })}\n`);
	});
}

interface ExportOptions {
	html: string;
	fileName: string;
	format: DesignExportFormat;
	width: number;
	height: number;
	scale?: number;
	tmpDir?: string;
}

/** Queue workspace exports before inlining their assets, not after allocating a whole document per waiter. */
type ExportRequest = (ExportOptions | { prepare: () => ExportOptions | undefined }) & { signal?: AbortSignal };

/** Renders standalone HTML into PDF or PNG bytes using an isolated offline headless browser. */
export function renderDesignExport(request: ExportOptions & { signal?: AbortSignal }): Promise<DesignExportResult>;
export function renderDesignExport(request: ExportRequest): Promise<DesignExportResult | undefined>;
export async function renderDesignExport(request: ExportRequest): Promise<DesignExportResult | undefined> {
	const release = await exportTurn(request.signal);
	let scratch: string | undefined;
	try {
		if (request.signal?.aborted) throw new Error("stopped");
		const opts = "prepare" in request ? request.prepare() : request;
		if (!opts) return undefined;
		const parent = opts.tmpDir ?? os.tmpdir();
		fs.mkdirSync(parent, { recursive: true });
		scratch = fs.mkdtempSync(path.join(fs.realpathSync(parent), "pine-design-export-"));
		const input = path.join(scratch, "input.html");
		const output = path.join(scratch, `output.${opts.format}`);
		const width = clamp(Math.round(opts.width || 1280), 64, 10_000);
		const height = clamp(Math.round(opts.height || 900), 64, 10_000);
		const scale = clamp(Number(opts.scale) || 2, 1, 4);
		fs.writeFileSync(input, opts.html, "utf8");
		await runExportHelper({ input, output, format: opts.format, width, height, scale }, scratch, request.signal);
		let st: fs.Stats;
		try {
			st = fs.lstatSync(output);
		} catch {
			throw new Error("design export produced no output file");
		}
		if (!st.isFile() || st.size === 0) throw new Error("design export produced an empty file");
		if (st.size > MAX_EXPORT_BYTES) throw new Error(`exported ${opts.format.toUpperCase()} is too large (${Math.round(st.size / (1024 * 1024))} MB)`);
		const bytes = fs.readFileSync(output);
		return {
			name: exportFileName(opts.fileName, opts.format),
			mime: opts.format === "pdf" ? "application/pdf" : "image/png",
			bytes,
		};
	} finally {
		release();
		if (scratch) await fs.promises.rm(scratch, { recursive: true, force: true, maxRetries: 3 });
	}
}
