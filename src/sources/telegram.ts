import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { Lexer, type Token } from "marked";
import { Type } from "typebox";
import { fetch as undiciFetch, FormData as UndiciFormData } from "undici";
import { receivedDir } from "../mime.ts";
import type { SourceType } from "../source-types.ts";
import type { SourceApi } from "../sources.ts";
import { errText, truncate, unfolded } from "../util.ts";
import { apiJson, pause } from "../watching.ts";
import { guardFor, ownServer } from "./stream.ts";

// A private chat has its user's positive id. Negative ids are groups or channels, never an owner.
const isUserId = (id: number) => Number.isSafeInteger(id) && id > 0;
export function telegramUsers(allow: unknown = []): number[] {
	if (!Array.isArray(allow) || !allow.every(isUserId)) throw new Error('"allow" takes Telegram user IDs, not group or channel IDs. Leave it out to pair your account.');
	return allow;
}

/** A command must stand alone. A message starting with e.g. "/allowance" is not a decision. */
export function approvalCommand(text: string): { allow: boolean; id?: string } | undefined {
	const match = /^\/(allow|deny)(?:[ \t]+([a-f0-9]{8}))?$/.exec(text);
	return match ? { allow: match[1] === "allow", id: match[2] } : undefined;
}

/**
 * A Telegram bot: the owner writes to it from wherever they are, and the agent answers there.
 *
 * options: { token, allow?, approvals?, apiBase? }
 *   token      the bot's token from @BotFather
 *   allow      Telegram user ids that may talk to it. Without it the bot is paired: it sends a
 *              code to the account that writes to it, and the owner types that code into pine
 *   approvals  also send approval requests to that chat, with buttons (default true)
 *   apiBase    a Bot API server of your own instead of api.telegram.org
 *
 * event "message": { text, name, username, chatId, messageId, images? }
 * It can send: { text, chatId? } goes to the owner's chat.
 *
 * Messages are fetched by long polling: one request that Telegram answers the moment something
 * arrives. Nothing listens on a port, so it works behind any router. Only accounts on `allow`, or
 * the one that was paired, are heard. What anyone else writes reaches no agent; once an account
 * is paired they get no answer at all, and nothing is ever sent to them.
 */
export const type: SourceType = {
	summary: "a Telegram bot: your owner writes to it from anywhere and you answer there; you can also message them through it. Needs the bot's token from @BotFather",
	talks: true,
	sends: 'a Telegram message to your owner: {"text": "..."} in Markdown, which Telegram shows formatted, and with "file" a picture, a video or a sound file from your workspace to go with it',
	files: true,
	// send() refuses every chat but the owner's (`heard`), whatever the message names.
	toOwner: true,
	options: Type.Object(
		{
			token: Type.String({ description: "the bot's token, which @BotFather gives when a bot is made with /newbot (123456789:AA...)", secret: true }),
			allow: Type.Optional(Type.Array(Type.Number(), { description: "Telegram user ids that may talk to the bot. Leave out unless your owner gave you their id: the bot is then paired, which means it sends a code to the account that writes to it and your owner types that code into pine" })),
			approvals: Type.Optional(Type.Boolean({ description: "also send approval requests to the owner there, with buttons to answer them. Default true" })),
			apiBase: Type.Optional(Type.String({ description: "address of a Bot API server of your own, instead of https://api.telegram.org" })),
		},
		{ additionalProperties: false },
	),
	plan(o) {
		// Without a token yet (the owner is about to be asked for it) there is nothing to check.
		if (o.token !== undefined && !/^\d{5,}:[A-Za-z0-9_-]{20,}$/.test(String(o.token))) throw new Error("that is not a bot token. @BotFather gives one that looks like 123456789:AAH... when a bot is created with /newbot");
		const base = ownServer(o.apiBase, "https://api.telegram.org");
		const custom = base !== "https://api.telegram.org";
		const ids = telegramUsers(o.allow);
		return {
			options: { ...o, ...(custom ? { apiBase: base } : {}) },
			opens: true,
			owner: true,
			does: [
				custom ? `connect to the Bot API server ${base} as your bot and wait for messages (your bot token is sent there)` : "connect to Telegram as your bot and wait for messages",
				ids.length ? `listen only to the Telegram user${ids.length === 1 ? "" : "s"} ${ids.join(", ")}` : "listen to nobody until you have paired your own account: the bot sends a code to the account that writes to it, and you type that code into pine",
				"take what that account writes as coming from you, with everything your agents may do for you",
				"send answers back to that chat, and nowhere else",
				"keep the pictures you send there where the agent can read them, for as long as your cleanup settings say (7 days unless you changed it)",
				...(o.approvals === false ? [] : ["send approval requests there too, with buttons, and agents' questions from runs started outside a UI"]),
			],
			tell: ids.length ? "Your owner can write to the bot now." : "Tell your owner to open the bot in Telegram and write anything to it. The bot answers with a six-digit code, and pine asks for that code here. Once they have typed it, that account is the only one the bot listens to.",
		};
	},
};

// ---- Markdown, as Telegram shows it ----------------------------------------------------------------
// Agents write Markdown. Telegram knows a small part of HTML (bold, italic, strike, code, pre,
// blockquote, links), so what an agent sends is turned into that part and nothing else: every bit
// of text is escaped, an agent's own tags included, and a link shows its address beside its text
// (an answer may repeat a page, and a link whose text says one thing and goes to another would be
// how it hides where it goes). Headings become bold lines, lists bullets, tables monospace.

const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

function inline(tokens: Token[] | undefined): string {
	return (tokens ?? [])
		.map((t: any) => {
			switch (t.type) {
				case "strong":
					return `<b>${inline(t.tokens)}</b>`;
				case "em":
					return `<i>${inline(t.tokens)}</i>`;
				case "del":
					return `<s>${inline(t.tokens)}</s>`;
				case "codespan":
					return `<code>${esc(t.text)}</code>`;
				case "br":
					return "\n";
				case "link":
				case "image": {
					const text = t.type === "image" ? esc(t.text) : inline(t.tokens);
					const href = String(t.href ?? "");
					const plain = text.replace(/<[^>]+>/g, "");
					// A bare address shows as itself, and Telegram makes it clickable.
					return !text || plain === esc(href) || plain === esc(href.replace(/^(https?:\/\/|mailto:)/, "")) ? esc(href) : `${text} (${esc(href)})`;
				}
				case "text":
					return t.tokens ? inline(t.tokens) : esc(t.text);
				case "checkbox":
					return t.checked ? "☑ " : "☐ ";
				case "escape":
					return esc(t.text);
				default:
					return esc(t.raw ?? "");
			}
		})
		.join("");
}

function block(t: any, quoted = false): string {
	switch (t.type) {
		case "paragraph":
		case "text":
			return t.tokens ? inline(t.tokens) : esc(t.text);
		case "heading":
			return `<b>${inline(t.tokens)}</b>`;
		case "code": {
			const lang = String(t.lang ?? "").match(/^[\w+#-]+/)?.[0];
			const code = esc(String(t.text).replace(/\n+$/, ""));
			return lang ? `<pre><code class="language-${lang}">${code}</code></pre>` : `<pre>${code}</pre>`;
		}
		case "blockquote": {
			// Telegram has no quote inside a quote: an inner one is shown as its text.
			const inner = blocks(t.tokens, true);
			return quoted ? inner : `<blockquote>${inner}</blockquote>`;
		}
		case "list":
			return t.items
				.map((item: any, i: number) => {
					const mark = item.task ? "" : t.ordered ? `${Number(t.start || 1) + i}. ` : "• ";
					let body = "";
					for (const x of item.tokens) {
						if (x.type === "checkbox") body += inline([x]);
						else if (x.type === "list") body += `\n${block(x, quoted).replace(/^/gm, "    ")}`;
						else if (x.type !== "space") body += (body && !body.endsWith(" ") ? "\n" : "") + block(x, quoted);
					}
					return `${mark}${body.replace(/\n+$/, "")}`;
				})
				.join("\n");
		case "table":
			return `<pre>${esc(String(t.raw).trim())}</pre>`;
		case "hr":
			return "———";
		case "space":
		case "def":
			return "";
		default:
			return esc(String(t.raw ?? "").trim());
	}
}

const blocks = (tokens: Token[], quoted = false) =>
	tokens
		.map((t) => block(t, quoted))
		.filter(Boolean)
		.join("\n\n");

/** What Telegram counts against its limits: the text without the tags. */
const shownLength = (html: string) => html.replace(/<[^>]+>/g, "").replace(/&(amp|lt|gt);/g, "x").length;

/** Keep both halves of a UTF-16 surrogate pair in the same message. */
function* plainChunks(text: string, limit: number) {
	for (let start = 0; start < text.length; ) {
		let end = Math.min(start + limit, text.length);
		if (end < text.length && /[\uD800-\uDBFF]/.test(text[end - 1])) end += end - start === 1 ? 1 : -1;
		yield text.slice(start, end);
		start = end;
	}
}

/**
 * Markdown cut into messages Telegram takes, each as HTML and as the Markdown it came from (sent
 * as it is if Telegram refuses the HTML). The cuts fall between blocks; a block too long for one
 * message is sent as plain text in pieces.
 */
export function telegramChunks(markdown: string, limit = 4000): { html?: string; text: string }[] {
	if (!Number.isSafeInteger(limit) || limit < 1) throw new RangeError("the message limit must be a positive integer");
	const out: { html?: string; text: string }[] = [];
	let html = "";
	let text = "";
	const flush = () => {
		if (html.trim()) out.push({ html: html.trim(), text: text.trim() });
		html = text = "";
	};
	for (const t of Lexer.lex(markdown, { gfm: true })) {
		const piece = block(t);
		if (!piece) continue;
		if (piece.length > limit) {
			flush();
			const raw = String(t.raw).trim();
			for (const text of plainChunks(raw, limit)) out.push({ text });
			continue;
		}
		if (html && html.length + 2 + piece.length > limit) flush();
		html += (html ? "\n\n" : "") + piece;
		text += t.raw;
	}
	flush();
	return out.length ? out : [{ text: markdown.trim() || "(empty message)" }];
}

/** Telegram's answer to HTML it cannot read. */
const unreadable = (e: unknown) => /can't parse entities|unsupported start tag|unexpected end tag/i.test(errText(e));

const MAX_PHOTO = 10 * 1024 * 1024;
/** What a bot may upload in one file. */
const MAX_UPLOAD = 50 * 1024 * 1024;
/** How long a caption under a picture or a video may be. */
const MAX_CAPTION = 1024;

export default async function telegram(source: SourceApi): Promise<void> {
	const o = source.options;
	const fixed = telegramUsers(o.allow);
	const token = String(o.token ?? "");
	if (!token) throw new Error("the bot token is missing");
	source.secret(token);
	const base = ownServer(o.apiBase, "https://api.telegram.org");
	const guard = guardFor(source, new URL(base).hostname, false, 180_000);
	const { signal } = source;

	const api = async (method: string, body: Record<string, unknown> = {}, timeoutMs = 20_000): Promise<any> => {
		const res = await undiciFetch(`${base}/bot${token}/${method}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body), redirect: "error", signal: AbortSignal.any([signal, AbortSignal.timeout(timeoutMs)]), ...(guard ? { dispatcher: guard } : {}) });
		const json: any = await apiJson(res).catch(() => undefined);
		signal.throwIfAborted();
		if (!json?.ok) throw Object.assign(new Error(`Telegram refused ${method}: ${json?.description ?? res.status}`), { code: Number(json?.error_code ?? res.status) });
		return json.result;
	};
	// A wrong token is found out here, and shows as the reason the source is not running.
	const me = await api("getMe");
	signal.throwIfAborted();
	const mediaDir = receivedDir(source, "media");

	// ---- who is heard ------------------------------------------------------------------------------
	const paired = () => (fixed.length ? undefined : source.kv.get<{ id: number; name: string }>("owner"));
	const heard = (id: number) => isUserId(id) && (fixed.includes(id) || paired()?.id === id);
	/** The chat everything unasked goes to. A private chat has the id of its user. */
	const ownerChat = () => fixed[0] ?? paired()?.id;
	/** Who may talk to the bot, said where the sources are listed. */
	const say = () =>
		source.status(
			fixed.length
				? `@${me.username} listens only to the Telegram user${fixed.length === 1 ? "" : "s"} ${fixed.join(", ")}`
				: paired()
					? `@${me.username} listens only to ${paired()!.name || "the paired account"} (Telegram id ${paired()!.id}), which you confirmed`
					: `@${me.username} listens to nobody yet: write to it from your Telegram account, then type the code it sends you into pine`,
		);
	say();

	const send = async (chatId: number, text: string, extra: Record<string, unknown> = {}) => {
		if (!heard(chatId)) throw new Error("that chat is not your owner's");
		const body = text.trim() || "(empty message)";
		let last: any;
		let sent = 0;
		for (const piece of plainChunks(body, 4000)) {
			sent += piece.length;
			last = await api("sendMessage", { chat_id: chatId, text: piece, ...(sent === body.length ? extra : {}) });
		}
		return last;
	};
	/** What an agent wrote, in Markdown, shown with Telegram's formatting. pine's own messages (approvals, pairing) stay plain: they show exactly what is asked. */
	const sendMarkdown = async (chatId: number, markdown: string) => {
		if (!heard(chatId)) throw new Error("that chat is not your owner's");
		for (const chunk of telegramChunks(markdown)) {
			if (chunk.html === undefined) {
				await api("sendMessage", { chat_id: chatId, text: chunk.text });
				continue;
			}
			try {
				await api("sendMessage", { chat_id: chatId, text: chunk.html, parse_mode: "HTML" });
			} catch (e) {
				if (!unreadable(e)) throw e;
				source.log.debug("Telegram could not read the formatting, sent as plain text", errText(e));
				await send(chatId, chunk.text);
			}
		}
	};

	// ---- out: answers, and what an agent sends on its own -------------------------------------------
	/** A picture, a video or a sound file to the owner's chat, with the message as its caption where it fits under one. */
	const sendFile = async (chatId: number, file: { name: string; mime: string; bytes: Buffer }, text: string) => {
		if (!heard(chatId)) throw new Error("that chat is not your owner's");
		if (file.bytes.length > MAX_UPLOAD) throw new Error(`${file.name} is ${Math.round(file.bytes.length / 1024 / 1024)} MB, and Telegram takes files up to 50 MB from a bot. Send a smaller one: a single picture, or the video scaled down with ffmpeg`);
		const [method, field] = file.mime.startsWith("image/") && file.bytes.length <= MAX_PHOTO ? ["sendPhoto", "photo"] : file.mime.startsWith("video/") ? ["sendVideo", "video"] : file.mime.startsWith("audio/") ? ["sendAudio", "audio"] : ["sendDocument", "document"];
		// A message too long for a caption goes first, by itself, so that nothing of it is cut.
		const caption = text.trim();
		const chunks = caption ? telegramChunks(caption) : [];
		const fits = chunks.length === 1 && chunks[0].html !== undefined && shownLength(chunks[0].html) <= MAX_CAPTION;
		if (caption && !fits) await sendMarkdown(chatId, caption);
		const upload = async (html: boolean) => {
			const form = new UndiciFormData();
			form.set("chat_id", String(chatId));
			if (fits && (html || caption.length <= MAX_CAPTION)) form.set("caption", html ? chunks[0].html! : caption);
			if (fits && html) form.set("parse_mode", "HTML");
			form.set(field, new Blob([new Uint8Array(file.bytes)], { type: file.mime }), file.name);
			const res = await undiciFetch(`${base}/bot${token}/${method}`, { method: "POST", body: form, redirect: "error", signal: AbortSignal.any([signal, AbortSignal.timeout(180_000)]), ...(guard ? { dispatcher: guard } : {}) });
			const json: any = await apiJson(res).catch(() => ({}));
			signal.throwIfAborted();
			if (!json.ok) throw new Error(`Telegram refused ${method}: ${json.description ?? res.status}`);
		};
		try {
			await upload(true);
		} catch (e) {
			if (!fits || !unreadable(e)) throw e;
			if (caption.length > MAX_CAPTION) await send(chatId, caption);
			await upload(false);
		}
	};

	source.onSend(async (message) => {
		const chatId = Number(message.chatId ?? ownerChat());
		if (!Number.isFinite(chatId)) throw new Error("nobody is connected yet: your owner has to write to the bot once, and confirm it in pine");
		const file = message.file as { name: string; mime: string; bytes: Buffer } | undefined;
		// Telegram folds nothing: a block the terminal UI would fold is its summary and what it holds.
		const text = unfolded(String(message.text ?? ""));
		if (file && Buffer.isBuffer(file.bytes)) {
			await sendFile(chatId, file, text);
			return `sent to your owner on Telegram, with ${file.name}`;
		}
		await sendMarkdown(chatId, text);
		return "sent to your owner on Telegram";
	});

	// "typing…" while an agent works on something that will be answered here.
	const typing = new Map<number, NodeJS.Timeout>();
	source.on("agent/+/started", (e) => {
		const p = e.payload as any;
		const chatId = Number(p?.reply?.payload?.chatId);
		if (p?.reply?.topic !== `out/source/${source.key}` || !heard(chatId) || typing.has(p.task)) return;
		const tick = () => void api("sendChatAction", { chat_id: chatId, action: "typing" }).catch(() => {});
		tick();
		const h = setInterval(tick, 4500);
		h.unref?.();
		typing.set(p.task, h);
	});
	source.on(["agent/+/done", "agent/+/failed"], (e) => {
		const id = (e.payload as any)?.task;
		clearInterval(typing.get(id));
		typing.delete(id);
	});
	source.onStop(() => typing.forEach((h) => clearInterval(h)));

	// ---- approval requests and questions, to answer from the phone ------------------------------------
	/**
	 * The agents' questions sent here, by the id of the message that asked: the owner's reply to that
	 * message is their answer. Kept in the source's storage, so that a reply after a restart still
	 * finds its question; the latest few only.
	 */
	type Relayed = { message: number; task: number; at: number; buttons?: true };
	const relayed = () => source.kv.get<Relayed[]>("questions") ?? [];
	const questionOf = (message: number | undefined) => (message === undefined ? undefined : relayed().find((q) => q.message === message));
	/**
	 * A question was answered here: its buttons go, so that a second tap does not say the same again.
	 * A reply still answers it. `shown` is what stands in their place (the option that was tapped).
	 */
	const settle = (q: Relayed, shown?: string) => {
		if (!q.buttons) return;
		source.kv.set("questions", relayed().map(({ buttons, ...x }) => (x.message === q.message || !buttons ? x : { ...x, buttons })));
		void api("editMessageReplyMarkup", { chat_id: ownerChat(), message_id: q.message, reply_markup: { inline_keyboard: shown ? [[{ text: shown, callback_data: "noop" }]] : [] } }).catch(() => {});
	};
	if (o.approvals !== false) {
		const asked = new Map<string, Promise<number | undefined>>();
		// A question of a run started from outside (a schedule, an event): the owner may be away from pine's
		// UIs. A question of the owner's own conversation in a UI stays there.
		source.on("question/asked", async (e) => {
			const q = e.payload as any;
			if (q?.outside !== true) return;
			// An agent's own bot carries that agent's questions; a bot for all agents carries every agent's.
			if (source.agent !== undefined && q.agent !== source.agent) return;
			const chat = ownerChat();
			if (chat === undefined) return;
			const options: Array<{ label: string; description?: string; media?: string; image?: string }> = Array.isArray(q.options) ? q.options : [];
			const mediaRefs: string[] = Array.isArray(q.media) ? q.media.filter((m: unknown): m is string => typeof m === "string" && Boolean(m.trim())) : [];
			const head = `${q.agent} asks${q.header ? ` (${truncate(String(q.header), 12)})` : ""}:\n${truncate(String(q.question), 1200)}${mediaRefs.length ? `\n${mediaRefs.map((m) => `[${truncate(m, 60)}]`).join(" ")}` : ""}`;
			const list = options.map((x, i) => {
				const ref = x.media ?? x.image;
				return `${i + 1}. ${truncate(String(x.label), 80)}${ref ? ` [${truncate(String(ref), 60)}]` : ""}${x.description ? `: ${truncate(String(x.description), 200)}` : ""}`;
			}).join("\n");
			// One option is picked with a tap. Where several may be picked, a tap would answer with the first: those are written.
			const buttons = options.length > 0 && q.multiSelect !== true;
			const how = buttons ? "Tap an option, or reply to this message to answer in your own words." : options.length ? "Reply to this message to answer: with a number for an option, or in your own words." : "Reply to this message to answer.";
			// A button says which option by its number, never which question: that is the message it hangs on (`questionOf`).
			const keyboard = { reply_markup: { inline_keyboard: options.map((x, i) => [{ text: truncate(String(x.label), 60), callback_data: `q:${i + 1}` }]) } };
			const msg = await send(chat, `${head}\n\n${list ? `${list}\n\n` : ""}${how}`, buttons ? keyboard : {});
			if (!signal.aborted && msg?.message_id) source.kv.set("questions", [...relayed(), { message: msg.message_id, task: Number(q.task), at: Number(q.at), ...(buttons ? { buttons: true as const } : {}) }].slice(-50));
		});
		source.on("approval/requested", async (e) => {
			const r = e.payload as any;
			if (source.agent !== undefined && r.agent !== source.agent && r.of !== source.agent) return;
			// A question the owner answers by typing (a secret, a sign-in's choice) belongs on their own machine, not in a chat.
			if (r.inputs?.length) return;
			const chat = ownerChat();
			if (chat === undefined) return;
			const always = r.remember ? [{ text: `Always: ${truncate(String(r.remember), 30)}`, callback_data: `ap:${r.id}:2` }] : [];
			const action = (() => {
				const d = r.details;
				if (!d) return truncate(String(r.summary), 1200);
				if (r.tool === "bash" && d.code) return [...(d.said ? [`${d.said} (${r.agent}'s own words)`] : []), ...(d.does ? [`pine sees: ${d.does}`] : []), `bash: ${truncate(String(d.code), 500)}`].join("\n");
				const lines: string[] = [];
				if (d.headline) lines.push(String(d.headline));
				if (Array.isArray(d.facts)) for (const f of d.facts) lines.push(`${f.label}: ${f.value}`);
				if (d.code) lines.push(truncate(String(d.code), 400));
				if (d.more?.text) lines.push(`${d.more.label}: ${truncate(String(d.more.text), 240)}`);
				return truncate(lines.join("\n"), 1200);
			})();
			// A decision in another UI can arrive while the Telegram request is still in flight.
			const sent = send(chat, `Approval needed\nAgent: ${r.agent}${r.task ? ` (task #${r.task})` : ""}\nAction: ${action}\nWhy you are asked: ${r.why}`, { reply_markup: { inline_keyboard: [[{ text: "Allow", callback_data: `ap:${r.id}:1` }, ...always, { text: "Deny", callback_data: `ap:${r.id}:0` }]] } });
			asked.set(r.id, sent.then((m) => m?.message_id, () => undefined));
			await sent;
		});
		// Answered or cancelled elsewhere (in a UI, through the control API): its buttons go here too.
		for (const topic of ["question/answered", "question/cancelled"]) {
			source.on(topic, (e) => {
				const a = e.payload as any;
				const q = relayed().find((x) => x.task === a?.task && x.at === a?.at);
				if (q) settle(q);
			});
		}
		source.on("approval/decided", async (e) => {
			const d = e.payload as any;
			const sent = asked.get(d.id);
			asked.delete(d.id);
			const messageId = await sent;
			if (!signal.aborted && messageId) await api("editMessageReplyMarkup", { chat_id: ownerChat(), message_id: messageId, reply_markup: { inline_keyboard: [[{ text: d.allow ? `Allowed (${d.by})` : `Denied (${d.by})`, callback_data: "noop" }]] } }).catch(() => {});
		});
	}

	// ---- in ----------------------------------------------------------------------------------------
	const photo = async (sizes: any[]): Promise<{ path: string; mimeType: string } | undefined> => {
		const best = sizes.filter((s) => (s.file_size ?? 0) <= MAX_PHOTO).at(-1);
		if (!best) return undefined;
		const file = await api("getFile", { file_id: best.file_id });
		const relPath = typeof file?.file_path === "string" ? file.file_path : "";
		if (!relPath || relPath.length > 512 || relPath.startsWith("/") || /^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(relPath) || /[?#\\\x00-\x1f\x7f]/.test(relPath) || relPath.split("/").some((s: string) => !s || s === "." || s === "..")) return undefined;
		const res = await undiciFetch(`${base}/file/bot${token}/${relPath}`, { redirect: "error", signal: AbortSignal.any([signal, AbortSignal.timeout(30_000)]), ...(guard ? { dispatcher: guard } : {}) });
		if (!res.ok || !res.body) {
			await res.body?.cancel().catch(() => {});
			return undefined;
		}
		const chunks: Buffer[] = [];
		let size = 0;
		const reader = res.body.getReader();
		try {
			for (;;) {
				const { done, value } = await reader.read();
				if (done) break;
				size += value.length;
				if (size > MAX_PHOTO) {
					await reader.cancel().catch(() => {});
					return undefined;
				}
				chunks.push(Buffer.from(value));
			}
		} catch {
			await reader.cancel().catch(() => {});
			return undefined;
		}
		if (signal.aborted) return undefined;
		const buf = Buffer.concat(chunks);
		const safeId = String(best.file_unique_id ?? "").replace(/[^A-Za-z0-9_-]/g, "").slice(0, 64) || "photo";
		const target = path.join(mediaDir, `${Date.now().toString(36)}-${crypto.randomBytes(4).toString("hex")}-${safeId}.jpg`);
		fs.writeFileSync(target, buf, { flag: "wx", mode: 0o600 });
		return { path: target, mimeType: "image/jpeg" };
	};

	/**
	 * An account nobody knows yet writes to a bot that has no owner. Whoever sits at pine has to
	 * show that this account is theirs: the bot sends the account a code, and pine asks for it.
	 * A press of a key cannot say yes to a stranger, and a stranger does not know what to type.
	 * One question at a time; an account the owner turned down is not asked about again.
	 */
	let pairing = false;
	const pair = async (m: any, userId: number, name: string): Promise<boolean> => {
		const denied = source.kv.get<number[]>("denied") ?? [];
		if (fixed.length || paired() || pairing || denied.includes(userId)) return false;
		pairing = true;
		try {
			const code = String(crypto.randomInt(0, 1_000_000)).padStart(6, "0");
			const shown = `${code.slice(0, 3)} ${code.slice(3)}`;
			await api("sendMessage", { chat_id: userId, text: `To connect this Telegram account to pine, type this code into the question pine is showing on your computer:\n\n${shown}\n\nIf you did not expect this message, ignore it.` });
			if (signal.aborted) return false;
			const who = `${name || "somebody"} (${m.from?.username ? `@${m.from.username}, ` : ""}Telegram id ${userId})`;
			const answer = await source.approvals.request(
				`let the Telegram account of ${who} talk to your agents as you through the bot @${me.username}\nIt just wrote: "${truncate(String(m.text ?? m.caption ?? "(a picture)"), 200)}"\nThe bot sent that account a code. If the account is yours, the code is on your phone now.`,
				"what this account writes will count as your own words, with everything your agents may do for you. Only the code proves that the account is yours; deny it if you did not just write to the bot",
				[{ name: "code", label: "code: the six digits the bot just sent to that account in Telegram", secret: false }],
			);
			if (signal.aborted) return false;
			if (!answer.allow) {
				// Turned down by the owner (not merely unanswered): that account is not put to them again.
				if (!["timeout", "aborted", "shutdown", "nobody"].includes(answer.by)) source.kv.set("denied", [...denied, userId].slice(-200));
				return false;
			}
			if (String(answer.values?.code ?? "").replace(/\D/g, "") !== code) {
				await api("sendMessage", { chat_id: userId, text: "That was not the code. Write again to get a new one." }).catch(() => {});
				return false;
			}
			if (!paired()) source.kv.set("owner", { id: userId, name: `${name}${m.from?.username ? ` (@${m.from.username})` : ""}` });
			say();
			return paired()?.id === userId;
		} finally {
			pairing = false;
		}
	};

	const onMessage = async (m: any) => {
		const userId = Number(m.from?.id);
		const chatId = Number(m.chat?.id);
		const name = [m.from?.first_name, m.from?.last_name].filter(Boolean).join(" ");
		if (m.chat?.type !== "private" || chatId !== userId || !isUserId(userId)) return;
		// Unknown senders get no answer at all: nothing to probe, nothing to flood the log with.
		if (!heard(userId) && !(await pair(m, userId, name))) return source.log.debug(`ignored a message from user ${userId}`);
		const text = String(m.text || m.caption || "").trim();
		const images = m.photo ? [await photo(m.photo).catch(() => undefined)].filter(Boolean) : [];
		if (signal.aborted || (!text && !images.length)) return;

		const verdict = approvalCommand(text);
		if (verdict && o.approvals !== false) {
			const pending = source.approvals.pending();
			const id = verdict.id ?? (pending.length === 1 ? pending[0].id : undefined);
			const ok = id ? source.approvals.decide(id, verdict.allow, `telegram:${userId}`) : false;
			return void send(chatId, ok ? "Noted." : "No such open request.").catch(() => {});
		}
		// A reply to the very message that asked is the answer, in the conversation that asked. Nothing
		// else is: an ordinary message, or a reply to anything else, goes where the owner's messages go.
		const question = text && chatId === ownerChat() && o.approvals !== false ? questionOf(Number(m.reply_to_message?.message_id)) : undefined;
		if (question && source.answerQuestion(question, text, { chatId })) return settle(question);
		source.emit("message", { text: text || "(a picture)", name, username: m.from?.username, chatId, messageId: m.message_id, images: images.length ? images : undefined }, { reply: { chatId } });
	};

	const onCallback = async (c: any) => {
		const userId = Number(c.from?.id);
		// A tap on a question's option: the answer a reply with that number would be, to the question of the message the button hangs on.
		const picked = String(c.data ?? "").match(/^q:([1-9]\d*)$/);
		if (picked && heard(userId) && userId === ownerChat() && Number(c.message?.chat?.id) === userId && o.approvals !== false) {
			const question = questionOf(Number(c.message?.message_id));
			const label = String(c.message?.reply_markup?.inline_keyboard?.[Number(picked[1]) - 1]?.[0]?.text ?? picked[1]);
			const ok = question?.buttons ? source.answerQuestion(question, picked[1], { chatId: Number(c.message?.chat?.id ?? userId) }) : false;
			if (ok) settle(question!, `Answered: ${label}`);
			return void api("answerCallbackQuery", { callback_query_id: c.id, text: ok ? "Answered" : "Already answered or gone" }).catch(() => {});
		}
		const m = String(c.data ?? "").match(/^ap:(\w+):([012])$/);
		if (o.approvals === false || !heard(userId) || !m) return void api("answerCallbackQuery", { callback_query_id: c.id }).catch(() => {});
		const ok = source.approvals.decide(m[1], m[2] !== "0", `telegram:${userId}`, m[2] === "2");
		await api("answerCallbackQuery", { callback_query_id: c.id, text: ok ? (m[2] === "0" ? "Denied" : m[2] === "2" ? "Allowed for this conversation" : "Allowed") : "Already answered or expired" }).catch(() => {});
	};

	const poll = async () => {
		const pollSec = 25;
		let offset = source.kv.get<number>("offset") ?? 0;
		let backoff = 1000;
		// Telegram hands a bot's messages to one reader only: with a second one (another pine with this
		// token, a script) this bot gets nothing, which is said where the sources are listed, in pine's words.
		let conflict = false;
		while (!signal.aborted) {
			try {
				const updates: any[] = await api("getUpdates", { offset, timeout: pollSec, allowed_updates: ["message", "callback_query"] }, (pollSec + 10) * 1000);
				if (signal.aborted) return;
				backoff = 1000;
				if (conflict) {
					conflict = false;
					say();
				}
				for (const u of updates) {
					offset = u.update_id + 1;
					source.kv.set("offset", offset);
					// Not awaited: a pairing question stays open until the owner answers, and messages keep coming meanwhile.
					if (u.message) void onMessage(u.message).catch((e) => source.log.warn("a message could not be handled", errText(e)));
					else if (u.callback_query) void onCallback(u.callback_query).catch((e) => source.log.warn("a button press could not be handled", errText(e)));
				}
			} catch (e) {
				if (signal.aborted) break;
				if ((e as any)?.code === 409 && !conflict) {
					conflict = true;
					source.status(`@${me.username} gets no messages: another program reads this bot's messages, and Telegram gives them to one only. Stop that one (another pine with this bot's token, a script), or make a new token for the bot with BotFather (/revoke) and set this source up again with it`);
				}
				source.log.warn(`asking Telegram for messages failed, trying again in ${backoff} ms`, errText(e));
				await pause(backoff, signal);
				backoff = Math.min(backoff * 2, 60_000);
			}
		}
	};
	void poll();
}
