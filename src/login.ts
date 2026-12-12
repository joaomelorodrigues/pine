import fs from "node:fs";
import path from "node:path";
import readline from "node:readline";
import type { ModelRuntime } from "@earendil-works/pi-coding-agent";
import type { PineConfig } from "./config.ts";
import { modelRuntime } from "./models.ts";
import { openInSystem } from "./util.ts";

/** Providers whose usual way in is a browser sign-in with a subscription. */
const OAUTH_FIRST = ["anthropic", "openai-codex", "github-copilot", "google-ai-ultra"];

/** Default auth method when the caller did not ask for one explicitly. */
export function defaultLoginKind(provider: string, auth?: { apiKey?: unknown; oauth?: unknown }): "api_key" | "oauth" {
	if (OAUTH_FIRST.includes(provider)) return "oauth";
	if (auth?.oauth && !auth?.apiKey) return "oauth";
	return "api_key";
}

export interface Prompter {
	text(message: string): Promise<string>;
	secret(message: string): Promise<string>;
	say(line: string): void;
	open(url: string): void;
	/** A choice among a few, for a prompter that can show one. Without it the options are printed and a number is asked for. */
	select?(message: string, options: Array<{ id: string; label: string; description?: string }>): Promise<string>;
	/** A code to enter on a page, for a prompter that shows the two apart. Without it they are said in a line and the page is opened. */
	device?(uri: string, code: string): void;
}

/**
 * Read one line without showing it. The prompt stays on screen and says that the input is hidden,
 * so a silent cursor is not mistaken for a hang. Works for typing and for pasting.
 */
export function readSecret(message: string, input: NodeJS.ReadableStream & { setRawMode?(on: boolean): unknown; isTTY?: boolean } = process.stdin, output: NodeJS.WritableStream = process.stdout): Promise<string> {
	return new Promise((resolve, reject) => {
		output.write(`${message} (input is hidden; paste or type it, then press enter): `);
		let value = "";
		const raw = Boolean(input.isTTY && input.setRawMode);
		if (raw) input.setRawMode!(true);
		const cancel = () => finish(new Error("cancelled"));
		const finish = (err?: Error) => {
			input.off("data", onData);
			input.off("end", cancel);
			input.off("close", cancel);
			input.off("error", finish);
			if (raw) input.setRawMode!(false);
			input.pause();
			output.write("\n");
			if (err) reject(err);
			else resolve(value.trim());
		};
		const onData = (chunk: Buffer | string) => {
			for (const ch of chunk.toString("utf8")) {
				if (ch === "\r" || ch === "\n") return finish();
				if (ch === "\x03" || ch === "\x04") return cancel();
				if (ch === "\x7f" || ch === "\b") value = value.slice(0, -1);
				else if (ch >= " ") value += ch;
			}
		};
		input.once("end", cancel);
		input.once("close", cancel);
		input.once("error", finish);
		input.on("data", onData);
		input.resume();
	});
}

const terminalPrompter = (): Prompter & { close(): void } => {
	// A readline interface per question: one that stays open would redraw the line and wipe a prompt
	// printed outside it, and would fight the raw-mode reader over the keyboard.
	const ask = (q: string) =>
		new Promise<string>((resolve, reject) => {
			const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
			const cancel = () => reject(new Error("cancelled"));
			rl.once("close", cancel);
			rl.question(q, (answer) => {
				rl.off("close", cancel);
				rl.close();
				resolve(answer);
			});
		});
	return {
		text: (m) => ask(`${m} `),
		secret: (m) => readSecret(m),
		say: (line) => console.log(line),
		open: openInSystem,
		close: () => process.stdin.pause(),
	};
};

async function runtime(cfg: PineConfig): Promise<ModelRuntime> {
	process.env.PI_CODING_AGENT_DIR = path.join(cfg.dataDir, "pi");
	process.env.PI_SKIP_VERSION_CHECK = "1";
	process.env.PI_TELEMETRY = "0";
	fs.mkdirSync(process.env.PI_CODING_AGENT_DIR, { recursive: true });
	return modelRuntime(cfg.home);
}

/** Every provider pi knows here: its own and the ones of models.json. */
export async function knownProviders(cfg: PineConfig): Promise<string[]> {
	return (await runtime(cfg)).getProviders().map((p: any) => p.id);
}

/**
 * Sign in to a model provider with pi's own login flow and store the credential in
 * <home>/auth.json (mode 600). Agents cannot read that file.
 */
export async function login(cfg: PineConfig, provider: string, type?: "api_key" | "oauth", prompter?: Prompter, signal?: AbortSignal): Promise<string[]> {
	signal?.throwIfAborted();
	const rt = await runtime(cfg);
	signal?.throwIfAborted();
	const meta = rt.getProvider(provider);
	if (!meta) throw new Error(`unknown provider "${provider}". Known: ${rt.getProviders().map((p: any) => p.id).sort().join(", ")}`);
	const own = prompter ? undefined : terminalPrompter();
	const p = prompter ?? own!;
	const kind = type ?? defaultLoginKind(provider, (meta as any).auth);
	try {
		await rt.login(provider, kind, {
			signal,
			prompt: async (q: any) => {
				signal?.throwIfAborted();
				if (q.type === "secret") return p.secret(q.message);
				if (q.type === "select" && p.select) return p.select(q.message, q.options.map((o: any) => ({ id: o.id, label: o.label, description: o.description })));
				if (q.type === "select") {
					q.options.forEach((o: any, i: number) => p.say(`  ${i + 1}) ${o.label}${o.description ? ` - ${o.description}` : ""}`));
					const n = Number(await p.text(`${q.message} [1-${q.options.length}]`));
					return q.options[Math.max(1, Math.min(q.options.length, n || 1)) - 1].id;
				}
				return p.text(q.message);
			},
			notify: (e: any) => {
				if (e.type === "auth_url") {
					p.say(`Open this page to sign in:\n\n  ${e.url}\n${e.instructions ? `\n${e.instructions}\n` : ""}`);
					p.open(e.url);
				} else if (e.type === "device_code" && p.device) p.device(e.verificationUri, e.userCode);
				else if (e.type === "device_code") {
					p.say(`Go to ${e.verificationUri} and enter the code ${e.userCode}`);
					p.open(e.verificationUri);
				} else if (e.message) {
					const links = Array.isArray(e.links) ? e.links.map((l: any) => l?.url).filter((u: unknown): u is string => typeof u === "string" && Boolean(u)).join(" ") : "";
					p.say(links ? `${e.message} (${links})` : e.message);
				}
			},
		});
		await (rt as any).settleCredentialWrites?.();
	} finally {
		own?.close();
	}
	const authFile = path.join(cfg.home, "auth.json");
	if (fs.existsSync(authFile)) fs.chmodSync(authFile, 0o600);
	const models = (await rt.getAvailable(provider, { signal })).map((m) => `${provider}/${m.id}`);
	// A pasted key is stored as it is; only the first request shows whether the provider accepts it.
	const head = kind === "oauth" ? `Signed in to ${provider}.` : `Stored the key for ${provider} (it is checked when the first message is sent).`;
	p.say(`${head} ${models.length} models are available, for example:\n${models.slice(0, 8).map((m) => `  ${m}`).join("\n")}\n\nTo choose one: "defaults": { "model": "<provider/id>" } in pine.json, or /model in the terminal UI.`);
	return models;
}

/** `say` is where the one line about it goes: the terminal for the command, nowhere for the daemon, which must not write to its output. */
export async function logout(cfg: PineConfig, provider: string, say: (line: string) => void = (line) => console.log(line)): Promise<void> {
	const rt = await runtime(cfg);
	if (!rt.getProvider(provider)) throw new Error(`unknown provider "${provider}". Known: ${rt.getProviders().map((p: any) => p.id).sort().join(", ")}`);
	await rt.logout(provider);
	await (rt as any).settleCredentialWrites?.();
	const still = await rt.checkAuth(provider).catch(() => undefined);
	if (still?.source) say(`Removed the stored credential for ${provider}. Note: ${provider} is still active via ${still.source}; unset it or hide ${provider} in Settings > Models (providers.hidden).`);
	else say(`Removed the stored credential for ${provider}.`);
}
