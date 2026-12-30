// Where the owner writes: the message, the files that go with it, and under it what the
// conversation runs on (folder, model, reasoning, mode), each a click away.
import { Combobox as ComboboxPrimitive } from "@base-ui/react";
import { ArchiveIcon, ArrowRightToLineIcon, ArrowUpIcon, ArrowUpRightIcon, AtSignIcon, CircleCheckIcon, CircleHelpIcon, CircleIcon, CircleXIcon, ClipboardListIcon, ClockIcon, EyeIcon, LayoutTemplateIcon, ListEndIcon, MessageCircleQuestionIcon, MessageSquareIcon, MicIcon, PlusIcon, ShieldCheckIcon, SquareIcon, StickyNoteIcon, XIcon } from "lucide-react";
import { Alert, AlertAction, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Attachment as Chip, AttachmentAction, AttachmentActions, AttachmentGroup, AttachmentContent, AttachmentDescription, AttachmentMedia, AttachmentTitle, AttachmentTrigger } from "@/components/ui/attachment";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Combobox, ComboboxContent, ComboboxGroup, ComboboxItem, ComboboxLabel, ComboboxList, ComboboxSeparator, useComboboxAnchor } from "@/components/ui/combobox";
import { HoverCard, HoverCardContent, HoverCardTrigger } from "@/components/ui/hover-card";
import { InputGroup, InputGroupAddon, InputGroupButton, InputGroupTextarea } from "@/components/ui/input-group";
import { Kbd } from "@/components/ui/kbd";
import { Pulse } from "@/components/pulse";
import { Spinner } from "@/components/ui/spinner";
import { AgentAvatar } from "@/components/agent-avatar";
import { ComposerFooterBar, DraftLoopStrip } from "@/components/composer-footer-bar";
import { ComposerShareButton } from "@/components/share-popover";
import { ConversationChip } from "@/components/conversation-chip";
import { DesignChip, sentDesignChipProps } from "@/components/design-chip";
import { fileIconOf } from "@/components/file-icon";
import { HoverTooltip, useCanHover } from "@/components/hover-tooltip";
import { INLINE_BAR_COUNT, InlineSoundBars, ZERO_INLINE_BARS } from "@/components/inline-meter";
import { LightboxDialog, type LightboxSlideEntry } from "@/components/image-lightbox";
import { opening, QuoteChip, QuoteReply } from "@/components/quote-chip";
import { ReadAloudComposerButton } from "@/components/read-aloud-control";
import { ScrollContent } from "@/components/scroll-content";
import { StashChip } from "@/components/stash-chip";
import { DictationStrip, getDictationBars, pushDictationBars, resetDictationMeter, subscribeDictationBars } from "@/components/voice-strip";
import { ScrollArea } from "@/components/ui/scroll-area";
import { TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { type PointerEvent as ReactPointerEvent, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import type { ComposerCardSlot } from "@/components/question-card";
import { useMediaQuery } from "usehooks-ts";
import { cn } from "@/lib/utils";
import { api } from "./api.ts";
import { bridge } from "./bridge.ts";
import { COMMANDS, findSlash, runSlash } from "./commands.ts";
import { copyPngBlob } from "./image-copy.ts";
import { type Attachment, attachmentMention, chipMention, pinToDesignChip, PREVIEWS, selectionToDesignChip, type SentDesignChip, type SentReference, store, type Tab, useModel, useSignal } from "./model.ts";
import type { DesignWorkspaceInfo } from "../../src/design.ts";
import { questionLabel } from "./questions.ts";
import { readAloud, supportsSpeech } from "./read-aloud.ts";
import { downsampleBars } from "./voice-speech.ts";
import { heldDrag, isFolderDrag, takeDrag } from "./sidebar/drag.ts";
import { enterInsertsNewline, errText, macKeys, shortcut, size, submitsOnEnter } from "./text.ts";
import { isUntrustedSession } from "../../src/references.ts";
import { activeSkillsFor, ghostSuggestion, isSkillInvocation, isSkillSubmenu, searchSkillsForSlash, skillCommandEntry, slashTokenAt, suggestSkills } from "../../src/skill-suggest.ts";
import { type BoardMentionItem, boardMentionToken, boardMentionValue, formatBoardItemMentionAbout, formatBoardMentionAbout, matchBoardItemsForMention, matchBoardsForMention, parseBoardMentionQuery } from "../../src/board-mentions.ts";

const PTT_HOLD_MS = 300;
const QUEUE_HOLD_MS = 100;
const BTW_HOLD_MS = 160;
const REAL_MIC_BAR_PLATFORMS = new Set(["darwin", "android", "ios"]);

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
	const idleTimer = useRef<number | undefined>(undefined);
	const wasTyping = useRef(false);

	useEffect(() => {
		if (!hasGuests) {
			if (wasTyping.current) {
				wasTyping.current = false;
				store.sendHostTyping(tab.agent, tab.session, false);
			}
			return;
		}
		if (idleTimer.current !== undefined) window.clearTimeout(idleTimer.current);
		if (draft.trim()) {
			wasTyping.current = true;
			store.sendHostTyping(tab.agent, tab.session, true);
			idleTimer.current = window.setTimeout(() => {
				idleTimer.current = undefined;
				wasTyping.current = false;
				store.sendHostTyping(tab.agent, tab.session, false);
			}, 3200);
		} else if (wasTyping.current) {
			wasTyping.current = false;
			store.sendHostTyping(tab.agent, tab.session, false);
		}
		return () => {
			if (idleTimer.current !== undefined) {
				window.clearTimeout(idleTimer.current);
				idleTimer.current = undefined;
			}
		};
	}, [hasGuests, tab.agent, tab.session, draft]);

	useEffect(
		() => () => {
			if (wasTyping.current) {
				wasTyping.current = false;
				store.sendHostTyping(tab.agent, tab.session, false);
			}
		},
		[tab.agent, tab.session],
	);

	if (tab.kind !== "chat" || tab.isDraft) return null;
	const typers = store.typingInRoom(tab.key).filter((t) => Boolean(t.grantId));
	const working = store.workingAgentsInRoom(tab.key);
	if (!typers.length && !working.length) return null;
	const typingLabel =
		typers.length === 1
			? `${typers[0].who} is typing…`
			: typers.length > 1
				? `${typers.map((t) => t.who).join(", ")} are typing…`
				: undefined;
	return (
		<div
			data-slot="room-presence"
			className="flex min-h-6 flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted-foreground"
		>
			{working.map((w) => (
				<span key={`${w.grantId ?? "host"}:${w.agent}`} className="inline-flex items-center gap-1.5">
					<span className="grid size-3.5 shrink-0 place-items-center" aria-hidden="true">
						<Pulse className="size-1.5" />
					</span>
					<span>
						<span className="font-medium text-foreground/85">{w.agent}</span>
						{w.ownerName ? ` (${w.ownerName})` : ""} is working…
					</span>
				</span>
			))}
			{typingLabel ? (
				<span className="inline-flex items-center gap-1.5">
					<span className="grid size-3.5 shrink-0 place-items-center" aria-hidden="true">
						<span className="size-1.5 animate-pulse rounded-full bg-info" />
					</span>
					<span>{typingLabel}</span>
				</span>
			) : null}
		</div>
	);
}

type MicHoldState = { pointerId: number; startedAt: number; wasActive: boolean; isPtt: boolean; timer?: ReturnType<typeof setTimeout> };

/** Live 6-bar meter inside the Mic button, subscribed directly to the dictation bar store so Composer never re-renders at 10 Hz. */
function DictationMicBars({ active, stopOnHover }: { active: boolean; stopOnHover: boolean }) {
	const raw = useSyncExternalStore(subscribeDictationBars, getDictationBars);
	const bars = raw ? downsampleBars(raw, INLINE_BAR_COUNT) : REAL_MIC_BAR_PLATFORMS.has(store.platform) ? ZERO_INLINE_BARS : null;
	return <InlineSoundBars bars={bars} loading={!active} stopOnHover={stopOnHover} />;
}

/** Narrow wrapper so loading a referenced conversation's preview only re-renders this chip, not the whole composer. */
function ComposerReferenceChip({ reference, onCallout, onOpen, onRemove }: { reference: SentReference; onCallout: (token: string) => void; onOpen: () => void; onRemove: () => void }) {
	useModel(PREVIEWS);
	const liveConv = store.conversations.get(reference.agent)?.find((c) => c.session === reference.session);
	const title = liveConv ? store.titleOf(reference.agent, reference.session) : reference.title;
	const token = chipMention(title?.trim() || reference.session);
	return (
		<ConversationChip
			reference={reference}
			title={title}
			last={liveConv?.last ?? reference.last}
			preview={store.conversationPreview(reference.agent, reference.session)}
			attention={store.previewAttention(reference.agent, reference.session)}
			metadata={store.previewMetadata(reference.agent, reference.session, { hideContextLabel: true })}
			onPreview={() => void store.loadConversationPreview(reference.agent, reference.session)}
			calloutToken={token}
			onCallout={() => onCallout(token)}
			onOpen={onOpen}
			onRemove={onRemove}
		/>
	);
}

const NOTICE = "@container/notice wrap-anywhere has-data-[slot=alert-action]:pr-2.5";
const NOTICE_ACTIONS = "static col-start-2 flex items-center gap-1 pt-1 @md/notice:col-start-3 @md/notice:row-span-2 @md/notice:row-start-1 @md/notice:self-center @md/notice:pt-0";

const MAX_FILE = 20 * 1024 * 1024;
const MAX_FILES = 10;
// The bridge has one recogniser per window. Starting in another split replaces it without a done event.
let dictating: { tab: Tab; release: () => void } | undefined;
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

/** Files for the next message. A folder is not attached: it is opened for the conversation. */
export async function attach(tab: Tab, files: File[]): Promise<void> {
	const full = () => {
		if (tab.attachments.length < MAX_FILES) return false;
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

/** Whether a drag event carries OS files (and is not an in-app sidebar or tab drag). */
export function isFileDrag(e: React.DragEvent | DragEvent): boolean {
	if (heldDrag()?.length || store.dragging || store.tabDragIn) return false;
	const dt = e.dataTransfer;
	if (!dt) return false;
	return [...dt.types].includes("Files");
}

/** Extract dropped files and folders synchronously before any async work clears `DataTransfer`. */
export async function dropFiles(tab: Tab, dt: DataTransfer): Promise<boolean> {
	const entries = [...dt.items].filter((i) => i.kind === "file");
	const folders: File[] = [];
	const files: File[] = [];
	if (entries.length) {
		for (const entry of entries) {
			const file = entry.getAsFile();
			if (!file) continue;
			// A folder is opened for the conversation, as with /folder.
			if (entry.webkitGetAsEntry()?.isDirectory) folders.push(file);
			else files.push(file);
		}
	} else if (dt.files.length) {
		files.push(...dt.files);
	}
	if (!folders.length && !files.length) return false;
	for (const folder of folders) {
		// A folder from the Finder is one of this computer's, which another machine's pine does not have.
		if (store.remote) store.flash(`That folder is on this computer, but ${tab.agent} works on ${store.remote}. Choose a folder there instead.`, "warn", 7000);
		else {
			const dir = bridge.pathOf(folder);
			if (dir) await store.setFolder(tab, dir);
		}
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

interface Suggestion {
	value: string;
	label: string;
	about?: string;
	/** Namespace step ending in `:` (`/skill:`, `/skill:<pack>:`): inserts without a trailing space and opens the next level. */
	submenu?: boolean;
	/** `@` completion group: `"agent"`, `"board"`, `"board-item"`, `"design"`, `"conversation"`, or `"file"`. */
	group?: "agent" | "board" | "board-item" | "design" | "conversation" | "file";
	/** Target participant agent when `group === "agent"`. */
	agentItem?: { id: string; handle?: string; color?: string; initials?: string; main?: boolean; remote?: boolean; grantId?: string; hostName?: string; online?: boolean };
	/** Inline `@board` / `@board:<name>` token when `group === "board"`. */
	boardToken?: string;
	/** Target board item when `group === "board-item"`. */
	boardItem?: { id: number; boardName: string; kind: "task" | "note"; state?: "open" | "taken" | "done" | "failed" | "blocked"; token: string };
	/** Target reference when `group === "conversation"`. */
	ref?: SentReference;
	/** Target Design frame when `group === "design"`. */
	designRef?: SentDesignChip;
	/** Disabled suggestion (e.g. incognito `~u` conversation). */
	disabled?: boolean;
}

function BoardMentionItemIcon({ item }: { item: NonNullable<Suggestion["boardItem"]> }) {
	if (item.kind === "note") return <StickyNoteIcon className="size-3.5 shrink-0 text-muted-foreground" />;
	if (item.state === "taken") return <Pulse label="In progress" className="size-2 shrink-0 bg-primary" />;
	if (item.state === "done") return <CircleCheckIcon className="size-3.5 shrink-0 text-primary" />;
	if (item.state === "failed") return <CircleXIcon className="size-3.5 shrink-0 text-destructive" />;
	if (item.state === "blocked") return <CircleHelpIcon className="size-3.5 shrink-0 text-warn" />;
	return <CircleIcon className="size-3.5 shrink-0 text-muted-foreground" />;
}

/** A key event that went through Base UI: `preventBaseUIHandler` keeps the combobox's own handling out of it. */
type ListKeyEvent = React.KeyboardEvent<HTMLTextAreaElement> & { preventBaseUIHandler: () => void };

/** `host`: what the card above the composer says (`HostedCard`): whether it takes what is typed, and how. */
export function Composer({ tab, host, fileDrop }: { tab: Tab; host?: ComposerCardSlot; fileDrop?: boolean }) {
	useModel(tab);
	useModel(tab.draftModel);
	useModel(store);
	const area = useRef<HTMLTextAreaElement>(null);
	const ghostRef = useRef<HTMLDivElement>(null);
	const anchor = useComboboxAnchor();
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
	const [over, setOver] = useState<false | "file" | "reference">(false);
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
	// Dictating: what is heard is put after what was typed, and is text in the input and nothing
	// more. It is never sent by itself.
	const [voice, setVoice] = useState<"off" | "starting" | "listening">("off");
	const [voiceNote, setVoiceNote] = useState("");
	const [canUndoVoice, setCanUndoVoice] = useState(false);
	const [canRedoVoice, setCanRedoVoice] = useState(false);
	const voiceCheckpoints = useRef<string[]>([]);
	const voiceRedoStack = useRef<string[]>([]);
	const voicePauseTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
	const voiceUndoRef = useRef<(() => void) | undefined>(undefined);
	const voiceRedoRef = useRef<(() => void) | undefined>(undefined);
	const voiceRestarting = useRef(false);
	const [dictateMode, setDictateMode] = useState<"tap" | "ptt">("tap");
	const micHold = useRef<MicHoldState | null>(null);
	const typed = useRef("");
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

	const heard = (said: string) => `${typed.current}${typed.current && !/\s$/.test(typed.current) && said ? " " : ""}${said}`;
	/** `cancel`: nothing more is put into the input. Otherwise "that was all": the last words still arrive. */
	const endVoice = (cancel: boolean) => {
		if (dictating?.tab !== tab) return;
		const hard = cancel || voiceRestarting.current;
		if (hard) dictating.release();
		void bridge.voiceStop(hard);
	};
	const clearMicHold = () => {
		if (micHold.current?.timer) clearTimeout(micHold.current.timer);
		micHold.current = null;
	};
	const dictate = async (startOnly = false) => {
		if (dictating?.tab === tab) return startOnly ? undefined : endVoice(false);
		if (!supportsSpeech(store.platform)) return store.flash("Voice input needs the Pine app on macOS, Windows, Linux, Android or iOS, which recognise speech on the device itself.");
		// Silence active Read Aloud playback immediately without disarming continuous mode in the header.
		readAloud.interrupt();
		dictating?.release();
		typed.current = tab.draft;
		voiceCheckpoints.current = [tab.draft];
		voiceRedoStack.current = [];
		clearTimeout(voicePauseTimer.current);
		voicePauseTimer.current = undefined;
		setCanUndoVoice(false);
		setCanRedoVoice(false);
		setDictateMode("tap");
		resetDictationMeter();
		setVoice("starting");
		let ignoringNative = false;
		let restartSeq = 0;
		const release = () => {
			clearTimeout(voicePauseTimer.current);
			voicePauseTimer.current = undefined;
			voiceCheckpoints.current = [];
			voiceRedoStack.current = [];
			voiceUndoRef.current = undefined;
			voiceRedoRef.current = undefined;
			voiceRestarting.current = false;
			setCanUndoVoice(false);
			setCanRedoVoice(false);
			unsubscribe();
			dictating = undefined;
			resetDictationMeter();
			setDictateMode("tap");
			setVoice("off");
			setVoiceNote("");
		};
		const scheduleCheckpoint = (draft: string) => {
			clearTimeout(voicePauseTimer.current);
			voicePauseTimer.current = setTimeout(() => {
				voicePauseTimer.current = undefined;
				if (dictating?.release !== release) return;
				const last = voiceCheckpoints.current[voiceCheckpoints.current.length - 1];
				if (draft !== last) {
					voiceCheckpoints.current.push(draft);
					setCanUndoVoice(voiceCheckpoints.current.length > 1);
				}
			}, 1100);
		};
		const restoreDraft = (target: string) => {
			typed.current = target;
			set(target);
			setCanUndoVoice(voiceCheckpoints.current.length > 1 || target !== (voiceCheckpoints.current[0] ?? ""));
			setCanRedoVoice(voiceRedoStack.current.length > 0);
			// Quietly reset the native recogniser buffer so restored words never drift on the next partial.
			const seq = ++restartSeq;
			ignoringNative = true;
			voiceRestarting.current = true;
			void bridge
				.voiceStop(true)
				.catch(() => {})
				.then(() => new Promise<void>((r) => setTimeout(r, 180)))
				.then(async () => {
					if (dictating?.release !== release || restartSeq !== seq) return;
					ignoringNative = false;
					voiceRestarting.current = false;
					resetDictationMeter();
					try {
						await bridge.voiceStart(store.voiceLanguage);
					} catch (e) {
						if (dictating?.release !== release || restartSeq !== seq) return;
						release();
						store.flash(errText(e), "bad", 9000);
					}
				});
		};
		voiceUndoRef.current = () => {
			if (dictating?.release !== release) return;
			clearTimeout(voicePauseTimer.current);
			voicePauseTimer.current = undefined;
			const current = tab.draft;
			const stack = voiceCheckpoints.current;
			while (stack.length > 1 && stack[stack.length - 1] === current) stack.pop();
			const target = stack[stack.length - 1] ?? "";
			if (current !== target) voiceRedoStack.current.push(current);
			restoreDraft(target);
		};
		voiceRedoRef.current = () => {
			if (dictating?.release !== release || !voiceRedoStack.current.length) return;
			clearTimeout(voicePauseTimer.current);
			voicePauseTimer.current = undefined;
			const current = tab.draft;
			const target = voiceRedoStack.current.pop()!;
			const stack = voiceCheckpoints.current;
			if (stack[stack.length - 1] !== current) stack.push(current);
			if (stack[stack.length - 1] !== target) stack.push(target);
			restoreDraft(target);
		};
		const unsubscribe = bridge.onVoice((m: { type: string; text?: string; state?: string; error?: string; bars?: number[] }) => {
			if (dictating?.release !== release || ignoringNative) return;
			if (m.type === "ready") setVoice("listening");
			else if (m.type === "bars" && Array.isArray(m.bars)) pushDictationBars(m.bars);
			else if (m.type === "model") setVoiceNote(m.state === "downloading" ? "downloading the speech model for this language (only once)" : "");
			else if (m.type === "partial") {
				const next = heard(m.text ?? "");
				set(next);
				if (voiceRedoStack.current.length && next !== typed.current) {
					voiceRedoStack.current = [];
					setCanRedoVoice(false);
				}
				const base = voiceCheckpoints.current[0] ?? "";
				setCanUndoVoice(next !== base || voiceCheckpoints.current.length > 1);
				if ((m.text ?? "").trim()) {
					scheduleCheckpoint(next);
				}
			} else if (m.type === "done") {
				release();
				if (m.text) set(heard(m.text));
				if (m.error) store.flash(m.error, "bad", 8000);
				if (!touch && store.active === tab) area.current?.focus();
			}
		});
		dictating = { tab, release };
		try {
			await bridge.voiceStart(store.voiceLanguage);
			if (dictating?.release === release) store.noteDictationUsed(tab.key);
		} catch (e) {
			if (dictating?.release !== release) return;
			release();
			store.flash(errText(e), "bad", 9000);
		}
	};
	const onMicPointerDown = (e: ReactPointerEvent<HTMLButtonElement>) => {
		if (e.pointerType === "mouse" && e.button !== 0) return;
		try {
			e.currentTarget.setPointerCapture(e.pointerId);
		} catch {
			// Synthetic or unsupported pointer capture
		}
		clearMicHold();
		const wasActive = dictating?.tab === tab;
		const state: MicHoldState = {
			pointerId: e.pointerId,
			startedAt: Date.now(),
			wasActive,
			isPtt: false,
		};
		micHold.current = state;
		if (!wasActive) {
			void dictate();
			state.timer = setTimeout(() => {
				if (micHold.current !== state) return;
				state.isPtt = true;
				state.timer = undefined;
				setDictateMode("ptt");
			}, PTT_HOLD_MS);
		}
	};
	const onMicPointerEnd = (e: ReactPointerEvent<HTMLButtonElement>, cancelled: boolean) => {
		const state = micHold.current;
		if (!state || state.pointerId !== e.pointerId) return;
		if (state.timer) {
			clearTimeout(state.timer);
			state.timer = undefined;
		}
		try {
			if (e.currentTarget.hasPointerCapture(e.pointerId)) e.currentTarget.releasePointerCapture(e.pointerId);
		} catch {
			// Capture already released
		}
		if (state.wasActive) {
			if (!cancelled) endVoice(false);
		} else {
			const held = state.isPtt || Date.now() - state.startedAt >= PTT_HOLD_MS;
			// Release in Push-to-Talk mode stops recording and leaves the text in the composer draft (never auto-sent).
			if (held || cancelled) endVoice(false);
		}
		if (cancelled) {
			micHold.current = null;
		} else {
			setTimeout(() => {
				if (micHold.current === state) micHold.current = null;
			}, 0);
		}
	};
	const onMicClick = () => {
		if (micHold.current) {
			micHold.current = null;
			return;
		}
		void dictate();
	};
	useEffect(() => () => {
		clearMicHold();
		endVoice(true);
	}, [tab]);

	// Signals reach every visible split. Only the active conversation takes the command.
	useSignal("voice", () => { if (store.active === tab) void dictate(); });
	useSignal("assist", () => { if (store.active === tab && store.takePendingAssist()) void dictate(true); });
	useEffect(() => {
		if (store.active === tab && store.takePendingAssist()) void dictate(true);
	}, [tab, store.active]);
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
				if (!q || "off".includes(q)) out.push({ value: "design off", label: "off", about: "Close Design in the code panel" });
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
		const mention = /(?:^|\s)@([^\s@]*)$/.exec(before);
		if (mention) {
			const rawAfterAt = mention[1];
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
					return a.id.localeCompare(b.id);
				});
				for (const a of localList) {
					if (q && !a.id.toLowerCase().includes(q) && !(a.description ?? "").toLowerCase().includes(q)) continue;
					agentSuggestions.push({
						value: `agent:local:${a.id}`,
						label: a.id,
						about: a.id === tab.agent ? "this chat" : (plainAbout(a.description) || "local agent"),
						group: "agent",
						agentItem: { id: a.id, color: a.color, initials: a.initials, main: a.main },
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
				about: c.untrusted ? "incognito · can't be shared" : c.agent,
				group: "conversation",
				disabled: c.untrusted,
				ref: c.untrusted ? undefined : { agent: c.agent, session: c.session, title: c.title, last: c.last },
			}));
			const seen = new Set<string>();
			const attached: Suggestion[] = [];
			for (const a of tab.attachments) {
				if (seen.has(a.name) || (q && !a.name.toLowerCase().includes(q))) continue;
				const value = attachmentMention(a.name).slice(1);
				seen.add(a.name);
				seen.add(value);
				attached.push({ value, label: a.name, about: "attached", group: "file" });
			}
			const topAgents = agentSuggestions.slice(0, 6);
			setKind("file");
			setItems([...topAgents, ...boardSuggestions, ...attached, ...convs].slice(0, 14));
			const id = findId.current;
			findTimer.current = setTimeout(async () => {
				const [found, wsRes, freshBoards] = await Promise.all([
					api.find(tab.agent, tab.session, query, tab.viewFolder).catch(() => ({ files: [] as string[] })),
					api.designWorkspaces(tab.agent, tab.session).catch(() => ({ workspaces: [] as DesignWorkspaceInfo[] })),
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
				const keepAgents = Math.min(topAgents.length, 4);
				const keepBoards = Math.min(resolvedBoardSuggestions.length, 3);
				const keepBoardItems = Math.min(boardItemSuggestions.length, 3);
				const keepDesigns = Math.min(designs.length, 2);
				const keepConvs = Math.min(convs.length, 3);
				const takeFiles = Math.min(fileList.length, Math.max(0, 14 - keepAgents - keepBoards - keepBoardItems - keepDesigns - keepConvs));
				const next = [
					...topAgents.slice(0, keepAgents),
					...resolvedBoardSuggestions.slice(0, keepBoards),
					...boardItemSuggestions.slice(0, keepBoardItems),
					...fileList.slice(0, takeFiles),
					...designs.slice(0, keepDesigns),
					...convs.slice(0, Math.max(0, 14 - keepAgents - keepBoards - keepBoardItems - takeFiles - keepDesigns)),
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

	const focusAt = (el: HTMLTextAreaElement, whole: string, pos: number) => {
		// The caret goes after what was inserted at once: a key typed before the next frame would land at the
		// end, and the caret be put back in front of it. (React writes no value that the field already has.)
		el.value = whole;
		el.focus();
		el.setSelectionRange(pos, pos);
		setAtEnd(pos === whole.length);
		// A closing popup or click target may still move it: put back once more, unless something was typed meanwhile.
		requestAnimationFrame(() => {
			if (el.value !== whole) return;
			el.focus();
			el.setSelectionRange(pos, pos);
		});
	};

	const calloutToken = (token: string) => {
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

	const callout = (name: string) => calloutToken(attachmentMention(name));

	const take = (s: Suggestion, forcedKind?: "slash" | "skill" | "file") => {
		if (s.disabled) return;
		const el = area.current!;
		const cursor = el.selectionStart;
		const before = text.slice(0, cursor);
		const after = text.slice(cursor);
		const activeKind = forcedKind ?? kind;
		if (s.group === "agent" && s.agentItem) {
			const lead = before.replace(/(?:^|\s)@[^\s@]*$/, (m) => (/^\s/.test(m) ? m[0] : ""));
			const inserted = `${lead}@${s.agentItem.handle ?? s.agentItem.id} `;
			const whole = inserted + after;
			if (tab.replyTarget?.kind === "room") {
				tab.replyTarget = undefined;
				tab.touch();
			}
			set(whole);
			close();
			focusAt(el, whole, inserted.length);
			return;
		}
		if (s.group === "board" && s.boardToken) {
			const lead = before.replace(/(?:^|\s)@[^\s@]*$/, (m) => (/^\s/.test(m) ? m[0] : ""));
			const inserted = `${lead}${s.boardToken} `;
			const whole = inserted + after;
			set(whole);
			close();
			focusAt(el, whole, inserted.length);
			return;
		}
		if (s.group === "board-item" && s.boardItem) {
			const lead = before.replace(/(?:^|\s)@[^\s@]*$/, (m) => (/^\s/.test(m) ? m[0] : ""));
			const inserted = `${lead}${s.boardItem.token} `;
			const whole = inserted + after;
			set(whole);
			close();
			focusAt(el, whole, inserted.length);
			return;
		}
		if ((s.group === "design" && s.designRef) || (s.group === "conversation" && s.ref)) {
			if (s.group === "design" && s.designRef) tab.addDesignRef(s.designRef);
			else if (s.ref) store.addReference(tab, s.ref);
			const lead = before.replace(/(?:^|\s)@[^\s@]*$/, (m) => (/^\s/.test(m) ? m[0] : ""));
			const whole = lead + after;
			set(whole);
			close();
			focusAt(el, whole, lead.length);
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
		const next = before.replace(/@[^\s@]*$/, () => `@${s.value} `);
		const whole = next + after;
		set(whole);
		close();
		focusAt(el, whole, next.length);
	};

	// The card above, as it says itself (`HostedCard`): drawn again only when what the composer shows of it changes.
	useSyncExternalStore(host?.subscribe ?? noSubscribe, host?.looks ?? noLooks);
	const card = host?.card;
	const hasMessage = tab.drafted || questionChips.length > 0 || tab.design.pins.length > 0;
	// The combobox can still report the previous list's highlight just after a query changed.
	const currentItem = (item?: Suggestion) => item && items.includes(item) ? item : undefined;
	const activeSuggestion = kind === "slash" || kind === "skill" ? currentItem(activeItem) ?? items[0] : undefined;
	const replyCandidate = store.replySuggestions && !tab.busy && !tab.draftSetup?.loop && !questionChips.length && !(card?.type || card?.secret) ? tab.suggestedReply : undefined;
	const ghost =
		atEnd && voice === "off" && !card?.secret && dismissedFor !== text && kind !== "file"
			? ghostSuggestion({
					text,
					skills: activeSkills,
					commands: COMMANDS.filter((c) => !c.available || c.available()),
					activeSuggestion,
					history: text && !activeSuggestion && !text.includes("\n") ? [...tab.items.flatMap((i) => (i.t === "user" && !i.from ? [i.text] : [])), ...tab.inputs] : undefined,
					suggestedReply: replyCandidate,
				})
			: undefined;

	useLayoutEffect(() => {
		if (ghostRef.current && area.current) ghostRef.current.scrollTop = area.current.scrollTop;
	}, [ghost?.suffix, text]);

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
			const question = value.replace(/^\/btw\b\s*/i, "").trim();
			if (!question) return store.flash("Type a question to ask /btw.");
			tab.inputs.push(value.startsWith("/btw") ? value : `/btw ${value}`);
			set("");
			return store.askBtw(tab, question);
		}
		if (isSkillSubmenu(value)) {
			// An unfinished `/skill:` or `/skill:<pack>:`: open its sub-menu instead of discarding what was typed.
			if (area.current) void suggest(text, area.current.selectionStart ?? text.length);
			return;
		}
		if (slash) {
			tab.inputs.push(value);
			set("");
			await runSlash(value.slice(1), tab);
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
			if (e.key === "Escape") return (e.preventBaseUIHandler(), e.preventDefault(), endVoice(true), set(typed.current));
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
			if (/(?:^|\s)@([^\s@]*)$/.test(before)) {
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
			if (next >= tab.inputs.length) {
				recall.current = -1;
				return set("");
			}
			recall.current = next;
			return set(tab.inputs[next]);
		}
	};

	/** Shareable, non-self conversations currently held in a sidebar or tab drag. */
	const draggedReferences = (): Array<{ agent: string; session: string }> => {
		const held = heldDrag();
		if (held?.length) {
			if (isFolderDrag()) return [];
			return held.filter((h) => !isUntrustedSession(h.session) && !(h.agent === tab.agent && h.session === tab.session));
		}
		if (store.dragging) {
			const draggedTab = store.tabs.find((t) => t.kind === "chat" && t.item === store.dragging);
			if (draggedTab && !isUntrustedSession(draggedTab.session) && !(draggedTab.agent === tab.agent && draggedTab.session === tab.session)) {
				return [{ agent: draggedTab.agent, session: draggedTab.session }];
			}
		}
		return [];
	};

	const onDrop = async (e: React.DragEvent) => {
		if (isFolderDrag()) {
			takeDrag();
			setOver(false);
			return;
		}
		const held = takeDrag();
		if (held?.length) {
			e.preventDefault();
			e.stopPropagation();
			setOver(false);
			store.addReferences(tab, held);
			area.current?.focus();
			return;
		}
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

	const dropState = over || (fileDrop ? "file" : false);

	const paused = store.bypassPaused(tab);
	const tainted = store.taints.get(`${tab.agent}:${tab.session}`);
	const untrusted = tab.session.endsWith("~u");
	const goal = tab.goal && tab.goal.status !== "met" ? tab.goal : undefined;
	const swarm = tab.swarm && (tab.swarm.status === "paused" || tab.swarm.status === "limit") ? tab.swarm : undefined;

	// shadcn's Prompt Input pattern: an Input Group with attachments above and actions below;
	// folder, checkout, model/effort, and security mode live in the permanent ComposerFooterBar underneath.
	return (
		<>
			{goal && goal.status !== "active" ? (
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
					if (heldDrag()?.length || store.dragging) {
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
				<InputGroup ref={anchor} className={cn("overflow-hidden md:[&_[data-slot=input-group-control]]:text-read md:[&_[data-slot=composer-ghost]]:text-read", dropState && "ring-2 ring-info/70")}>
					{voice !== "off" ? (
						<DictationStrip
							phase={voice}
							note={voiceNote}
							canUndo={canUndoVoice}
							canRedo={canRedoVoice}
							onUndo={() => voiceUndoRef.current?.()}
							onRedo={() => voiceRedoRef.current?.()}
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
								const token = chipMention(chip.several ? questionLabel(chip.num) : chip.header || questionLabel(chip.num));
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
												{chip.several ? `${questionLabel(chip.num)} · ` : ""}
												{chip.question}
											</TooltipContent>
										</HoverTooltip>
										<AttachmentMedia>
											<MessageCircleQuestionIcon />
										</AttachmentMedia>
										<AttachmentContent>
											<AttachmentTitle>{chip.title}</AttachmentTitle>
											<AttachmentDescription>{chip.answer}</AttachmentDescription>
										</AttachmentContent>
										<AttachmentActions>
											<HoverTooltip>
												<TooltipTrigger
													render={
														<AttachmentAction
															onMouseDown={(e) => e.preventDefault()}
															onClick={() => calloutToken(token)}
															data-action="callout"
															aria-label={`Mention ${token} in the message`}
														/>
													}
												>
													<AtSignIcon />
												</TooltipTrigger>
												<TooltipContent>Insert {token} into the message</TooltipContent>
											</HoverTooltip>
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
							{tab.design.open && tab.design.selection ? (() => {
								const sel = tab.design.selection;
								const chipProps = sentDesignChipProps(selectionToDesignChip(sel, tab.design.workspace, tab.design.scope));
								const token = chipMention(chipProps.title);
								return (
									<DesignChip
										agent={tab.agent}
										session={tab.session}
										data-chip="design-selection-chip"
										{...chipProps}
										calloutToken={token}
										onCallout={() => calloutToken(token)}
										onOpen={() => {
											store.focusDesignTarget(tab, { workspace: tab.design.workspace, scope: tab.design.scope, file: sel.file, nodeId: sel.nodeId, selector: sel.selector, lines: sel.lines, source: sel.source });
										}}
										onRemove={() => void store.updateDesign(tab, { selection: null })}
									/>
								);
							})() : null}
							{tab.design.pins.map((pin, idx) => {
								const token = `@pin#${idx + 1}`;
								return (
									<DesignChip
										key={`pin:${pin.id}`}
										agent={tab.agent}
										session={tab.session}
										data-chip="design-pin-chip"
										{...sentDesignChipProps(pinToDesignChip(pin, tab.design.workspace, tab.design.scope), { index: idx })}
										calloutToken={token}
										onCallout={() => calloutToken(token)}
										onOpen={() => store.focusDesignTarget(tab, { workspace: tab.design.workspace, scope: tab.design.scope, file: pin.file, nodeId: pin.nodeId, selector: pin.selector, lines: pin.lines, source: pin.source })}
										onRemove={() => void store.removeDesignPin(tab, pin.id)}
									/>
								);
							})}
							{tab.designRefs.map((ref) => {
								const chipProps = sentDesignChipProps(ref);
								const token = chipMention(chipProps.title);
								return (
									<DesignChip
										key={`design-ref:${ref.scope ?? "agent"}:${ref.workspace ?? ""}:${ref.file}`}
										agent={tab.agent}
										session={tab.session}
										data-chip="design-ref-chip"
										{...chipProps}
										calloutToken={token}
										onCallout={() => calloutToken(token)}
										onOpen={() => store.focusDesignTarget(tab, { workspace: ref.workspace, scope: ref.scope, file: ref.file || undefined })}
										onRemove={() => tab.removeDesignRef(ref.workspace, ref.file, ref.scope)}
									/>
								);
							})}
							{tab.quotes.map((q, i) => {
								const token = chipMention(opening(q.text, 32));
								return (
									<QuoteChip
										key={`quote:${q.id}`}
										text={q.text}
										reply={q.reply}
										replying={q.id === tab.replying}
										calloutToken={token}
										onCallout={() => calloutToken(token)}
										onOpen={q.source ? store.showQuote.bind(store, q.tab, q.source) : undefined}
										onReply={() => openReply(q.id)}
										onRemove={() => {
											tab.quotes.splice(i, 1);
											if (tab.replying === q.id) tab.replying = undefined;
											tab.touchDraft();
										}}
									/>
								);
							})}
							{tab.references.map((ref) => (
								<ComposerReferenceChip
									key={`ref:${ref.agent}:${ref.session}`}
									reference={ref}
									onCallout={calloutToken}
									onOpen={() => void store.openTab(ref.agent, ref.session, true, true, undefined, false, true)}
									onRemove={() => tab.removeReference(ref.agent, ref.session)}
								/>
							))}
							{(() => {
								let imageIdx = 0;
								return tab.attachments.map((f, i) => {
									const token = attachmentMention(f.name);
									const Kind = fileIconOf(f.name);
									const slideIndex = f.preview ? imageIdx++ : -1;
									return (
										<Chip size="sm" key={`${f.name}:${i}`}>
											{f.preview ? (
												<HoverTooltip>
													<TooltipTrigger
														render={
															<AttachmentTrigger
																onClick={() => setLightbox({ tabKey: tab.key, index: slideIndex })}
																data-action="preview"
																className="cursor-zoom-in"
																aria-label={`Preview ${f.name}`}
															/>
														}
													/>
													<TooltipContent>Preview {f.name}</TooltipContent>
												</HoverTooltip>
											) : null}
											{f.preview ? (
												<AttachmentMedia variant="image">
													<img src={f.preview} alt="" draggable={false} className="size-full object-cover" />
												</AttachmentMedia>
											) : (
												<AttachmentMedia variant="icon"><Kind /></AttachmentMedia>
											)}
											<AttachmentContent>
												<AttachmentTitle>{f.name}</AttachmentTitle>
												<AttachmentDescription>{size(f.size)}</AttachmentDescription>
											</AttachmentContent>
											<AttachmentActions>
												<HoverTooltip>
													<TooltipTrigger
														render={
															<AttachmentAction
																onMouseDown={(e) => e.preventDefault()}
																onClick={() => callout(f.name)}
																data-action="callout"
																aria-label={`Mention ${token} in the message`}
															/>
														}
													>
														<AtSignIcon />
													</TooltipTrigger>
													<TooltipContent>Insert {token} into the message</TooltipContent>
												</HoverTooltip>
												<HoverTooltip>
													<TooltipTrigger render={<AttachmentAction onClick={() => {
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
							) : dropState === "file" ? (
								<Chip size="sm" state="idle" data-slot="drop-file">
									<AttachmentMedia className="bg-info/15 text-info"><PlusIcon /></AttachmentMedia>
									<AttachmentContent>
										<AttachmentTitle>Drop to attach</AttachmentTitle>
										<AttachmentDescription>drop a folder to open it for this conversation</AttachmentDescription>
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
						<div ref={draftGrid} className={cn("relative grid w-full grid-cols-1 [--draft-max:12rem]", replying && "[--draft-max:clamp(4rem,50dvh-12rem,12rem)]")}>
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
							<ComboboxPrimitive.Input
								ref={area as unknown as React.Ref<HTMLInputElement>}
								render={<InputGroupTextarea rows={1} enterKeyHint={newlineByDefault ? "enter" : undefined} className="relative col-start-1 row-start-1 max-h-(--draft-max) p-3 leading-snug" />}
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
													? `First task for ${tab.agent}'s board…`
													: tab.goal?.status === "active"
														? `Message ${tab.agent} (pauses goal) · /btw asks without pausing`
														: tab.busy
															? `Say something to ${tab.agent} · /btw for a side question`
															: !isPeer && tab.kind === "chat" && !tab.isDraft && store.hasChatGuests(tab.agent, tab.session)
																? "Message room · @ to invite or address agents"
																: `Message ${tab.agent} · / for commands · @ for agents, files and conversations`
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
								onScroll={(e) => {
									if (ghostRef.current) ghostRef.current.scrollTop = e.currentTarget.scrollTop;
								}}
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
							<ComboboxList>
								{kind === "file" ? (
									(() => {
										const agentItems = items.filter((s) => s.group === "agent");
										const boardItems = items.filter((s) => s.group === "board");
										const boardEntryItems = items.filter((s) => s.group === "board-item");
										const fileItems = items.filter(
											(s) => s.group !== "agent" && s.group !== "board" && s.group !== "board-item" && s.group !== "conversation" && s.group !== "design",
										);
										const designItems = items.filter((s) => s.group === "design");
										const convItems = items.filter((s) => s.group === "conversation");
										let idx = 0;
										return (
											<>
												{agentItems.length ? (
													<ComboboxGroup data-group="agents">
														<ComboboxLabel>Agents</ComboboxLabel>
														{agentItems.map((s) => (
															<ComboboxItem key={s.value} value={s} index={idx++} className="gap-2">
																{s.agentItem ? <AgentAvatar agent={s.agentItem} size="xs" className={s.agentItem.remote ? "ring-1 ring-border/70" : undefined} /> : null}
																{s.agentItem?.remote ? <span className="size-1.5 shrink-0 rounded-full bg-add" aria-hidden="true" /> : null}
																<span data-part="label" className="shrink-0 whitespace-nowrap font-medium">@{s.label}</span>
																{s.about ? <span className="min-w-0 flex-1 truncate text-muted-foreground">{s.about}</span> : null}
															</ComboboxItem>
														))}
													</ComboboxGroup>
												) : null}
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
					<InputGroupAddon align="block-end" className="min-w-0 justify-between gap-2 @max-sm/bar:gap-1.5 @max-sm/bar:px-2">
						<div className="flex min-w-0 flex-1 items-center gap-1 @max-sm/bar:gap-0.5">
							<HoverTooltip>
								<TooltipTrigger
									render={
										<InputGroupButton
											size="icon-sm"
											variant="outline"
											className="rounded-full @max-sm/bar:size-7"
											onClick={() => picker.current?.click()}
											aria-label="Attach files (or drop them here)"
										/>
									}
								>
									<PlusIcon />
								</TooltipTrigger>
								<TooltipContent side="top" align="start">
									Attach or drop files
								</TooltipContent>
							</HoverTooltip>
							{!isPeer && tab.kind === "chat" && !untrusted ? <ComposerShareButton tab={tab} /> : null}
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
									{!untrusted ? (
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
						<div className="flex shrink-0 items-center gap-1">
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
								<TooltipTrigger render={<InputGroupButton size="icon-sm" className="@max-sm/bar:size-7 aria-disabled:opacity-50" onClick={stash} aria-disabled={!tab.drafted || undefined} aria-label="Stash the message to bring it back later" />}><ArchiveIcon /></TooltipTrigger>
								<TooltipContent side="top">
									Stash the message to bring it back later
									<Kbd>{shortcut("⇧⌘S")}</Kbd>
								</TooltipContent>
							</HoverTooltip>
							<ReadAloudComposerButton tab={tab} />
							{supportsSpeech(store.platform) ? (
								<HoverTooltip>
									<TooltipTrigger
										render={
											<InputGroupButton
												size="icon-sm"
												className={cn("@max-sm/bar:size-7 touch-none select-none", voice !== "off" && "group/audio")}
												variant={voice !== "off" ? "secondary" : "ghost"}
												aria-pressed={voice !== "off"}
												data-action="dictate"
												data-mode={voice !== "off" ? dictateMode : undefined}
												onPointerDown={onMicPointerDown}
												onPointerUp={(e) => onMicPointerEnd(e, false)}
												onPointerCancel={(e) => onMicPointerEnd(e, true)}
												onContextMenu={(e) => e.preventDefault()}
												onClick={onMicClick}
												aria-label={voice === "off" ? "Dictate the message (tap or hold)" : dictateMode === "ptt" ? "Release to stop dictating" : "Stop listening"}
											/>
										}
									>
										{voice !== "off" ? <DictationMicBars active={voice === "listening"} stopOnHover={dictateMode === "tap"} /> : <MicIcon />}
									</TooltipTrigger>
									<TooltipContent side="top">
										{voice === "off" ? "Tap to dictate, or hold to talk" : dictateMode === "ptt" ? "Release to stop" : "Stop listening"}
										{voice === "off" ? <Kbd>{shortcut("⌃R")}</Kbd> : null}
									</TooltipContent>
								</HoverTooltip>
							) : null}
							{(tab.busy || tab.isQueued) && !hasMessage ? (
								<HoverTooltip>
									<TooltipTrigger render={<InputGroupButton size="icon-sm" variant="destructive" className="rounded-full @max-sm/bar:size-7" onClick={() => void store.stop(tab)} data-action="stop" aria-label={tab.busy ? "Stop" : "Cancel queued"} />}><SquareIcon /></TooltipTrigger>
									<TooltipContent side="top">
										{tab.busy ? "Stop" : "Cancel queued"}
										<Kbd>esc</Kbd>
									</TooltipContent>
								</HoverTooltip>
							) : (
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
												className="rounded-full @max-sm/bar:size-7 aria-disabled:opacity-50"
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
			<ComposerFooterBar tab={tab} />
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
