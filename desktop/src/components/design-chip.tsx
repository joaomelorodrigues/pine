import { CrosshairIcon, DownloadIcon, LayoutTemplateIcon, MapPinIcon, PaletteIcon, XIcon } from "lucide-react";
import { type MouseEvent, type MouseEventHandler, useEffect, useRef, useState } from "react";
import {
	type DesignFrameKind,
	type DesignRect,
	type DesignScope,
	type DesignTouch,
	instrumentHtml,
	isDesignHtmlFile,
	type SentDesignChip,
	shortDesignSelector,
} from "../../../src/design.ts";
import { PREVIEW_POPOVER_CLASS } from "@/components/conversation-preview";
import { HoverTooltip, useCanHover } from "@/components/hover-tooltip";
import { LightboxDialog, type LightboxSlideEntry, useGalleryRegistration } from "@/components/image-lightbox";
import {
	Attachment,
	AttachmentAction,
	AttachmentActions,
	AttachmentContent,
	AttachmentDescription,
	AttachmentMedia,
	AttachmentTitle,
	AttachmentTrigger,
} from "@/components/ui/attachment";
import { HoverCard, HoverCardContent, HoverCardTrigger } from "@/components/ui/hover-card";
import { Separator } from "@/components/ui/separator";
import { Skeleton } from "@/components/ui/skeleton";
import { TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { cn } from "@/lib/utils";
import { api, bytesOf, media, mediaSrcSet } from "../api.ts";
import { assetPlaceholderMap, basenameOf, downloadBlob } from "../design/types.ts";

export type DesignChipVariant = "artboard" | "zone" | "pin" | "shared" | "export" | "selection";

export type DesignChipLightboxActions = Omit<LightboxSlideEntry, "src" | "alt" | "title" | "key" | "groupId" | "surface" | "onContextMenu"> & {
	onContextMenu?: MouseEventHandler<HTMLElement>;
};

export interface DesignChipProps {
	agent: string;
	session?: string;
	variant: DesignChipVariant;
	workspace?: string;
	scope?: DesignScope;
	file?: string;
	title: string;
	description: string;
	frameKind?: DesignFrameKind;
	selector?: string;
	lines?: { start: number; end: number };
	nodeId?: string;
	note?: string;
	/** Cache-busting timestamp for image thumbnails and HTML preview bundles. */
	version?: number;
	/** Shimmer while the agent is actively updating this frame. */
	processing?: boolean;
	/** Click action: opens Design pane and focuses the workspace, frame, or zone. */
	onOpen?: (event: MouseEvent<HTMLButtonElement>) => void;
	/** Optional feedback hook when an exported file download succeeds or fails. */
	onExportNotice?: (message: string, tone: "good" | "bad") => void;
	/** Optional copy/share/attach/context-menu handlers for exported image lightboxes. */
	lightbox?: DesignChipLightboxActions;
	/** Remove action (shown in composer, omitted in sent messages and assistant deliverables). */
	onRemove?: () => void;
	/** Show live HoverCard preview on hover (default true). */
	showPreview?: boolean;
	className?: string;
	"data-chip"?: string;
}

const formatLines = (lines?: { start: number; end: number }): string | undefined =>
	lines ? (lines.end > lines.start ? `lines ${lines.start}–${lines.end}` : `line ${lines.start}`) : undefined;

const TOUCH_VERB: Record<DesignTouch["kind"], string> = {
	created: "created",
	updated: "updated",
	exported: "exported",
	shared: "shared",
};

/** Maps a persisted or live `DesignTouch` from an assistant turn into unified `DesignChip` props. */
export function designTouchChipProps(
	touch: DesignTouch,
	opts?: { processing?: boolean },
): Omit<DesignChipProps, "agent" | "onOpen" | "onRemove" | "className"> {
	const name = touch.label?.trim() || basenameOf(touch.file) || touch.workspaceName || touch.workspace;
	const sel = touch.selector ? shortDesignSelector(touch.selector) : "";
	const variant: DesignChipVariant =
		touch.kind === "exported"
			? "export"
			: touch.kind === "shared"
				? "shared"
				: sel
					? "zone"
					: "artboard";
	const title = sel && variant === "zone" ? `${name} · ${sel}` : name;
	const wsLabel = touch.workspace;
	const verb = touch.kind === "shared" && touch.detail ? touch.detail : TOUCH_VERB[touch.kind];
	const descParts = [wsLabel, verb, touch.kind === "exported" && touch.detail ? touch.detail : undefined].filter(Boolean);
	return {
		variant,
		workspace: touch.workspace,
		scope: touch.scope,
		file: touch.file,
		title,
		description: descParts.join(" · "),
		frameKind: touch.frameKind,
		selector: sel || touch.selector,
		lines: touch.lines,
		nodeId: touch.nodeId,
		version: touch.at,
		processing: opts?.processing,
	};
}

/** Maps a composer or persisted `SentDesignChip` (selection, pin, or `@` frame ref) into unified `DesignChip` props. */
export function sentDesignChipProps(
	chip: SentDesignChip,
	opts?: { index?: number },
): Omit<DesignChipProps, "agent" | "session" | "onOpen" | "onRemove" | "className"> {
	const frameName = chip.label?.trim() || basenameOf(chip.file) || chip.workspaceName || chip.workspace || "Design";
	const sel = shortDesignSelector(chip.selector, chip.tag);
	const wsLabel = chip.workspace || (chip.source === "browser" ? "Browser" : undefined);

	if (chip.kind === "pin") {
		const prefix = opts?.index !== undefined ? `#${opts.index + 1} · ` : "";
		const title = `${prefix}${chip.note?.trim() || sel || frameName}`;
		const desc = [frameName, sel || undefined].filter(Boolean).join(" · ");
		return {
			variant: "pin",
			workspace: chip.workspace,
			scope: chip.scope,
			file: chip.file,
			title,
			description: desc || wsLabel || "Pinned note",
			frameKind: chip.frameKind,
			selector: sel || chip.selector,
			lines: chip.lines,
			nodeId: chip.nodeId,
			note: chip.note,
		};
	}

	if (chip.kind === "selection") {
		const title = sel ? `${frameName} · ${sel}` : frameName;
		const loc = formatLines(chip.lines);
		const desc = [wsLabel, loc ?? (chip.source === "browser" ? chip.file : basenameOf(chip.file))].filter(Boolean).join(" · ");
		return {
			variant: "selection",
			workspace: chip.workspace,
			scope: chip.scope,
			file: chip.file,
			title,
			description: desc || "Selected element",
			frameKind: chip.frameKind,
			selector: sel || chip.selector,
			lines: chip.lines,
			nodeId: chip.nodeId,
		};
	}

	const desc = [wsLabel, chip.file && chip.label && basenameOf(chip.file) !== chip.label ? basenameOf(chip.file) : "artboard"].filter(Boolean).join(" · ");
	return {
		variant: "artboard",
		workspace: chip.workspace,
		scope: chip.scope,
		file: chip.file,
		title: frameName,
		description: desc || "Design",
		frameKind: chip.frameKind,
	};
}

// ---- Bounded bundle cache for live HoverCard previews ------------------------------------------

interface CachedPreviewBundle {
	file: string;
	instrumentedHtml: string;
	assets: Record<string, { mime: string; data: string }>;
	width: number;
	height: number;
}

const MAX_BUNDLE_CACHE = 24;
const previewBundleCache = new Map<string, CachedPreviewBundle>();

function setCachedBundle(key: string, value: CachedPreviewBundle) {
	if (previewBundleCache.has(key)) previewBundleCache.delete(key);
	previewBundleCache.set(key, value);
	if (previewBundleCache.size > MAX_BUNDLE_CACHE) {
		const oldest = previewBundleCache.keys().next().value;
		if (oldest !== undefined) previewBundleCache.delete(oldest);
	}
}

const PREVIEW_W = 356;
const PREVIEW_H = 196;

interface DesignPreviewBodyProps {
	agent: string;
	session?: string;
	variant: DesignChipVariant;
	workspace?: string;
	scope?: DesignScope;
	file?: string;
	title: string;
	description: string;
	frameKind?: DesignFrameKind;
	selector?: string;
	lines?: { start: number; end: number };
	nodeId?: string;
	note?: string;
	version?: number;
}

function DesignPreviewBody({
	agent,
	session,
	variant,
	workspace,
	scope,
	file,
	title,
	description,
	frameKind,
	selector,
	lines,
	nodeId,
	note,
	version,
}: DesignPreviewBodyProps) {
	const isImage = frameKind === "image" && Boolean(workspace && file);
	const isHtml = !isImage && Boolean(workspace && file && isDesignHtmlFile(file));
	const cacheKey = isHtml ? `${agent}\0${session ?? ""}\0${scope ?? "agent"}\0${workspace}\0${file}\0${version ?? 0}` : "";

	const [bundle, setBundle] = useState<CachedPreviewBundle | undefined>(() => (cacheKey ? previewBundleCache.get(cacheKey) : undefined));
	const [loadError, setLoadError] = useState(false);
	const [rendered, setRendered] = useState(false);
	const [highlightRect, setHighlightRect] = useState<DesignRect | null>(null);
	const iframeRef = useRef<HTMLIFrameElement | null>(null);

	useEffect(() => {
		if (!isHtml || !workspace || !file) return;
		const hit = previewBundleCache.get(cacheKey);
		if (hit) {
			setBundle(hit);
			setLoadError(false);
			return;
		}
		let cancelled = false;
		setLoadError(false);
		setBundle(undefined);
		setRendered(false);
		setHighlightRect(null);
		void api
			.designBundle(agent, workspace, file, { session, scope })
			.then((res) => {
				if (cancelled) return;
				const inst = instrumentHtml(res.html, { baseFile: res.file, assetMap: assetPlaceholderMap(res.assets), stripScripts: true });
				const built: CachedPreviewBundle = {
					file: res.file,
					instrumentedHtml: inst.html,
					assets: res.assets,
					width: inst.meta.width ?? 1280,
					height: inst.meta.height ?? 800,
				};
				setCachedBundle(cacheKey, built);
				setBundle(built);
			})
			.catch(() => {
				if (!cancelled) setLoadError(true);
			});
		return () => {
			cancelled = true;
		};
	}, [agent, session, scope, workspace, file, isHtml, cacheKey]);

	useEffect(() => {
		if (!isHtml || !bundle) return;
		const iframe = iframeRef.current;
		if (!iframe) return;
		let port: MessagePort | null = null;
		let revealTimer: number | undefined;
		let closed = false;

		const revealNow = () => {
			if (revealTimer !== undefined) {
				window.clearTimeout(revealTimer);
				revealTimer = undefined;
			}
			if (!closed) setRendered(true);
		};

		const onMessage = (e: MessageEvent) => {
			if (closed || e.source !== iframe.contentWindow) return;
			const data = e.data;
			if (!data || typeof data !== "object" || data.type !== "booted") return;
			const ch = new MessageChannel();
			port = ch.port1;
			port.onmessage = (pe: MessageEvent) => {
				if (closed) return;
				const msg = pe.data;
				if (!msg || typeof msg !== "object") return;
				if (msg.type === "port-ready") {
					port?.postMessage({
						type: "render",
						file: bundle.file,
						html: bundle.instrumentedHtml,
						assets: bundle.assets,
						selectedId: nodeId,
						mode: "preview",
					});
					return;
				}
				if (msg.type === "rendered") {
					if (msg.selected?.rect) {
						setHighlightRect(msg.selected.rect as DesignRect);
						revealNow();
					} else if (selector) {
						// Wait for the selector rect before revealing so the preview opens already zoomed, with no jump.
						port?.postMessage({ type: "select-selector", selector, scroll: false });
						revealTimer = window.setTimeout(revealNow, 120);
					} else {
						revealNow();
					}
					return;
				}
				if (msg.type === "selected") {
					if (msg.selection?.rect) setHighlightRect(msg.selection.rect as DesignRect);
					revealNow();
				}
			};
			port.start();
			iframe.contentWindow?.postMessage({ type: "init-port" }, "*", [ch.port2]);
		};

		window.addEventListener("message", onMessage);
		return () => {
			closed = true;
			if (revealTimer !== undefined) window.clearTimeout(revealTimer);
			window.removeEventListener("message", onMessage);
			if (port) {
				port.onmessage = null;
				port.close();
			}
		};
	}, [isHtml, bundle, nodeId, selector]);

	const frameW = bundle?.width ?? 1280;
	const frameH = bundle?.height ?? 800;
	const fitScale = Math.min(PREVIEW_W / frameW, PREVIEW_H / frameH);
	let scale = fitScale;
	let offsetX = Math.max(0, Math.floor((PREVIEW_W - Math.round(frameW * scale)) / 2));
	let offsetY = Math.max(0, Math.floor((PREVIEW_H - Math.round(frameH * scale)) / 2));
	if (highlightRect && highlightRect.width > 0 && highlightRect.height > 0) {
		const padX = Math.max(72, highlightRect.width * 0.45);
		const padY = Math.max(52, highlightRect.height * 0.55);
		const boxW = Math.min(frameW, highlightRect.width + padX * 2);
		const boxH = Math.min(frameH, highlightRect.height + padY * 2);
		scale = Math.max(fitScale, Math.min(1, Math.min(PREVIEW_W / boxW, PREVIEW_H / boxH)));
		const scaledW = frameW * scale;
		const scaledH = frameH * scale;
		const cx = highlightRect.x + highlightRect.width / 2;
		const cy = highlightRect.y + highlightRect.height / 2;
		offsetX = scaledW <= PREVIEW_W
			? Math.floor((PREVIEW_W - scaledW) / 2)
			: Math.round(Math.min(0, Math.max(PREVIEW_W - scaledW, PREVIEW_W / 2 - cx * scale)));
		offsetY = scaledH <= PREVIEW_H
			? Math.floor((PREVIEW_H - scaledH) / 2)
			: Math.round(Math.min(0, Math.max(PREVIEW_H - scaledH, PREVIEW_H / 2 - cy * scale)));
	}

	const Icon = variantIcon(variant);
	const metaParts = [workspace, file, formatLines(lines)].filter(Boolean).join(" · ");
	const subtitle = metaParts || description;
	const hasVisual = Boolean((isImage && workspace && file) || isHtml);

	return (
		<div data-slot="design-preview" className="flex max-h-(--available-height) flex-col overflow-hidden text-popover-foreground">
			<div data-slot="preview-header" className="flex items-start gap-2 px-3 py-2.5">
				<span className="mt-0.5 flex size-6 shrink-0 items-center justify-center rounded-md bg-primary/15 text-primary">
					<Icon className="size-3.5" />
				</span>
				<div className="min-w-0 flex-1">
					<div className="truncate text-sm font-medium text-foreground">{title}</div>
					{subtitle ? <div className="truncate text-xs text-muted-foreground">{subtitle}</div> : null}
				</div>
			</div>

			{hasVisual ? <Separator /> : null}

			{isImage && workspace && file ? (() => {
				const url = media.designAsset(agent, workspace, file, version, { session, scope });
				const srcSet = mediaSrcSet(url);
				return (
					<div data-slot="preview-media" className="flex max-h-52 items-center justify-center overflow-hidden bg-muted/30 p-2">
						<img
							src={url}
							sizes={srcSet ? "340px" : undefined}
							srcSet={srcSet}
							loading="lazy"
							alt=""
							className="max-h-48 w-auto max-w-full rounded object-contain"
						/>
					</div>
				);
			})() : isHtml ? (
				<div data-slot="preview-media" className="relative w-full overflow-hidden bg-muted/25" style={{ height: PREVIEW_H }}>
					{!bundle && !loadError ? (
						<div className="flex size-full items-center justify-center p-3">
							<Skeleton className="h-full w-full rounded-md bg-foreground/10" />
						</div>
					) : loadError ? (
						<div className="flex size-full items-center justify-center px-3 text-xs text-muted-foreground">
							Artboard preview unavailable
						</div>
					) : bundle ? (
						<>
							<iframe
								ref={iframeRef}
								key={cacheKey}
								src="design.html"
								sandbox="allow-scripts"
								title={title}
								tabIndex={-1}
								className={cn(
									"pointer-events-none absolute top-0 left-0 origin-top-left border-0 bg-background transition-opacity duration-150",
									rendered ? "opacity-100" : "opacity-0",
								)}
								style={{
									width: frameW,
									height: frameH,
									transform: `translate(${offsetX}px, ${offsetY}px) scale(${scale})`,
								}}
							/>
							{rendered && highlightRect && highlightRect.width > 0 && highlightRect.height > 0 ? (
								<div
									className="pointer-events-none absolute rounded-xs border-2 border-primary bg-primary/15"
									style={{
										left: offsetX + highlightRect.x * scale,
										top: offsetY + highlightRect.y * scale,
										width: Math.max(8, highlightRect.width * scale),
										height: Math.max(8, highlightRect.height * scale),
									}}
								/>
							) : null}
							{!rendered ? (
								<div className="pointer-events-none absolute inset-0 flex items-center justify-center p-3">
									<Skeleton className="h-full w-full rounded-md bg-foreground/10" />
								</div>
							) : null}
						</>
					) : null}
				</div>
			) : null}

			{note ? (
				<>
					<Separator />
					<div data-slot="preview-note" className="px-3 py-2.5 text-xs leading-snug text-foreground">
						<p className="line-clamp-4 whitespace-pre-wrap">{note}</p>
					</div>
				</>
			) : null}
		</div>
	);
}

function variantIcon(variant: DesignChipVariant) {
	switch (variant) {
		case "pin":
			return MapPinIcon;
		case "selection":
		case "zone":
			return CrosshairIcon;
		case "shared":
			return PaletteIcon;
		case "export":
			return DownloadIcon;
		default:
			return LayoutTemplateIcon;
	}
}

/**
 * Unified Design chip composed from stock shadcn `Attachment` + `HoverCard`.
 * Used consistently across the Composer (selections, pins, `@` frame refs), sent owner messages,
 * and assistant turn deliverables.
 */
export function DesignChip({
	agent,
	session,
	variant,
	workspace,
	scope,
	file,
	title,
	description,
	frameKind,
	selector,
	lines,
	nodeId,
	note,
	version,
	processing,
	onOpen,
	onExportNotice,
	lightbox,
	onRemove,
	showPreview = true,
	className,
	"data-chip": dataChip,
}: DesignChipProps) {
	const canHover = useCanHover();
	const [previewOpen, setPreviewOpen] = useState(false);
	const [lightboxOpen, setLightboxOpen] = useState(false);
	const chipRef = useRef<HTMLDivElement>(null);
	const Icon = variantIcon(variant);
	const showImageThumb = frameKind === "image" && Boolean(workspace && file);
	const isExportImage = variant === "export" && showImageThumb && Boolean(workspace && file);
	const canDownloadExport = variant === "export" && !isExportImage && Boolean(workspace && file);
	const exportImageUrl = isExportImage && workspace && file ? media.designAsset(agent, workspace, file, version, { session, scope }) : undefined;
	const { gallery, id } = useGalleryRegistration(
		chipRef,
		exportImageUrl
			? {
					src: exportImageUrl,
					alt: title,
					title,
					...lightbox,
				}
			: null,
	);

	const handleClick = (e: MouseEvent<HTMLButtonElement>) => {
		if (isExportImage) {
			e.preventDefault();
			setPreviewOpen(false);
			if (gallery) {
				gallery.openSlide(id);
			} else {
				setLightboxOpen(true);
			}
			return;
		}
		if (onOpen) {
			onOpen(e);
			return;
		}
		if (canDownloadExport && workspace && file) {
			e.preventDefault();
			const name = basenameOf(file) || title;
			void api
				.designAssetFile(agent, workspace, file, { session, scope })
				.then((res) => {
					downloadBlob(new Blob([bytesOf(res.base64)], { type: res.mime || "application/octet-stream" }), name);
					onExportNotice?.(`Downloaded ${name}`, "good");
				})
				.catch(() => onExportNotice?.(`Could not download ${name}`, "bad"));
		}
	};

	const hasAction = Boolean(onOpen || isExportImage || canDownloadExport);
	const trigger = (
		<AttachmentTrigger
			onMouseDown={(e) => e.preventDefault()}
			onClick={hasAction ? handleClick : undefined}
			data-action="open"
			aria-label={hasAction ? `Open design: ${title} (${description})` : `Design: ${title} (${description})`}
		/>
	);

	return (
		<Attachment
			ref={chipRef}
			size="sm"
			state={processing ? "processing" : "done"}
			data-slot="design-chip"
			data-chip={dataChip}
			data-variant={variant}
			data-workspace={workspace}
			data-file={file}
			onContextMenu={isExportImage ? lightbox?.onContextMenu : undefined}
			className={cn("max-w-[min(18rem,100%)] min-w-0", className)}
		>
			{showPreview && canHover ? (
				<HoverCard onOpenChange={setPreviewOpen}>
					<HoverCardTrigger delay={350} closeDelay={80} render={trigger} />
					<HoverCardContent side="top" align="start" className={cn("ring-0", PREVIEW_POPOVER_CLASS)}>
						{previewOpen ? (
							<DesignPreviewBody
								agent={agent}
								session={session}
								variant={variant}
								workspace={workspace}
								scope={scope}
								file={file}
								title={title}
								description={description}
								frameKind={frameKind}
								selector={selector}
								lines={lines}
								nodeId={nodeId}
								note={note}
								version={version}
							/>
						) : null}
					</HoverCardContent>
				</HoverCard>
			) : (
				trigger
			)}
			{showImageThumb && workspace && file ? (() => {
				const thumbUrl = media.designAsset(agent, workspace, file, version, { session, scope });
				const thumbSrcSet = mediaSrcSet(thumbUrl);
				return (
					<AttachmentMedia variant="image">
						<img src={thumbUrl} srcSet={thumbSrcSet} sizes={thumbSrcSet ? "auto, 40px" : undefined} alt="" loading="lazy" />
					</AttachmentMedia>
				);
			})() : (
				<AttachmentMedia className="bg-primary/15 text-primary">
					<Icon />
				</AttachmentMedia>
			)}
			<AttachmentContent>
				<AttachmentTitle>{title}</AttachmentTitle>
				<AttachmentDescription>{description}</AttachmentDescription>
			</AttachmentContent>
			{onRemove ? (
				<AttachmentActions>
					<HoverTooltip>
						<TooltipTrigger render={<AttachmentAction onClick={onRemove} data-action="remove" aria-label={`Remove ${title}`} />}>
							<XIcon />
						</TooltipTrigger>
						<TooltipContent>Remove</TooltipContent>
					</HoverTooltip>
				</AttachmentActions>
			) : null}
			{exportImageUrl && !gallery ? (
				<LightboxDialog
					open={lightboxOpen}
					onOpenChange={setLightboxOpen}
					src={exportImageUrl}
					alt={title}
					title={title}
					{...lightbox}
				/>
			) : null}
		</Attachment>
	);
}
