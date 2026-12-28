import { PreviewCard as PreviewCardPrimitive } from "@base-ui/react/preview-card";
import { CircleAlertIcon, GitBranchIcon, GitMergeIcon, GitPullRequestClosedIcon, GitPullRequestDraftIcon, GitPullRequestIcon, MessageCircleQuestionIcon, MessageSquareIcon, PencilLineIcon, ShieldAlertIcon } from "lucide-react";
import { useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from "react";
import { cn } from "cn";
import { Alert, AlertAction, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Bubble, BubbleContent } from "@/components/ui/bubble";
import { Marker, MarkerContent } from "@/components/ui/marker";
import { Message, MessageContent, MessageFooter } from "@/components/ui/message";
import { Separator } from "@/components/ui/separator";
import { Skeleton } from "@/components/ui/skeleton";
import { useCanHover } from "@/components/hover-tooltip";
import { Pulse } from "@/components/pulse";
import { StepsPill } from "@/components/steps-capsule";
import {
	type ConversationPreviewData,
	hasPreviewMetadata,
	type PreviewAttentionItem,
	type PreviewDraft,
	type PreviewHeader,
	type PreviewMessage,
	type PreviewMetadata,
	previewTimestamps,
	slicePreviewMessages,
	sortAttentionItems,
} from "../conversation-preview.ts";
import { PREVIEWS, store, useModel } from "../model.ts";
import { ciDotTone, ciTextTone, prTone } from "../sidebar/git.tsx";
import { count, plural, shortElapsed, stripMarkdown } from "../text.ts";
import { useTick } from "../use-load.ts";

/** Shared frosted translucent overlay surface (backdrop blur + subtle ring/shadow, opaque fallback). */
export const FROSTED_POPOVER_SURFACE =
	"bg-popover dark:[--popover:var(--raised)] dark:[--card:var(--surface)] " +
	"supports-[backdrop-filter:blur(1px)]:bg-popover/84 supports-[backdrop-filter:blur(1px)]:dark:bg-popover/80 " +
	"supports-[backdrop-filter:blur(1px)]:backdrop-blur-md supports-[backdrop-filter:blur(1px)]:backdrop-saturate-140 " +
	"shadow-[0_18px_44px_-8px_rgb(0_0_0/0.22),0_6px_16px_-4px_rgb(0_0_0/0.12),0_0_0_1px_color-mix(in_srgb,var(--foreground)_14%,transparent)] " +
	"dark:shadow-[0_16px_36px_-6px_rgb(0_0_0/0.72),0_4px_12px_-2px_rgb(0_0_0/0.48),0_0_0_1px_color-mix(in_srgb,var(--foreground)_20%,transparent)] " +
	"[[data-translucent=true]_&]:[--card:var(--surface)] [[data-translucent=true]_&]:[--muted:var(--sunk)]";

/** Shared floating surface for non-interactive conversation preview hovercards (tab/sidebar host & inline chips). */
export const PREVIEW_POPOVER_CLASS =
	`pointer-events-none w-[min(356px,calc(100vw-1rem))] max-h-(--available-height) overflow-hidden rounded-lg p-0 text-sm text-popover-foreground outline-hidden ${FROSTED_POPOVER_SURFACE}`;

export interface ConversationPreviewProps {
	data?: ConversationPreviewData;
	attention?: readonly PreviewAttentionItem[];
	draft?: PreviewDraft;
	metadata?: PreviewMetadata;
	/** Optional compact header (omitted beside tabs/sidebar rows; shown for inline ConversationChip). */
	header?: PreviewHeader;
	className?: string;
}

const noopSubscribe = () => () => {};
const zeroVersion = () => 0;

/** Hover cadence shared by the single app-root `ConversationPreviewHoverHost`. */
const HOVER_DELAY = { sidebar: 850, tab: 500, close: 80, prefetchLead: 150, fetchSettle: 40, skeletonGrace: 180, scrollQuiet: 260 } as const;

interface HoverTarget {
	agent: string;
	session: string;
	placement: "sidebar" | "tab";
	anchor: HTMLElement;
	/** True when moving between two anchors in the same strip while already open (enables GPU glide). */
	glide: boolean;
}

const getSidebarHoverEnabled = () => store.hoverPreviews;
const getServerSidebarHoverEnabled = () => false;

const sameTarget = (a: HoverTarget | null, b: HoverTarget | null) =>
	a === b || (a !== null && b !== null && a.agent === b.agent && a.session === b.session && a.placement === b.placement && a.anchor === b.anchor);

const CI_LABEL: Record<"pass" | "fail" | "pending", string> = { pass: "CI OK", fail: "CI fail", pending: "CI pending" };

function prIcon(state: NonNullable<PreviewMetadata["pr"]>["state"]) {
	if (state === "merged") return GitMergeIcon;
	if (state === "draft") return GitPullRequestDraftIcon;
	if (state === "closed") return GitPullRequestClosedIcon;
	return GitPullRequestIcon;
}

function PreviewMessageRow({ message, timeLabel, first }: { message: PreviewMessage; timeLabel?: string; first?: boolean }) {
	const timeFooter =
		timeLabel && message.at !== undefined ? (
			<MessageFooter className={cn("text-[11px] font-normal", message.role === "assistant" && "px-0")}>
				<time dateTime={new Date(message.at).toISOString()} title={new Date(message.at).toLocaleString()}>
					{timeLabel}
				</time>
			</MessageFooter>
		) : null;

	if (message.role === "owner") {
		return (
			<Message align="end" data-preview-role="owner">
				<MessageContent className="items-end gap-1">
					{message.attachments?.length ? (
						<div className="flex max-w-[86%] flex-wrap justify-end gap-1">
							{message.attachments.map((att, idx) => (
								<Badge
									key={`${att.kind}:${att.label}:${idx}`}
									variant="outline"
									className={cn("h-5 max-w-[180px] px-1.5 font-mono text-[10px] font-normal", att.kind === "reference" && "border-info/30 bg-info/10 text-info")}
								>
									<span className="min-w-0 truncate">{att.label}</span>
								</Badge>
							))}
						</div>
					) : null}
					{message.text ? (
						<Bubble align="end" variant="muted" className="max-w-[86%]">
							<BubbleContent className={cn(!first && "text-xs")}>
								<p className="line-clamp-3 break-words">{message.text}</p>
							</BubbleContent>
						</Bubble>
					) : null}
					{timeFooter}
				</MessageContent>
			</Message>
		);
	}
	return (
		<Message align="start" data-preview-role="assistant">
			<MessageContent className="gap-1">
				<p className={cn("line-clamp-3 break-words leading-relaxed text-popover-foreground/90", first ? "text-sm" : "text-xs")}>{stripMarkdown(message.text)}</p>
				{timeFooter}
			</MessageContent>
		</Message>
	);
}

function AttentionCard({ item, restCount, now }: { item: PreviewAttentionItem; restCount: number; now: number }) {
	const isLive = item.kind === "running" || item.kind === "subtask";
	const elapsed = isLive && item.started !== undefined ? shortElapsed(item.started, now) : undefined;
	const hasAction = Boolean(restCount > 0 || elapsed);

	return (
		<Alert
			variant={item.kind === "failed" ? "destructive" : "default"}
			data-kind={item.kind}
			className={cn("gap-x-2 gap-y-1 text-xs leading-snug has-data-[slot=alert-action]:pr-2.5", hasAction ? "grid-cols-[auto_1fr_auto]" : "grid-cols-[auto_1fr]", isLive && "items-center")}
		>
			{item.kind === "approval" ? (
				<ShieldAlertIcon className="size-3.5 text-warn!" />
			) : item.kind === "question" ? (
				<MessageCircleQuestionIcon className="size-3.5 text-warn!" />
			) : item.kind === "failed" ? (
				<CircleAlertIcon className="size-3.5" />
			) : (
				<span className="col-start-1 flex size-3.5 items-center justify-center"><Pulse /></span>
			)}
			<AlertTitle className={cn("col-start-2 truncate text-xs leading-tight", isLive && "font-normal")}>{item.title}</AlertTitle>
			{hasAction ? (
				<AlertAction className={cn("static col-start-3 row-start-1 flex items-center gap-1.5", isLive ? "self-center" : "self-start")}>
					{elapsed ? <span className="font-mono text-[11px] text-add tabular-nums">{elapsed}</span> : null}
					{restCount > 0 ? (
						<Badge variant="secondary" className="h-5 shrink-0 rounded-full px-1.5 font-mono text-[10px] font-normal">+{restCount}</Badge>
					) : null}
				</AlertAction>
			) : null}
			{item.kind === "failed" ? (
				<AlertDescription className={cn("col-start-2 line-clamp-3 break-words font-mono text-[11px] leading-snug", hasAction && "col-span-2")}>{item.error}</AlertDescription>
			) : !isLive ? (
				<AlertDescription className={cn("col-start-2 line-clamp-3 break-words text-xs leading-snug", hasAction && "col-span-2")}>{item.body}</AlertDescription>
			) : null}
		</Alert>
	);
}

function PreviewFooter({ metadata }: { metadata: PreviewMetadata }) {
	const hasDiff = Boolean((metadata.added ?? 0) > 0 || (metadata.removed ?? 0) > 0);
	const hasRow1 = Boolean(metadata.branch || metadata.contextLabel || metadata.model || hasDiff || metadata.merged || metadata.messageCount !== undefined);
	const PrIcon = metadata.pr ? prIcon(metadata.pr.state) : undefined;

	return (
		<>
			<Separator />
			<div data-slot="preview-footer" className={cn("flex flex-col gap-1 bg-muted/40 px-3 text-[11px] text-muted-foreground", metadata.pr ? "py-2" : "py-1.5")}>
				{hasRow1 ? (
					<div className="flex items-center justify-between gap-2">
						<div className="flex min-w-0 flex-1 items-center gap-1.5">
							{metadata.branch ? (
								<span className="@container/branch inline-flex min-w-0 flex-1 items-center gap-1 overflow-hidden font-mono">
									<GitBranchIcon className="size-3 shrink-0" />
									{metadata.base ? <span className="hidden max-w-2/5 items-center gap-1 @[144px]/branch:inline-flex"><span className="truncate">{metadata.base}</span> ←</span> : null}
									<span className="truncate">{metadata.branch}</span>
								</span>
							) : metadata.contextLabel ? (
								<span className="truncate text-[11px] text-muted-foreground">{metadata.contextLabel}</span>
							) : null}
							{metadata.model ? (
								<Badge variant="secondary" className={cn("h-[18px] min-w-0 rounded px-1.5 font-mono text-[10px] font-normal text-muted-foreground", metadata.branch || metadata.contextLabel ? "max-w-1/2" : "max-w-full")}>
									<span className="truncate">{metadata.model}</span>
								</Badge>
							) : null}
						</div>
						<div className="flex shrink-0 items-center gap-1.5 tabular-nums">
							{hasDiff ? (
								<span className="inline-flex items-center gap-1 font-mono text-[11px]">
									{(metadata.added ?? 0) > 0 ? <span className="text-add">+{count(metadata.added!)}</span> : null}
									{(metadata.removed ?? 0) > 0 ? <span className="text-del">−{count(metadata.removed!)}</span> : null}
									{(metadata.dirty ?? 0) > 0 ? <span className="size-1.5 rounded-full bg-warn" title="Uncommitted changes" /> : null}
								</span>
							) : metadata.merged ? (
								<span className="font-mono text-[11px] text-merged">merged</span>
							) : null}
							{(hasDiff || metadata.merged) && metadata.messageCount !== undefined ? <span className="text-faint" aria-hidden="true">·</span> : null}
							{metadata.messageCount !== undefined ? <span>{metadata.messageCount} msg</span> : null}
						</div>
					</div>
				) : null}
				{metadata.pr && PrIcon ? (
					<div data-slot="preview-pr-row" className="flex items-center justify-between gap-2">
						<div className="flex min-w-0 items-center gap-1.5">
							<PrIcon className={cn("size-3 shrink-0", prTone(metadata.pr.state))} />
							<span className={cn("shrink-0 font-mono font-medium tabular-nums", prTone(metadata.pr.state))}>#{metadata.pr.number}</span>
							<span className={cn("min-w-0 truncate", metadata.pr.title ? "text-popover-foreground/85" : "capitalize text-muted-foreground")}>
								{metadata.pr.title || metadata.pr.state}
							</span>
						</div>
						{metadata.pr.ci ? (
							<span data-slot="preview-ci" className={cn("inline-flex shrink-0 items-center gap-1.5 font-medium whitespace-nowrap", ciTextTone(metadata.pr.ci))}>
								<span className={cn("size-1.5 shrink-0 rounded-full", ciDotTone(metadata.pr.ci))} aria-hidden="true" />
								<span>{CI_LABEL[metadata.pr.ci]}</span>
							</span>
						) : null}
					</div>
				) : null}
			</div>
		</>
	);
}

function draftMetaSummary(draft: PreviewDraft): string {
	const parts: string[] = [];
	if (draft.attachments) parts.push(plural(draft.attachments, "file"));
	if (draft.quotes) parts.push(plural(draft.quotes, "quote"));
	const refs = (draft.references ?? 0) + (draft.designRefs ?? 0);
	if (refs) parts.push(plural(refs, "reference"));
	if (draft.stashes) parts.push(`${draft.stashes} stashed`);
	return parts.join(" · ");
}

/** Unified, fluid-height, read-only conversation preview shared across tab/sidebar hovercards and inline ConversationChip. */
export function ConversationPreview({ data, attention, draft, metadata, header, className }: ConversationPreviewProps) {
	const loading = !data || Boolean(data.loading);
	const sortedAttention = sortAttentionItems(attention ?? []);
	const frontAttention = sortedAttention[0];
	const restCount = Math.max(0, sortedAttention.length - 1);
	const hasLiveTimer = Boolean(frontAttention && (frontAttention.kind === "running" || frontAttention.kind === "subtask") && frontAttention.started !== undefined);
	useTick(1000, hasLiveTimer);
	const now = Date.now();

	const slice = data && !loading ? slicePreviewMessages(data.messages, undefined, data.totalMessages) : undefined;
	const hasTimestamps = Boolean(slice && (slice.head?.at !== undefined || slice.tail.some((m) => m.at !== undefined)));
	useTick(60_000, hasTimestamps);
	const timestamps = slice ? previewTimestamps(slice, now) : undefined;
	const hasMessages = Boolean(slice && (slice.head || slice.tail.length));
	// The card can't scroll. Yield whole older messages, not the footer or half a line of the newest reply.
	const messages = useRef<HTMLDivElement>(null);
	const [limit, setLimit] = useState(3);
	const latest = slice?.tail.at(-1)?.id;
	useLayoutEffect(() => {
		const box = messages.current;
		if (!box) return;
		const reset = () => setLimit(3);
		reset();
		const observer = new ResizeObserver(() => {
			if (!box.clientHeight || box.scrollHeight <= box.clientHeight) return;
			const rows = [...box.querySelectorAll<HTMLElement>("[data-preview-role]")];
			const last = rows.at(-1);
			if (!last) return;
			const room = box.clientHeight - 20; // message padding
			const start = last.offsetTop + last.offsetHeight - room;
			setLimit(Math.max(1, rows.filter((row) => row.offsetTop >= start).length));
		});
		observer.observe(box);
		window.addEventListener("resize", reset);
		return () => {
			observer.disconnect();
			window.removeEventListener("resize", reset);
		};
	}, [hasMessages, latest]);
	const steps = !loading && data?.steps?.length ? data.steps : undefined;
	const liveSteps = Boolean(data?.runningStep || sortedAttention.some((a) => a.kind === "running"));

	return (
		<div data-slot="conversation-preview" className={cn("flex max-h-(--available-height) flex-col overflow-hidden text-popover-foreground", className)}>
			{header ? (
				<>
					<div data-slot="preview-header" className="flex items-start gap-2 px-3 py-2.5">
						<span className="mt-0.5 flex size-6 shrink-0 items-center justify-center rounded-md bg-info/15 text-info">
							<MessageSquareIcon className="size-3.5" />
						</span>
						<div className="min-w-0 flex-1">
							<div className="truncate text-sm font-medium text-foreground">{header.title}</div>
							{header.meta ? <div className="truncate text-xs text-muted-foreground">{header.meta}</div> : null}
						</div>
					</div>
					<Separator />
				</>
			) : null}

			{loading ? (
				<div data-slot="preview-skeleton" className="flex flex-col gap-2.5 px-3 py-2.5">
					<Message align="end"><MessageContent><Skeleton className="h-7 w-[64%] rounded-xl bg-foreground/10" /></MessageContent></Message>
					<Message align="start"><MessageContent className="gap-1.5"><Skeleton className="h-3 w-[92%] bg-foreground/10" /><Skeleton className="h-3 w-[74%] bg-foreground/10" /></MessageContent></Message>
					<Message align="end"><MessageContent><Skeleton className="h-7 w-[48%] rounded-xl bg-foreground/10" /></MessageContent></Message>
				</div>
			) : !hasMessages && !frontAttention && !steps && !draft ? (
				<div data-slot="preview-empty" className="px-3.5 py-3.5 text-xs text-muted-foreground">
					{data?.missing ? "Conversation unavailable" : "No messages yet"}
				</div>
			) : (
				<>
					{hasMessages ? (
						<div ref={messages} data-slot="preview-messages" className={cn("flex min-h-0 flex-col gap-2.5 overflow-hidden px-3 pt-2.5 *:shrink-0", steps || frontAttention || draft ? "pb-2" : "pb-2.5")}>
							{slice?.head && limit > slice.tail.length ? (
								<>
									<PreviewMessageRow message={slice.head} timeLabel={timestamps?.get(slice.head.id)} first />
									{slice.hiddenCount > 0 ? (
										<Marker variant="separator" className="text-[10px]">
											<MarkerContent className="tabular-nums">
												{slice.hiddenCount === 1 ? "1 message" : `${slice.hiddenCount} messages`}
											</MarkerContent>
										</Marker>
									) : null}
								</>
							) : null}
							{slice?.tail.slice(-limit).map((msg, i) => (
								<PreviewMessageRow key={msg.id} message={msg} timeLabel={timestamps?.get(msg.id)} first={!slice.head && i === 0} />
							))}
						</div>
					) : null}

					{steps ? (
						<div data-slot="preview-steps" className={cn("px-3", frontAttention || draft ? "pb-1.5" : "pb-2.5", hasMessages ? "pt-0.5" : "pt-2.5")}>
							<StepsPill items={steps} live={liveSteps} className="w-full" />
						</div>
					) : null}

					{frontAttention ? (
						<div data-slot="preview-attention" className={cn("flex flex-col px-3", draft ? "pb-1.5" : "pb-2.5", hasMessages || steps ? "pt-0.5" : "pt-2.5")}>
							<AttentionCard item={frontAttention} restCount={restCount} now={now} />
							{restCount > 0 ? (
								<div aria-hidden="true" className="mx-2 h-1.5 rounded-b-md border-x border-b border-border/60 bg-card/70" />
							) : null}
						</div>
					) : null}

					{draft ? (
						<div data-slot="preview-draft" className={cn("px-3 pb-2.5", hasMessages || steps || frontAttention ? "pt-0.5" : "pt-2.5")}>
							<div className="flex flex-col gap-1 rounded-md border border-info/25 bg-info/10 px-2.5 py-2">
								<div className="flex items-center gap-1.5 text-[11px] font-medium text-info">
									<PencilLineIcon className="size-3 shrink-0" aria-hidden="true" />
									<span>Unsent draft</span>
									{draftMetaSummary(draft) ? <span className="truncate font-normal text-info/80">· {draftMetaSummary(draft)}</span> : null}
								</div>
								{draft.text ? <div className="line-clamp-3 text-xs leading-[1.45] wrap-anywhere text-foreground">{draft.text}</div> : null}
							</div>
						</div>
					) : null}
				</>
			)}

			{hasPreviewMetadata(metadata) && metadata ? <PreviewFooter metadata={metadata} /> : null}
		</div>
	);
}

interface ReadySnapshot {
	data: ConversationPreviewData;
	attention: PreviewAttentionItem[];
	draft?: PreviewDraft;
	metadata: PreviewMetadata;
}

/** Store-connected ConversationPreview with stale-while-loading grace so fast local fetches never flash a skeleton. */
function LiveConversationPreview({ agent, session }: { agent: string; session: string }) {
	useModel(PREVIEWS);
	const s = useModel(store);
	const openTab = s.tabs.find((t) => t.kind === "chat" && t.agent === agent && t.session === session);
	useSyncExternalStore(openTab ? openTab.subscribe : noopSubscribe, openTab ? openTab.version : zeroVersion);
	useSyncExternalStore(openTab ? openTab.draftModel.subscribe : noopSubscribe, openTab ? openTab.draftModel.version : zeroVersion);

	const key = `${agent}:${session}`;
	const data = s.conversationPreview(agent, session);
	const attention = s.previewAttention(agent, session);
	const draft = s.previewDraft(agent, session);
	const metadata = s.previewMetadata(agent, session);
	const ready = Boolean(data && !data.loading);

	const lastReadyRef = useRef<ReadySnapshot | null>(null);
	if (ready && data) lastReadyRef.current = { data, attention, draft, metadata };

	const [allowSkeletonFor, setAllowSkeletonFor] = useState<string | null>(null);

	useEffect(() => {
		if (ready) return;
		const fetchTimer = store.conversationPreview(agent, session)
			? undefined
			: setTimeout(() => void store.loadConversationPreview(agent, session), HOVER_DELAY.fetchSettle);
		const skeletonTimer = lastReadyRef.current ? setTimeout(() => setAllowSkeletonFor(key), HOVER_DELAY.skeletonGrace) : undefined;
		return () => {
			if (fetchTimer !== undefined) clearTimeout(fetchTimer);
			if (skeletonTimer !== undefined) clearTimeout(skeletonTimer);
		};
	}, [agent, session, key, ready]);

	const shown = !ready && lastReadyRef.current && allowSkeletonFor !== key ? lastReadyRef.current : { data, attention, draft, metadata };
	return <ConversationPreview key={key} data={shown.data} attention={shown.attention} draft={shown.draft} metadata={shown.metadata} />;
}

/**
 * Single delegated `HoverCard` host mounted once at the app root.
 * Chat tabs and sidebar rows declare plain `data-preview-trigger="tab" | "sidebar"` + `data-agent` +
 * `data-session` attributes (zero per-row wrappers or subscriptions). The popup is `pointer-events-none`
 * so moving off a trigger immediately dismisses it without blocking clicks beneath, and it glides on
 * the GPU when sweeping between siblings in the same strip.
 */
export function ConversationPreviewHoverHost() {
	const canHover = useCanHover();
	const sidebarHoverEnabled = useSyncExternalStore(store.subscribe, getSidebarHoverEnabled, getServerSidebarHoverEnabled);
	const [active, setActive] = useState<HoverTarget | null>(null);

	const activeRef = useRef<HoverTarget | null>(null);
	const pendingRef = useRef<HoverTarget | null>(null);
	const openTimerRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
	const prefetchTimerRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
	const closeTimerRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
	const scrollQuietUntilRef = useRef(0);

	useEffect(() => {
		if (!sidebarHoverEnabled && activeRef.current?.placement === "sidebar") {
			activeRef.current = null;
			setActive(null);
		}
	}, [sidebarHoverEnabled]);

	useEffect(() => {
		const clearOpen = () => {
			if (openTimerRef.current !== undefined) (clearTimeout(openTimerRef.current), (openTimerRef.current = undefined));
			if (prefetchTimerRef.current !== undefined) (clearTimeout(prefetchTimerRef.current), (prefetchTimerRef.current = undefined));
			pendingRef.current = null;
		};
		const clearClose = () => {
			if (closeTimerRef.current !== undefined) (clearTimeout(closeTimerRef.current), (closeTimerRef.current = undefined));
		};
		const dismissImmediate = (withScrollQuiet = false) => {
			clearOpen();
			clearClose();
			if (withScrollQuiet) scrollQuietUntilRef.current = Date.now() + HOVER_DELAY.scrollQuiet;
			if (activeRef.current !== null) {
				activeRef.current = null;
				setActive(null);
			}
		};

		if (!canHover) {
			dismissImmediate();
			return;
		}

		const scheduleClose = () => {
			if (activeRef.current === null || closeTimerRef.current !== undefined) return;
			closeTimerRef.current = setTimeout(() => {
				closeTimerRef.current = undefined;
				activeRef.current = null;
				setActive(null);
			}, HOVER_DELAY.close);
		};

		const onScrollOrWheel = () => dismissImmediate(true);
		const onPointerDown = () => { navigating = false; dismissImmediate(); };
		const onDragStart = () => dismissImmediate();
		// Focus-visible alone includes script focus (e.g. opening a sheet). Only arm a preview for a navigation key.
		let navigating = false;
		const onKeyDown = (e: KeyboardEvent) => {
			navigating = e.key === "Tab" || e.key.startsWith("Arrow") || e.key === "Home" || e.key === "End";
			if (e.key === "Escape") dismissImmediate();
		};
		const onKeyUp = () => { navigating = false; };
		const onFocus = (e: FocusEvent) => {
			if (!navigating || !(e.target instanceof HTMLElement) || !e.target.matches(":focus-visible")) return;
			const trigger = e.target.closest<HTMLElement>("[data-preview-trigger]");
			// Close buttons, subscription controls and other child actions have their own hints.
			if (trigger && (trigger === e.target || e.target.matches("[data-slot=agent-line]"))) schedule(trigger);
		};
		const onBlur = () => { navigating = false; dismissImmediate(); };
		const onFocusOut = (e: FocusEvent) => {
			if (e.target instanceof Element && e.target.closest("[data-preview-trigger]")) dismissImmediate();
		};
		const onWindowLeave = () => { clearOpen(); scheduleClose(); };

		const onPointerMove = (e: PointerEvent) => {
			if (e.pointerType === "touch" || e.buttons !== 0) return;
			navigating = false;
			schedule(e.target instanceof Element ? e.target.closest<HTMLElement>("[data-preview-trigger]") : null);
		};
		const schedule = (trigger: HTMLElement | null) => {
			if (Date.now() < scrollQuietUntilRef.current || store.dragging !== undefined || store.tabDragIn) return;
			const agent = trigger?.dataset.agent;
			const session = trigger?.dataset.session;
			if (trigger && agent && session) {
				const placement: "sidebar" | "tab" = trigger.dataset.previewTrigger === "tab" ? "tab" : "sidebar";
				if (placement === "sidebar" && !store.hoverPreviews) { clearOpen(); scheduleClose(); return; }
				const next: HoverTarget = { agent, session, placement, anchor: trigger, glide: false };
				clearClose();
				if (sameTarget(activeRef.current, next)) { clearOpen(); return; }
				if (activeRef.current !== null) {
					clearOpen();
					const committed: HoverTarget = { ...next, glide: activeRef.current.placement === next.placement };
					activeRef.current = committed;
					setActive(committed);
					return;
				}
				if (sameTarget(pendingRef.current, next)) return;

				clearOpen();
				pendingRef.current = next;
				const delay = placement === "sidebar" ? HOVER_DELAY.sidebar : HOVER_DELAY.tab;
				if (!store.conversationPreview(agent, session)) {
					prefetchTimerRef.current = setTimeout(() => {
						prefetchTimerRef.current = undefined;
						if (next.anchor.isConnected && Date.now() >= scrollQuietUntilRef.current && store.dragging === undefined && !store.tabDragIn) {
							void store.loadConversationPreview(agent, session);
						}
					}, delay - HOVER_DELAY.prefetchLead);
				}
				openTimerRef.current = setTimeout(() => {
					openTimerRef.current = undefined;
					pendingRef.current = null;
					if (!next.anchor.isConnected || Date.now() < scrollQuietUntilRef.current || store.dragging !== undefined || store.tabDragIn) return;
					if (placement === "sidebar" && !store.hoverPreviews) return;
					activeRef.current = next;
					setActive(next);
				}, delay);
				return;
			}

			clearOpen();
			scheduleClose();
		};

		document.addEventListener("wheel", onScrollOrWheel, { capture: true, passive: true });
		document.addEventListener("scroll", onScrollOrWheel, { capture: true, passive: true });
		document.addEventListener("pointerdown", onPointerDown, { capture: true, passive: true });
		document.addEventListener("dragstart", onDragStart, { capture: true, passive: true });
		document.addEventListener("keydown", onKeyDown, true);
		document.addEventListener("keyup", onKeyUp, true);
		document.addEventListener("focusin", onFocus, true);
		document.addEventListener("focusout", onFocusOut, true);
		window.addEventListener("blur", onBlur);
		document.addEventListener("pointermove", onPointerMove, { passive: true });
		document.documentElement.addEventListener("pointerleave", onWindowLeave);

		return () => {
			document.removeEventListener("wheel", onScrollOrWheel, { capture: true });
			document.removeEventListener("scroll", onScrollOrWheel, { capture: true });
			document.removeEventListener("pointerdown", onPointerDown, { capture: true });
			document.removeEventListener("dragstart", onDragStart, { capture: true });
			document.removeEventListener("keydown", onKeyDown, true);
			document.removeEventListener("keyup", onKeyUp, true);
			document.removeEventListener("focusin", onFocus, true);
			document.removeEventListener("focusout", onFocusOut, true);
			window.removeEventListener("blur", onBlur);
			document.removeEventListener("pointermove", onPointerMove);
			document.documentElement.removeEventListener("pointerleave", onWindowLeave);
			dismissImmediate();
		};
	}, [canHover]);

	if (!canHover || !active || !active.anchor.isConnected) return null;
	if (active.placement === "sidebar" && !sidebarHoverEnabled) return null;

	const isTab = active.placement === "tab";
	return (
		<PreviewCardPrimitive.Root open>
			<PreviewCardPrimitive.Portal data-slot="hover-card-portal">
				<PreviewCardPrimitive.Positioner
					anchor={active.anchor}
					side={isTab ? "bottom" : "right"}
					align="start"
					alignOffset={isTab ? 0 : -24}
					sideOffset={6}
					data-glide={active.glide || undefined}
					className="pointer-events-none isolate z-50 data-[glide]:transition-transform data-[glide]:duration-150 data-[glide]:ease-[cubic-bezier(0.22,1,0.36,1)] motion-reduce:transition-none"
				>
					<PreviewCardPrimitive.Popup
						data-slot="hover-card-content"
						className={cn("z-50 origin-(--transform-origin)", PREVIEW_POPOVER_CLASS)}
					>
						<LiveConversationPreview agent={active.agent} session={active.session} />
					</PreviewCardPrimitive.Popup>
				</PreviewCardPrimitive.Positioner>
			</PreviewCardPrimitive.Portal>
		</PreviewCardPrimitive.Root>
	);
}
