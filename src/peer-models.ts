// Models one paired pine lends another: the sign-in stays on the pine that has it. The borrowing
// pine sends the request over the peer channel, the lending pine calls the model with its own
// sign-in and streams the answer back. No key, token, header or address ever crosses the channel,
// in either direction.
//
// Pure functions and pi's stream type only: no sockets, no files (src/peers.ts has those).
import crypto from "node:crypto";
import { type AssistantMessage, type AssistantMessageEvent, type AssistantMessageEventStream, createAssistantMessageEventStream, getCurrentSystemMessage, getCurrentTools, type Message, type Model, type SimpleStreamOptions, ToolCallArgumentsStream, type TranscriptContext } from "@earendil-works/pi-ai";
import { ACP_PREFIX, resolveToolDeclarations } from "./acp.ts";
import { PeerError, type PeerRecord, type RateLimiter } from "./peer-protocol.ts";
import { errText } from "./util.ts";

/** The api name pi knows a borrowed model by. */
export const PEER_API = "pine-peer";
/** A paired pine's models are a provider of pi's called `peer-<name>`. */
export const PEER_PREFIX = "peer-";
/** Requests one peer may have open at a time on this pine's models. */
export const MAX_LENT_CALLS = 8;
const MAX_MODELS = 500;
const REF = /^[A-Za-z0-9._-]{1,64}\/[A-Za-z0-9._:@/+=,()[\]-]{1,160}$/;
const PROVIDER_ALL = /^[A-Za-z0-9._-]{1,64}\/\*$/;
const LEVELS = ["off", "minimal", "low", "medium", "high", "xhigh", "max"];

/** What the borrowing pine is told of a model: what it can do, never where it is or how it is reached. */
export interface LentModel {
	/** "provider/id" as the lending pine names it. */
	ref: string;
	name: string;
	reasoning: boolean;
	thinkingLevelMap?: Record<string, string | null>;
	input: ("text" | "image")[];
	contextWindow: number;
	maxTokens: number;
	cost: { input: number; output: number; cacheRead: number; cacheWrite: number };
}

/** The options of a request that may cross. Anything else (apiKey, headers, env, baseUrl...) is dropped on both sides. */
export interface LentOptions {
	reasoning?: string;
	maxTokens?: number;
	temperature?: number;
	cacheRetention?: "none" | "short" | "long";
	toolChoice?: "auto" | "none" | "required";
	disableContinuation?: boolean;
	sessionId?: string;
}

export interface CheckedModelCall {
	ref: string;
	messages: Message[];
	options: LentOptions;
}

const isRecord = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
const count = (v: unknown, fallback = 0): number => (typeof v === "number" && Number.isFinite(v) && v >= 0 ? v : fallback);
const words = (v: unknown, max: number): string | undefined => (typeof v === "string" && v ? v.slice(0, max) : undefined);

/** A model that is this pine's own to lend: not one it borrows itself, and not another company's program (it answers only its own conversations). */
export const lendable = (ref: string): boolean => REF.test(ref) && !ref.startsWith(PEER_PREFIX) && !ref.startsWith(ACP_PREFIX);

/** What the owner lends a peer, cleaned: "*" (all), "provider/*", or "provider/model". */
export function checkLentList(raw: unknown): string[] {
	if (!Array.isArray(raw)) return [];
	const list = raw.filter((x): x is string => typeof x === "string" && (x === "*" || PROVIDER_ALL.test(x) || lendable(x)));
	return list.includes("*") ? ["*"] : [...new Set(list)].slice(0, MAX_MODELS);
}

/** Whether the owner lends `ref` to `peer`. Nothing is lent until they say so, whatever the trust. */
export function modelLentTo(peer: Pick<PeerRecord, "models">, ref: string): boolean {
	if (!lendable(ref)) return false;
	const list = peer.models ?? [];
	return list.includes("*") || list.includes(ref) || list.includes(`${ref.slice(0, ref.indexOf("/"))}/*`);
}

/**
 * Gate of an incoming `model.stream` request (Rule 19). What may be used comes only from this pine's own
 * record of the peer; the options are copied one by one, so that a request can never bring a key,
 * a header or an address of its own.
 */
export function enforceIncomingModelCall(peer: PeerRecord, raw: unknown, limiter: RateLimiter): CheckedModelCall {
	if (!isRecord(raw)) throw new PeerError("bad_request", "invalid model request");
	const ref = typeof raw.model === "string" ? raw.model : "";
	if (!modelLentTo(peer, ref)) throw new PeerError("forbidden", `this model is not shared with "${peer.name}"`);
	const roles = new Set(["system", "user", "assistant", "toolResult"]);
	if (!Array.isArray(raw.messages) || !raw.messages.length || !raw.messages.every((m) => isRecord(m) && roles.has(String(m.role)))) throw new PeerError("bad_request", "invalid messages");
	const quota = limiter.consume(`models:${peer.peerId || peer.name}`, peer.modelRate ?? 0);
	if (!quota.ok) throw new PeerError("rate_limited", `the hourly limit of ${quota.limit} model requests is used up; retry in ${quota.retryAfterSec}s`);
	return { ref, messages: raw.messages as Message[], options: lentOptions(raw.options) };
}

/** Copy the options that may cross, and nothing else. */
export function lentOptions(raw: unknown): LentOptions {
	if (!isRecord(raw)) return {};
	const out: LentOptions = {};
	if (typeof raw.reasoning === "string" && LEVELS.includes(raw.reasoning) && raw.reasoning !== "off") out.reasoning = raw.reasoning;
	if (typeof raw.maxTokens === "number" && Number.isInteger(raw.maxTokens) && raw.maxTokens > 0) out.maxTokens = raw.maxTokens;
	if (typeof raw.temperature === "number" && Number.isFinite(raw.temperature)) out.temperature = raw.temperature;
	if (raw.cacheRetention === "none" || raw.cacheRetention === "short" || raw.cacheRetention === "long") out.cacheRetention = raw.cacheRetention;
	if (raw.toolChoice === "auto" || raw.toolChoice === "none" || raw.toolChoice === "required") out.toolChoice = raw.toolChoice;
	if (raw.disableContinuation === true) out.disableContinuation = true;
	if (typeof raw.sessionId === "string" && raw.sessionId) out.sessionId = raw.sessionId.slice(0, 200);
	return out;
}

/** What a peer says it lends us, cleaned field by field: it goes to pi as model definitions. */
export function readLentModels(raw: unknown): LentModel[] {
	if (!Array.isArray(raw)) return [];
	const out = new Map<string, LentModel>();
	for (const m of raw.slice(0, MAX_MODELS)) {
		if (!isRecord(m) || typeof m.ref !== "string" || !lendable(m.ref)) continue;
		const cost = isRecord(m.cost) ? m.cost : {};
		const map = isRecord(m.thinkingLevelMap)
			? Object.fromEntries(LEVELS.flatMap((l) => {
					const v = (m.thinkingLevelMap as Record<string, unknown>)[l];
					return v === null || (typeof v === "string" && v.length <= 40) ? [[l, v]] : [];
				}))
			: undefined;
		out.set(m.ref, {
			ref: m.ref,
			name: words(m.name, 120) ?? m.ref,
			reasoning: m.reasoning === true,
			...(map && Object.keys(map).length ? { thinkingLevelMap: map as Record<string, string | null> } : {}),
			input: Array.isArray(m.input) && m.input.includes("image") ? ["text", "image"] : ["text"],
			contextWindow: count(m.contextWindow) || 128_000,
			maxTokens: count(m.maxTokens) || 16_384,
			cost: { input: count(cost.input), output: count(cost.output), cacheRead: count(cost.cacheRead), cacheWrite: count(cost.cacheWrite) },
		});
	}
	return [...out.values()];
}

/**
 * The messages as they go to the lending pine. An answer that came from a model of this peer is marked
 * (`PEER_API`) and named as the peer names it, so that its signed thinking can be sent back to the
 * model that wrote it. Tools and instructions go as they stand now, in one leading message.
 */
export function messagesToPeer(context: TranscriptContext, provider: string, tools: ReturnType<typeof getCurrentTools>): Message[] {
	const head = getCurrentSystemMessage(context.messages);
	const { toolsRemoved: _gone, toolsAdded: _had, ...lead } = head ?? { role: "system" as const, content: "", timestamp: 0 };
	const rest = context.messages.filter((m) => m.role !== "system").map((m) => {
		if (m.role !== "assistant" || m.provider !== provider) return m;
		const at = m.model.indexOf("/");
		return at > 0 ? { ...m, api: PEER_API, provider: m.model.slice(0, at), model: m.model.slice(at + 1) } : m;
	});
	return head || tools.length ? [{ ...lead, ...(tools.length ? { toolsAdded: tools } : {}) } as Message, ...rest] : rest;
}

/**
 * The messages as the lending pine gives them to the model. Only an answer this pine produced for the peer
 * counts as the model's own; one the peer got with a sign-in of its own does not, since signed or encrypted
 * thinking may be bound to the account that produced it.
 */
export function messagesFromPeer(messages: Message[], model: { api: string; provider: string; id: string }): Message[] {
	return messages.map((m) => {
		if (m.role !== "assistant" || m.provider !== model.provider || m.model !== model.id) return m;
		return { ...m, api: m.api === PEER_API ? model.api : PEER_API } as Message;
	});
}

/** The lending pine's name for a peer's conversation: a cache key of its own, never one of this pine's conversations. */
export const lentSession = (peerId: string, session: string): string => `peer-${crypto.createHash("sha256").update(`${peerId}\0${session}`).digest("hex").slice(0, 32)}`;

/** One event of the answer on the wire: the change alone, without the message so far that pi repeats in each. */
export interface LentEvent {
	type: string;
	i?: number;
	delta?: string;
	id?: string;
	name?: string;
}

export function eventToPeer(ev: AssistantMessageEvent): LentEvent | undefined {
	switch (ev.type) {
		case "start":
			return { type: "start" };
		case "text_start":
		case "thinking_start":
		case "text_end":
		case "thinking_end":
		case "toolcall_end":
			return { type: ev.type, i: ev.contentIndex };
		case "text_delta":
		case "thinking_delta":
		case "toolcall_delta":
			return { type: ev.type, i: ev.contentIndex, delta: ev.delta };
		case "toolcall_start": {
			const call = ev.partial.content[ev.contentIndex];
			return { type: ev.type, i: ev.contentIndex, ...(call?.type === "toolCall" ? { id: call.id, name: call.name } : {}) };
		}
		default:
			// The end of the answer is the request's result.
			return undefined;
	}
}

/** The finished answer on the wire. `redact` takes this pine's own secrets out of a provider's error text. */
export function answerToPeer(msg: AssistantMessage, redact: (text: string) => string): Record<string, unknown> {
	return {
		content: msg.content,
		usage: msg.usage,
		stopReason: msg.stopReason,
		...(msg.errorMessage ? { errorMessage: redact(msg.errorMessage) } : {}),
		...(msg.responseModel ? { responseModel: msg.responseModel } : {}),
		...(msg.providerThinkingLevel ? { providerThinkingLevel: msg.providerThinkingLevel } : {}),
	};
}

const emptyUsage = () => ({ input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } });

/** The blocks of an answer in the shapes pi knows; anything else is left out. */
function readContent(raw: unknown): AssistantMessage["content"] {
	if (!Array.isArray(raw)) return [];
	return raw.filter((b) => {
		if (!isRecord(b)) return false;
		if (b.type === "text") return typeof b.text === "string";
		if (b.type === "thinking") return typeof b.thinking === "string";
		return b.type === "toolCall" && typeof b.id === "string" && typeof b.name === "string" && isRecord(b.arguments);
	}) as AssistantMessage["content"];
}

/** Puts the answer together again from its events, on the borrowing pine. */
export class LentAnswer {
	readonly msg: AssistantMessage;
	private args = new Map<number, ToolCallArgumentsStream>();

	constructor(model: { provider: string; id: string }) {
		this.msg = { role: "assistant", content: [], api: PEER_API, provider: model.provider, model: model.id, usage: emptyUsage(), stopReason: "stop", timestamp: Date.now() } as AssistantMessage;
	}

	/** The event as pi expects it. Undefined: not one that fits what came before (a newer or broken peer), so nothing is shown for it. */
	take(raw: unknown): AssistantMessageEvent | undefined {
		if (!isRecord(raw)) return undefined;
		const partial = this.msg;
		if (raw.type === "start") return { type: "start", partial };
		const i = raw.i;
		const delta = typeof raw.delta === "string" ? raw.delta : "";
		if (typeof i !== "number" || !Number.isInteger(i) || i < 0 || i > partial.content.length) return undefined;
		const block = partial.content[i];
		switch (raw.type) {
			case "text_start":
				if (block) return undefined;
				partial.content[i] = { type: "text", text: "" };
				return { type: "text_start", contentIndex: i, partial };
			case "thinking_start":
				if (block) return undefined;
				partial.content[i] = { type: "thinking", thinking: "" };
				return { type: "thinking_start", contentIndex: i, partial };
			case "toolcall_start":
				if (block || typeof raw.id !== "string" || typeof raw.name !== "string") return undefined;
				partial.content[i] = { type: "toolCall", id: raw.id, name: raw.name, arguments: {} };
				this.args.set(i, new ToolCallArgumentsStream());
				return { type: "toolcall_start", contentIndex: i, partial };
			case "text_delta":
				if (block?.type !== "text") return undefined;
				block.text += delta;
				return { type: "text_delta", contentIndex: i, delta, partial };
			case "thinking_delta":
				if (block?.type !== "thinking") return undefined;
				block.thinking += delta;
				return { type: "thinking_delta", contentIndex: i, delta, partial };
			case "toolcall_delta": {
				const args = this.args.get(i);
				if (block?.type !== "toolCall" || !args) return undefined;
				partial.content[i] = { ...block, arguments: args.append(delta) };
				return { type: "toolcall_delta", contentIndex: i, delta, partial };
			}
			case "text_end":
				return block?.type === "text" ? { type: "text_end", contentIndex: i, content: block.text, partial } : undefined;
			case "thinking_end":
				return block?.type === "thinking" ? { type: "thinking_end", contentIndex: i, content: block.thinking, partial } : undefined;
			case "toolcall_end":
				return block?.type === "toolCall" ? { type: "toolcall_end", contentIndex: i, toolCall: block, partial } : undefined;
			default:
				return undefined;
		}
	}

	/** The whole answer, as the lending pine had it: it takes the place of what the events built. */
	finish(raw: unknown): AssistantMessage {
		const r = isRecord(raw) ? raw : {};
		const usage = isRecord(r.usage) ? r.usage : {};
		const cost = isRecord(usage.cost) ? usage.cost : {};
		const reason = r.stopReason;
		const known = reason === "stop" || reason === "length" || reason === "toolUse" || reason === "error" || reason === "aborted";
		Object.assign(this.msg, {
			content: readContent(r.content),
			usage: {
				input: count(usage.input),
				output: count(usage.output),
				cacheRead: count(usage.cacheRead),
				cacheWrite: count(usage.cacheWrite),
				totalTokens: count(usage.totalTokens),
				cost: { input: count(cost.input), output: count(cost.output), cacheRead: count(cost.cacheRead), cacheWrite: count(cost.cacheWrite), total: count(cost.total) },
			},
			stopReason: known ? reason : "error",
			...(known ? (words(r.errorMessage, 4000) ? { errorMessage: words(r.errorMessage, 4000) } : {}) : { errorMessage: "the paired computer sent an answer pine does not understand" }),
			...(words(r.responseModel, 200) ? { responseModel: words(r.responseModel, 200) } : {}),
			...(words(r.providerThinkingLevel, 40) ? { providerThinkingLevel: words(r.providerThinkingLevel, 40) } : {}),
		});
		return this.msg;
	}
}

/** Sends one request to the pine `peer` and hands on its events; resolves with the finished answer. */
export type AskPeer = (peer: string, request: { model: string; messages: Message[]; options: LentOptions }, onEvent: (ev: unknown) => void, signal?: AbortSignal) => Promise<unknown>;

/** A borrowed model as pi calls it. */
export function streamFromPeer(ask: AskPeer, peer: string, model: Model<any>, context: TranscriptContext, options?: SimpleStreamOptions): AssistantMessageEventStream {
	const out = createAssistantMessageEventStream();
	const answer = new LentAnswer(model);
	const end = (msg: AssistantMessage) => {
		if (msg.stopReason === "error" || msg.stopReason === "aborted") out.push({ type: "error", reason: msg.stopReason, error: msg });
		else out.push({ type: "done", reason: msg.stopReason as "stop" | "length" | "toolUse", message: msg });
		out.end(msg);
	};
	(async () => {
		options?.signal?.throwIfAborted();
		// The hooks pine has on a request get the tools alone, as for an ACP program: the wire format of the real provider is made on the other side.
		const tools = await resolveToolDeclarations(getCurrentTools(context.messages), options?.onPayload, model);
		const request = { model: model.id, messages: messagesToPeer(context, model.provider, tools), options: lentOptions(options) };
		let heard = false;
		const raw = await ask(peer, request, (ev) => {
			if (!heard) {
				heard = true;
				void Promise.resolve(options?.onResponse?.({ status: 200, headers: {} }, model)).catch(() => {});
			}
			const event = answer.take(ev);
			if (event) out.push(event);
		}, options?.signal);
		const msg = answer.finish(raw);
		// Nobody here stopped it: the other pine did (it is shutting down).
		if (msg.stopReason === "aborted" && !options?.signal?.aborted) Object.assign(msg, { stopReason: "error", errorMessage: `${peer} stopped the request` });
		end(msg);
	})().catch((e) => {
		const msg = answer.msg;
		msg.stopReason = options?.signal?.aborted ? "aborted" : "error";
		msg.errorMessage = options?.signal?.aborted ? "Request was aborted" : `${peer}: ${errText(e)}`;
		end(msg);
	});
	return out;
}

/** The provider of one peer, for pi's `registerProvider`. */
export function peerProvider(ask: AskPeer, peer: string, models: LentModel[]) {
	return {
		name: `Shared by ${peer}`,
		api: PEER_API,
		// Nobody's key: the other pine signs in. pi wants something here for a provider to count as ready.
		apiKey: "peer",
		baseUrl: "peer:",
		streamSimple: (model: Model<any>, context: TranscriptContext, options?: SimpleStreamOptions) => streamFromPeer(ask, peer, model, context, options),
		models: models.map((m) => ({ id: m.ref, name: m.name, api: PEER_API, reasoning: m.reasoning, ...(m.thinkingLevelMap ? { thinkingLevelMap: m.thinkingLevelMap } : {}), input: m.input, cost: m.cost, contextWindow: m.contextWindow, maxTokens: m.maxTokens })),
	};
}
