// Where the owner writes: the message, the files that go with it, and under it what the
// conversation runs on (folder, model, reasoning, mode), each a click away.
import { Combobox as ComboboxPrimitive } from "@base-ui/react";
import { AtSignIcon, ArchiveIcon, ArrowRightToLineIcon, ArrowUpIcon, ArrowUpRightIcon, ClipboardListIcon, ClockIcon, EyeIcon, LayoutTemplateIcon, ListEndIcon, MessageCircleQuestionIcon, MessageSquareIcon, PaperclipIcon, PlusIcon, RadarIcon, ShieldCheckIcon, SquareIcon, WaypointsIcon, XIcon } from "lucide-react";
import { Alert, AlertAction, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Attachment as Chip, AttachmentAction, AttachmentActions, AttachmentGroup, AttachmentContent, AttachmentDescription, AttachmentMedia, AttachmentTitle, AttachmentTrigger } from "@/components/ui/attachment";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Combobox, ComboboxContent, ComboboxGroup, ComboboxItem, ComboboxLabel, ComboboxList, ComboboxSeparator, useComboboxAnchor } from "@/components/ui/combobox";
import { HoverCard, HoverCardContent, HoverCardTrigger } from "@/components/ui/hover-card";
import { InputGroup, InputGroupAddon, InputGroupButton, InputGroupTextarea } from "@/components/ui/input-group";
import { Kbd } from "@/components/ui/kbd";
import { Spinner } from "@/components/ui/spinner";
import { lookOf } from "@/components/agent-face";
import { AgentAvatar } from "@/components/agent-avatar";
import { BoardMentionItemIcon, focusTextareaAt } from "@/components/composer-combobox";
import { ComposerFooterBar, DraftLoopStrip } from "@/components/composer-footer-bar";
import { DictationMicButton, useDictation } from "@/components/dictation-control";
import { ConversationChip } from "@/components/conversation-chip";
import { DesignChip, sentDesignChipProps } from "@/components/design-chip";
import { fileIconOf } from "@/components/file-icon";
import { HoverTooltip, useCanHover } from "@/components/hover-tooltip";
import { LightboxDialog, type LightboxSlideEntry } from "@/components/image-lightbox";
import { FooterTipOffset } from "@/components/model-effort-picker";
import { opening, QuoteChip, QuoteReply } from "@/components/quote-chip";
import { ReadAloudComposerButton } from "@/components/read-aloud-control";
import { RoomPresenceBar, useTypingRelay } from "@/components/room-presence-bar";
import { ScrollContent } from "@/components/scroll-content";
import { StashChip } from "@/components/stash-chip";
import { DictationStrip } from "@/components/voice-strip";
import { ScrollArea } from "@/components/ui/scroll-area";
import { TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import type { ComposerCardSlot } from "@/components/question-card";
import { useMediaQuery } from "usehooks-ts";
import { useIsMobile } from "@/hooks/use-mobile";
import { cn } from "@/lib/utils";
import { api } from "./api.ts";
import { bridge } from "./bridge.ts";
import { COMMANDS, findSlash, runSlash } from "./commands.ts";
import { findAtMention, replaceAtMention } from "./composer-mentions.ts";
import { copyPngBlob } from "./image-copy.ts";
import { type Attachment, attachmentMention, chipMention, mentionOf, pinToDesignChip, PREVIEWS, selectionToDesignChip, type SentDesignChip, type SentReference, store, type Tab, useModel, useSignal } from "./model.ts";
import type { DesignWorkspaceInfo } from "../../src/design.ts";
import { questionLabel } from "./questions.ts";
import { readAloud, supportsSpeech } from "./read-aloud.ts";
import { type Automation, type AutomationLists, automationMention, automationsByAgent } from "./automations.ts";
import { EVERY } from "./entries.ts";
import { automationLists, knownAutomations, whenShort } from "./things.ts";
import { enterInsertsNewline, errText, folderPath, isFolderPath, macKeys, shortcut, size, splitNamed, submitsOnEnter, tilde, withPaths } from "./text.ts";
import { matchRemoteDelegate } from "../../src/peer-name.ts";
import { isUntrustedSession, MAX_REFERENCES } from "../../src/references.ts";
import { remoteAgentAbout, remoteAgentInList } from "./peer-names.ts";
import type { Carried } from "./sidebar/reorder.ts";
import { activeSkillsFor, ghostSuggestion, isSkillInvocation, isSkillSubmenu, searchSkillsForSlash, skillCommandEntry, slashTokenAt, suggestSkills } from "../../src/skill-suggest.ts";
import { agentName } from "./agent-names.ts";
import { agentNameKey } from "../../src/agent-name.ts";
import { type BoardMentionItem, boardMentionToken, boardMentionValue, formatBoardItemMentionAbout, formatBoardMentionAbout, matchBoardItemsForMention, matchBoardsForMention, parseBoardMentionQuery } from "../../src/board-mentions.ts";

const QUEUE_HOLD_MS = 100;
const BTW_HOLD_MS = 160;

type SendMode = "send" | "queue" | "btw";
type ModifierState = { altKey: boolean; metaKey: boolean; ctrlKey: boolean; shiftKey: boolean };

/** Whether the Queue modifier is held (`⌥` on desktop; `⌥⌘`/`Ctrl+Alt` on touch). */
function isQueueModifier(e: ModifierState, mac: boolean, newlineByDefault: boolean): boolean {
	if (newlineByDefault) return e.altKey && !e.shiftKey && (mac ? e.metaKey : e.ctrlKey);
	return e.altKey && !e.metaKey && !e.ctrlKey && !e.shiftKey;
}

/** Whether the `/btw` side-question modifier is held (`⌘` on Mac, `Ctrl` on Win/Linux; `⇧⌘`/`Ctrl+Shift` on touch). */
function isBtwModifier(e: ModifierState, mac: boolean, newlineByDefault: boolean): boolean {
	const primary = mac ? e.metaKey && !e.ctrlKey : e.ctrlKey && !e.metaKey;
	if (newlineByDefault) return primary && e.shiftKey && !e.altKey;
	return primary && !e.shiftKey && !e.altKey;
}

function SendHintRow({ dot, title, code, about, keys }: { dot: string; title: string; code?: string; about: string; keys: string }) {
	return (
		<div className="flex items-start justify-between gap-3">
			<div className="flex min-w-0 items-start gap-2">
				<span className={cn("mt-1 size-2 shrink-0 rounded-full", dot)} aria-hidden="true" />
				<div className="min-w-0">
					<div className="flex items-baseline gap-1 font-medium text-popover-foreground">
						<span>{title}</span>
						{code ? <code className="font-mono font-normal text-muted-foreground">{code}</code> : null}
					</div>
					<div className="text-muted-foreground">{about}</div>
				</div>
			</div>
			<Kbd className="shrink-0">{keys}</Kbd>
		</div>
	);
}

/** Strip lightweight markdown markers (`**Snatch**`, `` `code` ``, `[text](url)`) for clean single-line picker descriptions. */
function plainAbout(raw: string | undefined): string {
	if (!raw) return "";
	return raw
		.replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
		.replace(/[*_`~#]+/g, "")
		.replace(/\s+/g, " ")
		.trim();
}

/** Relays host typing status and renders live `typing…` / room-agent `working…` presence above the composer. */
function SharedRoomPresenceBar({ tab, draft }: { tab: Tab; draft: string }) {
	useModel(store);
	const hasGuests = tab.kind === "chat" && !tab.isDraft && store.hasChatGuests(tab.agent, tab.session);
	useTypingRelay({
		enabled: hasGuests,
		targetKey: `${tab.agent}:${tab.session}`,
		draft,
		send: (typing) => store.sendHostTyping(tab.agent, tab.session, typing),
	});

	if (tab.kind !== "chat" || tab.isDraft) return null;
	const typers = store.typingInRoom(tab.key).filter((t) => Boolean(t.grantId));
	const working = store.workingAgentsInRoom(tab.key);
	return <RoomPresenceBar typers={typers} working={working} />;
}

/** Narrow wrapper so loading a referenced conversation's preview only re-renders this chip, not the whole composer. */
function ComposerReferenceChip({ reference, onOpen, onRemove }: { reference: SentReference; onOpen: () => void; onRemove: () => void }) {
	useModel(PREVIEWS);
	const liveConv = store.conversations.get(reference.agent)?.find((c) => c.session === reference.session);
	return (
		<ConversationChip
			reference={reference}
			title={liveConv ? store.titleOf(reference.agent, reference.session) : reference.title}
			last={liveConv?.last ?? reference.last}
			preview={store.conversationPreview(reference.agent, reference.session)}
			attention={store.previewAttention(reference.agent, reference.session)}
			metadata={store.previewMetadata(reference.agent, reference.session, { hideContextLabel: true })}
			onPreview={() => void store.loadConversationPreview(reference.agent, reference.session)}
			onOpen={onOpen}
			onRemove={onRemove}
		/>
	);
}

const NOTICE = "@container/notice wrap-anywhere has-data-[slot=alert-action]:pr-2.5";
const NOTICE_ACTIONS = "static col-start-2 flex items-center gap-1 pt-1 @md/notice:col-start-3 @md/notice:row-span-2 @md/notice:row-start-1 @md/notice:self-center @md/notice:pt-0";

const MAX_FILE = 20 * 1024 * 1024;
const MAX_FILES = 10;
/** For a composer with no card host (a story). */
const noSubscribe = () => () => {};
const noLooks = () => "";

const toBase64 = (buf: ArrayBuffer) => {
	const bytes = new Uint8Array(buf);
	if ("toBase64" in bytes && typeof bytes.toBase64 === "function") return bytes.toBase64() as string;
	let out = "";
	for (let i = 0; i < bytes.length; i += 0x8000) out += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
	return btoa(out);
};

/** Files for the next message, as copies. What is dropped goes in by its path instead where that can be used (`dropFiles`). */
export async function attach(tab: Tab, files: File[]): Promise<void> {
	const full = () => {
		if (tab.attachments.filter((a) => !a.path).length < MAX_FILES) return false;
		store.flash("At most 10 files per message.", "bad");
		return true;
	};
	for (const file of files) {
		if (full()) break;
		if (file.size > MAX_FILE) {
			store.flash(`${file.name} is larger than 20 MB.`, "bad");
			continue;
		}
		const name = file.name || `pasted-${Date.now()}.png`;
		const duplicate = () => tab.attachments.some((a) => a.name === name && a.size === file.size);
		if (duplicate()) continue;
		const bytes = await store.attempt(() => file.arrayBuffer());
		// A second paste or drop can finish while this file is being read.
		if (!bytes || duplicate()) continue;
		if (full()) break;
		const item: Attachment = { name, size: file.size, data: toBase64(bytes) };
		if (/^image\/(png|jpeg|gif|webp)$/.test(file.type)) item.preview = URL.createObjectURL(file);
		tab.attachments.push(item);
		tab.touchDraft();
	}
}

/** Whether a drag event carries OS files (and is not an in-app tab drag). */
export function isFileDrag(e: React.DragEvent | DragEvent): boolean {
	if (store.dragging || store.tabDragIn) return false;
	const dt = e.dataTransfer;
	if (!dt) return false;
	return [...dt.types].includes("Files");
}

/** Writes a mention at the caret of a tab's composer, while one is shown. */
const inserters = new WeakMap<Tab, (token: string) => void>();
/** Puts a mention into the message being written: where the caret is, or at the end while its composer is not shown. */
export function mentionInChat(tab: Tab, token: string): void {
	const insert = inserters.get(tab);
	if (insert) insert(token);
	else tab.insertMention(token);
}

/** Why the agent of a conversation cannot be asked to hand work to an agent of a paired computer; none where it can. */
export function peerRefusal(tab: Tab, peer: { agent: string; peer: string; online: boolean }): string | undefined {
	const own = store.agents.find((a) => a.id === tab.agent);
	if (isUntrustedSession(tab.session) || store.hasChatGuests(tab.agent, tab.session)) return "not in this chat";
	if (!own || !matchRemoteDelegate(own.delegates, peer.agent, peer.peer, { isMain: own.main })) return `not allowed for ${agentName(tab.agent)}`;
	return peer.online ? undefined : "offline";
}

/** Take a row of the side bar that was let go on a conversation: an agent is mentioned where the caret is, and a chat goes along as a reference. */
export function takeRow(tab: Tab, row: Carried): void {
	const refuse = (why: string) => store.flash(why, "warn", 4000);
	const peer = store.peerAgentEntry(row.agent);
	if (row.session !== undefined) {
		if (store.isPeerTarget(row.agent)) return refuse("A chat on another computer cannot be referenced here.");
		if (isUntrustedSession(row.session)) return refuse("Incognito conversations cannot be referenced.");
		if (row.agent === tab.agent && row.session === tab.session) return refuse("A conversation cannot reference itself.");
		if (!store.addReference(tab, { agent: row.agent, session: row.session }) && tab.references.length >= MAX_REFERENCES) return refuse(`A message takes up to ${MAX_REFERENCES} references.`);
		return store.ask_("focus-input");
	}
	if (tab.kind !== "chat") return refuse("Agents cannot be mentioned in a chat with another computer.");
	if (row.agent === tab.agent) return refuse(`This chat is already with ${agentName(row.agent)}.`);
	const why = store.isPeerTarget(row.agent) ? (peer ? peerRefusal(tab, peer) : "offline") : undefined;
	if (why) return refuse(`${agentName(row.agent)}: ${why}.`);
	mentionInChat(tab, `@${row.agent}`);
}

/** Where the system puts what an app hands over for a moment: gone again before an agent may read it. */
const PASSING = /^(?:\/private)?\/(?:var\/folders|tmp)\//;

/** Whether the agent of a conversation reads a dropped file where it lies: on this computer, and with the owner's whole account. */
const readsInPlace = (tab: Tab): boolean =>
	tab.kind === "chat" && !store.remote && !isUntrustedSession(tab.session) && !store.hasChatGuests(tab.agent, tab.session) && ["auto", "bypass"].includes(store.modeOf(tab));

/**
 * Take what was dropped: folders and files go with the message by their path, named in the text with a chip above it. A file is copied (`attach`) where its
 * path is of no use to the agent, and a picture always, so that the model sees it. Extracts files and folders
 * synchronously before any async work clears `DataTransfer`.
 */
export async function dropFiles(tab: Tab, dt: DataTransfer): Promise<boolean> {
	const entries = [...dt.items].filter((i) => i.kind === "file");
	const folders: File[] = [];
	let files: File[] = [];
	if (entries.length) {
		for (const entry of entries) {
			const file = entry.getAsFile();
			if (!file) continue;
			if (entry.webkitGetAsEntry()?.isDirectory) folders.push(file);
			else files.push(file);
		}
	} else if (dt.files.length) {
		files.push(...dt.files);
	}
	if (!folders.length && !files.length) return false;
	const tokens: string[] = [];
	if (folders.length) {
		// A folder from the Finder is one of this computer's, which another machine's pine does not have.
		const elsewhere = store.remote ?? (tab.kind === "chat" ? undefined : "another computer");
		if (elsewhere) store.flash(`That folder is on this computer, but ${agentName(tab.agent)} works on ${elsewhere}.`, "warn", 7000);
		else {
			const dirs = folders.map((f) => bridge.pathOf(f)).filter(Boolean);
			tokens.push(...dirs.map((dir) => tab.addPath(folderPath(dir))));
			if (dirs.length < folders.length) store.flash("Pine could not tell where that folder is. Write its path in the message instead.", "warn", 7000);
		}
	}
	if (files.length && readsInPlace(tab)) {
		files = files.filter((file) => {
			if (/^image\/(png|jpeg|gif|webp)$/.test(file.type) && file.size <= MAX_FILE) return true;
			const at = bridge.pathOf(file);
			if (!at || PASSING.test(at)) return true;
			tokens.push(tab.addPath(at));
			return false;
		});
	}
	if (tokens.length) {
		mentionInChat(tab, tokens.join(" "));
	}
	if (files.length) await attach(tab, files);
	return true;
}

const pngNameOf = (name: string): string => {
	if (/\.png$/i.test(name)) return name;
	return /\.[^./\\]+$/.test(name) ? name.replace(/\.[^./\\]+$/, ".png") : `${name}.png`;
};

/** Replace an attached image in place with an annotated PNG exported from the lightbox. */
export async function replaceAttachment(tab: Tab, target: Attachment, file: File): Promise<void> {
	const nextName = pngNameOf(target.name);
	if (file.size > MAX_FILE) {
		store.flash(`${nextName} is larger than 20 MB.`, "bad");
		throw new Error("attachment too large");
	}
	const bytes = await store.attempt(() => file.arrayBuffer());
	if (!bytes) throw new Error("could not read annotated image");
	const idx = tab.attachments.indexOf(target);
	if (idx === -1) return;
	const oldName = target.name;
	const oldPreview = target.preview;
	const nextPreview = URL.createObjectURL(file);
	tab.attachments[idx] = { name: nextName, size: file.size, data: toBase64(bytes), preview: nextPreview };
	if (oldName !== nextName) {
		const oldToken = attachmentMention(oldName);
		const nextToken = attachmentMention(nextName);
		if (tab.draft.includes(oldToken)) tab.draft = tab.draft.replaceAll(oldToken, nextToken);
	}
	if (oldPreview?.startsWith("blob:")) URL.revokeObjectURL(oldPreview);
	tab.touchDraft();
}

/** The `@` being typed at the caret. An agent of a paired computer has a second one in it: `@dev@studio`. */
const AT = /(?:^|\s)@([^\s@]*(?:@[a-z0-9_-]*)?)$/;

interface Suggestion {
	value: string;
	label: string;
	/** What the row shows of an automation, whose `label` is what is written. */
	name?: string;
	about?: string;
	/** Namespace step ending in `:` (`/skill:`, `/skill:<pack>:`): inserts without a trailing space and opens the next level. */
	submenu?: boolean;
	/** `@` completion group: `"agent"`, `"board"`, `"board-item"`, `"design"`, `"conversation"`, `"automation"`, or `"file"`. */
	group?: "agent" | "board" | "board-item" | "design" | "conversation" | "automation" | "file";
	/** Inline `@board` / `@board:<name>` token when `group === "board"`. */
	boardToken?: string;
	/** Target board item when `group === "board-item"`. */
	boardItem?: {
		id: number;
		boardName: string;
		kind: "task" | "note";
		state?: "open" | "taken" | "done" | "failed" | "blocked";
		token: string;
	};
	/** When `group === "automation"`: which it is, and the agent it is listed under. */
	automation?: { kind: Automation["kind"]; under: string };
	/** Target participant agent when `group === "agent"`. */
	agentItem?: { id: string; handle?: string; color?: string; initials?: string; shape?: string; material?: string; expression?: string; main?: boolean; remote?: boolean; /** Of a paired computer, by its address. */ peer?: boolean; grantId?: string; hostName?: string; online?: boolean };
	/** Target reference when `group === "conversation"`. */
	ref?: SentReference;
	/** Target Design frame when `group === "design"`. */
	designRef?: SentDesignChip;
	/** Disabled suggestion (e.g. incognito `~u` conversation). */
	disabled?: boolean;
}

const AUTOMATION_ICON = { source: RadarIcon, schedule: ClockIcon, route: WaypointsIcon };

/**
 * The automations `@` offers, under the agent each belongs to and this chat's agent first. Only the main agent
 * can look at or change those of others, so any other agent's chat has its own and those for all agents.
 */
function automationSuggestions(tab: Tab, lists: AutomationLists, q: string): Suggestion[] {
	const main = store.agents.find((a) => a.main)?.id ?? "main";
	const all = tab.agent === main;
	const order = [tab.agent, ...(all ? store.agents.map((a) => a.id).filter((id) => id !== tab.agent).sort((a, b) => agentName(a).localeCompare(agentName(b))) : [])];
	return automationsByAgent(lists, order, main)
		.flatMap((s) => s.items.filter((a) => all || a.kind !== "route" || a.route.of === tab.agent).map((a): Suggestion => {
			const mention = automationMention(a);
			const [name, about] =
				a.kind === "source" ? [a.source.name, a.source.description ?? a.source.type]
				: a.kind === "schedule" ? [a.schedule.name, whenShort(a.schedule)]
				: [a.route.name, `when ${a.route.on.join(" or ")}`];
			return { value: `auto:${s.agent}:${mention}`, label: mention, name, about, group: "automation", automation: { kind: a.kind, under: s.agent === EVERY ? EVERY : agentName(s.agent) } };
		}))
		.filter((s) => !q || [s.label.toLowerCase(), "automations"].some((x) => x.startsWith(q)) || s.name?.toLowerCase().includes(q) || s.label.includes(`@${q}`) || agentNameKey(s.automation?.under ?? "").includes(agentNameKey(q)))
		.slice(0, 30);
}

/** A key event that went through Base UI: `preventBaseUIHandler` keeps the combobox's own handling out of it. */
type ListKeyEvent = React.KeyboardEvent<HTMLTextAreaElement> & { preventBaseUIHandler: () => void };

/** What is held over a conversation, to be let go on it. */
export type DropKind = false | "file" | "reference" | "agent";

/** `host`: what the card above the composer says (`HostedCard`): whether it takes what is typed, and how. */
export function Composer({ tab, host, fileDrop }: { tab: Tab; host?: ComposerCardSlot; fileDrop?: DropKind }) {
	useModel(tab);
	useModel(tab.draftModel);
	useModel(store);
	const area = useRef<HTMLTextAreaElement>(null);
	const ghostRef = useRef<HTMLDivElement>(null);
	const pathsRef = useRef<HTMLDivElement>(null);
	const anchor = useComboboxAnchor();
	// The other action hints need room beyond the footer or, when flipped, above the visible requests.
	const toolOffset = ({ side, anchor: button }: { side: string; anchor: { height: number } }) => {
		const input = anchor.current;
		if (side === "top" && input) {
			const dock = input.closest('[data-slot="scroll-area-viewport"]') ?? input;
			return input.getBoundingClientRect().bottom - dock.getBoundingClientRect().top - button.height + 4;
		}
		// Clear the input's bottom inset and border, the gap and the 24px footer.
		return 9 + 4 + 24 + 4;
	};
	const trustMark = useRef<HTMLDivElement>(null);
	const draftGrid = useRef<HTMLDivElement>(null);
	const [beside, setBeside] = useState(false);
	const activeHint = useRef<HTMLDivElement | null>(null);
	// Use the free space beside Trust. Otherwise give the hint a column beside the draft
	// while it's open. Keep the badge under the pointer if the dock has to scroll.
	const fitHint = useCallback((hint: HTMLDivElement | null) => {
		const mark = trustMark.current;
		const draft = draftGrid.current;
		const lane = mark?.parentElement;
		if (!hint || !mark || !draft || !lane) return;
		activeHint.current = hint;
		const dock = draft.closest<HTMLElement>('[data-slot="scroll-area-viewport"]');
		const reserve = (column: boolean) => {
			const top = mark.getBoundingClientRect().top;
			draft.style.paddingLeft = column ? `${hint.offsetWidth + 12}px` : "";
			draft.style.minHeight = column ? `${hint.offsetHeight + 12}px` : "";
			const shift = mark.getBoundingClientRect().top - top;
			if (dock && shift) dock.scrollTop += shift;
		};
		const fit = () => {
			if (activeHint.current !== hint) return;
			hint.style.width = `${Math.min(320, draft.clientWidth / 2 - 8)}px`;
			const gap = lane.getBoundingClientRect().right - mark.getBoundingClientRect().right;
			const fits = gap >= hint.offsetWidth + 8 && hint.offsetHeight <= 44;
			setBeside(fits);
			reserve(!fits);
			if (dock && mark.matches(":focus-within") && mark.getBoundingClientRect().bottom > dock.getBoundingClientRect().bottom) {
				dock.scrollTop = dock.scrollHeight;
			}
		};
		const observer = new ResizeObserver(fit);
		observer.observe(hint);
		observer.observe(lane);
		if (dock) observer.observe(dock);
		fit();
		return () => {
			observer.disconnect();
			if (activeHint.current === hint) {
				activeHint.current = null;
				reserve(false);
			}
		};
	}, []);
	const trustHint = (part: "badge" | "button"): React.ComponentProps<typeof TooltipContent> => ({
		ref: fitHint,
		className: "in-data-[anchor-hidden]:invisible",
		side: beside ? "right" : "top",
		align: beside ? "center" : "start",
		sideOffset: ({ anchor }) => {
			if (!beside) return part === "badge" ? 10 : 8;
			return part === "badge" && trustMark.current ? trustMark.current.offsetWidth - anchor.width + 8 : 8;
		},
		alignOffset: () => {
			const trigger = part === "button" ? trustMark.current?.lastElementChild : trustMark.current;
			const draft = draftGrid.current;
			return !beside && trigger && draft ? draft.getBoundingClientRect().left + 10 - trigger.getBoundingClientRect().left : 0;
		},
	});
	const picker = useRef<HTMLInputElement>(null);
	const replyArea = useRef<HTMLTextAreaElement>(null);
	const [lightbox, setLightbox] = useState<{ tabKey: string; index: number } | null>(null);
	const [over, setOver] = useState<DropKind>(false);
	const [items, setItems] = useState<Suggestion[]>([]);
	const highlighted = useRef<Suggestion | undefined>(undefined);
	const [activeItem, setActiveItem] = useState<Suggestion | undefined>(undefined);
	const [kind, setKind] = useState<"slash" | "skill" | "file" | undefined>();
	const [atEnd, setAtEnd] = useState(true);
	const [dismissedFor, setDismissedFor] = useState<string | undefined>(undefined);
	useEffect(() => {
		setDismissedFor(undefined);
	}, [tab.id, tab.suggestedReply]);
	const recall = useRef(-1);
	// On a phone the row under the draft (folder, model, mode, context) is a tray that the plus opens.
	const phone = useIsMobile();
	const [tray, setTray] = useState(false);
	const text = tab.draft;
	const isPeer = tab.kind === "peer-chat";
	const questionChips = store.questionAnswerChips(tab);

	const imageSignature = tab.attachments
		.map((f, i) => (f.preview ? `${i}:${f.name}:${f.preview}` : ""))
		.filter(Boolean)
		.join("\0");
	const lightboxSlides = useMemo<LightboxSlideEntry[]>(() => {
		const slides: LightboxSlideEntry[] = [];
		for (const f of tab.attachments) {
			if (!f.preview) continue;
			const src = f.preview;
			slides.push({
				key: src,
				src,
				alt: f.name,
				title: f.name,
				onCopy: async (blob: Blob) => {
					try {
						await copyPngBlob(blob, bridge.copyImage);
						store.flash("Copied the image.");
					} catch {
						store.flash("Could not copy the image.", "warn");
						throw new Error("copy failed");
					}
				},
				onAttach: async (file: File) => {
					await replaceAttachment(tab, f, file);
					store.flash("Saved annotations.");
				},
			});
		}
		return slides;
	}, [tab, imageSignature]);
	const lightboxOpen = lightbox !== null && lightbox.tabKey === tab.key && lightboxSlides.length > 0;

	const set = (value: string) => {
		tab.draft = value;
		tab.touchDraft();
	};

	const findTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
	const findId = useRef(0);
	const cancelFind = () => {
		clearTimeout(findTimer.current);
		findId.current++;
	};
	useEffect(() => cancelFind, []);

	const close = () => {
		cancelFind();
		highlighted.current = undefined;
		setActiveItem((prev) => (prev !== undefined ? undefined : prev));
		setItems((prev) => (prev.length ? [] : prev));
		setKind((prev) => (prev !== undefined ? undefined : prev));
	};

	const syncCaret = (el: { value: string; selectionStart: number | null; selectionEnd: number | null }) => {
		const end = (el.selectionStart ?? el.value.length) === el.value.length && (el.selectionEnd ?? el.value.length) === el.value.length;
		setAtEnd((prev) => (prev === end ? prev : end));
	};

	// On a touch screen a focus nobody asked for raises the on-screen keyboard, which covers half the
	// page and pushes it under the status bar: there the owner taps into the input when they write.
	const touch = useMediaQuery("(pointer: coarse)");
	const newlineByDefault = enterInsertsNewline(touch, store.platform);
	const mac = macKeys(store.platform);
	const canHover = useCanHover();
	const [composerFocused, setComposerFocused] = useState(false);
	const [sendHovered, setSendHovered] = useState(false);
	const [sendHoverOpen, setSendHoverOpen] = useState(false);
	const [heldMode, setHeldMode] = useState<"queue" | "btw" | null>(null);
	const holdTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
	const holdSuppressed = useRef(false);
	const autoFocusing = useRef(false);
	useEffect(() => {
		if (!touch && store.active === tab) {
			autoFocusing.current = true;
			area.current?.focus();
			autoFocusing.current = false;
		}
	}, [tab.id, touch]);

	const dictation = useDictation({ tab, setDraft: set, areaRef: area, touch });
	const { voice, endVoice } = dictation;

	// Signals reach every visible split. Only the active conversation takes the command.
	useSignal("attach", () => { if (store.active === tab) picker.current?.click(); });
	useSignal("focus-input", () => { if (store.active === tab) area.current?.focus(); });
	useSignal("focus-reply", () => { if (store.active === tab) replyArea.current?.focus(); });

	const stash = () => {
		if (!tab.stash()) return;
		endVoice(true);
		recall.current = -1;
		close();
		area.current?.focus();
	};
	const unstash = (id: number) => {
		endVoice(true);
		tab.unstash(id);
		recall.current = -1;
		close();
		area.current?.focus();
	};

	const replying = tab.quotes.find((q) => q.id === tab.replying);
	const openReply = (id: number) => {
		if (tab.replying === id) return replyArea.current?.focus();
		tab.replying = id;
		tab.touchDraft();
	};
	const doneReply = () => {
		tab.replying = undefined;
		tab.touchDraft();
		area.current?.focus();
	};

	const rawSkills = store.skillsListFor(tab);
	const activeSkills = useMemo(() => activeSkillsFor(rawSkills, tab.agent, tab.session), [rawSkills, tab.agent, tab.session]);
	const slashItemsFor = (before: string, skills = activeSkills): { items: Suggestion[]; kind: "slash" | "skill" } | undefined => {
		const tok = slashTokenAt(before);
		if (!tok) return undefined;
		if (/^\/skill:/i.test(tok.token)) {
			const skillItems = suggestSkills(skills, before);
			return skillItems !== undefined ? { items: skillItems, kind: tok.atStart ? "slash" : "skill" } : undefined;
		}
		const word = tok.token.slice(1).toLowerCase();
		if (tok.atStart) {
			const cmds: Suggestion[] = COMMANDS.filter((c) => (!c.available || c.available()) && c.name.startsWith(word)).map((c) => ({ value: c.name, label: `/${c.name}${c.hint ? ` ${c.hint}` : ""}`, about: c.about }));
			if ("skill:".startsWith(word)) cmds.push(skillCommandEntry(skills.length));
			// Non-empty `/<query>` also searches skills below native commands so `/foo` finds `/skill:<pack>:foo`.
			if (word) cmds.push(...searchSkillsForSlash(skills, word));
			return { items: cmds, kind: "slash" };
		}
		// Mid-prompt: skills only (UI slash commands only apply at position 0).
		if (!word) {
			const top = suggestSkills(skills, "/skill:");
			return top?.length ? { items: top, kind: "skill" } : undefined;
		}
		const matched: Suggestion[] = [];
		if ("skill:".startsWith(word) && skills.length) matched.push(skillCommandEntry(skills.length));
		matched.push(...searchSkillsForSlash(skills, word));
		return matched.length ? { items: matched, kind: "skill" } : undefined;
	};

	useEffect(() => {
		if (kind !== "slash" && kind !== "skill") return;
		const el = area.current;
		if (!el) return;
		const before = el.value.slice(0, el.selectionStart);
		const next = slashItemsFor(before, activeSkills);
		if (next !== undefined) {
			setKind(next.kind);
			setItems(next.items);
		}
	}, [activeSkills]);

	/** What is being typed right before the cursor: a `/` command at start, an inline `/skill:` or `/<skill>` anywhere, or a file/conversation after `@`. */
	const suggest = async (value: string, cursor: number) => {
		cancelFind();
		const before = value.slice(0, cursor);
		const key = tab.key;
		// Escape can dismiss a popup without changing the text under the caret.
		const wanted = (id: number) => id === findId.current && key === tab.key && area.current?.value.slice(0, area.current.selectionStart) === before;
		const tok = slashTokenAt(before);
		if (tok) {
			const slash = slashItemsFor(before);
			if (slash !== undefined) {
				setKind(slash.kind);
				setItems(slash.items);
			} else {
				close();
			}
			if (!store.hasSkillsFor(tab) && (!tok.atStart || /^\/skill:/i.test(tok.token) || tok.token.length > 1)) {
				const id = findId.current;
				const loaded = await store.refreshSkillsFor(tab);
				if (!wanted(id)) return;
				const next = slashItemsFor(before, activeSkillsFor(loaded, tab.agent, tab.session));
				if (next !== undefined) {
					setKind(next.kind);
					setItems(next.items);
				}
			}
			return;
		}
		const designArg = /^\/design\s+([^\s@]*)$/i.exec(before);
		if (designArg) {
			const q = designArg[1].toLowerCase();
			const buildDesignItems = (workspaces: Array<{ slug: string; name: string; frames: unknown[] }>): Suggestion[] => {
				const out: Suggestion[] = [];
				for (const w of workspaces) {
					if (q && !w.slug.toLowerCase().includes(q) && !w.name.toLowerCase().includes(q)) continue;
					const frames = w.frames.length === 1 ? "1 frame" : `${w.frames.length} frames`;
					out.push({
						value: `design ${w.slug}`,
						label: w.slug,
						about: w.slug === tab.design.workspace ? `${w.name} · open in Design` : `${w.name} · ${frames}`,
					});
				}
				if (!q || "off".includes(q)) out.push({ value: "design off", label: "off", about: "Close Design in the panel" });
				return out.slice(0, 12);
			};
			const known = tab.design.workspace ? [{ slug: tab.design.workspace, name: tab.design.workspace, frames: tab.design.files }] : [];
			setKind("slash");
			setItems(buildDesignItems(known));
			const id = findId.current;
			findTimer.current = setTimeout(async () => {
				const res = await api.designWorkspaces(tab.agent, tab.session).catch(() => ({ workspaces: [] }));
				if (!wanted(id)) return;
				setKind("slash");
				setItems(buildDesignItems(res.workspaces));
			}, 60);
			return;
		}
		const mention = findAtMention(value, cursor);
		if (mention) {
			const rawAfterAt = mention.afterAt;
			const parsedBoard = parseBoardMentionQuery(rawAfterAt);
			const query = rawAfterAt.split("#")[0];
			const q = query.toLowerCase();
			const loadBoardItems = async (boards: typeof tab.boards, limitBoards: number): Promise<BoardMentionItem[]> => {
				const slice = boards.slice(0, limitBoards);
				if (!slice.length) return [];
				const views = await Promise.all(slice.map((b) => api.board(b.id).catch(() => undefined)));
				const out: BoardMentionItem[] = [];
				for (const v of views) {
					if (!v) continue;
					for (const t of v.tasks) {
						out.push({ id: t.id, boardId: v.board.id, boardName: v.board.name, kind: "task", text: t.text, state: t.state || undefined, holder: t.holder });
					}
					for (const n of v.notes) {
						out.push({ id: n.id, boardId: v.board.id, boardName: v.board.name, kind: "note", text: n.text });
					}
				}
				return out;
			};
			const toBoardSuggestion = (b: (typeof tab.boards)[number]): Suggestion => ({
				value: `board:${b.id}:${boardMentionValue(b.name)}`,
				label: boardMentionValue(b.name),
				about: formatBoardMentionAbout(b),
				group: "board",
				boardToken: boardMentionToken(b.name),
			});
			const toBoardItemSuggestion = (it: BoardMentionItem, includeBoard: boolean): Suggestion => ({
				value: `board-item:${it.boardId ?? 0}:${it.id}`,
				label: boardMentionValue(it.boardName, it.id),
				about: formatBoardItemMentionAbout(it, { includeBoard }),
				group: "board-item",
				boardItem: {
					id: it.id,
					boardName: it.boardName,
					kind: it.kind,
					state: it.state,
					token: boardMentionToken(it.boardName, it.id),
				},
			});

			// Explicit `#` board-item drill-down (`@renders#`, `@board:renders#12`, `@board#`, `@#`).
			if (!isPeer && tab.kind === "chat" && parsedBoard.mode === "items") {
				const matchedBoardsNow = matchBoardsForMention(tab.boards, parsedBoard);
				const shouldHandleItems = matchedBoardsNow.length > 0 || parsedBoard.boardQuery === "" || parsedBoard.explicitBoardPrefix;
				if (shouldHandleItems) {
					const id = findId.current;
					findTimer.current = setTimeout(async () => {
						const boards = tab.boards.length ? tab.boards : await api.boards(tab.agent, tab.session).catch(() => []);
						if (!wanted(id)) return;
						const matched = matchBoardsForMention(boards, parsedBoard);
						const rawItems = await loadBoardItems(matched, 6);
						if (!wanted(id)) return;
						const matchedItems = matchBoardItemsForMention(rawItems, parsedBoard, 10);
						const includeBoard = matched.length > 1;
						const suggestions = matchedItems.map((it) => toBoardItemSuggestion(it, includeBoard));
						if (suggestions.length) {
							setKind("file");
							setItems(suggestions);
						} else {
							close();
						}
					}, 60);
					return;
				}
			}

			const agentSuggestions: Suggestion[] = [];
			const peerSuggestions: Suggestion[] = [];
			if (!isPeer && tab.kind === "chat") {
				for (const r of store.roomGuestAgents(tab.agent, tab.session)) {
					if (q && !r.handle.toLowerCase().includes(q) && !r.id.toLowerCase().includes(q) && !r.ownerName.toLowerCase().includes(q)) continue;
					agentSuggestions.push({
						value: `agent:guest:${r.grantId ?? ""}:${r.id}`,
						label: r.handle,
						about: `${r.ownerName} · ${r.online ? "sandboxed" : "offline"}`,
						group: "agent",
						disabled: !r.online,
						agentItem: {
							id: r.id,
							handle: r.handle,
							color: r.color,
							initials: r.initials,
							remote: true,
							grantId: r.grantId,
							hostName: r.ownerName,
							online: r.online,
						},
					});
				}
				const localList = [...store.agents].sort((a, b) => {
					if (a.id === tab.agent && b.id !== tab.agent) return 1;
					if (b.id === tab.agent && a.id !== tab.agent) return -1;
					return agentName(a.id).localeCompare(agentName(b.id));
				});
				for (const a of localList) {
					if (q && !a.id.toLowerCase().includes(q) && !agentNameKey(agentName(a.id)).includes(agentNameKey(q)) && !(a.description ?? "").toLowerCase().includes(q)) continue;
					agentSuggestions.push({
						value: `agent:local:${a.id}`,
						label: agentName(a.id),
						about: a.id === tab.agent ? "this chat" : (plainAbout(a.description) || "local agent"),
						group: "agent",
						agentItem: { id: a.id, color: a.color, initials: a.initials, ...lookOf(a), main: a.main },
					});
				}
				for (const p of store.peerAgents) {
					const shown = remoteAgentInList(p.target)?.title ?? p.target;
					if (q && !p.target.toLowerCase().includes(q) && !agentNameKey(agentName(p.target)).includes(agentNameKey(q))) continue;
					const why = peerRefusal(tab, p);
					const where = remoteAgentInList(p.target)?.computer;
					peerSuggestions.push({
						value: `agent:peer:${p.target}`,
						label: shown,
						about: why && why !== "offline" ? [where, why].filter(Boolean).join(" · ") : remoteAgentAbout(p.target),
						group: "agent",
						disabled: why !== undefined,
						agentItem: { id: p.target, remote: true, peer: true, online: p.online },
					});
				}
			}
			const boardSuggestions: Suggestion[] =
				!isPeer && tab.kind === "chat"
					? matchBoardsForMention(tab.boards, parsedBoard).slice(0, 5).map(toBoardSuggestion)
					: [];
			const convs: Suggestion[] = store.referenceCandidates(tab, query).slice(0, 8).map((c) => ({
				value: `conv:${c.agent}:${c.session}`,
				label: c.title,
				about: c.untrusted ? "incognito · can't be shared" : agentName(c.agent),
				group: "conversation",
				disabled: c.untrusted,
				ref: c.untrusted ? undefined : { agent: c.agent, session: c.session, title: c.title, last: c.last },
			}));
			const seen = new Set<string>();
			const attached: Suggestion[] = [];
			for (const a of tab.attachments) {
				if (seen.has(a.name) || (q && !a.name.toLowerCase().includes(q))) continue;
				const value = mentionOf(a).slice(1);
				seen.add(a.name);
				seen.add(value);
				attached.push({ value, label: a.name, about: a.path ? tilde(a.path) : "attached", group: "file" });
			}
			const topAgents = [...agentSuggestions.slice(0, 6), ...peerSuggestions.slice(0, 4)];
			const total = Math.max(14, topAgents.length + 9);
			const automated = tab.kind === "chat" && !isUntrustedSession(tab.session);
			const known = automated ? knownAutomations() : undefined;
			setKind("file");
			// What is known goes in at once: a list that grows under a resting pointer loses its highlighted line, and Enter would send.
			setItems([...[...topAgents, ...boardSuggestions, ...attached, ...convs].slice(0, total), ...(known ? automationSuggestions(tab, known, q) : [])]);
			const id = findId.current;
			findTimer.current = setTimeout(async () => {
				const [found, wsRes, automations, freshBoards] = await Promise.all([
					api.find(tab.agent, tab.session, query, tab.viewFolder).catch(() => ({ files: [] as string[] })),
					api.designWorkspaces(tab.agent, tab.session).catch(() => ({ workspaces: [] as DesignWorkspaceInfo[] })),
					automated ? automationLists().then((lists) => automationSuggestions(tab, lists, q)).catch(() => []) : [],
					!isPeer && tab.kind === "chat" && !tab.boards.length
						? api.boards(tab.agent, tab.session).catch(() => [])
						: Promise.resolve(tab.boards),
				]);
				if (!wanted(id)) return;
				const activeBoards = !isPeer && tab.kind === "chat" ? freshBoards : [];
				const resolvedBoardSuggestions = matchBoardsForMention(activeBoards, parsedBoard).slice(0, 4).map(toBoardSuggestion);
				let boardItemSuggestions: Suggestion[] = [];
				if (activeBoards.length && q) {
					const rawItems = await loadBoardItems(activeBoards, 4);
					if (!wanted(id)) return;
					const matchedItems = matchBoardItemsForMention(rawItems, parsedBoard, 4);
					boardItemSuggestions = matchedItems.map((it) => toBoardItemSuggestion(it, activeBoards.length > 1));
				}
				for (const f of found.files) tab.files.add(f);
				const files: Suggestion[] = found.files.filter((f) => !seen.has(f)).map((f) => ({ value: f, label: f, group: "file" }));
				const designs: Suggestion[] = [];
				for (const ws of wsRes.workspaces) {
					for (const frame of ws.frames) {
						const label = frame.label?.trim() || frame.file;
						const hay = `${label} ${frame.file} ${ws.slug} ${ws.name}`.toLowerCase();
						if (q && !hay.includes(q)) continue;
						designs.push({
							value: `design:${ws.scope ?? "agent"}:${ws.slug}:${frame.file}`,
							label,
							about: `${ws.slug} · ${frame.file}`,
							group: "design",
							designRef: {
								kind: "frame",
								workspace: ws.slug,
								scope: ws.scope,
								workspaceName: ws.name,
								file: frame.file,
								label,
								frameKind: frame.kind,
							},
						});
						if (designs.length >= 6) break;
					}
					if (designs.length >= 6) break;
				}
				const fileList = [...attached, ...files];
				const keepDesigns = Math.min(designs.length, 3);
				const keepConvs = Math.min(convs.length, 4);
				const keepBoards = Math.min(resolvedBoardSuggestions.length, 3);
				const keepBoardItems = Math.min(boardItemSuggestions.length, 3);
				const takeFiles = Math.min(fileList.length, Math.max(0, total - topAgents.length - keepBoards - keepBoardItems - keepDesigns - keepConvs));
				const next = [
					...topAgents,
					...resolvedBoardSuggestions.slice(0, keepBoards),
					...boardItemSuggestions.slice(0, keepBoardItems),
					...fileList.slice(0, takeFiles),
					...designs.slice(0, keepDesigns),
					...convs.slice(0, Math.max(0, total - topAgents.length - keepBoards - keepBoardItems - takeFiles - keepDesigns)),
					...automations,
				];
				if (next.length) {
					setKind("file");
					setItems(next);
				} else {
					close();
				}
			}, 120);
			return;
		}
		// Ensure skills are loaded if a complete `/skill:<name> ` invocation was typed or pasted directly (at start or inline).
		if (!store.hasSkillsFor(tab) && /(?:^|\s)\/skill:[^\s/]+\s/i.test(before)) void store.refreshSkillsFor(tab);
		close();
	};

	const focusAt = (el: HTMLTextAreaElement, whole: string, pos: number) => focusTextareaAt(el, whole, pos, setAtEnd);

	const insertMention = (token: string) => {
		if (!token) return;
		if (voice !== "off") endVoice(true);
		recall.current = -1;
		close();
		const el = area.current;
		const start = el ? (el.selectionStart ?? tab.draft.length) : tab.draft.length;
		const end = el ? (el.selectionEnd ?? start) : start;
		const pos = tab.insertMention(token, start, end);
		if (el) focusAt(el, tab.draft, pos);
	};
	const calloutToken = insertMention;
	useEffect(() => {
		inserters.set(tab, insertMention);
		return () => void (inserters.get(tab) === insertMention && inserters.delete(tab));
	});

	const take = (s: Suggestion, forcedKind?: "slash" | "skill" | "file") => {
		if (s.disabled) return;
		const el = area.current!;
		const cursor = el.selectionStart;
		const before = text.slice(0, cursor);
		const after = text.slice(cursor);
		const activeKind = forcedKind ?? kind;
		if (s.group === "agent" && s.agentItem) {
			const { value: whole, caret } = replaceAtMention(text, cursor, `@${s.agentItem.handle ?? s.agentItem.id}`);
			if (tab.replyTarget?.kind === "room") {
				tab.replyTarget = undefined;
				tab.touch();
			}
			set(whole);
			close();
			focusAt(el, whole, caret);
			return;
		}
		if (s.group === "board" && s.boardToken) {
			const { value: whole, caret } = replaceAtMention(text, cursor, s.boardToken);
			set(whole);
			close();
			focusAt(el, whole, caret);
			return;
		}
		if (s.group === "board-item" && s.boardItem) {
			const { value: whole, caret } = replaceAtMention(text, cursor, s.boardItem.token);
			set(whole);
			close();
			focusAt(el, whole, caret);
			return;
		}
		if (s.group === "automation") {
			const inserted = `${before.replace(AT, (m) => (/^\s/.test(m) ? m[0] : ""))}@${s.label} `;
			set(inserted + after);
			close();
			focusAt(el, inserted + after, inserted.length);
			return;
		}
		if ((s.group === "design" && s.designRef) || (s.group === "conversation" && s.ref)) {
			if (s.group === "design" && s.designRef) tab.addDesignRef(s.designRef);
			else if (s.ref) store.addReference(tab, s.ref);
			const { value: whole, caret } = replaceAtMention(text, cursor, "");
			set(whole);
			close();
			focusAt(el, whole, caret);
			return;
		}
		const isSlash = activeKind === "slash" || activeKind === "skill";
		const tok = isSlash ? slashTokenAt(before) : undefined;
		if (isSlash && s.submenu) {
			const lead = tok ? before.slice(0, tok.start) : "";
			const inserted = `${lead}/${s.value}`;
			const whole = inserted + after;
			set(whole);
			highlighted.current = undefined;
			setActiveItem(undefined);
			focusAt(el, whole, inserted.length);
			void suggest(whole, inserted.length);
			return;
		}
		if (activeKind === "slash" && s.value === "design") {
			const whole = "/design ";
			set(whole);
			highlighted.current = undefined;
			setActiveItem(undefined);
			focusAt(el, whole, whole.length);
			void suggest(whole, whole.length);
			return;
		}
		if (isSlash) {
			if (tok) {
				const inserted = `${before.slice(0, tok.start)}/${s.value} `;
				const tail = after.startsWith(" ") ? after.slice(1) : after;
				const whole = inserted + tail;
				set(whole);
				close();
				focusAt(el, whole, inserted.length);
				return;
			}
			const whole = `/${s.value} `;
			set(whole);
			close();
			focusAt(el, whole, whole.length);
			return;
		}
		const { value: whole, caret } = replaceAtMention(text, cursor, `@${s.value}`);
		set(whole);
		close();
		focusAt(el, whole, caret);
	};

	// The card above, as it says itself (`HostedCard`): drawn again only when what the composer shows of it changes.
	useSyncExternalStore(host?.subscribe ?? noSubscribe, host?.looks ?? noLooks);
	const card = host?.card;
	const hasMessage = tab.drafted || questionChips.length > 0 || tab.design.pins.length > 0;
	// The combobox can still report the previous list's highlight just after a query changed.
	const currentItem = (item?: Suggestion) => item && items.includes(item) ? item : undefined;
	const activeSuggestion = kind === "slash" || kind === "skill" ? currentItem(activeItem) ?? items[0] : undefined;
	const replyCandidate = store.replySuggestions && !tab.busy && !tab.isQueued && !tab.draftSetup?.loop && !questionChips.length && !(card?.type || card?.secret) ? tab.suggestedReply : undefined;
	const ghost =
		atEnd && voice === "off" && !card?.secret && dismissedFor !== text && kind !== "file"
			? ghostSuggestion({
					text,
					skills: activeSkills,
					commands: COMMANDS.filter((c) => !c.available || c.available()),
					activeSuggestion,
					history: text.startsWith("/") && !activeSuggestion && !text.includes("\n") ? [...tab.items.flatMap((i) => (i.t === "user" && !i.from ? [i.text] : [])), ...tab.inputs] : undefined,
					suggestedReply: replyCandidate,
				})
			: undefined;

	const paths = splitNamed(text, tab.attachments);
	const hasPaths = paths.some((seg) => seg.path);
	/** The paths that the text names go with it. */
	const dropNamed = () => void (tab.attachments = tab.attachments.filter((a) => !a.path || !paths.some((seg) => seg.path === a.path)));
	const syncScroll = () => {
		for (const layer of [ghostRef.current, pathsRef.current]) if (layer && area.current) layer.scrollTop = area.current.scrollTop;
	};
	useLayoutEffect(syncScroll, [ghost?.suffix, text]);
	useLayoutEffect(() => {
		if (voice !== "off" || tab.starting) return;
		const el = area.current;
		const fromEnd = text.length - (el?.selectionStart ?? text.length);
		if (tab.foldPaths() && el && document.activeElement === el) focusAt(el, tab.draft, Math.max(0, tab.draft.length - fromEnd));
	}, [text, tab.starting]);

	const acceptGhost = (fromButton = false): boolean => {
		const el = area.current;
		if (!el || !ghost?.accept) return false;
		if (!fromButton && (el.selectionStart !== text.length || el.selectionEnd !== text.length)) return false;
		if ((kind === "slash" || kind === "skill") && items.length && ghost.source === "command") {
			const s = currentItem(highlighted.current) ?? items[0];
			if (!s) return false;
			take(s);
			return true;
		}
		const next = ghost.accept;
		set(next);
		setDismissedFor(undefined);
		close();
		focusAt(el, next, next.length);
		void suggest(next, next.length);
		return true;
	};
	const disconnected = store.opened && !store.connected;
	const sendPaused = Boolean(store.connectionNotice);
	const canQueue = tab.busy;
	const canBtw = !isPeer && tab.kind === "chat" && !tab.draftSetup;
	const typedBtw = canBtw && /^\s*\/btw(?:\s|$)/i.test(text);
	const sendDisabled = tab.starting || !hasMessage || sendPaused;
	const showingSend = !((tab.busy || tab.isQueued) && !hasMessage);
	const sendMode: SendMode = sendDisabled
		? "send"
		: heldMode === "queue" && canQueue
			? "queue"
			: (heldMode === "btw" || typedBtw) && canBtw
				? "btw"
				: "send";
	const liveModifierOpen = !sendDisabled && showingSend && ((heldMode === "queue" && canQueue) || (heldMode === "btw" && canBtw));
	const sendCardOpen = liveModifierOpen || (canHover && sendHoverOpen);

	// Track held modifier keys (`⌥` for Queue while busy, `⌘`/`Ctrl` for `/btw`) so the Send button
	// shifts color/icon and pops its confirmation card without flickering on quick `⌘C`/`⌥⌫` chords.
	useEffect(() => {
		const clear = () => {
			clearTimeout(holdTimer.current);
			holdTimer.current = undefined;
			setHeldMode(null);
		};
		const active = showingSend && !sendDisabled && (composerFocused || sendHovered) && (canQueue || canBtw);
		if (!active) {
			holdSuppressed.current = false;
			clear();
			return;
		}
		const targetFor = (e: ModifierState): "queue" | "btw" | null => {
			if (canQueue && isQueueModifier(e, mac, newlineByDefault)) return "queue";
			if (canBtw && isBtwModifier(e, mac, newlineByDefault)) return "btw";
			return null;
		};
		const onKeyDown = (e: KeyboardEvent) => {
			if (e.key === "Enter") return;
			const isModKey = e.key === "Alt" || e.key === "Meta" || e.key === "Control" || e.key === "Shift";
			if (!isModKey) {
				// Any shortcut combo (`⌘C`, `⌘V`, `⌥⌫`, `⌥←`) suppresses the preview until modifiers release.
				if (e.altKey || e.metaKey || e.ctrlKey) {
					holdSuppressed.current = true;
					clear();
				}
				return;
			}
			if (holdSuppressed.current || e.repeat) return;
			const next = targetFor(e);
			if (!next) {
				clear();
				return;
			}
			clearTimeout(holdTimer.current);
			const delay = sendHovered ? 0 : next === "queue" ? QUEUE_HOLD_MS : BTW_HOLD_MS;
			if (delay === 0) {
				holdTimer.current = undefined;
				setHeldMode(next);
			} else {
				holdTimer.current = setTimeout(() => {
					holdTimer.current = undefined;
					if (!holdSuppressed.current) setHeldMode(next);
				}, delay);
			}
		};
		const onKeyUp = (e: KeyboardEvent) => {
			if (!e.altKey && !e.metaKey && !e.ctrlKey) holdSuppressed.current = false;
			const next = targetFor(e);
			if (!next) clear();
			else if (!holdSuppressed.current) setHeldMode(next);
		};
		const onHide = () => {
			if (document.visibilityState === "hidden") {
				holdSuppressed.current = false;
				clear();
			}
		};
		const onBlur = () => {
			holdSuppressed.current = false;
			clear();
		};
		window.addEventListener("keydown", onKeyDown, true);
		window.addEventListener("keyup", onKeyUp, true);
		window.addEventListener("blur", onBlur);
		document.addEventListener("visibilitychange", onHide);
		return () => {
			clearTimeout(holdTimer.current);
			holdTimer.current = undefined;
			window.removeEventListener("keydown", onKeyDown, true);
			window.removeEventListener("keyup", onKeyUp, true);
			window.removeEventListener("blur", onBlur);
			document.removeEventListener("visibilitychange", onHide);
		};
	}, [tab, showingSend, sendDisabled, composerFocused, sendHovered, canQueue, canBtw, mac, newlineByDefault]);

	const send = async (whenBusy: "steer" | "queue" | "btw") => {
		clearTimeout(holdTimer.current);
		holdTimer.current = undefined;
		setHeldMode(null);
		if (tab.starting || !hasMessage) return;
		if (disconnected) {
			store.revealReconnecting();
			return;
		}
		// What is heard after this would write the whole message into the emptied input again.
		endVoice(true);
		const value = text.trim();
		const skillRun = !isPeer && isSkillInvocation(value);
		const slash = !isPeer && value.startsWith("/") && !value.startsWith("//") && !skillRun ? findSlash(value.slice(1)) : undefined;
		recall.current = -1;
		close();
		const above = host?.card;
		// A card with a secret field above: what was typed here may be that secret. It is neither shown, nor
		// kept for the arrows, nor sent.
		if (above?.secret && value) {
			set("");
			return store.flash("Paste the key into the card above. Text typed here is not saved.", "warn", 7000);
		}
		if (whenBusy === "btw" && canBtw) {
			const whole = withPaths(value, tab.attachments);
			const question = whole.replace(/^\/btw\b\s*/i, "").trim();
			if (!question) return store.flash("Type a question to ask /btw.");
			tab.inputs.push(whole.startsWith("/btw") ? whole : `/btw ${whole}`);
			dropNamed();
			set("");
			return store.askBtw(tab, question);
		}
		if (isSkillSubmenu(value)) {
			// An unfinished `/skill:` or `/skill:<pack>:`: open its sub-menu instead of discarding what was typed.
			if (area.current) void suggest(text, area.current.selectionStart ?? text.length);
			return;
		}
		if (slash) {
			const whole = withPaths(value, tab.attachments);
			tab.inputs.push(whole);
			dropNamed();
			set("");
			await runSlash(whole.slice(1), tab);
			return;
		}
		// The card above takes what is typed (pine's own step in "Onboarding" before a model answers): it does
		// not wait behind the work, and is the card's. An agent's questions take nothing: what is typed is a message.
		if (value && above?.type?.(value)) return set("");
		await store.submit(tab, value, whenBusy === "queue" ? "queue" : "steer");
	};

	const onKey = (e: ListKeyEvent) => {
		if (e.nativeEvent.isComposing) return;
		if (voice !== "off") {
			// Enter says "that was all" and sends nothing; escape throws away what was heard.
			if (e.key === "Enter") return (e.preventBaseUIHandler(), e.preventDefault(), endVoice(false));
			if (e.key === "Escape") return (e.preventBaseUIHandler(), e.preventDefault(), endVoice(true), set(dictation.typedBeforeVoice()));
		}
		// A path's chip goes as a whole: it is selected first, and the key deletes the selection (so ⌘Z brings it back).
		if ((e.key === "Backspace" || e.key === "Delete") && area.current && area.current.selectionStart === area.current.selectionEnd) {
			let from = 0;
			for (const seg of paths) {
				const to = from + seg.text.length;
				if (seg.path && area.current.selectionStart === (e.key === "Backspace" ? to : from)) {
					area.current.setSelectionRange(from, to);
					break;
				}
				from = to;
			}
		}
		// ArrowRight at the end of the input accepts an inline ghost completion (zsh-autosuggestions style).
		if (e.key === "ArrowRight" && !e.shiftKey && !e.altKey && !e.metaKey && !e.ctrlKey && acceptGhost()) {
			e.preventBaseUIHandler();
			e.preventDefault();
			return;
		}
		// While suggestions show, the arrows, Enter and Escape are the combobox's: they move the
		// highlight, pick it (`take`) and close the list. Everything else is the composer's.
		// The list highlights its first line by itself, a moment after it shows: a Tab in that moment takes that line too.
		const s = currentItem(highlighted.current) ?? (e.key === "Tab" ? items.find((x) => !x.disabled) : undefined);
		const altOrBtwMod = e.altKey || isBtwModifier(e, mac, newlineByDefault);
		if (items.length && s && !altOrBtwMod) {
			if (e.key === "Tab" && !e.shiftKey) {
				e.preventBaseUIHandler();
				e.preventDefault();
				if (!s.disabled) return take(s);
				return;
			}
			// A command or canonical `/skill:` typed out whole at the end is sent, not picked again (namespace sub-menus always drill down).
			const cursor = area.current?.selectionStart ?? text.length;
			const isSlash = kind === "slash" || kind === "skill";
			const tok = isSlash ? slashTokenAt(text.slice(0, cursor)) : undefined;
			const matchesTyped = tok ? s.value === tok.token.slice(1) : kind === "slash" && s.value === text.slice(1).trim();
			const whole = e.key === "Enter" && !e.shiftKey && isSlash && !s.submenu && matchesTyped && cursor === text.length;
			if (!whole && (e.key === "ArrowDown" || e.key === "ArrowUp" || e.key === "Escape" || (e.key === "Enter" && !e.shiftKey && !newlineByDefault))) return;
		}
		// Tab when the popup is closed first accepts an inline ghost completion, otherwise re-triggers `/` or `@`.
		if (!items.length && e.key === "Tab" && !e.shiftKey && !e.altKey && !e.metaKey && !e.ctrlKey && area.current) {
			if (acceptGhost()) {
				e.preventBaseUIHandler();
				e.preventDefault();
				return;
			}
			const cursor = area.current.selectionStart ?? text.length;
			const before = text.slice(0, cursor);
			const slash = slashItemsFor(before);
			if (slash && slash.items.length) {
				e.preventBaseUIHandler();
				e.preventDefault();
				if (slash.items.length === 1) return take(slash.items[0], slash.kind);
				setKind(slash.kind);
				setItems(slash.items);
				return;
			}
			if (findAtMention(text, cursor)) {
				e.preventBaseUIHandler();
				e.preventDefault();
				void suggest(text, cursor);
				return;
			}
		}
		e.preventBaseUIHandler();
		if (e.code === "KeyS" && e.shiftKey && (e.metaKey || e.ctrlKey) && !e.altKey) {
			e.preventDefault();
			return stash();
		}
		if (e.key === "Enter" && isBtwModifier(e, mac, newlineByDefault)) {
			e.preventDefault();
			if (e.repeat) return;
			return void send(canBtw ? "btw" : "steer");
		}
		if (submitsOnEnter(e, newlineByDefault)) {
			e.preventDefault();
			if (e.repeat) return;
			return void send(e.altKey ? "queue" : "steer");
		}
		if (e.key === "Escape" && (tab.busy || tab.isQueued)) {
			e.preventDefault();
			return void store.stop(tab);
		}
		if (e.key === "Escape" && ghost) {
			e.preventDefault();
			return setDismissedFor(text);
		}
		// Next mode, as in the terminal UI: while the input is empty.
		if (e.key === "Tab" && e.shiftKey && !text) {
			e.preventDefault();
			const order = ["auto", "plan", "safe", "manual", "bypass"];
			return void store.setMode(tab, order[(order.indexOf(store.modeOf(tab)) + 1) % order.length]);
		}
		// Earlier inputs, while nothing was typed or one of them is shown.
		if ((e.key === "ArrowUp" || e.key === "ArrowDown") && tab.inputs.length && (!text || recall.current >= 0) && !text.includes("\n")) {
			const next = e.key === "ArrowUp" ? (recall.current < 0 ? tab.inputs.length - 1 : Math.max(0, recall.current - 1)) : recall.current + 1;
			if (e.key === "ArrowDown" && recall.current < 0) return;
			e.preventDefault();
			// The paths of the input shown until now go with it.
			dropNamed();
			if (next >= tab.inputs.length) {
				recall.current = -1;
				return set("");
			}
			recall.current = next;
			return set(tab.inputs[next]);
		}
	};

	/** Shareable, non-self conversations currently held in a tab drag. */
	const draggedReferences = (): Array<{ agent: string; session: string }> => {
		if (store.dragging) {
			const draggedTab = store.tabs.find((t) => t.kind === "chat" && t.item === store.dragging);
			if (draggedTab && !isUntrustedSession(draggedTab.session) && !(draggedTab.agent === tab.agent && draggedTab.session === tab.session)) {
				return [{ agent: draggedTab.agent, session: draggedTab.session }];
			}
		}
		return [];
	};

	const onDrop = async (e: React.DragEvent) => {
		if (store.dragging) {
			const draggedTab = store.tabs.find((t) => t.kind === "chat" && t.item === store.dragging);
			if (draggedTab) {
				e.preventDefault();
				e.stopPropagation();
				setOver(false);
				store.markDrop();
				store.addReference(tab, { agent: draggedTab.agent, session: draggedTab.session });
				area.current?.focus();
				return;
			}
		}
		// When hosted inside `Conversation`, the whole conversation pane owns file drops.
		if (fileDrop !== undefined) return;
		if (!isFileDrag(e)) return;
		e.preventDefault();
		e.stopPropagation();
		setOver(false);
		await dropFiles(tab, e.dataTransfer);
		area.current?.focus();
	};

	const dropState = over || fileDrop || false;

	const paused = store.bypassPaused(tab);
	const tainted = store.taints.get(`${tab.agent}:${tab.session}`);
	const untrusted = tab.session.endsWith("~u");
	const goal = tab.goal && (tab.goal.status === "paused" || tab.goal.status === "blocked" || tab.goal.status === "limit") ? tab.goal : undefined;
	const swarm = tab.swarm && (tab.swarm.status === "paused" || tab.swarm.status === "limit") ? tab.swarm : undefined;

	// shadcn's Prompt Input pattern: an Input Group with attachments above and actions below;
	// folder, checkout, model/effort, and security mode live in the permanent ComposerFooterBar underneath.
	return (
		<>
			{goal ? (
				<Alert className={NOTICE}>
					<ClockIcon />
					<AlertTitle>Goal {goal.status === "paused" ? "paused" : goal.status === "blocked" ? "waiting for you" : "limit reached"}</AlertTitle>
					<AlertDescription>{goal.note}</AlertDescription>
					<AlertAction className={NOTICE_ACTIONS}>
						<Button variant="link" size="xs" onClick={() => void store.setGoal(tab, "resume")}>Resume</Button>
						<Button variant="link" size="xs" onClick={() => void store.setGoal(tab, "clear")}>Clear</Button>
					</AlertAction>
				</Alert>
			) : null}
			{swarm ? (
				<Alert data-notice="swarm" data-state={swarm.status} className={NOTICE}>
					<ClockIcon />
					<AlertTitle>Swarm {swarm.status === "paused" ? "paused" : "limit reached"}</AlertTitle>
					<AlertDescription>{swarm.note}</AlertDescription>
					<AlertAction className={NOTICE_ACTIONS}>
						<Button variant="link" size="xs" data-action="resume" onClick={() => void store.setSwarm(tab, "resume")}>Resume</Button>
						<Button variant="link" size="xs" data-action="clear" onClick={() => void store.setSwarm(tab, "clear")}>Clear</Button>
					</AlertAction>
				</Alert>
			) : null}
			{paused && tainted && !untrusted ? (
				<Alert data-notice="bypass-paused" className={NOTICE}>
					<EyeIcon />
					<AlertTitle>Bypass paused after outside content</AlertTitle>
					<AlertDescription>This conversation read outside content ({tainted}), so critical actions and sending out ask again.</AlertDescription>
					<AlertAction className={NOTICE_ACTIONS}>
						<Button variant="link" size="xs" data-action="untaint" onClick={() => void store.untaint(tab.agent, tab.session)}>Trust thread</Button>
					</AlertAction>
				</Alert>
			) : null}
			<DraftLoopStrip tab={tab} />
			{/* The files are pine's own (`attach`: its limits, a folder opened instead, base64 for the daemon).
			    Not a form: the web client's page runs in a frame that may not submit one (no `allow-forms`,
			    AGENTS.md rule 10), so the Send button sends by its click and Enter by `onKey`. */}
			<div
				data-slot="composer"
				data-drop={dropState || undefined}
				className={cn("@container/bar relative flex flex-col gap-2", draggedReferences().length > 0 && "z-30")}
				onPointerDownCapture={() => tab.preview && store.keepTab(tab)}
				onFocusCapture={() => {
					setComposerFocused(true);
					if (!autoFocusing.current && tab.preview) store.keepTab(tab);
				}}
				onBlurCapture={(e) => {
					if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setComposerFocused(false);
				}}
				onDragOver={(e) => {
					if (draggedReferences().length) {
						e.preventDefault();
						e.stopPropagation();
						e.dataTransfer.dropEffect = "copy";
						setOver("reference");
						return;
					}
					if (store.dragging) {
						e.preventDefault();
						e.stopPropagation();
						e.dataTransfer.dropEffect = "none";
						setOver(false);
						return;
					}
					if (fileDrop !== undefined || !isFileDrag(e)) return;
					e.preventDefault();
					e.stopPropagation();
					e.dataTransfer.dropEffect = "copy";
					setOver("file");
				}}
				onDragLeave={(e) => {
					if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setOver(false);
				}}
				onDrop={(e) => void onDrop(e)}
			>
				{tab.stashes.length ? (
					<ScrollArea data-slot="stashes" className="flex max-h-[min(9.625rem,22dvh)] min-h-0 flex-col">
						<ScrollContent className="flex flex-wrap gap-1.5">
							{tab.stashes.map((s) => (
								<StashChip key={s.id} stash={s} swaps={tab.drafted} onRestore={() => unstash(s.id)} onRemove={() => tab.dropStash(s.id)} />
							))}
						</ScrollContent>
					</ScrollArea>
				) : null}
				<SharedRoomPresenceBar tab={tab} draft={text} />
				<InputGroup ref={anchor} className={cn("overflow-hidden rounded-3xl md:[&_[data-slot=input-group-control]]:text-read md:[&_[data-slot=composer-ghost]]:text-read md:[&_[data-slot=composer-paths]]:text-read max-md:has-[>[data-align=block-end]]:flex-row max-md:flex-wrap max-md:items-end", dropState && "ring-2 ring-info/70")}>
					{voice !== "off" ? (
						<DictationStrip
							phase={voice}
							note={dictation.voiceNote}
							canUndo={dictation.canUndoVoice}
							canRedo={dictation.canRedoVoice}
							onUndo={dictation.undoVoice}
							onRedo={dictation.redoVoice}
							onStop={() => endVoice(false)}
						/>
					) : null}
					{questionChips.length || tab.attachments.length || tab.quotes.length || tab.references.length || tab.designRefs.length || tab.design.pins.length || (tab.design.open && tab.design.selection) || dropState ? (
						<InputGroupAddon align="block-start" className={cn("flex-col items-stretch", replying && "[@media(max-height:32rem)]:gap-1 [@media(max-height:32rem)]:py-0!")}>
							{/* Question answers, design pins/selection, quotes, references and files, as a stock row of attachments; the reply being written under them. */}
							<AttachmentGroup
								className="snap-none focus-within:mask-none empty:hidden"
								onFocus={(event) => {
									// The face and its actions share a chip. Keep the whole chip in reach as focus moves.
									const strip = event.currentTarget;
									const chip = event.target.closest("[data-orientation=horizontal]");
									if (!chip) return;
									const bounds = strip.getBoundingClientRect();
									const { left, right } = chip.getBoundingClientRect();
									if (left < bounds.left) strip.scrollLeft += left - bounds.left;
									else if (right > bounds.right) strip.scrollLeft += right - bounds.right;
								}}
							>
							{questionChips.map((chip) => {
								const label = chip.several ? questionLabel(chip.num) : chip.header || "question";
								return (
									<Chip size="sm" key={`q:${chip.task}:${chip.index}`} data-slot="question-answer-chip" data-question={chip.num}>
										<HoverTooltip>
											<TooltipTrigger
												render={
													<AttachmentTrigger
														onClick={() => store.focusQuestion(tab, chip.task, chip.index)}
														data-action="open"
														aria-label={`Edit answer for ${label}`}
													/>
												}
											/>
											<TooltipContent>
												{chip.several ? `${questionLabel(chip.num)} · ` : ""}{chip.question} — click to edit
											</TooltipContent>
										</HoverTooltip>
										<AttachmentMedia><MessageCircleQuestionIcon /></AttachmentMedia>
										<AttachmentContent>
											<AttachmentTitle>{chip.title}</AttachmentTitle>
											<AttachmentDescription>{chip.answer}</AttachmentDescription>
										</AttachmentContent>
										<AttachmentActions>
											<HoverTooltip>
												<TooltipTrigger
													render={
														<AttachmentAction
															onClick={() => store.clearQuestionDraftItem(tab, chip.task, chip.index)}
															aria-label={`Clear answer for ${label}`}
														/>
													}
												>
													<XIcon />
												</TooltipTrigger>
												<TooltipContent>Clear {label} answer</TooltipContent>
											</HoverTooltip>
										</AttachmentActions>
									</Chip>
								);
							})}
							{tab.design.open && tab.design.selection ? (
								<DesignChip
									agent={tab.agent}
									session={tab.session}
									data-chip="design-selection-chip"
									{...sentDesignChipProps(selectionToDesignChip(tab.design.selection, tab.design.workspace, tab.design.scope))}
									onOpen={() => {
										const sel = tab.design.selection!;
										store.focusDesignTarget(tab, { workspace: tab.design.workspace, scope: tab.design.scope, file: sel.file, nodeId: sel.nodeId, selector: sel.selector, lines: sel.lines, source: sel.source });
									}}
									onRemove={() => void store.updateDesign(tab, { selection: null })}
								/>
							) : null}
							{tab.design.pins.map((pin, idx) => (
								<DesignChip
									key={`pin:${pin.id}`}
									agent={tab.agent}
									session={tab.session}
									data-chip="design-pin-chip"
									{...sentDesignChipProps(pinToDesignChip(pin, tab.design.workspace, tab.design.scope), { index: idx })}
									onOpen={() => store.focusDesignTarget(tab, { workspace: tab.design.workspace, scope: tab.design.scope, file: pin.file, nodeId: pin.nodeId, selector: pin.selector, lines: pin.lines, source: pin.source })}
									onRemove={() => void store.removeDesignPin(tab, pin.id)}
								/>
							))}
							{tab.designRefs.map((ref) => (
								<DesignChip
									key={`design-ref:${ref.scope ?? "agent"}:${ref.workspace ?? ""}:${ref.file}`}
									agent={tab.agent}
									session={tab.session}
									data-chip="design-ref-chip"
									{...sentDesignChipProps(ref)}
									onOpen={() => store.focusDesignTarget(tab, { workspace: ref.workspace, scope: ref.scope, file: ref.file || undefined })}
									onRemove={() => tab.removeDesignRef(ref.workspace, ref.file, ref.scope)}
								/>
							))}
							{tab.quotes.map((q, i) => (
								<QuoteChip
									key={`quote:${q.id}`}
									text={q.text}
									reply={q.reply}
									replying={q.id === tab.replying}
									onOpen={q.source ? store.showQuote.bind(store, q.tab, q.source) : undefined}
									onReply={() => openReply(q.id)}
									onRemove={() => {
										tab.quotes.splice(i, 1);
										if (tab.replying === q.id) tab.replying = undefined;
										tab.touchDraft();
									}}
								/>
							))}
							{tab.references.map((ref) => (
								<ComposerReferenceChip
									key={`ref:${ref.agent}:${ref.session}`}
									reference={ref}
									onOpen={() => void store.openTab(ref.agent, ref.session, true, true, undefined, false, true)}
									onRemove={() => tab.removeReference(ref.agent, ref.session)}
								/>
							))}
							{(() => {
								let imageIdx = 0;
								return tab.attachments.map((f, i) => {
									const token = mentionOf(f);
									const Kind = fileIconOf(f.name, isFolderPath(f.path));
									const slideIndex = f.preview ? imageIdx++ : -1;
									return (
										<Chip size="sm" key={`${f.name}:${i}`} className={f.path ? "max-w-72" : undefined}>
											<HoverTooltip>
												<TooltipTrigger render={<AttachmentTrigger onMouseDown={(e) => e.preventDefault()} onClick={() => insertMention(token)} data-action="callout" aria-label={`Mention ${token} in the message`} />} />
												<TooltipContent>Insert {token} into the message</TooltipContent>
											</HoverTooltip>
											{f.preview ? (
												<AttachmentMedia variant="image" className="z-20">
													<HoverTooltip>
														<TooltipTrigger
															render={
																<button
																	type="button"
																	data-action="preview"
																	aria-label={`Preview ${f.name}`}
																	className="block size-full cursor-zoom-in rounded-[inherit] outline-none transition-opacity hover:opacity-85 focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
																	onClick={(e) => {
																		e.stopPropagation();
																		setLightbox({ tabKey: tab.key, index: slideIndex });
																	}}
																/>
															}
														>
															<img src={f.preview} alt="" draggable={false} className="size-full object-cover" />
														</TooltipTrigger>
														<TooltipContent>Preview {f.name}</TooltipContent>
													</HoverTooltip>
												</AttachmentMedia>
											) : (
												<AttachmentMedia variant="icon"><Kind /></AttachmentMedia>
											)}
											<AttachmentContent>
												<AttachmentTitle>{f.name}</AttachmentTitle>
												<AttachmentDescription title={f.path}>{f.path ? tilde(f.path) : size(f.size)}</AttachmentDescription>
											</AttachmentContent>
											<AttachmentActions>
												<HoverTooltip>
													<TooltipTrigger render={<AttachmentAction onClick={() => {
														if (f.path) return tab.removePath(f);
														const [removed] = tab.attachments.splice(i, 1);
														if (removed?.preview) URL.revokeObjectURL(removed.preview);
														tab.touchDraft();
													}} aria-label={`Remove ${f.name}`} />}><XIcon /></TooltipTrigger>
													<TooltipContent>Remove {f.name}</TooltipContent>
												</HoverTooltip>
											</AttachmentActions>
										</Chip>
									);
								});
							})()}
							{/* While conversations or files are dragged over the input: show where they land. */}
							{dropState === "reference" ? (
								<Chip size="sm" state="idle" data-slot="drop-reference">
									<AttachmentMedia className="bg-info/15 text-info"><MessageSquareIcon /></AttachmentMedia>
									<AttachmentContent>
										<AttachmentTitle>Drop to reference</AttachmentTitle>
										<AttachmentDescription>grant read-only access to this conversation</AttachmentDescription>
									</AttachmentContent>
								</Chip>
							) : dropState === "agent" ? (
								<Chip size="sm" state="idle" data-slot="drop-agent">
									<AttachmentMedia className="bg-info/15 text-info"><AtSignIcon /></AttachmentMedia>
									<AttachmentContent>
										<AttachmentTitle>Drop to mention</AttachmentTitle>
										<AttachmentDescription>adds the agent where you were typing</AttachmentDescription>
									</AttachmentContent>
								</Chip>
							) : dropState === "file" ? (
								<Chip size="sm" state="idle" data-slot="drop-file">
									<AttachmentMedia className="bg-info/15 text-info"><PlusIcon /></AttachmentMedia>
									<AttachmentContent>
										<AttachmentTitle>Drop to add</AttachmentTitle>
										<AttachmentDescription>a folder goes with the message by its path</AttachmentDescription>
									</AttachmentContent>
								</Chip>
							) : null}
							</AttachmentGroup>
							{replying ? (
								<QuoteReply
									key={`reply:${replying.id}`}
									autoFocus
									inputRef={replyArea}
									className="[&>textarea]:max-h-[clamp(2.5rem,50dvh-12.5rem,10rem)]"
									text={replying.text}
									value={replying.reply ?? ""}
									onChange={(value) => ((replying.reply = value), tab.touchDraft())}
									onDone={doneReply}
								/>
							) : null}
						</InputGroupAddon>
					) : null}
					{/* The `/` commands and `@` files: pine finds them (`suggest`) and the combobox shows them. */}
					<Combobox<Suggestion>
						items={items}
						filter={null}
						autoHighlight
						open={items.length > 0}
						onOpenChange={(open) => void (!open && close())}
						inputValue={text}
						value={null}
						onValueChange={(s) => void (s && take(s))}
						onItemHighlighted={(s) => {
							highlighted.current = s;
							setActiveItem(s);
						}}
						itemToStringLabel={(s) => s.label}
					>
						{/* Both layers size the same cell. When replying, share the space left after the
						    transcript, chips and controls, up to each editor's ordinary cap. */}
						<div ref={draftGrid} className={cn("relative grid w-full grid-cols-1 [--draft-max:12rem] max-md:order-2 max-md:w-auto max-md:min-w-0 max-md:flex-1", replying && "[--draft-max:clamp(4rem,50dvh-12rem,12rem)]")}>
							{ghost ? (
								<div
									data-slot="composer-ghost"
									data-source={ghost.source}
									aria-hidden="true"
									className="pointer-events-none col-start-1 row-start-1 flex min-w-0 items-start p-3 text-base leading-snug select-none"
								>
									<div ref={ghostRef} className="max-h-[round(down,calc(var(--draft-max)-1.5rem),1lh)] min-w-0 overflow-hidden whitespace-pre-wrap wrap-anywhere text-muted-foreground">
										<span className="text-transparent">{text}</span><wbr /><span className={ghost.source === "command" ? "break-all" : undefined}>{ghost.suffix}</span>
									</div>
								</div>
							) : null}
							{/* The paths in the draft, marked behind the input's own text: same cell, font and wrapping. */}
							{hasPaths ? (
								<div
									ref={pathsRef}
									data-slot="composer-paths"
									aria-hidden="true"
									className="pointer-events-none col-start-1 row-start-1 max-h-(--draft-max) min-w-0 overflow-y-auto p-3 text-base leading-snug whitespace-pre-wrap wrap-anywhere text-transparent select-none"
								>
									{paths.map((seg, i) => seg.path ? <span key={i} className="rounded-xs bg-info/20 box-decoration-clone shadow-[0_0_0_1.5px] shadow-info/20">{seg.text}</span> : seg.text)}
									{"\u200b"}
								</div>
							) : null}
							<ComboboxPrimitive.Input
								ref={area as unknown as React.Ref<HTMLInputElement>}
								render={<InputGroupTextarea rows={1} enterKeyHint={newlineByDefault ? "enter" : undefined} className="relative col-start-1 row-start-1 max-h-(--draft-max) p-3 leading-snug max-md:min-h-12" />}
								data-above={card?.secret ? "secret" : card?.type ? "typed" : undefined}
								placeholder={
									ghost?.source === "reply" && !text
										? ""
										: card?.placeholder
										? card.placeholder
										: tab.draftSetup?.loop === "goal"
											? "What should the agent achieve? It works until a judge says the goal is met"
											: tab.draftSetup?.loop === "swarm"
												? "Describe the job for sub-agents to split, execute, and verify…"
												: tab.draftSetup?.loop === "board-task"
													? `First task for ${agentName(tab.agent)}'s board…`
													: tab.goal?.status === "active" || tab.goal?.status === "waiting"
														? `Message ${agentName(tab.agent)} (pauses goal) · /btw asks without pausing`
														: tab.busy
															? phone ? `Say something to ${agentName(tab.agent)}` : `Say something to ${agentName(tab.agent)} · /btw for a side question`
															: !isPeer && tab.kind === "chat" && !tab.isDraft && store.hasChatGuests(tab.agent, tab.session)
																? "Message room · @ to invite or address agents"
																: phone
																	? `Message ${agentName(tab.agent)}`
																	: `Message ${agentName(tab.agent)} · / for commands · @ for agents, files and conversations`
								}
								onChange={(e) => {
									// A key that types ends the listening: what was heard stays, and nothing more is put into the input.
									if (voice !== "off") endVoice(true);
									recall.current = -1;
									setDismissedFor(undefined);
									set(e.target.value);
									syncCaret(e.target);
									void suggest(e.target.value, e.target.selectionStart ?? e.target.value.length);
								}}
								onSelect={(e) => syncCaret(e.currentTarget)}
								onScroll={syncScroll}
								onKeyDown={(e) => onKey(e as unknown as ListKeyEvent)}
								onPaste={(e) => {
									const files = [...e.clipboardData.files];
									if (files.length) {
										e.preventDefault();
										void attach(tab, files);
										return;
									}
									const pasted = e.clipboardData.getData("text/plain");
									if (pasted && store.pasteReferences(tab, pasted)) {
										e.preventDefault();
									}
								}}
							/>
						</div>
						<ComboboxContent side="top" anchor={anchor}>
							{/* The agents of this pine and those of its peers are seen without scrolling. */}
							<ComboboxList className={kind === "file" ? "max-h-[min(--spacing(96),calc(var(--available-height)---spacing(9)))]" : undefined}>
								{kind === "file" ? (
									(() => {
										const agentItems = items.filter((s) => s.group === "agent");
										const boardItems = items.filter((s) => s.group === "board");
										const boardEntryItems = items.filter((s) => s.group === "board-item");
										const fileItems = items.filter((s) => s.group !== "agent" && s.group !== "board" && s.group !== "board-item" && s.group !== "conversation" && s.group !== "design" && s.group !== "automation");
										const designItems = items.filter((s) => s.group === "design");
										const convItems = items.filter((s) => s.group === "conversation");
										const autoItems = items.filter((s) => s.group === "automation");
										let idx = 0;
										return (
											<>
												{[{ name: "agents", label: "Agents", of: agentItems.filter((s) => !s.agentItem?.peer) }, { name: "peers", label: "Peers", of: agentItems.filter((s) => s.agentItem?.peer) }].map((g) => g.of.length ? (
													<ComboboxGroup key={g.name} data-group={g.name}>
														<ComboboxLabel>{g.label}</ComboboxLabel>
														{g.of.map((s) => (
															<ComboboxItem key={s.value} value={s} index={idx++} disabled={s.disabled} className="gap-2">
																{s.agentItem ? <AgentAvatar agent={s.agentItem} size="xs" className={s.agentItem.remote ? "ring-1 ring-border/70" : undefined} /> : null}
																{s.agentItem?.remote ? <span className={cn("size-1.5 shrink-0 rounded-full", s.agentItem.online ? "bg-add" : "bg-muted-foreground/40")} aria-hidden="true" /> : null}
																<span data-part="label" className="shrink-0 whitespace-nowrap font-medium">@{s.label}</span>
																{s.about ? <span className="min-w-0 flex-1 truncate text-muted-foreground">{s.about}</span> : null}
															</ComboboxItem>
														))}
													</ComboboxGroup>
												) : null)}
												{agentItems.length && (boardItems.length || boardEntryItems.length || fileItems.length || designItems.length || convItems.length) ? <ComboboxSeparator /> : null}
												{boardItems.length ? (
													<ComboboxGroup data-group="boards">
														<ComboboxLabel>Boards</ComboboxLabel>
														{boardItems.map((s) => (
															<ComboboxItem key={s.value} value={s} index={idx++} className="gap-2">
																<ClipboardListIcon className="size-3.5 shrink-0 text-primary" />
																<span data-part="label" className="shrink-0 whitespace-nowrap font-medium">@{s.label}</span>
																{s.about ? <span className="min-w-0 flex-1 truncate text-muted-foreground">{s.about}</span> : null}
															</ComboboxItem>
														))}
													</ComboboxGroup>
												) : null}
												{boardItems.length && (boardEntryItems.length || fileItems.length || designItems.length || convItems.length) ? <ComboboxSeparator /> : null}
												{boardEntryItems.length ? (
													<ComboboxGroup data-group="board-items">
														<ComboboxLabel>Board items</ComboboxLabel>
														{boardEntryItems.map((s) => (
															<ComboboxItem key={s.value} value={s} index={idx++} className="gap-2">
																{s.boardItem ? <BoardMentionItemIcon item={s.boardItem} /> : null}
																<span data-part="label" className="shrink-0 whitespace-nowrap font-mono font-medium">@{s.label}</span>
																{s.about ? <span className="min-w-0 flex-1 truncate text-muted-foreground">{s.about}</span> : null}
															</ComboboxItem>
														))}
													</ComboboxGroup>
												) : null}
												{boardEntryItems.length && (fileItems.length || designItems.length || convItems.length) ? <ComboboxSeparator /> : null}
												{fileItems.length ? (
													<ComboboxGroup data-group="files">
														<ComboboxLabel>Files</ComboboxLabel>
														{fileItems.map((s) => (
															<ComboboxItem key={s.value} value={s} index={idx++}>
																<span data-part="label" className="min-w-0 max-w-full shrink-0 font-mono wrap-anywhere">{s.label}</span>
																{s.about ? <span className="truncate text-muted-foreground">{s.about}</span> : null}
															</ComboboxItem>
														))}
													</ComboboxGroup>
												) : null}
												{fileItems.length && (designItems.length || convItems.length) ? <ComboboxSeparator /> : null}
												{designItems.length ? (
													<ComboboxGroup data-group="designs">
														<ComboboxLabel>Designs</ComboboxLabel>
														{designItems.map((s) => (
															<ComboboxItem key={s.value} value={s} index={idx++}>
																<LayoutTemplateIcon className="size-3.5 shrink-0 text-primary" />
																<span data-part="label" className="min-w-0 shrink truncate font-medium">{s.label}</span>
																{s.about ? <span className="truncate text-muted-foreground">{s.about}</span> : null}
															</ComboboxItem>
														))}
													</ComboboxGroup>
												) : null}
												{designItems.length && convItems.length ? <ComboboxSeparator /> : null}
												{convItems.length ? (
													<ComboboxGroup data-group="conversations">
														<ComboboxLabel>Conversations</ComboboxLabel>
														{convItems.map((s) => (
															<ComboboxItem key={s.value} value={s} index={idx++} disabled={s.disabled}>
																<MessageSquareIcon className={cn("size-3.5 shrink-0", s.disabled ? "text-muted-foreground" : "text-info")} />
																<span data-part="label" className="min-w-0 shrink truncate font-medium">{s.label}</span>
																{s.about ? <span className="truncate text-muted-foreground">{s.about}</span> : null}
															</ComboboxItem>
														))}
													</ComboboxGroup>
												) : null}
												{autoItems.length && autoItems.length < items.length ? <ComboboxSeparator /> : null}
												{[...new Set(autoItems.map((s) => s.automation?.under))].map((under) => (
													<ComboboxGroup key={under} data-group="automations">
														<ComboboxLabel>Automations · {under}</ComboboxLabel>
														{autoItems.filter((s) => s.automation?.under === under).map((s) => {
															const Icon = AUTOMATION_ICON[s.automation?.kind ?? "schedule"];
															return (
																<ComboboxItem key={s.value} value={s} index={idx++}>
																	<Icon className="size-3.5 shrink-0 text-muted-foreground" />
																	<span data-part="label" className="min-w-0 max-w-full shrink-0 truncate font-medium">{s.name}</span>
																	{s.about ? <span className="min-w-0 truncate text-muted-foreground">{s.about}</span> : null}
																</ComboboxItem>
															);
														})}
													</ComboboxGroup>
												))}
											</>
										);
									})()
								) : (
									<ComboboxGroup>
										{kind === "skill" ? <ComboboxLabel>Skills</ComboboxLabel> : null}
										{items.map((s, i) => (
											<ComboboxItem key={s.value} value={s} index={i}>
												<span data-part="label" className="min-w-0 max-w-full shrink-0 font-mono wrap-anywhere">{s.label}</span>
												{s.about ? <span className="truncate text-muted-foreground">{s.about}</span> : null}
											</ComboboxItem>
										))}
									</ComboboxGroup>
								)}
							</ComboboxList>
						</ComboboxContent>
					</Combobox>
					{/* On a phone one line: what is added at its start, the draft, and sending at its end. The rest is in the tray under it. */}
					<InputGroupAddon align="block-end" className="min-w-0 justify-between gap-2 max-md:contents @max-sm/bar:gap-1.5 @max-sm/bar:px-2">
						<div className="flex min-w-0 flex-1 items-center gap-1 max-md:order-1 max-md:flex-none max-md:p-1.5 max-md:pr-0 @max-sm/bar:gap-0.5">
							<HoverTooltip>
								<TooltipTrigger
									render={
										<InputGroupButton
											size="icon-sm"
											variant="outline"
											className="rounded-full max-md:size-9 md:@max-sm/bar:size-7"
											onClick={() => (phone ? setTray(!tray) : picker.current?.click())}
											aria-expanded={phone ? tray : undefined}
											aria-label={phone ? "Attach files, and what this chat works with" : "Attach files (or drop them here)"}
										/>
									}
								>
									<PlusIcon className={cn("transition-transform motion-reduce:transition-none", phone && tray && "rotate-45")} />
								</TooltipTrigger>
								<TooltipContent side="top" align="start">
									Attach or drop files
								</TooltipContent>
							</HoverTooltip>
							{tainted ? (
								<div ref={trustMark} className="flex min-w-0 items-center gap-1 @max-sm/bar:gap-0.5" data-mark="tainted">
									<HoverTooltip>
										<TooltipTrigger
											render={
												<Badge
													variant="secondary"
													className={untrusted ? "@max-sm/bar:px-1.5" : "px-1.5"}
													tabIndex={0}
													aria-label={`Outside content: ${tainted}`}
												/>
											}
										>
											<EyeIcon data-icon="inline-start" />
											{untrusted ? <span className="@max-sm/bar:hidden">outside content</span> : null}
										</TooltipTrigger>
										<TooltipContent {...trustHint("badge")}>The agent read outside content ({tainted}) here, so it asks before sending anything out.</TooltipContent>
									</HoverTooltip>
									{!untrusted && (!phone || tray) ? (
										<HoverTooltip>
											<TooltipTrigger
												render={
													<InputGroupButton
														size="xs"
														variant="ghost"
														className="@max-sm/bar:size-6 @max-sm/bar:px-0!"
														data-action="untaint"
														aria-label="Trust thread"
														onClick={() => void store.untaint(tab.agent, tab.session)}
													/>
												}
											>
												<ShieldCheckIcon data-icon="inline-start" />
												<span className="@max-sm/bar:hidden">Trust thread</span>
											</TooltipTrigger>
											<TooltipContent {...trustHint("button")}>Clear the outside-content mark for this conversation (/untaint)</TooltipContent>
										</HoverTooltip>
									) : null}
								</div>
							) : null}
						</div>
						<div className="flex shrink-0 items-center gap-1 max-md:order-3 max-md:p-1.5 max-md:pl-0">
							{ghost?.accept ? (
								<HoverTooltip>
									<TooltipTrigger
										render={
											<InputGroupButton
												size="xs"
												variant="secondary"
												data-action="accept-ghost"
												aria-label={ghost.source === "reply" && !text ? "Use suggested reply" : "Accept suggestion"}
												onMouseDown={(e) => e.preventDefault()}
												onClick={() => acceptGhost(true)}
												className="relative after:absolute after:-inset-y-1.5 after:inset-x-0"
											/>
										}
									>
										<ArrowRightToLineIcon data-icon="inline-start" />
										Tab
									</TooltipTrigger>
									<TooltipContent side="top">
										{ghost.source === "reply" && !text ? "Use suggested reply" : "Accept suggestion"}
									</TooltipContent>
								</HoverTooltip>
							) : null}
							<HoverTooltip>
								<TooltipTrigger render={<InputGroupButton size="icon-sm" className={cn("rounded-full max-md:size-9 md:@max-sm/bar:size-7 aria-disabled:opacity-50", !tray && "max-md:hidden")} onClick={stash} aria-disabled={!tab.drafted || undefined} aria-label="Stash the message to bring it back later" />}><ArchiveIcon /></TooltipTrigger>
								<TooltipContent side="bottom" sideOffset={toolOffset}>
									Stash the message to bring it back later
									<Kbd>{shortcut("⇧⌘S")}</Kbd>
								</TooltipContent>
							</HoverTooltip>
							<ReadAloudComposerButton tab={tab} />
							<DictationMicButton dictation={dictation} />
							{(tab.busy || tab.isQueued) && !hasMessage ? (
								<HoverTooltip>
									<TooltipTrigger render={<InputGroupButton size="icon-sm" variant="destructive" className="rounded-full max-md:size-9 md:@max-sm/bar:size-7" onClick={() => void store.stop(tab)} data-action="stop" aria-label={tab.busy ? "Stop" : "Cancel queued"} />}><SquareIcon /></TooltipTrigger>
									<TooltipContent side="bottom" sideOffset={toolOffset}>
										{tab.busy ? "Stop" : "Cancel queued"}
										<Kbd>esc</Kbd>
									</TooltipContent>
								</HoverTooltip>
							) : phone && !hasMessage && !tab.starting && supportsSpeech(store.platform) ? null : (
								<HoverCard open={sendCardOpen} onOpenChange={(next) => setSendHoverOpen(canHover ? next : false)}>
									{/* Said as disabled, not disabled: a disabled button inside an InputGroup dims the whole
									    composer (`has-disabled:`). With nothing to send, `send` does nothing. */}
									<HoverCardTrigger
										delay={250}
										closeDelay={80}
										render={
											<InputGroupButton
												size="icon-sm"
												variant="default"
												className="rounded-full max-md:size-9 md:@max-sm/bar:size-7 aria-disabled:opacity-50"
												onMouseEnter={() => setSendHovered(true)}
										onMouseLeave={() => setSendHovered(false)}
										onClick={(e) => {
											const mode =
												canQueue && (e.altKey || sendMode === "queue")
													? "queue"
													: canBtw && (isBtwModifier(e, mac, newlineByDefault) || sendMode === "btw")
														? "btw"
														: "steer";
											void send(mode);
										}}
												data-action="send"
												data-send-mode={sendMode !== "send" ? sendMode : undefined}
												aria-disabled={sendDisabled || undefined}
												aria-label={
													tab.starting
														? "Starting conversation…"
														: sendPaused
															? "Waiting to reconnect…"
															: sendMode === "queue"
																? `Queue until the agent finishes (${shortcut(newlineByDefault ? "⌥⌘↩" : "⌥↩")})`
																: sendMode === "btw"
																	? `Side question (/btw) (${shortcut(typedBtw ? (newlineByDefault ? "⌘↩" : "↩") : newlineByDefault ? "⇧⌘↩" : "⌘↩")})`
																	: tab.busy
																		? `Send now while it works · ${shortcut(newlineByDefault ? "⌥⌘↩" : "⌥↩")} queues${canBtw ? ` · ${shortcut(newlineByDefault ? "⇧⌘↩" : "⌘↩")} side question` : ""}`
																		: `Send${canBtw ? ` · ${shortcut(newlineByDefault ? "⇧⌘↩" : "⌘↩")} side question` : ""}`
												}
											/>
										}
									>
										{tab.starting ? <Spinner /> : sendMode === "queue" ? <ListEndIcon /> : sendMode === "btw" ? <ArrowUpRightIcon /> : <ArrowUpIcon />}
									</HoverCardTrigger>
									<HoverCardContent
										side="top"
										align="end"
										alignOffset={0}
										sideOffset={8}
										className={cn(
											"pointer-events-none w-auto text-xs",
											tab.starting || sendPaused ? "px-2.5 py-1.5" : "min-w-56 max-w-80",
										)}
									>
										{tab.starting ? (
											<span className="text-muted-foreground">Starting conversation…</span>
										) : sendPaused ? (
											<span className="text-muted-foreground">Waiting to reconnect…</span>
										) : liveModifierOpen && sendMode === "queue" ? (
											<SendHintRow
												dot="bg-warn"
												title="Queue"
												about="Hold until the agent finishes"
												keys={shortcut(newlineByDefault ? "⌥⌘↩" : "⌥↩")}
											/>
										) : (liveModifierOpen || typedBtw) && sendMode === "btw" ? (
											<SendHintRow
												dot="bg-merged"
												title="Side question"
												code="/btw"
												about="Quick answer, no history or pause"
												keys={shortcut(typedBtw && !liveModifierOpen ? (newlineByDefault ? "⌘↩" : "↩") : newlineByDefault ? "⇧⌘↩" : "⌘↩")}
											/>
										) : (
											<div className="flex flex-col gap-2">
												<SendHintRow
													dot="bg-primary"
													title={tab.busy ? "Send now" : "Send"}
													about={tab.busy ? "Steer the agent at its next step" : "Send to the agent"}
													keys={shortcut(newlineByDefault ? "⌘↩" : "↩")}
												/>
												{tab.busy ? (
													<SendHintRow
														dot="bg-warn"
														title="Queue"
														about="Hold until the agent finishes"
														keys={shortcut(newlineByDefault ? "⌥⌘↩" : "⌥↩")}
													/>
												) : null}
												{canBtw ? (
													<SendHintRow
														dot="bg-merged"
														title="Side question"
														code="/btw"
														about="Quick answer, no history or pause"
														keys={shortcut(newlineByDefault ? "⇧⌘↩" : "⌘↩")}
													/>
												) : null}
											</div>
										)}
									</HoverCardContent>
								</HoverCard>
							)}
						</div>
					</InputGroupAddon>
				</InputGroup>
			</div>
			<FooterTipOffset.Provider value={({ side }) => side === "top" && anchor.current ? anchor.current.offsetHeight + 8 : 4}>
				{/* A new chat shows it from the start: where it works is chosen before the first message. */}
				{!phone || tray || tab.draftSetup ? (
					<div data-slot="composer-tray" className="flex min-w-0 items-center gap-1 max-md:mt-1 max-md:h-10 max-md:[&_[data-slot=button]]:h-9">
						{phone ? <Button variant="ghost" size="sm" className="shrink-0 text-muted-foreground" onClick={() => picker.current?.click()}><PaperclipIcon />Attach</Button> : null}
						<ComposerFooterBar tab={tab} />
					</div>
				) : null}
			</FooterTipOffset.Provider>
			<input ref={picker} type="file" multiple hidden onChange={(e) => (void attach(tab, [...(e.target.files ?? [])]), (e.target.value = ""))} />
			{lightboxSlides.length > 0 ? (
				<LightboxDialog
					open={lightboxOpen}
					onOpenChange={(open) => {
						if (!open) setLightbox(null);
					}}
					slides={lightboxSlides}
					initialIndex={lightbox?.index ?? 0}
					attachMode="replace"
				/>
			) : null}
		</>
	);
}
