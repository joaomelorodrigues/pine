// Built-in "sessions" View: a responsive grid of active and recent sessions with live visual
// previews (browser, app control, Design frames, code diffs, terminal/test output, chat excerpts),
// plain-language status, elapsed timers, and segmented completion bars. Rendered directly inside
// Pine's View panel so third-party custom view scripts stay strictly sandboxed and content-free.
import {
	AppWindowIcon,
	ArrowUpRightIcon,
	CheckIcon,
	FrameIcon,
	GitBranchIcon,
	GitMergeIcon,
	GitPullRequestIcon,
	GlobeIcon,
	ImageIcon,
	LayersIcon,
	LayoutGridIcon,
	LayoutTemplateIcon,
	MessageSquareTextIcon,
	RadioIcon,
	ShieldAlertIcon,
	SquareTerminalIcon,
	XIcon,
} from "lucide-react";
import { memo, type RefObject, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { instrumentHtml } from "../../src/design.ts";
import { AgentAvatar } from "@/components/agent-avatar";
import { DesignFrameThumbnail } from "@/components/design-chip";
import { HoverTooltip } from "@/components/hover-tooltip";
import { Button } from "@/components/ui/button";
import { Empty, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from "@/components/ui/empty";
import { ScrollArea } from "@/components/ui/scroll-area";
import { Select, SelectContent, SelectGroup, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Skeleton } from "@/components/ui/skeleton";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { cn } from "cn";
import { agentName } from "./agent-names.ts";
import { api, media, mediaSrcSet, mediaVariant } from "./api.ts";
import { PREVIEWS, store, useModel } from "./model.ts";
import {
	buildSessionCards,
	formatElapsed,
	type ImpressionTile,
	type SessionCardData,
	type SessionFilter,
	type SessionIdentity,
	type SessionPreview,
	type SessionSegmentTone,
	type SessionSigilTone,
	type SessionSurface,
	SessionsCache,
	type SessionsStats,
} from "./sessions-view.ts";
import { ago } from "./text.ts";
import type { World } from "./view-world.ts";

const MAX_FETCH_CARDS = 16;

// ---- Stage preview renderers ------------------------------------------------------------------

function BrowserStage({
	preview,
	agent,
	session,
	frameTick,
	staticSrc,
	hasChips,
}: {
	preview: Extract<SessionPreview, { kind: "browser" }>;
	agent: string;
	session: string;
	frameTick: number;
	staticSrc?: string;
	hasChips?: boolean;
}) {
	const [imgError, setImgError] = useState(false);
	const src = staticSrc ?? (preview.hasFrame ? media.browser(agent, session, frameTick) : undefined);

	useEffect(() => {
		setImgError(false);
	}, [agent, session, preview.hasFrame]);

	if (src && !imgError) {
		return <img src={src} alt={preview.title || preview.hostLabel || "Browser preview"} onError={() => setImgError(true)} className="size-full object-cover object-top" />;
	}

	return (
		<div className="flex size-full flex-col bg-background">
			{!hasChips ? (
				<div className="flex h-4.5 shrink-0 items-center gap-1 border-b border-line-soft bg-muted/80 px-2">
					<span className="size-1.5 rounded-full bg-border" />
					<span className="size-1.5 rounded-full bg-border" />
					<span className="size-1.5 rounded-full bg-border" />
					<span className="ms-1 min-w-0 flex-1 truncate font-mono text-[9px] text-faint">{preview.hostLabel || preview.url || "browser"}</span>
				</div>
			) : null}
			<div className={cn("flex min-h-0 flex-1 flex-col items-start justify-center gap-1 px-2.5 py-2", hasChips && "pt-7")}>
				<div className="flex max-w-full items-center gap-1.5 text-muted-foreground">
					<GlobeIcon className="size-3.5 shrink-0 text-info" />
					<span className="truncate text-[11px] font-medium text-foreground">{preview.title || preview.hostLabel || "Browser session"}</span>
				</div>
				{preview.url ? <span className="w-full truncate font-mono text-[9.5px] text-faint">{preview.url}</span> : null}
			</div>
		</div>
	);
}

function ComputerStage({
	preview,
	agent,
	session,
	frameTick,
	staticSrc,
}: {
	preview: Extract<SessionPreview, { kind: "computer" }>;
	agent: string;
	session: string;
	frameTick: number;
	staticSrc?: string;
}) {
	const [imgError, setImgError] = useState(false);
	const src = staticSrc ?? (preview.hasFrame ? media.computer(agent, session, frameTick) : undefined);

	useEffect(() => {
		setImgError(false);
	}, [agent, session, preview.hasFrame]);

	return (
		<div className="relative flex size-full items-center justify-center bg-muted/60">
			{src && !imgError ? (
				<img src={src} alt={`${preview.app} preview`} onError={() => setImgError(true)} className="size-full object-cover object-top" />
			) : (
				<div className="flex flex-col items-center gap-1 px-3 text-center text-muted-foreground">
					<AppWindowIcon className="size-5 text-faint" />
					<span className="max-w-full truncate text-[11px] font-medium text-foreground">{preview.app}</span>
					{preview.window ? <span className="max-w-full truncate text-[9.5px] text-faint">{preview.window}</span> : null}
				</div>
			)}
			{src && !imgError && preview.pointer ? (
				<span
					aria-hidden
					style={{ left: `${preview.pointer.x * 100}%`, top: `${preview.pointer.y * 100}%` }}
					className="pointer-events-none absolute -translate-x-0.5 -translate-y-0.5 transition-all duration-150"
				>
					<svg viewBox="0 0 18 18" className="size-3.5 drop-shadow">
						<path d="M2.5 1.8L14.8 9.2L9.4 10.4L7.1 15.6L2.5 1.8Z" className="fill-foreground stroke-background" strokeWidth="1.4" strokeLinejoin="round" />
					</svg>
				</span>
			) : null}
		</div>
	);
}

function DiffStage({ preview, hasChips }: { preview: Extract<SessionPreview, { kind: "diff" }>; hasChips?: boolean }) {
	return (
		<div className={cn("flex size-full flex-col overflow-hidden bg-muted/70 px-2 py-1.5 font-mono text-[9.5px] leading-[1.45]", hasChips && "pt-7")}>
			<div className="mb-1 flex shrink-0 items-center justify-between gap-2 border-b border-line-soft pb-1 text-[9px] text-faint">
				<span className="min-w-0 truncate">{preview.file}</span>
				{preview.added > 0 || preview.removed > 0 ? (
					<span className="flex shrink-0 items-center gap-1 tabular-nums">
						{preview.added > 0 ? <span className="text-add">+{preview.added}</span> : null}
						{preview.removed > 0 ? <span className="text-del">−{preview.removed}</span> : null}
					</span>
				) : null}
			</div>
			<div className="flex min-h-0 flex-1 flex-col gap-px overflow-hidden">
				{preview.lines.map((line, i) => (
					<div
						key={i}
						className={cn(
							"truncate rounded-[2px] px-1 whitespace-pre",
							line.op === "+" && "bg-add/14 text-add",
							line.op === "-" && "bg-del/14 text-del",
							line.op === " " && "text-muted-foreground",
						)}
					>
						{line.op === " " ? `  ${line.text}` : `${line.op} ${line.text}`}
					</div>
				))}
			</div>
		</div>
	);
}

function TerminalStage({ preview, hasChips }: { preview: Extract<SessionPreview, { kind: "terminal" }>; hasChips?: boolean }) {
	return (
		<div className={cn("flex size-full flex-col gap-0.5 overflow-hidden bg-(--term-bg) px-2.5 py-2 font-mono text-[9.5px] leading-[1.48] text-(--term-fg)", hasChips && "pt-7")}>
			<div className="mb-0.5 truncate text-(--term-15)">
				<span className="me-1 text-(--term-8)">$</span>
				{preview.command}
			</div>
			{preview.lines.map((line, i) => (
				<div
					key={i}
					className={cn(
						"truncate",
						line.tone === "ok" && "text-(--term-2)",
						line.tone === "fail" && "text-(--term-1)",
						line.tone === "warn" && "text-(--term-3)",
						line.tone === "dim" && "text-(--term-8)",
					)}
				>
					{line.text}
				</div>
			))}
		</div>
	);
}

function ActivityStage({ preview, hasChips }: { preview: Extract<SessionPreview, { kind: "activity" }>; hasChips?: boolean }) {
	return (
		<div className={cn("flex size-full flex-col justify-center gap-1 overflow-hidden bg-muted/70 px-2.5 py-2 font-mono text-[9.5px] leading-snug", hasChips && "pt-7")}>
			{preview.items.map((item, i) => (
				<div key={i} className="flex min-w-0 items-center gap-1.5">
					{item.status === "run" ? (
						<span aria-hidden className="size-1.5 shrink-0 rounded-full bg-info motion-safe:animate-pulse" />
					) : item.status === "fail" ? (
						<XIcon className="size-2.5 shrink-0 text-destructive" />
					) : (
						<CheckIcon className="size-2.5 shrink-0 text-add" />
					)}
					<span className={cn("shrink-0", item.status === "run" ? "font-medium text-info" : item.status === "fail" ? "text-destructive" : "text-foreground")}>
						{item.tool}
					</span>
					{item.subject ? <span className="min-w-0 flex-1 truncate text-faint">{item.subject}</span> : null}
				</div>
			))}
		</div>
	);
}

const SIGIL_TONE_CLASS: Record<SessionSigilTone, string> = {
	brand: "text-primary",
	info: "text-info",
	merged: "text-merged",
	plan: "text-(--plan)",
	muted: "text-muted-foreground",
};

/** Deterministic 3×3 geometric micro-sigil rendered inline in the card footer and subtly watermarked on text cards. */
function SessionSigil({ bits, tone, size = 12, className }: { bits: number; tone: SessionSigilTone; size?: number; className?: string }) {
	return (
		<svg aria-hidden width={size} height={size} viewBox="0 0 12 12" className={cn("shrink-0", SIGIL_TONE_CLASS[tone], className)}>
			{Array.from({ length: 9 }, (_, i) => {
				if (((bits >>> i) & 1) === 0) return null;
				const row = Math.floor(i / 3);
				const col = i % 3;
				const isEdge = (row === 1) !== (col === 1);
				return (
					<rect
						key={i}
						x={1 + col * 3.5}
						y={1 + row * 3.5}
						width="3"
						height="3"
						rx="0.7"
						fill="currentColor"
						opacity={isEdge ? 0.58 : 1}
					/>
				);
			})}
		</svg>
	);
}

/** Lazy visibility hook so offscreen impression tiles never fetch bundles or mount iframes. */
function useInView(ref: RefObject<Element | null>): boolean {
	const [visible, setVisible] = useState(() => typeof IntersectionObserver === "undefined");
	useEffect(() => {
		if (visible || typeof IntersectionObserver === "undefined") return;
		const el = ref.current;
		if (!el) return;
		const obs = new IntersectionObserver(
			(entries) => {
				if (entries.some((e) => e.isIntersecting)) {
					setVisible(true);
					obs.disconnect();
				}
			},
			{ rootMargin: "120px" },
		);
		obs.observe(el);
		return () => obs.disconnect();
	}, [ref, visible]);
	return visible;
}

const MAX_CANVAS_THUMB_CACHE = 24;
const canvasThumbCache = new Map<string, { html: string; width: number; height: number }>();

function setCanvasThumbCache(key: string, val: { html: string; width: number; height: number }) {
	if (canvasThumbCache.has(key)) canvasThumbCache.delete(key);
	canvasThumbCache.set(key, val);
	if (canvasThumbCache.size > MAX_CANVAS_THUMB_CACHE) {
		const oldest = canvasThumbCache.keys().next().value;
		if (oldest !== undefined) canvasThumbCache.delete(oldest);
	}
}

/** Static sandboxed miniature preview of a Canvas playground (`stripScripts: true`, bounded cache). */
function CanvasThumbnailTile({
	agent,
	session,
	tile,
}: {
	agent: string;
	session: string;
	tile: Extract<ImpressionTile, { kind: "canvas" }>;
}) {
	const boxRef = useRef<HTMLDivElement | null>(null);
	const inView = useInView(boxRef);
	const cacheKey = `${agent}\0${session}\0${tile.id}\0${tile.version ?? 0}`;
	const [docHtml, setDocHtml] = useState<{ html: string; width: number; height: number } | undefined>(() => canvasThumbCache.get(cacheKey));
	const [rendered, setRendered] = useState(false);
	const [measured, setMeasured] = useState<{ w: number; h: number }>({ w: 140, h: 120 });
	const iframeRef = useRef<HTMLIFrameElement | null>(null);

	useEffect(() => {
		const el = boxRef.current;
		if (!el || typeof ResizeObserver === "undefined") return;
		const sync = () => {
			const r = el.getBoundingClientRect();
			if (r.width > 0 && r.height > 0) setMeasured({ w: Math.round(r.width), h: Math.round(r.height) });
		};
		sync();
		const obs = new ResizeObserver(sync);
		obs.observe(el);
		return () => obs.disconnect();
	}, []);

	useEffect(() => {
		if (tile.previewSrc || !inView) return;
		const hit = canvasThumbCache.get(cacheKey);
		if (hit) {
			setDocHtml(hit);
			return;
		}
		let cancelled = false;
		void api
			.canvasDoc(agent, session, tile.id)
			.then((res) => {
				if (cancelled || !res.doc?.html) return;
				const inst = instrumentHtml(res.doc.html, { baseFile: "index.html", stripScripts: true });
				const built = { html: inst.html, width: inst.meta.width ?? 960, height: inst.meta.height ?? 640 };
				setCanvasThumbCache(cacheKey, built);
				setDocHtml(built);
			})
			.catch(() => undefined);
		return () => {
			cancelled = true;
		};
	}, [agent, session, tile.id, tile.previewSrc, cacheKey, inView]);

	useEffect(() => {
		if (tile.previewSrc || !docHtml) return;
		const iframe = iframeRef.current;
		if (!iframe) return;
		let port: MessagePort | null = null;
		let closed = false;
		const onMessage = (e: MessageEvent) => {
			if (closed || e.source !== iframe.contentWindow) return;
			if (!e.data || typeof e.data !== "object" || e.data.type !== "booted") return;
			const ch = new MessageChannel();
			port = ch.port1;
			port.onmessage = (pe: MessageEvent) => {
				if (closed || !pe.data || typeof pe.data !== "object") return;
				if (pe.data.type === "port-ready") {
					port?.postMessage({ type: "render", file: "index.html", html: docHtml.html, assets: {}, mode: "preview" });
				} else if (pe.data.type === "rendered") {
					setRendered(true);
				}
			};
			port.start();
			iframe.contentWindow?.postMessage({ type: "init-port" }, "*", [ch.port2]);
		};
		window.addEventListener("message", onMessage);
		return () => {
			closed = true;
			window.removeEventListener("message", onMessage);
			if (port) {
				port.onmessage = null;
				port.close();
			}
		};
	}, [tile.previewSrc, docHtml]);

	if (tile.previewSrc) {
		return (
			<div ref={boxRef} className="relative size-full overflow-hidden bg-muted/60">
				<img src={tile.previewSrc} alt={tile.title} loading="lazy" decoding="async" className="size-full object-cover object-top" />
				<span className="pointer-events-none absolute right-1 bottom-1 left-1 truncate rounded-sm bg-background/75 px-1 py-0.5 font-mono text-[8.5px] text-muted-foreground backdrop-blur-xs">
					{tile.title}
				</span>
			</div>
		);
	}

	const scale = docHtml ? Math.max(measured.w / docHtml.width, measured.h / docHtml.height) : 0.2;

	return (
		<div ref={boxRef} className="relative size-full overflow-hidden bg-muted/70">
			{docHtml ? (
				<iframe
					ref={iframeRef}
					src="design.html"
					sandbox="allow-scripts"
					title={`${tile.title} preview`}
					tabIndex={-1}
					aria-hidden
					style={{
						width: docHtml.width,
						height: docHtml.height,
						transform: `scale(${scale})`,
						transformOrigin: "top left",
					}}
					className={cn("pointer-events-none absolute top-0 left-0 border-0 transition-opacity duration-150", rendered ? "opacity-100" : "opacity-0")}
				/>
			) : null}
			{!rendered ? (
				<div className="flex size-full flex-col items-start justify-between p-2 text-muted-foreground">
					<FrameIcon className="size-3.5 text-info" />
					<div className="flex min-w-0 w-full flex-col gap-0.5">
						<span className="truncate text-[10px] font-medium text-foreground">{tile.title}</span>
						{tile.version ? <span className="font-mono text-[8.5px] text-faint">v{tile.version}</span> : null}
					</div>
				</div>
			) : (
				<span className="pointer-events-none absolute right-1 bottom-1 left-1 truncate rounded-sm bg-background/75 px-1 py-0.5 font-mono text-[8.5px] text-muted-foreground backdrop-blur-xs">
					{tile.title}
				</span>
			)}
		</div>
	);
}

function ImageImpressionTile({ tile }: { tile: Extract<ImpressionTile, { kind: "image" }> }) {
	const [failed, setFailed] = useState(false);
	const rawUrl =
		tile.previewSrc ??
		(tile.imageKind === "tool" && tile.id
			? media.tool(tile.id)
			: tile.imageKind === "task" && tile.taskId !== undefined && tile.index !== undefined
				? media.task(tile.taskId, tile.index)
				: tile.imageKind === "artifact" && tile.id
					? media.artifact(tile.id, true)
					: tile.imageKind === "share" && tile.id
						? media.share(tile.id)
						: undefined);

	const src = rawUrl ? (tile.previewSrc ? rawUrl : mediaVariant(rawUrl, 320)) : undefined;
	const srcSet = rawUrl && !tile.previewSrc ? mediaSrcSet(rawUrl) : undefined;

	if (!src || failed) {
		return (
			<div className="flex size-full items-center justify-center bg-muted/60 text-faint">
				<ImageIcon className="size-4" />
			</div>
		);
	}

	return (
		<img
			src={src}
			srcSet={srcSet}
			sizes="180px"
			alt={tile.label || "Session image"}
			loading="lazy"
			decoding="async"
			onError={() => setFailed(true)}
			className="size-full object-cover"
		/>
	);
}

function DesignImpressionTile({
	agent,
	session,
	tile,
}: {
	agent: string;
	session: string;
	tile: Extract<ImpressionTile, { kind: "design" }>;
}) {
	const boxRef = useRef<HTMLDivElement | null>(null);
	const inView = useInView(boxRef);
	return (
		<div ref={boxRef} className="size-full">
			{inView || tile.previewSrc ? (
				<DesignFrameThumbnail
					agent={agent}
					session={session}
					workspace={tile.workspace}
					scope={tile.scope}
					file={tile.file}
					title={tile.title}
					frameKind={tile.frameKind}
					version={tile.version}
					previewSrc={tile.previewSrc}
					fit="smart"
				/>
			) : (
				<div className="flex size-full items-center justify-center bg-muted/50 text-faint">
					<LayoutTemplateIcon className="size-4" />
				</div>
			)}
		</div>
	);
}

/** Adaptive 1 / 2 / 3-bento / 2×2 contact-sheet impression grid for Design, Canvas, and session images. */
function ImpressionsStage({
	preview,
	agent,
	session,
}: {
	preview: Extract<SessionPreview, { kind: "impressions" }>;
	agent: string;
	session: string;
}) {
	const tiles = preview.items.slice(0, 4);
	const count = tiles.length;
	const overflow = Math.max(0, preview.total - count);

	if (count === 1) {
		const tile = tiles[0];
		return (
			<div className="relative size-full overflow-hidden bg-muted/50">
				{tile.kind === "design" ? (
					<DesignImpressionTile agent={agent} session={session} tile={tile} />
				) : tile.kind === "canvas" ? (
					<CanvasThumbnailTile agent={agent} session={session} tile={tile} />
				) : (
					<ImageImpressionTile tile={tile} />
				)}
			</div>
		);
	}

	const gridClass =
		count === 2
			? "grid-cols-2"
			: count === 3
				? "grid-cols-[1.35fr_1fr] grid-rows-2"
				: "grid-cols-2 grid-rows-2";

	return (
		<div className={cn("grid size-full gap-0.5 bg-background/70 p-0.5", gridClass)}>
			{tiles.map((tile, idx) => {
				const isLast = idx === count - 1;
				return (
					<div
						key={idx}
						className={cn(
							"relative min-h-0 min-w-0 overflow-hidden rounded-[4px] border border-line-soft/80 bg-muted/60",
							count === 3 && idx === 0 && "row-span-2",
						)}
					>
						{tile.kind === "design" ? (
							<DesignImpressionTile agent={agent} session={session} tile={tile} />
						) : tile.kind === "canvas" ? (
							<CanvasThumbnailTile agent={agent} session={session} tile={tile} />
						) : (
							<ImageImpressionTile tile={tile} />
						)}
						{isLast && overflow > 0 ? (
							<span className="pointer-events-none absolute inset-0 flex items-center justify-center bg-background/65 text-xs font-semibold text-foreground tabular-nums backdrop-blur-[1px]">
								+{overflow}
							</span>
						) : null}
					</div>
				);
			})}
		</div>
	);
}

/** Settled Code / PR / Worktree signature stage (PR badge, proportional diff bar, touched files or mini diff). */
function CodeStage({ preview, hasChips }: { preview: Extract<SessionPreview, { kind: "code" }>; hasChips?: boolean }) {
	const added = preview.added ?? 0;
	const removed = preview.removed ?? 0;
	const totalDelta = added + removed;
	const addPct = totalDelta > 0 ? Math.max(8, Math.round((added / totalDelta) * 100)) : 0;
	const delPct = totalDelta > 0 ? Math.max(0, 100 - addPct) : 0;

	const prPill = preview.pr
		? preview.pr.state === "merged"
			? { label: "Merged", cls: "border-merged/30 bg-merged/12 text-merged" }
			: preview.pr.state === "open"
				? { label: preview.pr.ci === "pass" ? "Open · CI ✓" : preview.pr.ci === "fail" ? "Open · CI ✗" : "Open", cls: preview.pr.ci === "fail" ? "border-destructive/30 bg-destructive/12 text-destructive" : "border-add/30 bg-add/12 text-add" }
				: preview.pr.state === "draft"
					? { label: "Draft", cls: "border-border bg-secondary/70 text-muted-foreground" }
					: { label: "Closed", cls: "border-border bg-secondary/60 text-faint" }
		: undefined;

	return (
		<div className={cn("flex size-full flex-col justify-between gap-1.5 overflow-hidden bg-muted/70 px-2.5 py-2", hasChips && !preview.pr && "pt-7")}>
			<div className="flex min-w-0 items-center justify-between gap-2">
				{preview.pr ? (
					<span className="inline-flex min-w-0 items-center gap-1 font-mono text-[11px] font-semibold text-foreground tabular-nums">
						{preview.pr.state === "merged" ? (
							<GitMergeIcon className="size-3 shrink-0 text-merged" />
						) : (
							<GitPullRequestIcon className="size-3 shrink-0 text-add" />
						)}
						<span className="truncate">PR #{preview.pr.number}</span>
					</span>
				) : (
					<span className="inline-flex min-w-0 items-center gap-1 font-mono text-[10px] font-medium text-foreground">
						<GitBranchIcon className="size-3 shrink-0 text-faint" />
						<span className="truncate">{preview.branch || preview.repo || "code"}</span>
					</span>
				)}
				{prPill ? (
					<span className={cn("inline-flex h-4.5 shrink-0 items-center rounded-full border px-1.5 text-[9.5px] font-medium leading-none", prPill.cls)}>
						{prPill.label}
					</span>
				) : null}
			</div>

			{totalDelta > 0 ? (
				<div className="flex items-center gap-1.5 font-mono text-[9.5px] tabular-nums">
					{added > 0 ? <span className="text-add">+{added}</span> : null}
					{removed > 0 ? <span className="text-del">−{removed}</span> : null}
					<div className="flex h-1 flex-1 gap-px overflow-hidden rounded-full bg-border/60">
						{added > 0 ? <span style={{ width: `${addPct}%` }} className="h-full bg-add" /> : null}
						{removed > 0 ? <span style={{ width: `${delPct}%` }} className="h-full bg-del" /> : null}
					</div>
				</div>
			) : null}

			{preview.files && preview.files.length > 0 ? (
				<div className="flex min-h-0 flex-1 flex-col justify-center gap-0.5 font-mono text-[9.5px]">
					{preview.files.slice(0, 3).map((f, i) => (
						<div key={i} className="flex min-w-0 items-center justify-between gap-2 text-muted-foreground">
							<span className="min-w-0 flex-1 truncate">{f.path}</span>
							{f.added || f.removed ? (
								<span className="shrink-0 text-[9px] text-faint tabular-nums">
									{f.added ? `+${f.added}` : ""}
									{f.added && f.removed ? " " : ""}
									{f.removed ? `−${f.removed}` : ""}
								</span>
							) : null}
						</div>
					))}
				</div>
			) : preview.diff && preview.diff.length > 0 ? (
				<div className="flex min-h-0 flex-1 flex-col justify-center gap-px overflow-hidden font-mono text-[9px] leading-[1.45]">
					{preview.diff.slice(0, 3).map((line, i) => (
						<div
							key={i}
							className={cn(
								"truncate rounded-[2px] px-1 whitespace-pre",
								line.op === "+" && "bg-add/14 text-add",
								line.op === "-" && "bg-del/14 text-del",
								line.op === " " && "text-muted-foreground",
							)}
						>
							{line.op === " " ? `  ${line.text}` : `${line.op} ${line.text}`}
						</div>
					))}
				</div>
			) : preview.summary ? (
				<p className="line-clamp-2 text-[10px] leading-snug text-muted-foreground">{preview.summary}</p>
			) : null}

			{preview.branch || preview.dirty ? (
				<div className="flex items-center justify-between gap-2 font-mono text-[9px] text-faint">
					<span className="min-w-0 truncate">{preview.branch ? `⎇ ${preview.branch}` : preview.repo}</span>
					{preview.dirty ? <span className="shrink-0 tabular-nums">{preview.dirty} modified</span> : null}
				</div>
			) : null}
		</div>
	);
}

function siteMonogram(host: string): string {
	if (/reddit\.com$/i.test(host)) return "r/";
	if (/^(?:x|twitter)\.com$/i.test(host)) return "X";
	if (/ycombinator\.com$/i.test(host)) return "Y";
	if (/github\.com$/i.test(host)) return "GH";
	return host.slice(0, 1).toUpperCase();
}

/** Settled Web / Chrome signature showing recent visited domains + concise outcome note. */
function WebStage({ preview, hasChips }: { preview: Extract<SessionPreview, { kind: "web" }>; hasChips?: boolean }) {
	return (
		<div className={cn("flex size-full flex-col justify-between gap-1.5 overflow-hidden bg-muted/70 px-2.5 py-2", hasChips && "pt-7")}>
			<div className="flex flex-col gap-1">
				{preview.sites.slice(0, 3).map((site, i) => (
					<div key={i} className="flex min-w-0 items-center gap-1.5 rounded-[4px] border border-line-soft bg-secondary/75 px-1.5 py-1 text-[10px]">
						<span className="flex size-3.5 shrink-0 items-center justify-center rounded-[3px] border border-border bg-card font-mono text-[8px] font-semibold text-info">
							{siteMonogram(site.host)}
						</span>
						<span className="shrink-0 font-medium text-foreground">{site.host}</span>
						{site.path ? <span className="min-w-0 flex-1 truncate font-mono text-[9px] text-faint">{site.path}</span> : null}
					</div>
				))}
			</div>
			{preview.summary ? <p className="line-clamp-2 text-[9.5px] leading-snug text-muted-foreground">{preview.summary}</p> : null}
		</div>
	);
}

/** Settled Ops / Terminal receipt stage with optional headline metric + compact command summary. */
function OpsStage({ preview, hasChips }: { preview: Extract<SessionPreview, { kind: "ops" }>; hasChips?: boolean }) {
	return (
		<div className={cn("flex size-full flex-col justify-between gap-1 overflow-hidden bg-(--term-bg) px-2.5 py-2 font-mono text-[9.5px] leading-[1.45] text-(--term-fg)", hasChips && "pt-7")}>
			{preview.metric ? (
				<div className="flex items-baseline gap-1.5 font-sans">
					<span className="text-[17px] leading-none font-semibold tracking-tight text-add tabular-nums">{preview.metric.value}</span>
					{preview.metric.unit ? <span className="text-[10.5px] text-muted-foreground">{preview.metric.unit}</span> : null}
				</div>
			) : null}
			<div className="flex flex-col gap-0.5 overflow-hidden">
				{preview.command ? (
					<div className="truncate text-(--term-15)">
						<span className="me-1 text-(--term-8)">$</span>
						{preview.command}
					</div>
				) : null}
				{preview.lines.slice(0, preview.metric ? 2 : 4).map((line, i) => (
					<div
						key={i}
						className={cn(
							"truncate",
							line.tone === "ok" && "text-(--term-2)",
							line.tone === "fail" && "text-(--term-1)",
							line.tone === "warn" && "text-(--term-3)",
							line.tone === "dim" && "text-(--term-8)",
						)}
					>
						{line.text}
					</div>
				))}
			</div>
		</div>
	);
}

function ChatStage({ preview, hasChips, identity }: { preview: Extract<SessionPreview, { kind: "chat" }>; hasChips?: boolean; identity?: SessionIdentity }) {
	return (
		<div className={cn("relative flex size-full flex-col justify-between gap-1.5 overflow-hidden bg-muted/65 px-2.5 py-2", hasChips && "pt-7")}>
			{!preview.live && identity ? (
				<SessionSigil bits={identity.bits} tone={identity.tone} size={76} className="pointer-events-none absolute -right-2 -bottom-2.5 opacity-[0.07]" />
			) : null}
			<p className={cn("relative line-clamp-4 text-[10.5px] leading-snug", preview.live ? "text-foreground" : "text-muted-foreground")}>{preview.text}</p>
			{preview.footer ? (
				<span className={cn("relative truncate font-mono text-[9px]", preview.live ? "text-info" : "text-faint")}>{preview.footer}</span>
			) : null}
		</div>
	);
}

function SurfaceIcon({ s }: { s: SessionSurface }) {
	const c = cn(
		"size-2.5 shrink-0",
		s.kind === "outside" ? "text-warn-ink" : s.active ? "text-info" : "text-muted-foreground",
	);
	switch (s.kind) {
		case "share":
			return <RadioIcon className={c} />;
		case "browser":
			return <GlobeIcon className={c} />;
		case "terminal":
			return <SquareTerminalIcon className={c} />;
		case "design":
			return <LayoutTemplateIcon className={c} />;
		case "canvas":
			return <FrameIcon className={c} />;
		case "computer":
			return <AppWindowIcon className={c} />;
		case "swarm":
			return <LayersIcon className={c} />;
		case "outside":
			return <ShieldAlertIcon className={c} />;
		case "images":
			return <ImageIcon className={c} />;
	}
}

const MAX_STAGE_CHIPS = 4;

function StageChips({ badge, surfaces }: { badge?: SessionCardData["badge"]; surfaces?: readonly SessionSurface[] }) {
	const list = surfaces ?? [];
	const hasBadge = Boolean(badge);
	if (!hasBadge && !list.length) return null;

	// Always keep a warn/bad badge first (e.g. Approval); show up to MAX_STAGE_CHIPS chips total + overflow pill.
	const maxSurfaces = Math.max(0, MAX_STAGE_CHIPS - (hasBadge ? 1 : 0));
	const visibleSurfaces = list.slice(0, maxSurfaces);
	const hiddenSurfaces = list.slice(maxSurfaces);

	const chipBase =
		"pointer-events-auto inline-flex h-5 items-center gap-1 rounded-md border border-border/75 bg-popover/90 px-1.5 text-[10px] font-medium leading-none shadow-xs backdrop-blur-xs";

	return (
		<div className="pointer-events-none absolute top-1.5 right-1.5 z-10 flex max-w-[calc(100%-0.75rem)] flex-wrap justify-end gap-1">
			{badge ? (
				<span
					className={cn(
						chipBase,
						badge.tone === "warn" && "text-warn-ink",
						badge.tone === "bad" && "text-destructive",
						badge.tone === "good" && "text-add",
						badge.tone === "info" && "text-info",
						(!badge.tone || badge.tone === "default") && "text-foreground",
					)}
				>
					{badge.label}
				</span>
			) : null}
			{visibleSurfaces.map((sf) => (
				<HoverTooltip key={sf.kind}>
					<TooltipTrigger
						render={
							<span
								className={cn(
									chipBase,
									sf.kind === "outside" ? "text-warn-ink" : sf.active ? "text-foreground" : "text-muted-foreground",
								)}
							>
								<SurfaceIcon s={sf} />
								<span className="tabular-nums">{sf.label}</span>
							</span>
						}
					/>
					<TooltipContent side="top">{sf.title ?? sf.label}</TooltipContent>
				</HoverTooltip>
			))}
			{hiddenSurfaces.length > 0 ? (
				<HoverTooltip>
					<TooltipTrigger
						render={
							<span className={cn(chipBase, "text-muted-foreground tabular-nums")}>
								+{hiddenSurfaces.length}
							</span>
						}
					/>
					<TooltipContent side="top">{hiddenSurfaces.map((s) => s.title ?? s.label).join(" · ")}</TooltipContent>
				</HoverTooltip>
			) : null}
		</div>
	);
}

// ---- Card & Grid ------------------------------------------------------------------------------

const SEGMENT_CLASS: Record<SessionSegmentTone, string> = {
	done: "bg-primary",
	active: "bg-info motion-safe:animate-pulse",
	warn: "bg-warn",
	bad: "bg-destructive",
	empty: "bg-border/75",
};

const STATUS_TONE_CLASS = {
	default: "text-muted-foreground",
	info: "text-info",
	warn: "text-warn-ink",
	bad: "text-destructive",
	good: "text-add",
} as const;

const SessionCard = memo(function SessionCard({
	card,
	selected,
	now,
	frameTick,
	staticPreviewSrc,
	onSelect,
	onOpen,
	onApprove,
}: {
	card: SessionCardData;
	selected: boolean;
	now: number;
	frameTick: number;
	staticPreviewSrc?: string;
	onSelect: () => void;
	onOpen: () => void;
	onApprove?: () => void;
}) {
	const elapsed = card.startedAt !== undefined ? Math.max(0, now - card.startedAt) : card.elapsedMs;
	const hasChips = Boolean(card.badge || card.surfaces?.length);

	return (
		<article
			data-slot="session-card"
			data-session-key={card.key}
			data-selected={selected ? "" : undefined}
			data-category={card.category}
			role="button"
			tabIndex={0}
			onClick={onSelect}
			onDoubleClick={onOpen}
			onKeyDown={(e) => {
				if (e.key === "Enter") {
					e.preventDefault();
					onOpen();
				} else if (e.key === " ") {
					e.preventDefault();
					onSelect();
				}
			}}
			className={cn(
				"group/session flex min-w-0 cursor-pointer flex-col gap-2 rounded-lg border border-line-soft bg-card p-2 text-start transition-colors outline-none",
				"hover:bg-secondary focus-visible:bg-active-fill",
				selected && "border-border bg-active-fill hover:bg-active-fill",
			)}
		>
			{/* 16:10 live preview stage */}
			<div className="relative aspect-16/10 w-full overflow-hidden rounded-md border border-line-soft bg-muted/60">
				{card.preview.kind === "browser" ? (
					<BrowserStage preview={card.preview} agent={card.agent} session={card.session} frameTick={frameTick} staticSrc={staticPreviewSrc} hasChips={hasChips} />
				) : card.preview.kind === "computer" ? (
					<ComputerStage preview={card.preview} agent={card.agent} session={card.session} frameTick={frameTick} staticSrc={staticPreviewSrc} />
				) : card.preview.kind === "design" ? (
					<DesignFrameThumbnail
						agent={card.agent}
						session={card.session}
						workspace={card.preview.workspace}
						scope={card.preview.scope}
						file={card.preview.file}
						title={card.preview.title}
						frameKind={card.preview.frameKind}
						version={card.preview.version}
						previewSrc={staticPreviewSrc}
						fit="smart"
					/>
				) : card.preview.kind === "impressions" ? (
					<ImpressionsStage preview={card.preview} agent={card.agent} session={card.session} />
				) : card.preview.kind === "code" ? (
					<CodeStage preview={card.preview} hasChips={hasChips} />
				) : card.preview.kind === "web" ? (
					<WebStage preview={card.preview} hasChips={hasChips} />
				) : card.preview.kind === "ops" ? (
					<OpsStage preview={card.preview} hasChips={hasChips} />
				) : card.preview.kind === "diff" ? (
					<DiffStage preview={card.preview} hasChips={hasChips} />
				) : card.preview.kind === "terminal" ? (
					<TerminalStage preview={card.preview} hasChips={hasChips} />
				) : card.preview.kind === "activity" ? (
					<ActivityStage preview={card.preview} hasChips={hasChips} />
				) : (
					<ChatStage preview={card.preview} hasChips={hasChips} identity={card.identity} />
				)}

				<StageChips badge={card.badge} surfaces={card.surfaces} />

				{/* Quick open button on hover */}
				<div className="pointer-events-none absolute right-1.5 bottom-1.5 flex items-center gap-1 opacity-0 transition-opacity group-focus-within/session:pointer-events-auto group-focus-within/session:opacity-100 group-hover/session:pointer-events-auto group-hover/session:opacity-100">
					{card.ask && onApprove ? (
						<Button
							size="xs"
							data-action="allow"
							className="h-5.5 px-2 text-[11px]"
							onClick={(e) => {
								e.stopPropagation();
								onApprove();
							}}
						>
							Answer
						</Button>
					) : null}
					<HoverTooltip>
						<TooltipTrigger
							render={
								<Button
									variant="secondary"
									size="icon-xs"
									className="size-5.5 border border-border/70 bg-popover/90"
									aria-label={`Open ${card.title}`}
									onClick={(e) => {
										e.stopPropagation();
										onOpen();
									}}
								/>
							}
						>
							<ArrowUpRightIcon className="size-3" />
						</TooltipTrigger>
						<TooltipContent side="top">Open conversation</TooltipContent>
					</HoverTooltip>
				</div>
			</div>

			{/* Title, agent tag, status, elapsed */}
			<div className="flex min-w-0 flex-col gap-0.5 px-0.5">
				<div className="flex min-w-0 items-center gap-1.5">
					<span className="min-w-0 flex-1 truncate text-xs font-medium text-foreground" title={card.title}>
						{card.title}
					</span>
					<span className="inline-flex shrink-0 items-center gap-1 text-[10.5px] text-faint">
						<AgentAvatar agent={{ id: card.agent, color: card.agentColor, initials: card.agentInitials, main: card.agentMain }} size="xs" />
						<span className="max-w-18 truncate">{agentName(card.agent)}</span>
					</span>
				</div>
				<div className="flex min-w-0 items-center justify-between gap-2 text-[11.5px]">
					<span className={cn("min-w-0 truncate", STATUS_TONE_CLASS[card.statusTone])} title={card.statusText}>
						{card.statusText}
					</span>
					{elapsed !== undefined ? (
						<span className="shrink-0 text-[11px] text-faint tabular-nums">{formatElapsed(elapsed)}</span>
					) : card.lastAt > 0 ? (
						<span className="shrink-0 text-[11px] text-faint tabular-nums">{ago(card.lastAt, now)}</span>
					) : null}
				</div>
			</div>

			{/* Active/multi-step cards show the segmented completion bar; settled idle cards show their unique sigil + short ID */}
			{card.showSegments !== false ? (
				<div data-slot="session-segments" aria-hidden className="flex h-1 w-full gap-0.5 px-0.5">
					{card.segments.map((tone, i) => (
						<span key={i} className={cn("flex-1 rounded-full transition-colors", SEGMENT_CLASS[tone])} />
					))}
				</div>
			) : card.identity ? (
				<div data-slot="session-identity" className="flex items-center justify-between gap-2 border-t border-line-soft px-0.5 pt-1 text-[10px] text-faint">
					<span className="inline-flex shrink-0 items-center gap-1.5 font-mono text-[9.5px] tracking-wider">
						<SessionSigil bits={card.identity.bits} tone={card.identity.tone} />
						<span>{card.identity.code}</span>
					</span>
					{card.identity.kindLabel ? <span className="min-w-0 truncate">{card.identity.kindLabel}</span> : null}
				</div>
			) : null}
		</article>
	);
});

const OVERVIEW_FILTER_KEY = "pine.views.overview.filter";
const OVERVIEW_AGENT_KEY = "pine.views.overview.agent";
const VALID_FILTERS = new Set<SessionFilter>(["all", "active", "needs", "done"]);

function loadSessionFilter(): SessionFilter {
	try {
		const raw = localStorage.getItem(OVERVIEW_FILTER_KEY) as SessionFilter | null;
		return raw && VALID_FILTERS.has(raw) ? raw : "all";
	} catch {
		return "all";
	}
}

function loadAgentFilter(): string {
	try {
		return localStorage.getItem(OVERVIEW_AGENT_KEY) || "all";
	} catch {
		return "all";
	}
}

export interface SessionsGridProps {
	cards: ReadonlyArray<SessionCardData>;
	stats: SessionsStats;
	agents: ReadonlyArray<{ id: string; color?: string; initials?: string; main?: boolean }>;
	filter?: SessionFilter;
	onFilterChange?: (filter: SessionFilter) => void;
	agentFilter?: string;
	onAgentFilterChange?: (agent: string) => void;
	selectedKey?: string;
	loading?: boolean;
	now?: number;
	frameTick?: number;
	staticPreviewSrcs?: Readonly<Record<string, string>>;
	onSelect: (card: SessionCardData) => void;
	onOpen: (card: SessionCardData) => void;
	onApprove?: (card: SessionCardData) => void;
}

/** Presentational Sessions View grid — used live in `ViewPanel` and in Storybook stories. */
export function SessionsGrid({
	cards,
	stats,
	agents,
	filter: controlledFilter,
	onFilterChange,
	agentFilter: controlledAgentFilter,
	onAgentFilterChange,
	selectedKey,
	loading = false,
	now = Date.now(),
	frameTick = 0,
	staticPreviewSrcs,
	onSelect,
	onOpen,
	onApprove,
}: SessionsGridProps) {
	const [localFilter, setLocalFilter] = useState<SessionFilter>("all");
	const [localAgentFilter, setLocalAgentFilter] = useState<string>("all");
	const filter = controlledFilter ?? localFilter;
	const rawAgentFilter = controlledAgentFilter ?? localAgentFilter;
	const agentFilter = rawAgentFilter !== "all" && agents.length > 0 && !agents.some((a) => a.id === rawAgentFilter) ? "all" : rawAgentFilter;
	const setFilter = (next: SessionFilter) => {
		if (onFilterChange) onFilterChange(next);
		else setLocalFilter(next);
	};
	const setAgentFilter = (next: string) => {
		if (onAgentFilterChange) onAgentFilterChange(next);
		else setLocalAgentFilter(next);
	};

	const visible = useMemo(() => {
		return cards.filter((c) => {
			if (agentFilter !== "all" && c.agent !== agentFilter) return false;
			if (filter === "active") return c.running;
			if (filter === "needs") return c.category === "needs";
			if (filter === "done") return c.category === "done";
			return true;
		});
	}, [cards, filter, agentFilter]);

	const activeCards = useMemo(() => visible.filter((c) => c.category !== "done"), [visible]);
	const recentCards = useMemo(() => visible.filter((c) => c.category === "done"), [visible]);
	const splitGroups = filter === "all" && activeCards.length > 0 && recentCards.length > 0;

	const agentOptions = useMemo(
		() => [{ value: "all", label: "All agents" }, ...agents.map((a) => ({ value: a.id, label: agentName(a.id) }))],
		[agents],
	);
	const pickedAgent = agentFilter === "all" ? undefined : agents.find((a) => a.id === agentFilter);

	return (
		<div data-slot="sessions-view" className="@container flex size-full min-h-0 flex-col bg-background">
			{/* Sub-bar: filters, agent selector, quiet live counters */}
			<div className="flex min-h-9 shrink-0 flex-wrap items-center gap-2 border-b border-line-soft px-3 py-1.5">
				<ToggleGroup
					size="sm"
					variant="outline"
					spacing={0}
					aria-label="Filter sessions"
					value={[filter]}
					onValueChange={(next) => next[0] && setFilter(next[0] as SessionFilter)}
				>
					<ToggleGroupItem value="all" className="h-6 gap-1 px-2 text-xs">
						All <span className="text-[10.5px] text-faint tabular-nums">{stats.all}</span>
					</ToggleGroupItem>
					<ToggleGroupItem value="active" className="h-6 gap-1 px-2 text-xs">
						Active <span className="text-[10.5px] text-faint tabular-nums">{stats.active}</span>
					</ToggleGroupItem>
					{stats.needs > 0 || filter === "needs" ? (
						<ToggleGroupItem value="needs" className="h-6 gap-1 px-2 text-xs">
							Needs you <span className="text-[10.5px] text-warn-ink tabular-nums">{stats.needs}</span>
						</ToggleGroupItem>
					) : null}
					<ToggleGroupItem value="done" className="h-6 gap-1 px-2 text-xs">
						Done <span className="text-[10.5px] text-faint tabular-nums">{stats.done}</span>
					</ToggleGroupItem>
				</ToggleGroup>

				{agents.length > 1 ? (
					<Select items={agentOptions} value={agentFilter} onValueChange={(v) => v && setAgentFilter(String(v))}>
						<SelectTrigger size="sm" aria-label="Filter by agent" className="h-6 min-w-0 gap-1.5 px-2 text-xs">
							<SelectValue>
								<span className="flex min-w-0 items-center gap-1.5">
									{pickedAgent ? <AgentAvatar agent={pickedAgent} size="xs" /> : null}
									<span className="truncate">{pickedAgent ? agentName(pickedAgent.id) : "All agents"}</span>
								</span>
							</SelectValue>
						</SelectTrigger>
						<SelectContent alignItemWithTrigger={false} align="start">
							<SelectGroup>
								<SelectItem value="all">All agents</SelectItem>
								{agents.map((a) => (
									<SelectItem key={a.id} value={a.id}>
										<span className="flex items-center gap-1.5">
											<AgentAvatar agent={a} size="xs" />
											<span>{agentName(a.id)}</span>
										</span>
									</SelectItem>
								))}
							</SelectGroup>
						</SelectContent>
					</Select>
				) : null}

				<span className="min-w-0 flex-1" />

				<div className="hidden items-center gap-3 text-xs text-muted-foreground tabular-nums @[520px]:flex">
					<span className="inline-flex items-center gap-1.5">
						<span aria-hidden className="size-1.5 rounded-full bg-primary" />
						<strong className="font-medium text-foreground">{stats.active}</strong> working
					</span>
					{stats.checking > 0 ? (
						<span className="inline-flex items-center gap-1.5">
							<span aria-hidden className="size-1.5 rounded-full bg-info" />
							<strong className="font-medium text-foreground">{stats.checking}</strong> checking
						</span>
					) : null}
					{stats.needs > 0 ? (
						<span className="inline-flex items-center gap-1.5">
							<span aria-hidden className="size-1.5 rounded-full bg-warn" />
							<strong className="font-medium text-foreground">{stats.needs}</strong> needs you
						</span>
					) : null}
					{stats.finishedToday > 0 ? (
						<span>
							<strong className="font-medium text-foreground">{stats.finishedToday}</strong> done today
						</span>
					) : null}
				</div>
			</div>

			{/* Scrollable grid */}
			<ScrollArea className="min-h-0 flex-1 *:data-[slot=scroll-area-viewport]:scroll-fade">
				<div className="flex flex-col gap-4 p-3">
					{loading && !cards.length ? (
						<div data-slot="sessions-view-skeleton" className="grid grid-cols-1 gap-3 @[430px]:grid-cols-2 @[700px]:grid-cols-3 @[1000px]:grid-cols-4">
							{[0, 1, 2, 3, 4, 5].map((i) => (
								<div key={i} className="flex flex-col gap-2 rounded-lg border border-line-soft bg-card p-2">
									<Skeleton className="aspect-16/10 w-full rounded-md" />
									<Skeleton className="h-3.5 w-2/3" />
									<Skeleton className="h-3 w-1/2" />
									<Skeleton className="h-1 w-full rounded-full" />
								</div>
							))}
						</div>
					) : !visible.length ? (
						<Empty className="py-10">
							<EmptyHeader>
								<EmptyMedia variant="icon">
									{filter === "all" ? <LayoutGridIcon /> : <MessageSquareTextIcon />}
								</EmptyMedia>
								<EmptyTitle>{filter === "all" ? "No sessions yet" : `No ${filter === "needs" ? "sessions waiting on you" : `${filter} sessions`}`}</EmptyTitle>
								<EmptyDescription>
									{filter === "all"
										? "Start a conversation or run a task and its live preview will appear here."
										: "Switch back to All to see your other sessions."}
								</EmptyDescription>
							</EmptyHeader>
						</Empty>
					) : splitGroups ? (
						<>
							<section className="flex flex-col gap-2">
								<div className="flex items-center justify-between gap-2 px-0.5 text-xs text-muted-foreground">
									<span className="inline-flex items-center gap-1.5 font-medium">
										<span aria-hidden className="size-1.5 rounded-full bg-primary" />
										Running &amp; waiting · {activeCards.length}
									</span>
									<span className="hidden text-[11px] text-faint @[560px]:inline">Click to inspect · Double-click to open</span>
								</div>
								<div className="grid grid-cols-1 gap-3 @[430px]:grid-cols-2 @[700px]:grid-cols-3 @[1000px]:grid-cols-4">
									{activeCards.map((card) => (
										<SessionCard
											key={card.key}
											card={card}
											selected={selectedKey === card.key}
											now={now}
											frameTick={frameTick}
											staticPreviewSrc={staticPreviewSrcs?.[card.key]}
											onSelect={() => onSelect(card)}
											onOpen={() => onOpen(card)}
											onApprove={onApprove ? () => onApprove(card) : undefined}
										/>
									))}
								</div>
							</section>
							<section className="flex flex-col gap-2">
								<div className="flex items-center justify-between gap-2 px-0.5 text-xs text-muted-foreground">
									<span className="font-medium">Recent · {recentCards.length}</span>
								</div>
								<div className="grid grid-cols-1 gap-3 @[430px]:grid-cols-2 @[700px]:grid-cols-3 @[1000px]:grid-cols-4">
									{recentCards.map((card) => (
										<SessionCard
											key={card.key}
											card={card}
											selected={selectedKey === card.key}
											now={now}
											frameTick={frameTick}
											staticPreviewSrc={staticPreviewSrcs?.[card.key]}
											onSelect={() => onSelect(card)}
											onOpen={() => onOpen(card)}
											onApprove={onApprove ? () => onApprove(card) : undefined}
										/>
									))}
								</div>
							</section>
						</>
					) : (
						<div className="grid grid-cols-1 gap-3 @[430px]:grid-cols-2 @[700px]:grid-cols-3 @[1000px]:grid-cols-4">
							{visible.map((card) => (
								<SessionCard
									key={card.key}
									card={card}
									selected={selectedKey === card.key}
									now={now}
									frameTick={frameTick}
									staticPreviewSrc={staticPreviewSrcs?.[card.key]}
									onSelect={() => onSelect(card)}
									onOpen={() => onOpen(card)}
									onApprove={onApprove ? () => onApprove(card) : undefined}
								/>
							))}
						</div>
					)}
				</div>
			</ScrollArea>
		</div>
	);
}

// ---- Connected live Sessions View -------------------------------------------------------------

const WORK_FRESH_MS = 5_000;
const PRUNE_INTERVAL_MS = 60_000;
const sessionsCache = new SessionsCache();
const subscribeCache = (fn: () => void) => sessionsCache.subscribe(fn);
const getCacheVersion = () => sessionsCache.version;

export function SessionsView({
	world,
	worldVersion,
	seeded,
	colorOf,
	selectedJobId,
	onSelectJob,
	onSelectAgent,
}: {
	world: World;
	worldVersion: number;
	seeded: boolean;
	colorOf: (agent: string) => string;
	selectedJobId?: number;
	onSelectJob: (jobId: number) => void;
	onSelectAgent: (agent: string) => void;
}) {
	const s = useModel(store);
	useModel(PREVIEWS);
	const cacheScope = `${s.service.host ?? "local"}\0${s.home ?? ""}`;
	// Synchronously align cache scope on home/host switch before reading cached snapshots.
	if (sessionsCache.currentScope() !== cacheScope) sessionsCache.ensureScope(cacheScope, true);
	const cacheVersion = useSyncExternalStore(subscribeCache, getCacheVersion, getCacheVersion);

	const [filter, setFilterState] = useState<SessionFilter>(loadSessionFilter);
	const [agentFilter, setAgentFilterState] = useState<string>(loadAgentFilter);
	const [selectedKey, setSelectedKey] = useState<string>();

	const setFilter = (next: SessionFilter) => {
		setFilterState(next);
		try {
			localStorage.setItem(OVERVIEW_FILTER_KEY, next);
		} catch {
			// Storage may be unavailable in private browsing.
		}
	};
	const setAgentFilter = (next: string) => {
		setAgentFilterState(next);
		try {
			if (next === "all") localStorage.removeItem(OVERVIEW_AGENT_KEY);
			else localStorage.setItem(OVERVIEW_AGENT_KEY, next);
		} catch {
			// Storage may be unavailable in private browsing.
		}
	};
	const [now, setNow] = useState(() => Date.now());
	const [frameTick, setFrameTick] = useState(0);

	const work = sessionsCache.work;
	const snapshots = sessionsCache.snapshots();

	// Fetch cross-agent work lists (todos, goals, swarms, surfaces) into the persistent cache (throttled & diffed).
	useEffect(() => {
		let pending: number | undefined;
		const scopeAtStart = cacheScope;

		const loadWork = () => {
			if (sessionsCache.inFlight.has("work")) return;
			sessionsCache.inFlight.add("work");
			void api
				.work()
				.then(
					(w) => {
						sessionsCache.setWork(w, { scope: scopeAtStart });
					},
					() => undefined,
				)
				.finally(() => sessionsCache.inFlight.delete("work"));
		};

		const elapsed = Date.now() - sessionsCache.work.fetchedAt;
		if (!sessionsCache.work.loaded || elapsed >= WORK_FRESH_MS) loadWork();
		else pending = window.setTimeout(loadWork, WORK_FRESH_MS - elapsed);

		const poll = window.setInterval(() => {
			if (!document.hidden && store.focused) loadWork();
		}, 6000);

		return () => {
			if (pending !== undefined) window.clearTimeout(pending);
			window.clearInterval(poll);
		};
	}, [worldVersion, cacheScope]);

	// Build cards from live world, conversations, tabs, cached work lists, and cached snapshots.
	const { cards, stats } = useMemo(() => {
		// Merge any already-loaded conversation preview excerpts into snapshots without mutating state.
		const mergedSnapshots = new Map(snapshots);
		for (const [agentId, list] of s.conversations) {
			for (const c of list) {
				const key = `${agentId}:${c.session}`;
				const cachedPreview = s.conversationPreview(agentId, c.session);
				const lastMsg = cachedPreview?.messages?.at(-1)?.text;
				if (lastMsg && !mergedSnapshots.get(key)?.excerpt) {
					const prev = mergedSnapshots.get(key) ?? {};
					mergedSnapshots.set(key, { ...prev, excerpt: lastMsg });
				}
			}
		}
		return buildSessionCards({
			world,
			now,
			agents: s.agents,
			colorOf,
			conversations: s.conversations,
			titleOf: (a, sess) => s.titleOf(a, sess),
			tabs: s.tabs,
			todosByKey: work.todos,
			goalsByKey: work.goals,
			swarmsByKey: work.swarms,
			daemonSurfacesByKey: work.surfaces,
			gitWorktrees: s.gitWorktrees,
			gitFolders: s.gitFolders,
			snapshots: mergedSnapshots,
			isSharedOf: (a, sess) => s.isShared(a, sess),
			liveShareCountOf: (a, sess) => s.sessionLiveCount(a, sess),
			backgroundCountOf: (a, sess) => s.backgrounds.get(`${a}:${sess}`)?.length ?? 0,
		});
	}, [world, worldVersion, now, s.agents, s.conversations, s.tabs, s.shares, s.backgrounds, s.gitWorktrees, s.gitFolders, colorOf, work, snapshots, cacheVersion, PREVIEWS.v]);

	// Tick elapsed timers once per second only while at least one session is actively running.
	const anyRunning = stats.active > 0;
	useEffect(() => {
		if (!anyRunning) return;
		const id = window.setInterval(() => setNow(Date.now()), 1000);
		return () => window.clearInterval(id);
	}, [anyRunning]);

	// Bump frameTick gently (2.5s) only while an active card streams a live browser or computer frame.
	const anyLiveVisual = cards.some(
		(c) => c.running && ((c.preview.kind === "browser" && c.preview.hasFrame) || (c.preview.kind === "computer" && c.preview.hasFrame)),
	);
	useEffect(() => {
		if (!anyLiveVisual || !s.focused) return;
		const id = window.setInterval(() => {
			if (!document.hidden) setFrameTick((n) => n + 1);
		}, 2500);
		return () => window.clearInterval(id);
	}, [anyLiveVisual, s.focused]);

	// Rolling cleanup while Overview stays open: evict expired/LRU cache entries outside the active card set.
	const visibleKeysRef = useRef<Set<string>>(new Set());
	visibleKeysRef.current = new Set(cards.slice(0, MAX_FETCH_CARDS).map((c) => c.key));
	useEffect(() => {
		sessionsCache.prune(Date.now(), visibleKeysRef.current);
		const id = window.setInterval(() => {
			sessionsCache.prune(Date.now(), visibleKeysRef.current);
		}, PRUNE_INTERVAL_MS);
		return () => window.clearInterval(id);
	}, [cacheScope]);

	// Lazily hydrate lightweight transcript/impressions/browser/computer snapshots into the persistent LRU cache.
	// Uses daemon-clock-stable `revision` (never `world.skew`-adjusted `lastAt`) so unchanged cards never re-fetch.
	const openChatKeys = useMemo(() => {
		const list = s.tabs.filter((t) => t.kind === "chat").map((t) => `${t.agent}:${t.session}`);
		list.sort();
		return list;
	}, [s.tabs]);
	const openChatSig = openChatKeys.join("\0");
	const workLoaded = work.loaded;
	const hydrateSignature = cards
		.slice(0, MAX_FETCH_CARDS)
		.map((c) => {
			const surf = work.surfaces.get(c.key);
			const surfTag = surf ? `${surf.design ? "d" : ""}${surf.canvas ?? 0}${surf.browser ? "b" : ""}` : "";
			return `${c.key}|${c.hints.revision ?? ""}|${surfTag}|${c.hints.wantsBrowser ? "b" : ""}|${c.hints.wantsComputer ? "c" : ""}|${c.hints.wantsImpressions ? "i" : ""}`;
		})
		.join("\n");

	useEffect(() => {
		const scopeAtStart = cacheScope;
		const openSet = new Set(openChatSig ? openChatSig.split("\0") : []);
		const targets = cards.slice(0, MAX_FETCH_CARDS);
		const ts = Date.now();

		for (const card of targets) {
			sessionsCache.touch(card.key, ts);
			const { taskId, taskStamp, revision, wantsBrowser, wantsComputer, wantsImpressions } = card.hints;
			const isOpenTab = openSet.has(card.key);

			// 1. Fetch latest task transcript when not already live in an open tab and stamp changed.
			if (taskId !== undefined && taskStamp && !isOpenTab && sessionsCache.getStamp(card.key, "transcript") !== taskStamp) {
				const flightKey = `t:${card.key}:${taskStamp}`;
				if (!sessionsCache.inFlight.has(flightKey)) {
					sessionsCache.inFlight.add(flightKey);
					void api
						.transcript(taskId, false)
						.then((res) => {
							sessionsCache.mergeSnapshot(
								card.key,
								{ taskId, stamp: taskStamp, entries: res.entries, designTouches: res.task.meta.designTouches },
								{ kind: "transcript", stamp: taskStamp, scope: scopeAtStart },
							);
						})
						.catch(() => undefined)
						.finally(() => sessionsCache.inFlight.delete(flightKey));
				}
			} else if (taskId === undefined && !isOpenTab && !s.conversationPreview(card.agent, card.session) && sessionsCache.getStamp(card.key, "preview") !== (revision ?? "1")) {
				// No recent job in `world` (older idle session): warm Pine's existing conversation preview cache once per revision.
				sessionsCache.setStamp(card.key, "preview", revision ?? "1", ts);
				void s.loadConversationPreview(card.agent, card.session);
			}

			// 1b. Fetch lightweight persistent visual impressions once `/work` has loaded so surfaces never trigger a double fetch.
			if (wantsImpressions && workLoaded) {
				const surf = work.surfaces.get(card.key);
				const iStamp = `${revision ?? ""}:${surf?.design ? "d" : ""}:${surf?.canvas ?? 0}:${surf?.browser ? "b" : ""}`;
				if (sessionsCache.getStamp(card.key, "impressions") !== iStamp) {
					const flightKey = `i:${card.key}:${iStamp}`;
					if (!sessionsCache.inFlight.has(flightKey)) {
						sessionsCache.inFlight.add(flightKey);
						void api
							.impressions(card.agent, card.session)
							.then((impressions) => {
								sessionsCache.mergeSnapshot(card.key, { impressions }, { kind: "impressions", stamp: iStamp, scope: scopeAtStart });
							})
							.catch(() => {
								// Older daemon without /impressions: record stamp so we don't retry on every render.
								if (sessionsCache.currentScope() === scopeAtStart) {
									sessionsCache.setStamp(card.key, "impressions", iStamp);
								}
							})
							.finally(() => sessionsCache.inFlight.delete(flightKey));
					}
				}
			}

			// 2. Fetch BrowserState only for sessions that actually touched browser tools.
			if (wantsBrowser) {
				const bStamp = `${card.running ? frameTick : "settled"}:${taskStamp ?? ""}`;
				if (sessionsCache.getStamp(card.key, "browser") !== bStamp) {
					const flightKey = `b:${card.key}:${bStamp}`;
					if (!sessionsCache.inFlight.has(flightKey)) {
						sessionsCache.inFlight.add(flightKey);
						void api
							.browser(card.agent, card.session)
							.then((browser) => {
								sessionsCache.mergeSnapshot(card.key, { browser }, { kind: "browser", stamp: bStamp, scope: scopeAtStart });
							})
							.catch(() => undefined)
							.finally(() => sessionsCache.inFlight.delete(flightKey));
					}
				}
			}

			// 3. Fetch ComputerState only for sessions that actually touched app-control tools.
			if (wantsComputer) {
				const cStamp = `${card.running ? frameTick : "settled"}:${taskStamp ?? ""}`;
				if (sessionsCache.getStamp(card.key, "computer") !== cStamp) {
					const flightKey = `c:${card.key}:${cStamp}`;
					if (!sessionsCache.inFlight.has(flightKey)) {
						sessionsCache.inFlight.add(flightKey);
						void api
							.computer(card.agent, card.session)
							.then((computer) => {
								sessionsCache.mergeSnapshot(card.key, { computer }, { kind: "computer", stamp: cStamp, scope: scopeAtStart });
							})
							.catch(() => undefined)
							.finally(() => sessionsCache.inFlight.delete(flightKey));
					}
				}
			}
		}
	}, [hydrateSignature, frameTick, openChatSig, workLoaded, cacheScope]);

	// Keep selection in sync when the inspector selects a job externally.
	const activeSelectedKey = useMemo(() => {
		if (selectedJobId !== undefined) {
			const match = cards.find((c) => c.jobId === selectedJobId);
			if (match) return match.key;
		}
		return selectedKey;
	}, [selectedJobId, selectedKey, cards]);

	const agentList = useMemo(
		() => s.agents.map((a) => ({ id: a.id, color: colorOf(a.id), initials: a.initials, main: a.main })),
		[s.agents, colorOf],
	);

	return (
		<SessionsGrid
			cards={cards}
			stats={stats}
			agents={agentList}
			filter={filter}
			onFilterChange={setFilter}
			agentFilter={agentFilter}
			onAgentFilterChange={setAgentFilter}
			selectedKey={activeSelectedKey}
			loading={!seeded}
			now={now}
			frameTick={frameTick}
			onSelect={(card) => {
				setSelectedKey(card.key);
				if (card.jobId !== undefined) onSelectJob(card.jobId);
				else onSelectAgent(card.agent);
			}}
			onOpen={(card) => {
				void store.openTab(card.agent, card.session, true, true, undefined, false, true);
			}}
			onApprove={(card) => {
				if (card.ask) store.ask(card.ask.id);
				else void store.openTab(card.agent, card.session, true, true, undefined, false, true);
			}}
		/>
	);
}
