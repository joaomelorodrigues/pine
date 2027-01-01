// Guest composer for P2P live-shared rooms (`tab.kind === "live-share"`): shares the Base UI
// Combobox autocomplete, typing/presence bar, dictation, and attachment chips with `Composer.tsx`,
// while owning guest-specific P2P routing (`@agent`, media upload), viewer banner, and display name.
import { Combobox as ComboboxPrimitive } from "@base-ui/react";
import { ArrowUpIcon, CheckIcon, FilmIcon, PlusIcon, RefreshCwIcon, XIcon } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { useMediaQuery } from "usehooks-ts";
import { ComposerSuggestionContent, type ComposerListKeyEvent, type ComposerSuggestion, focusTextareaAt } from "@/components/composer-combobox";
import { DictationMicButton, useDictation } from "@/components/dictation-control";
import { HoverTooltip } from "@/components/hover-tooltip";
import { LightboxDialog, type LightboxSlideEntry } from "@/components/image-lightbox";
import { RoomPresenceBar, useTypingRelay } from "@/components/room-presence-bar";
import { Attachment as Chip, AttachmentAction, AttachmentActions, AttachmentContent, AttachmentDescription, AttachmentGroup, AttachmentMedia, AttachmentTitle, AttachmentTrigger } from "@/components/ui/attachment";
import { Button } from "@/components/ui/button";
import { Combobox, useComboboxAnchor } from "@/components/ui/combobox";
import { Input } from "@/components/ui/input";
import { InputGroup, InputGroupAddon, InputGroupButton, InputGroupTextarea } from "@/components/ui/input-group";
import { Spinner } from "@/components/ui/spinner";
import { TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { DictationStrip } from "@/components/voice-strip";
import { cn } from "@/lib/utils";
import { api, type RemoteShareSummary, type RoomAgentInfo } from "./api.ts";
import { bridge, type GuestShareSnapshot } from "./bridge.ts";
import { isFileDrag } from "./Composer.tsx";
import { type AtMentionMatch, findAtMention, replaceAtMention } from "./composer-mentions.ts";
import { copyPngBlob } from "./image-copy.ts";
import { GUEST_MEDIA_ACCEPT, guestMediaKind, MAX_GUEST_MEDIA_BYTES } from "./markdown.tsx";
import { store, type Tab, useModel, useSignal } from "./model.ts";
import { enterInsertsNewline, size, submitsOnEnter } from "./text.ts";
import { extractMentionedHandles, matchRoomAgent, parseAddressedMention, slugifyOwner } from "../../src/live-links.ts";
import { type BoardMentionBoard, type BoardMentionItem, boardMentionToken, boardMentionValue, formatBoardItemMentionAbout, formatBoardMentionAbout, matchBoardItemsForMention, matchBoardsForMention, parseBoardMentionQuery } from "../../src/board-mentions.ts";

const MAX_GUEST_ATTACHMENTS = 4;

interface PendingGuestMedia {
	id: string;
	kind: "image" | "video";
	name: string;
	size: number;
	previewUrl: string;
	dataBase64: string;
}

function readMediaBase64(file: File): Promise<string> {
	return new Promise((resolve, reject) => {
		const reader = new FileReader();
		reader.onerror = () => reject(reader.error ?? new Error("Failed to read file"));
		reader.onload = () => {
			const result = typeof reader.result === "string" ? reader.result : "";
			const comma = result.indexOf(",");
			resolve(comma >= 0 ? result.slice(comma + 1) : result);
		};
		reader.readAsDataURL(file);
	});
}

export interface LiveShareComposerProps {
	tab: Tab;
	share: RemoteShareSummary;
	snapshot?: GuestShareSnapshot;
	hostName: string;
	agentInfo: { id: string; color?: string; initials?: string };
	canChat: boolean;
	online: boolean;
	connecting: boolean;
	displayName: string;
	editingName: boolean;
	onEditingNameChange: (editing: boolean) => void;
}

export function LiveShareComposer({
	tab,
	share,
	snapshot,
	hostName,
	agentInfo,
	canChat,
	online,
	connecting,
	displayName,
	editingName,
	onEditingNameChange,
}: LiveShareComposerProps) {
	const s = useModel(store);
	useModel(tab.draftModel);

	const [pendingMedia, setPendingMedia] = useState<PendingGuestMedia[]>([]);
	const [dragOver, setDragOver] = useState(false);
	const [inFlight, setInFlight] = useState(0);
	const [nameDraft, setNameDraft] = useState(displayName);
	const [lightboxIndex, setLightboxIndex] = useState<number | null>(null);
	const [activeMention, setActiveMention] = useState<AtMentionMatch | null>(null);
	const [remoteBoardItems, setRemoteBoardItems] = useState<Record<string, BoardMentionItem[]>>({});

	const anchor = useComboboxAnchor();
	const inputRef = useRef<HTMLTextAreaElement>(null);
	const fileInputRef = useRef<HTMLInputElement>(null);
	const highlighted = useRef<ComposerSuggestion | undefined>(undefined);
	const dismissedMentionKey = useRef<string | null>(null);
	const remoteBoardFetchKeyRef = useRef("");
	const pendingUrlsRef = useRef<Set<string>>(new Set());

	const touch = useMediaQuery("(pointer: coarse)");
	const newlineByDefault = enterInsertsNewline(touch, store.platform);
	const draft = tab.draft;

	const setDraft = (value: string) => {
		tab.draft = value;
		tab.touchDraft();
	};

	const dictation = useDictation({
		tab,
		setDraft,
		areaRef: inputRef,
		touch,
		enabled: canChat && online,
	});

	const { clearTyping } = useTypingRelay({
		enabled: canChat && online,
		targetKey: share.id,
		draft,
		send: (typing) => store.sendLiveShareTyping(share.id, typing),
	});

	useEffect(() => {
		const urls = pendingUrlsRef.current;
		return () => {
			for (const url of urls) URL.revokeObjectURL(url);
			urls.clear();
		};
	}, []);

	useEffect(() => {
		setNameDraft(displayName);
	}, [displayName]);

	useEffect(() => {
		if (!touch && store.active === tab && canChat && online) {
			inputRef.current?.focus();
		}
	}, [tab.id, touch, canChat, online]);

	useSignal("focus-input", () => {
		if (store.active === tab && canChat && online) inputRef.current?.focus();
	});
	useSignal("attach", () => {
		if (store.active === tab && canChat && online) fileInputRef.current?.click();
	});

	// Allow CodePanel > Participants hovercards, message participant popovers, and CodePanel > Board
	// to insert `@handle` / `@board#id` mentions at the caret.
	useEffect(() => {
		const onRoomMention = (event: Event) => {
			const detail = (event as CustomEvent<{ shareId?: string; handle?: string; token?: string }>).detail;
			if (!detail || detail.shareId !== share.id || !canChat) return;
			const rawToken = detail.token?.trim() || (detail.handle ? `@${detail.handle}` : "");
			if (!rawToken) return;
			if (dictation.voice !== "off") dictation.endVoice(true);
			setActiveMention(null);
			highlighted.current = undefined;
			const el = inputRef.current;
			const start = el ? (el.selectionStart ?? tab.draft.length) : tab.draft.length;
			const end = el ? (el.selectionEnd ?? start) : start;
			const pos = tab.insertMention(rawToken, start, end);
			if (el) focusTextareaAt(el, tab.draft, pos);
		};
		window.addEventListener("pine:room-mention", onRoomMention);
		return () => window.removeEventListener("pine:room-mention", onRoomMention);
	}, [share.id, canChat, tab, dictation.voice]);

	// Synchronized 0..N room & exposed boards for collaborator / owner-peer shared rooms (`@board` / `@board:<name>#<id>` autocomplete),
	// kept live via `share.board` pushes.
	const ownerRoomBoardsAvailable = Boolean(online && canChat && s.canLiveShareBoard(share));
	const remoteBoardTick = s.liveShareBoardTickOf(share.id);
	const remoteBoards: BoardMentionBoard[] = ownerRoomBoardsAvailable
		? s.liveShareBoardsOf(share.id).map((b) => ({ id: b.id, name: b.name, scope: b.scope ?? ("local" as const), counts: b.counts }))
		: [];

	useEffect(() => {
		if (!ownerRoomBoardsAvailable) {
			setRemoteBoardItems({});
			remoteBoardFetchKeyRef.current = "";
			return;
		}
		if (!store.hasLiveShareBoards(share.id)) {
			void store.refreshLiveShareBoards(share.id);
		}
	}, [share.id, ownerRoomBoardsAvailable]);

	useEffect(() => {
		setRemoteBoardItems({});
		remoteBoardFetchKeyRef.current = "";
	}, [share.id, remoteBoardTick]);

	const myOwnerSlug = slugifyOwner(displayName);
	const roomAgents: RoomAgentInfo[] = snapshot?.agents?.length
		? snapshot.agents
		: [
				{
					id: agentInfo.id,
					handle: agentInfo.id,
					qualifiedHandle: `${agentInfo.id}:${slugifyOwner(hostName)}`,
					owner: "host",
					ownerName: hostName,
					online: true,
					color: agentInfo.color,
					initials: agentInfo.initials,
				},
			];
	const externalRoomAgents = roomAgents.filter((a) => !(a.owner === "guest" && a.grantId === share.grantId));
	const localMentionOptions = s.agents.map((a) => {
		const clashes = externalRoomAgents.some((r) => r.id.toLowerCase() === a.id.toLowerCase());
		const qualified = `${a.id}:${myOwnerSlug}`;
		return {
			id: a.id,
			handle: clashes ? qualified : a.id,
			qualifiedHandle: qualified,
			color: a.color,
			initials: a.initials,
			main: a.main,
			alreadyInRoom: Boolean(share.broughtAgents?.includes(a.id)),
		};
	});

	const rawMentionAfterAt = canChat && online && activeMention ? activeMention.afterAt : null;
	const parsedBoardMention = rawMentionAfterAt !== null ? parseBoardMentionQuery(rawMentionAfterAt) : null;
	const mentionQuery = parsedBoardMention ? (parsedBoardMention.mode === "all" ? parsedBoardMention.query : parsedBoardMention.boardQuery) : null;

	// Lazily load matching board items when the user opens `@` / `#` autocomplete in an owner-peer room.
	useEffect(() => {
		if (!ownerRoomBoardsAvailable || !parsedBoardMention) return;
		const wantItems = parsedBoardMention.mode === "items" || parsedBoardMention.query.length > 0;
		if (!wantItems || !remoteBoards.length) return;
		const matched = matchBoardsForMention(remoteBoards, parsedBoardMention).slice(0, 6);
		const targetBoards = matched.length ? matched : parsedBoardMention.mode === "all" ? remoteBoards.slice(0, 4) : [];
		if (!targetBoards.length) return;
		const key = `${share.id}:${remoteBoardTick}:${targetBoards.map((b) => b.name).join(",")}`;
		if (remoteBoardFetchKeyRef.current === key) return;
		remoteBoardFetchKeyRef.current = key;
		let cancelled = false;
		void Promise.all(
			targetBoards.map((b) =>
				api
					.remoteShareBoardRead(share.id, { board: b.name, scope: b.scope === "agent" ? "agent" : "local" })
					.then((res) => ({ board: b, res }))
					.catch(() => undefined),
			),
		).then((reads) => {
			if (cancelled) return;
			setRemoteBoardItems((prev) => {
				const next = { ...prev };
				for (const entry of reads) {
					if (!entry) continue;
					const bName = entry.res.boardName ?? entry.board.name;
					next[bName] = (entry.res.items ?? []).map((it) => ({
						id: it.id,
						boardId: entry.res.boardId ?? entry.board.id,
						boardName: bName,
						kind: it.kind,
						text: it.text,
						state: it.state || undefined,
						holder: it.holder,
					}));
				}
				return next;
			});
		});
		return () => {
			cancelled = true;
		};
	}, [share.id, ownerRoomBoardsAvailable, rawMentionAfterAt, remoteBoardTick, remoteBoards.length]);

	const items: ComposerSuggestion[] = useMemo(() => {
		if (parsedBoardMention === null) return [];

		const matchedRemoteBoards = ownerRoomBoardsAvailable ? matchBoardsForMention(remoteBoards, parsedBoardMention) : [];
		const candidateRemoteItems: BoardMentionItem[] = [];
		if (ownerRoomBoardsAvailable) {
			const boardsToScan =
				parsedBoardMention.mode === "items"
					? matchedRemoteBoards
					: parsedBoardMention.query.length > 0
						? remoteBoards
						: [];
			for (const b of boardsToScan) {
				const list = remoteBoardItems[b.name];
				if (list?.length) candidateRemoteItems.push(...list);
			}
		}
		const matchedRemoteItems = ownerRoomBoardsAvailable
			? matchBoardItemsForMention(candidateRemoteItems, parsedBoardMention, parsedBoardMention.mode === "items" ? 10 : 4)
			: [];

		const toBoardItemSuggestion = (item: BoardMentionItem, includeBoard: boolean): ComposerSuggestion => ({
			value: `board-item:${item.boardId ?? 0}:${item.id}`,
			label: boardMentionValue(item.boardName, item.id),
			about: formatBoardItemMentionAbout(item, { includeBoard }),
			group: "board-item",
			boardItem: {
				id: item.id,
				boardName: item.boardName,
				kind: item.kind,
				state: item.state,
				token: boardMentionToken(item.boardName, item.id),
			},
		});

		if (parsedBoardMention.mode === "items") {
			return matchedRemoteItems.map((it) => toBoardItemSuggestion(it, matchedRemoteBoards.length > 1));
		}

		const q = mentionQuery ?? "";
		const roomAgentSuggestions: ComposerSuggestion[] = externalRoomAgents
			.filter(
				(a) =>
					!q ||
					a.handle.toLowerCase().includes(q) ||
					a.qualifiedHandle.toLowerCase().includes(q) ||
					a.ownerName.toLowerCase().includes(q),
			)
			.map((a) => ({
				value: `agent:room:${a.owner}:${a.grantId ?? ""}:${a.id}`,
				label: a.handle,
				about: `${a.ownerName}'s agent · ${a.online ? "in room · sandboxed" : "offline"}`,
				group: "agent",
				disabled: !a.online,
				agentItem: {
					id: a.id,
					handle: a.handle,
					color: a.color,
					initials: a.initials,
					remote: true,
					grantId: a.grantId,
					hostName: a.ownerName,
					online: a.online,
				},
			}));

		const localAgentSuggestions: ComposerSuggestion[] = localMentionOptions
			.filter((a) => !q || a.handle.toLowerCase().includes(q) || a.qualifiedHandle.toLowerCase().includes(q))
			.map((a) => ({
				value: `agent:local:${a.id}`,
				label: a.handle,
				about: a.alreadyInRoom ? "Your agent · in room" : "Your agent · invite into room",
				group: "agent",
				agentItem: {
					id: a.id,
					handle: a.handle,
					color: a.color,
					initials: a.initials,
					main: a.main,
				},
			}));

		const boardSuggestions: ComposerSuggestion[] = matchedRemoteBoards.slice(0, 6).map((board) => ({
			value: `board:${board.id}:${boardMentionValue(board.name)}`,
			label: boardMentionValue(board.name),
			about: formatBoardMentionAbout(board, { remoteRoom: true }),
			group: "board",
			boardToken: boardMentionToken(board.name),
		}));

		return [
			...roomAgentSuggestions,
			...localAgentSuggestions,
			...boardSuggestions,
			...matchedRemoteItems.map((it) => toBoardItemSuggestion(it, remoteBoards.length > 1)),
		];
	}, [parsedBoardMention, mentionQuery, ownerRoomBoardsAvailable, remoteBoards, remoteBoardItems, externalRoomAgents, localMentionOptions]);

	const closeSuggestions = (dismissAtCurrent = false) => {
		if (dismissAtCurrent) {
			const cursor = inputRef.current?.selectionStart ?? draft.length;
			dismissedMentionKey.current = `${draft}\0${cursor}`;
		}
		highlighted.current = undefined;
		setActiveMention(null);
	};

	const syncMention = (value: string, cursor: number, force = false) => {
		if (!canChat || !online) {
			setActiveMention(null);
			return;
		}
		const key = `${value}\0${cursor}`;
		if (!force && dismissedMentionKey.current === key) return;
		dismissedMentionKey.current = null;
		const match = findAtMention(value, cursor);
		setActiveMention(match);
	};

	const currentItem = (candidate: ComposerSuggestion | undefined) =>
		candidate ? items.find((x) => x.value === candidate.value) : undefined;

	const take = (item: ComposerSuggestion) => {
		if (item.disabled) return;
		const token =
			item.group === "agent" && item.agentItem
				? `@${item.agentItem.handle ?? item.agentItem.id}`
				: item.group === "board" && item.boardToken
					? item.boardToken
					: item.group === "board-item" && item.boardItem
						? item.boardItem.token
						: undefined;
		if (!token) return;
		const el = inputRef.current;
		const cursor = el ? (el.selectionStart ?? draft.length) : draft.length;
		const { value: whole, caret } = replaceAtMention(draft, cursor, token);
		setDraft(whole);
		closeSuggestions();
		if (el) focusTextareaAt(el, whole, caret);
	};

	const addFiles = async (files: Iterable<File>) => {
		const incoming: PendingGuestMedia[] = [];
		for (const file of files) {
			const kind = guestMediaKind(file);
			if (!kind) {
				store.flash(`Unsupported file type (${file.type || file.name}). Attach PNG, JPEG, GIF, WebP, MP4, WebM, or MOV.`, "warn", 4000);
				continue;
			}
			if (file.size === 0 || file.size > MAX_GUEST_MEDIA_BYTES) {
				store.flash(`${file.name} exceeds the 30 MB attachment limit.`, "warn", 4000);
				continue;
			}
			try {
				const dataBase64 = await readMediaBase64(file);
				const previewUrl = URL.createObjectURL(file);
				pendingUrlsRef.current.add(previewUrl);
				incoming.push({
					id: `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`,
					kind,
					name: file.name || (kind === "video" ? "video.mp4" : "image.png"),
					size: file.size,
					previewUrl,
					dataBase64,
				});
			} catch {
				store.flash(`Could not read ${file.name}.`, "warn", 4000);
			}
		}
		if (!incoming.length) return;
		setPendingMedia((prev) => {
			const room = Math.max(0, MAX_GUEST_ATTACHMENTS - prev.length);
			if (incoming.length > room) {
				store.flash(`At most ${MAX_GUEST_ATTACHMENTS} attachments per message in shared rooms.`, "warn", 4000);
			}
			const accepted = incoming.slice(0, room);
			for (const dropped of incoming.slice(room)) {
				URL.revokeObjectURL(dropped.previewUrl);
				pendingUrlsRef.current.delete(dropped.previewUrl);
			}
			return [...prev, ...accepted];
		});
	};

	const removePendingMedia = (id: string) => {
		setPendingMedia((prev) => {
			const hit = prev.find((item) => item.id === id);
			if (hit) {
				URL.revokeObjectURL(hit.previewUrl);
				pendingUrlsRef.current.delete(hit.previewUrl);
			}
			return prev.filter((item) => item.id !== id);
		});
	};

	const lightboxSlides = useMemo<LightboxSlideEntry[]>(() => {
		const slides: LightboxSlideEntry[] = [];
		for (const item of pendingMedia) {
			if (item.kind !== "image") continue;
			slides.push({
				key: item.id,
				src: item.previewUrl,
				alt: item.name,
				title: item.name,
				onCopy: async (blob: Blob) => {
					try {
						await copyPngBlob(blob, bridge.copyImage);
						store.flash("Copied the image.");
					} catch {
						store.flash("Could not copy the image.", "warn");
						throw new Error("copy failed");
					}
				},
			});
		}
		return slides;
	}, [pendingMedia]);

	const submit = () => {
		const clean = draft.trim();
		const queuedMedia = pendingMedia;
		if ((!clean && queuedMedia.length === 0) || !canChat || !online) return;
		dictation.endVoice(true);
		clearTyping();
		closeSuggestions();

		if (clean.startsWith("@") && queuedMedia.length === 0) {
			const multiMention = extractMentionedHandles(clean).length > 1;
			// 1. Explicit owner-qualified local agent (`@main:antoine`) or non-clashing local agent
			const localHandles = localMentionOptions.flatMap((a) => [a.qualifiedHandle, a.handle]);
			const matchedLocal = parseAddressedMention(clean, localHandles);
			const localOpt = matchedLocal
				? localMentionOptions.find(
						(a) =>
							a.qualifiedHandle.toLowerCase() === matchedLocal.handle.toLowerCase() ||
							a.handle.toLowerCase() === matchedLocal.handle.toLowerCase(),
					)
				: undefined;
			// Check if typed handle explicitly targeted an external room agent (`@dev:paul` or `@dev`)
			const matchedRoom = matchRoomAgent(clean, externalRoomAgents);

			if (localOpt && matchedLocal?.body && (!matchedRoom || matchedLocal.handle.includes(":"))) {
				setDraft("");
				setInFlight((n) => n + 1);
				const promptBody = multiMention ? clean : matchedLocal.body;
				void store.runLocalAgentInLiveShare(share.id, localOpt.id, promptBody).finally(() => setInFlight((n) => Math.max(0, n - 1)));
				return;
			}
			if (matchedRoom && matchedRoom.body) {
				setDraft("");
				setInFlight((n) => n + 1);
				const promptBody = multiMention ? clean : matchedRoom.body;
				void store
					.askLiveRoomAgent(share.id, matchedRoom.agent.id, promptBody, matchedRoom.agent.grantId)
					.finally(() => setInFlight((n) => Math.max(0, n - 1)));
				return;
			}
		}

		setDraft("");
		if (queuedMedia.length > 0) setPendingMedia([]);
		setInFlight((n) => n + 1);
		void (async () => {
			try {
				const uploadedRefs: string[] = [];
				for (const item of queuedMedia) {
					const up = await store.uploadLiveShareMedia(share.id, item.dataBase64);
					if (up?.ref) uploadedRefs.push(up.ref);
				}
				if (clean || uploadedRefs.length > 0) {
					await store.sendLiveShareMessage(share.id, clean, uploadedRefs);
				}
			} finally {
				for (const item of queuedMedia) {
					URL.revokeObjectURL(item.previewUrl);
					pendingUrlsRef.current.delete(item.previewUrl);
				}
				setInFlight((n) => Math.max(0, n - 1));
			}
		})();
	};

	const onKey = (e: ComposerListKeyEvent) => {
		if (e.nativeEvent.isComposing) return;
		if (dictation.voice !== "off") {
			if (e.key === "Enter") {
				e.preventBaseUIHandler();
				e.preventDefault();
				dictation.endVoice(false);
				return;
			}
			if (e.key === "Escape") {
				e.preventBaseUIHandler();
				e.preventDefault();
				dictation.endVoice(true);
				setDraft(dictation.typedBeforeVoice());
				return;
			}
		}

		const picked = currentItem(highlighted.current) ?? (e.key === "Tab" ? items.find((x) => !x.disabled) : undefined);
		if (items.length > 0 && picked) {
			if (e.key === "Tab" && !e.shiftKey) {
				e.preventBaseUIHandler();
				e.preventDefault();
				if (!picked.disabled) take(picked);
				return;
			}
			if (e.key === "Escape") {
				e.preventBaseUIHandler();
				e.preventDefault();
				closeSuggestions(true);
				return;
			}
			if (e.key === "ArrowDown" || e.key === "ArrowUp" || (e.key === "Enter" && !e.shiftKey && !newlineByDefault)) {
				return;
			}
		}

		// Re-trigger `@` popup on Tab after Escape.
		if (!items.length && e.key === "Tab" && !e.shiftKey && !e.altKey && !e.metaKey && !e.ctrlKey && inputRef.current) {
			const cursor = inputRef.current.selectionStart ?? draft.length;
			if (findAtMention(draft, cursor)) {
				e.preventBaseUIHandler();
				e.preventDefault();
				syncMention(draft, cursor, true);
				return;
			}
		}

		e.preventBaseUIHandler();
		if (submitsOnEnter(e, newlineByDefault)) {
			e.preventDefault();
			if (e.repeat) return;
			submit();
		}
	};

	const saveDisplayName = async () => {
		const clean = nameDraft.trim();
		onEditingNameChange(false);
		if (!clean || clean === displayName) {
			setNameDraft(displayName);
			return;
		}
		await store.setGuestDisplayName(clean);
	};

	if (!canChat) {
		return (
			<div className="mx-auto w-full max-w-3xl shrink-0 px-4 pt-1 pb-3">
				<div className="flex items-center justify-between gap-2 rounded-lg border border-border/60 bg-muted/30 px-3 py-2 text-xs text-muted-foreground">
					<span className="inline-flex items-center gap-1.5 truncate">
						<span className={cn("size-1.5 shrink-0 rounded-full", online ? "bg-add" : "bg-muted-foreground/45")} aria-hidden="true" />
						<span className="truncate">
							{share.revoked
								? `Revoked by ${hostName}`
								: online
									? `Read-only live view · Hosted on ${hostName} · End-to-end encrypted`
									: `${hostName} is offline`}
						</span>
					</span>
					{!online && !share.revoked ? (
						<Button variant="ghost" size="xs" disabled={connecting} onClick={() => void store.connectLiveShare(share.id)}>
							{connecting ? <Spinner data-icon="inline-start" /> : <RefreshCwIcon data-icon="inline-start" />}
							Reconnect
						</Button>
					) : null}
				</div>
			</div>
		);
	}

	const roomKey = `live:${share.id}`;
	const typers = s.typingInRoom(roomKey).filter((t) => t.grantId !== share.grantId);
	const workingAgents = s.workingAgentsInRoom(roomKey);
	const activeA2ATasks = s
		.liveShareA2ATasksOf(share.id)
		.filter((t) => t.status.state === "TASK_STATE_SUBMITTED" || t.status.state === "TASK_STATE_WORKING");
	const hasContent = Boolean(draft.trim() || pendingMedia.length > 0);
	const sendDisabled = !hasContent || !online;

	return (
		<div className="mx-auto w-full max-w-3xl shrink-0 px-4 pt-1 pb-3">
			<div
				data-slot="composer"
				data-drop={dragOver ? "file" : undefined}
				className="@container/bar relative flex flex-col gap-1.5"
				onDragOver={(e) => {
					if (!online || !isFileDrag(e)) return;
					e.preventDefault();
					e.stopPropagation();
					e.dataTransfer.dropEffect = "copy";
					setDragOver(true);
				}}
				onDragLeave={(e) => {
					if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setDragOver(false);
				}}
				onDrop={(e) => {
					if (!isFileDrag(e)) return;
					e.preventDefault();
					e.stopPropagation();
					setDragOver(false);
					if (!online) return;
					const files = Array.from(e.dataTransfer.files ?? []);
					if (files.length) void addFiles(files);
				}}
			>
				<RoomPresenceBar
					typers={typers}
					working={workingAgents}
					extra={
						activeA2ATasks.length > 0 ? (
							<>
								{activeA2ATasks.map((task) => (
									<span key={task.id} className="inline-flex items-center gap-1.5">
										<Spinner className="size-3" />
										<span className="truncate">Task {task.id.slice(0, 8)} running…</span>
										<button
											type="button"
											className="text-muted-foreground underline-offset-2 hover:text-foreground hover:underline"
											onClick={() => {
												void store.attempt(() => api.remoteShareA2ACancel(share.id, task.id)).then((updated) => {
													if (updated) store.upsertLiveShareA2ATask(share.id, updated);
												});
											}}
										>
											Cancel
										</button>
									</span>
								))}
							</>
						) : undefined
					}
				/>
				<input
					ref={fileInputRef}
					type="file"
					accept={GUEST_MEDIA_ACCEPT}
					multiple
					className="hidden"
					onChange={(e) => {
						if (e.target.files?.length) void addFiles(e.target.files);
						e.target.value = "";
					}}
				/>
				<InputGroup
					ref={anchor}
					className={cn(
						"overflow-hidden md:[&_[data-slot=input-group-control]]:text-read",
						dragOver && "ring-2 ring-info/70",
					)}
				>
					{dictation.voice !== "off" ? (
						<DictationStrip
							phase={dictation.voice}
							note={dictation.voiceNote}
							canUndo={dictation.canUndoVoice}
							canRedo={dictation.canRedoVoice}
							onUndo={dictation.undoVoice}
							onRedo={dictation.redoVoice}
							onStop={() => dictation.endVoice(false)}
						/>
					) : null}
					{pendingMedia.length > 0 || dragOver ? (
						<InputGroupAddon align="block-start" className="flex-col items-stretch">
							<AttachmentGroup className="snap-none focus-within:mask-none empty:hidden">
								{(() => {
									let imageIdx = 0;
									return pendingMedia.map((item) => {
										const slideIndex = item.kind === "image" ? imageIdx++ : -1;
										return (
											<Chip size="sm" key={item.id}>
												{item.kind === "image" ? (
													<HoverTooltip>
														<TooltipTrigger
															render={
																<AttachmentTrigger
																	onClick={() => setLightboxIndex(slideIndex)}
																	data-action="preview"
																	className="cursor-zoom-in"
																	aria-label={`Preview ${item.name}`}
																/>
															}
														/>
														<TooltipContent>Preview {item.name}</TooltipContent>
													</HoverTooltip>
												) : null}
												<AttachmentMedia variant="image" className="relative">
													{item.kind === "video" ? (
														<>
															<video src={item.previewUrl} muted playsInline preload="metadata" className="size-full object-cover" />
															<span className="pointer-events-none absolute bottom-0.5 left-0.5 grid size-3.5 place-items-center rounded bg-background/85 text-foreground">
																<FilmIcon className="size-2.5" />
															</span>
														</>
													) : (
														<img src={item.previewUrl} alt="" draggable={false} className="size-full object-cover" />
													)}
												</AttachmentMedia>
												<AttachmentContent>
													<AttachmentTitle>{item.name}</AttachmentTitle>
													<AttachmentDescription>{size(item.size)}</AttachmentDescription>
												</AttachmentContent>
												<AttachmentActions>
													<HoverTooltip>
														<TooltipTrigger
															render={
																<AttachmentAction
																	onClick={() => removePendingMedia(item.id)}
																	aria-label={`Remove ${item.name}`}
																/>
															}
														>
															<XIcon />
														</TooltipTrigger>
														<TooltipContent>Remove {item.name}</TooltipContent>
													</HoverTooltip>
												</AttachmentActions>
											</Chip>
										);
									});
								})()}
								{dragOver ? (
									<Chip size="sm" state="idle" data-slot="drop-file">
										<AttachmentMedia className="bg-info/15 text-info">
											<PlusIcon />
										</AttachmentMedia>
										<AttachmentContent>
											<AttachmentTitle>Drop to attach</AttachmentTitle>
											<AttachmentDescription>PNG, JPEG, GIF, WebP, MP4, WebM, or MOV</AttachmentDescription>
										</AttachmentContent>
									</Chip>
								) : null}
							</AttachmentGroup>
						</InputGroupAddon>
					) : null}
					<Combobox<ComposerSuggestion>
						items={items}
						filter={null}
						autoHighlight
						open={items.length > 0}
						onOpenChange={(open) => {
							if (!open) closeSuggestions();
						}}
						inputValue={draft}
						value={null}
						onValueChange={(picked) => {
							if (picked) take(picked);
						}}
						onItemHighlighted={(picked) => {
							highlighted.current = picked;
						}}
						itemToStringLabel={(item) => item.label}
					>
						<ComboboxPrimitive.Input
							ref={inputRef as unknown as React.Ref<HTMLInputElement>}
							disabled={!online}
							render={
								<InputGroupTextarea
									rows={1}
									enterKeyHint={newlineByDefault ? "enter" : undefined}
									className="max-h-40 p-3 leading-snug"
								/>
							}
							placeholder={
								online
									? "Message room · @ to invite or address agents"
									: `${hostName} is offline — reconnect to send`
							}
							onChange={(e) => {
								if (dictation.voice !== "off") dictation.endVoice(true);
								setDraft(e.target.value);
								syncMention(e.target.value, e.target.selectionStart ?? e.target.value.length);
							}}
							onSelect={(e) => {
								syncMention(e.currentTarget.value, e.currentTarget.selectionStart ?? e.currentTarget.value.length);
							}}
							onKeyDown={(e) => onKey(e as unknown as ComposerListKeyEvent)}
							onPaste={(e) => {
								if (!online) return;
								const files: File[] = [];
								for (const item of Array.from(e.clipboardData?.items ?? [])) {
									if (item.kind === "file") {
										const f = item.getAsFile();
										if (f && guestMediaKind(f)) files.push(f);
									}
								}
								if (files.length) {
									e.preventDefault();
									void addFiles(files);
								}
							}}
						/>
						<ComposerSuggestionContent items={items} kind="file" anchor={anchor} />
					</Combobox>
					<InputGroupAddon align="block-end" className="min-w-0 justify-between gap-2 @max-sm/bar:gap-1.5 @max-sm/bar:px-2">
						<div className="flex min-w-0 flex-1 items-center gap-1.5">
							<HoverTooltip>
								<TooltipTrigger
									render={
										<InputGroupButton
											size="icon-sm"
											variant="outline"
											className="shrink-0 rounded-full @max-sm/bar:size-7 aria-disabled:opacity-50"
											aria-disabled={!online || pendingMedia.length >= MAX_GUEST_ATTACHMENTS || undefined}
											aria-label="Attach image or video"
											onClick={() => {
												if (!online || pendingMedia.length >= MAX_GUEST_ATTACHMENTS) return;
												fileInputRef.current?.click();
											}}
										/>
									}
								>
									<PlusIcon />
								</TooltipTrigger>
								<TooltipContent side="top" align="start">
									Attach image or video (PNG, JPEG, GIF, WebP, MP4, WebM, MOV)
								</TooltipContent>
							</HoverTooltip>
							<span className="truncate text-[11px] text-muted-foreground @max-sm/bar:hidden">
								Type @ to invite your agents or address any agent directly.
							</span>
						</div>
						<div className="flex shrink-0 items-center gap-1">
							<DictationMicButton dictation={dictation} disabled={!online} />
							<InputGroupButton
								size="icon-sm"
								variant="default"
								className="rounded-full @max-sm/bar:size-7 aria-disabled:opacity-50"
								aria-disabled={sendDisabled || undefined}
								aria-label="Send message"
								data-action="send"
								onClick={() => submit()}
							>
								{inFlight > 0 && !hasContent ? <Spinner /> : <ArrowUpIcon />}
							</InputGroupButton>
						</div>
					</InputGroupAddon>
				</InputGroup>
				<div className="flex items-center justify-between gap-2 px-1 text-[11px] text-muted-foreground">
					<div className="flex min-w-0 items-center gap-1.5">
						<span className={cn("size-1.5 shrink-0 rounded-full", online ? "bg-add" : "bg-muted-foreground/45")} aria-hidden="true" />
						<span className="truncate">
							{online ? `Hosted on ${hostName} · End-to-end encrypted` : `${hostName} is offline`}
						</span>
						{!online && !connecting ? (
							<button
								type="button"
								className="text-info hover:underline"
								onClick={() => void store.connectLiveShare(share.id)}
							>
								Reconnect
							</button>
						) : connecting ? (
							<span>Reconnecting…</span>
						) : null}
					</div>
					<div className="flex shrink-0 items-center gap-1">
						{editingName ? (
							<div className="flex items-center gap-1">
								<Input
									value={nameDraft}
									onChange={(e) => setNameDraft(e.target.value)}
									onBlur={() => void saveDisplayName()}
									onKeyDown={(e) => {
										if (e.key === "Enter") {
											e.preventDefault();
											void saveDisplayName();
										} else if (e.key === "Escape") {
											e.preventDefault();
											setNameDraft(displayName);
											onEditingNameChange(false);
										}
									}}
									autoFocus
									aria-label="Guest display name"
									className="h-5 w-28 px-1.5 text-[11px]"
								/>
								<Button type="button" variant="ghost" size="icon-xs" className="size-5" aria-label="Save name" onMouseDown={(e) => e.preventDefault()} onClick={() => void saveDisplayName()}>
									<CheckIcon className="size-3" />
								</Button>
							</div>
						) : (
							<button
								type="button"
								className="rounded px-1 py-0.5 text-muted-foreground hover:bg-muted hover:text-foreground"
								title="Click to change your display name"
								onClick={() => onEditingNameChange(true)}
							>
								as <span className="font-medium text-foreground/80">{displayName}</span>
							</button>
						)}
					</div>
				</div>
			</div>
			{lightboxSlides.length > 0 ? (
				<LightboxDialog
					open={lightboxIndex !== null}
					onOpenChange={(open) => {
						if (!open) setLightboxIndex(null);
					}}
					slides={lightboxSlides}
					initialIndex={lightboxIndex ?? 0}
				/>
			) : null}
		</div>
	);
}
