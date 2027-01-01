// Interactive pan & zoom image preview for FileView (Code panel, Home > Files, Trash).
// Uses the shared camera math and multi-platform gesture listeners from `lib/pan-zoom.ts`
// (trackpad pinch, Ctrl/Cmd+wheel, Safari gesture*, mobile two-finger pinch+pan, drag-to-pan,
// double-click/double-tap zoom toggle, rotation, keyboard shortcuts, and full-screen lightbox).
import { ImageOffIcon, Maximize2Icon, MinusIcon, PlusIcon, RotateCwIcon } from "lucide-react";
import { type KeyboardEvent, useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { HoverTooltip } from "@/components/hover-tooltip";
import { LightboxDialog } from "@/components/image-lightbox";
import { Button } from "@/components/ui/button";
import { Empty, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from "@/components/ui/empty";
import { Kbd } from "@/components/ui/kbd";
import { Skeleton } from "@/components/ui/skeleton";
import { TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { toggleRelZoom } from "@/lib/lightbox";
import {
	attachPanZoomGestures,
	type Camera,
	clampCameraToBounds,
	fitCameraToRect,
	panCamera,
	type Point,
	resolveWheelGesture,
	type Size,
	stepZoomInBounds,
	zoomCameraAt,
	type ZoomBounds,
} from "@/lib/pan-zoom";
import { cn } from "@/lib/utils";
import { lightboxActions, onMediaContextMenu } from "./media-menu.ts";
import { baseName } from "./text.ts";

/** Stage inset around a fitted image, matching DESIGN.md ("Media inset 14"). */
const STAGE_PAD = 14;

/** Discrete toolbar/keyboard zoom stops expressed in native pixel scale (1 = 100%). */
const IMAGE_ZOOM_STEPS = [0.1, 0.15, 0.25, 0.33, 0.5, 0.75, 1, 1.25, 1.5, 2, 3, 4, 6, 8] as const;

function imageZoomBounds(fitZoom: number): ZoomBounds {
	const safeFit = Number.isFinite(fitZoom) && fitZoom > 0 ? fitZoom : 1;
	return {
		min: Math.min(safeFit * 0.5, 0.25),
		max: Math.max(safeFit * 8, 8),
	};
}

function contentSizeFor(natural: Size, rotation: number): Size {
	return rotation % 180 !== 0 ? { width: natural.height, height: natural.width } : natural;
}

export interface ImageViewerProps {
	/** Full-resolution image URL. */
	src: string;
	/** File path / display name. */
	name: string;
	/** Optional conversation context so expanded lightbox Copy / Share / Attach work. */
	where?: { agent: string; session?: string };
}

export function ImageViewer({ src, name, where }: ImageViewerProps) {
	const [viewportEl, setViewportEl] = useState<HTMLDivElement | null>(null);
	const viewportRef = useRef<HTMLDivElement | null>(null);
	viewportRef.current = viewportEl;
	const layerRef = useRef<HTMLDivElement | null>(null);
	const imgRef = useRef<HTMLImageElement | null>(null);

	const [natural, setNatural] = useState<Size | null>(null);
	const naturalRef = useRef<Size | null>(null);
	naturalRef.current = natural;

	const [ready, setReady] = useState(false);
	const readyRef = useRef(false);
	readyRef.current = ready;

	const [loadError, setLoadError] = useState(false);
	const loadErrorRef = useRef(false);
	loadErrorRef.current = loadError;

	const [rotation, setRotation] = useState(0);
	const rotationRef = useRef(0);
	rotationRef.current = rotation;

	const [fitMode, setFitMode] = useState(true);
	const fitModeRef = useRef(true);
	fitModeRef.current = fitMode;

	const [zoomPct, setZoomPct] = useState(100);
	const [fitZoomState, setFitZoomState] = useState(1);
	const [canZoomOut, setCanZoomOut] = useState(false);
	const [canZoomIn, setCanZoomIn] = useState(false);
	const [canPan, setCanPan] = useState(false);
	const [panning, setPanning] = useState(false);
	const [lightboxOpen, setLightboxOpen] = useState(false);

	const cameraRef = useRef<Camera>({ x: 0, y: 0, zoom: 1 });
	const fitZoomRef = useRef(1);
	const rafRef = useRef(0);
	const activePointersRef = useRef(new Set<number>());
	const dragRef = useRef<{ pointerId: number; lastX: number; lastY: number } | null>(null);
	const lastTouchToggleRef = useRef(0);

	const flushCamera = useCallback(() => {
		rafRef.current = 0;
		const layer = layerRef.current;
		const c = cameraRef.current;
		if (layer) {
			layer.style.transform = `translate3d(${c.x}px, ${c.y}px, 0) scale(${c.zoom})`;
		}
		const fit = fitZoomRef.current || 1;
		const bounds = imageZoomBounds(fit);
		const pct = Math.max(1, Math.round(c.zoom * 100));
		setZoomPct((prev) => (prev === pct ? prev : pct));
		setFitZoomState((prev) => (Math.abs(prev - fit) < 1e-4 ? prev : fit));
		setCanZoomOut(c.zoom > bounds.min + 1e-4);
		setCanZoomIn(c.zoom < bounds.max - 1e-4);
		const vp = viewportRef.current;
		const nat = naturalRef.current;
		if (vp && nat) {
			const content = contentSizeFor(nat, rotationRef.current);
			const availW = Math.max(0, vp.clientWidth - STAGE_PAD * 2);
			const availH = Math.max(0, vp.clientHeight - STAGE_PAD * 2);
			const pannable = content.width * c.zoom > availW + 1 || content.height * c.zoom > availH + 1;
			setCanPan((prev) => (prev === pannable ? prev : pannable));
		}
	}, []);

	const schedulePaint = useCallback(() => {
		if (!rafRef.current) rafRef.current = requestAnimationFrame(flushCamera);
	}, [flushCamera]);

	const commitCamera = useCallback(
		(next: Camera, immediate = false, rotOverride?: number) => {
			const vp = viewportRef.current;
			const nat = naturalRef.current;
			const rot = rotOverride ?? rotationRef.current;
			const clamped =
				vp && nat
					? clampCameraToBounds(next, { width: vp.clientWidth, height: vp.clientHeight }, contentSizeFor(nat, rot), STAGE_PAD)
					: next;
			cameraRef.current = clamped;
			if (immediate) {
				if (rafRef.current) {
					cancelAnimationFrame(rafRef.current);
					rafRef.current = 0;
				}
				flushCamera();
			} else {
				schedulePaint();
			}
		},
		[flushCamera, schedulePaint],
	);

	const fitToViewport = useCallback(
		(nat?: Size | null, immediate = false, rotOverride?: number) => {
			const vp = viewportRef.current;
			const size = nat ?? naturalRef.current;
			if (!vp || !size || vp.clientWidth < 16 || vp.clientHeight < 16) return;
			const content = contentSizeFor(size, rotOverride ?? rotationRef.current);
			const fit = fitCameraToRect(
				{ width: vp.clientWidth, height: vp.clientHeight },
				{ x: 0, y: 0, width: content.width, height: content.height },
				{ padLeft: STAGE_PAD, padTop: STAGE_PAD, minZoom: 0.01, maxZoom: 1 },
			);
			fitZoomRef.current = fit.zoom;
			fitModeRef.current = true;
			setFitMode(true);
			commitCamera(fit, immediate, rotOverride);
			setReady(true);
		},
		[commitCamera],
	);

	// Reset viewer state when the file URL changes.
	useEffect(() => {
		if (rafRef.current) {
			cancelAnimationFrame(rafRef.current);
			rafRef.current = 0;
		}
		setNatural(null);
		naturalRef.current = null;
		setReady(false);
		readyRef.current = false;
		setLoadError(false);
		loadErrorRef.current = false;
		setRotation(0);
		rotationRef.current = 0;
		setFitMode(true);
		fitModeRef.current = true;
		setPanning(false);
		setCanPan(false);
		dragRef.current = null;
		activePointersRef.current.clear();
		return () => {
			if (rafRef.current) cancelAnimationFrame(rafRef.current);
		};
	}, [src]);

	// Measure cached images before paint so switching back to an image has zero flash.
	useLayoutEffect(() => {
		if (!viewportEl || loadError) return;
		const img = imgRef.current;
		if (!img || !img.complete) return;
		if (img.naturalWidth > 0 && img.naturalHeight > 0) {
			const size = { width: img.naturalWidth, height: img.naturalHeight };
			naturalRef.current = size;
			setNatural(size);
			fitToViewport(size, true);
		} else if (src) {
			setReady(false);
			setLoadError(true);
		}
	}, [src, viewportEl, loadError, fitToViewport]);

	// Keep fitted images fitted (and zoomed images clamped) when the pane resizes.
	useEffect(() => {
		if (!viewportEl || typeof ResizeObserver === "undefined") return;
		const ro = new ResizeObserver(() => {
			const nat = naturalRef.current;
			if (!nat || viewportEl.clientWidth < 16 || viewportEl.clientHeight < 16) return;
			const content = contentSizeFor(nat, rotationRef.current);
			const nextFit = fitCameraToRect(
				{ width: viewportEl.clientWidth, height: viewportEl.clientHeight },
				{ x: 0, y: 0, width: content.width, height: content.height },
				{ padLeft: STAGE_PAD, padTop: STAGE_PAD, minZoom: 0.01, maxZoom: 1 },
			);
			fitZoomRef.current = nextFit.zoom;
			if (fitModeRef.current || !readyRef.current) {
				commitCamera(nextFit, true);
				setReady(true);
			} else {
				const bounds = imageZoomBounds(nextFit.zoom);
				const z = Math.min(bounds.max, Math.max(bounds.min, cameraRef.current.zoom));
				commitCamera({ ...cameraRef.current, zoom: z }, true);
			}
		});
		ro.observe(viewportEl);
		return () => ro.disconnect();
	}, [viewportEl, commitCamera]);

	const zoomByFactorAt = useCallback(
		(factor: number, focal: Point) => {
			if (loadErrorRef.current || !readyRef.current) return;
			const bounds = imageZoomBounds(fitZoomRef.current);
			const next = zoomCameraAt(cameraRef.current, factor, { x: focal.x, y: focal.y, space: "viewport" }, bounds);
			if (next === cameraRef.current) return;
			fitModeRef.current = false;
			setFitMode(false);
			commitCamera(next);
		},
		[commitCamera],
	);

	const panBy = useCallback(
		(dx: number, dy: number) => {
			if (loadErrorRef.current || !readyRef.current) return;
			commitCamera(panCamera(cameraRef.current, dx, dy));
		},
		[commitCamera],
	);

	const zoomToScale = useCallback(
		(targetScale: number, focal?: Point) => {
			if (loadErrorRef.current || !readyRef.current) return;
			const vp = viewportRef.current;
			const center = focal ?? (vp ? { x: vp.clientWidth / 2, y: vp.clientHeight / 2 } : { x: 0, y: 0 });
			const cur = cameraRef.current.zoom || 1;
			zoomByFactorAt(targetScale / cur, center);
		},
		[zoomByFactorAt],
	);

	const toggleDoubleClickZoom = useCallback(
		(focal: Point) => {
			if (loadErrorRef.current || !readyRef.current) return;
			const fit = fitZoomRef.current || 1;
			const rel = cameraRef.current.zoom / fit;
			const nextRel = toggleRelZoom(rel);
			if (Math.abs(nextRel - 1) < 0.001) {
				fitToViewport();
			} else {
				zoomToScale(fit * nextRel, focal);
			}
		},
		[fitToViewport, zoomToScale],
	);

	const stepBy = useCallback(
		(dir: "in" | "out") => {
			if (loadErrorRef.current || !readyRef.current) return;
			const bounds = imageZoomBounds(fitZoomRef.current);
			const next = stepZoomInBounds(cameraRef.current.zoom, IMAGE_ZOOM_STEPS, bounds, dir);
			zoomToScale(next);
		},
		[zoomToScale],
	);

	const toggleFitOrActual = useCallback(() => {
		if (loadErrorRef.current || !readyRef.current) return;
		if (fitModeRef.current && fitZoomRef.current < 0.99) {
			zoomToScale(1);
		} else {
			fitToViewport();
		}
	}, [fitToViewport, zoomToScale]);

	const rotateClockwise = useCallback(() => {
		if (loadErrorRef.current || !readyRef.current) return;
		const nextRot = (rotationRef.current + 90) % 360;
		rotationRef.current = nextRot;
		setRotation(nextRot);
		const nat = naturalRef.current;
		const vp = viewportRef.current;
		if (!nat || !vp) return;
		if (fitModeRef.current) {
			fitToViewport(nat, true, nextRot);
		} else {
			const content = contentSizeFor(nat, nextRot);
			const nextFit = fitCameraToRect(
				{ width: vp.clientWidth, height: vp.clientHeight },
				{ x: 0, y: 0, width: content.width, height: content.height },
				{ padLeft: STAGE_PAD, padTop: STAGE_PAD, minZoom: 0.01, maxZoom: 1 },
			);
			fitZoomRef.current = nextFit.zoom;
			commitCamera(cameraRef.current, true, nextRot);
		}
	}, [commitCamera, fitToViewport]);

	// Multi-platform wheel, Safari trackpad gesture*, mobile 2-finger pinch+pan, and double-tap.
	useEffect(() => {
		if (!viewportEl) return;
		return attachPanZoomGestures(viewportEl, {
			onWheel: (w) => {
				const act = resolveWheelGesture(w);
				if (act.kind === "zoom") zoomByFactorAt(act.factor, act.focal);
				else panBy(act.dx, act.dy);
			},
			onZoom: zoomByFactorAt,
			onPan: panBy,
			onDoubleTap: (focal) => {
				lastTouchToggleRef.current = Date.now();
				toggleDoubleClickZoom(focal);
			},
		});
	}, [viewportEl, zoomByFactorAt, panBy, toggleDoubleClickZoom]);

	const onStagePointerDown: React.PointerEventHandler<HTMLDivElement> = (e) => {
		if (e.pointerType === "mouse" && e.button !== 0 && e.button !== 1) return;
		activePointersRef.current.add(e.pointerId);
		if (activePointersRef.current.size > 1) {
			dragRef.current = null;
			setPanning(false);
			return;
		}
		e.currentTarget.focus({ preventScroll: true });
		if (loadErrorRef.current || !readyRef.current) return;
		if (e.button === 1) e.preventDefault();
		e.currentTarget.setPointerCapture(e.pointerId);
		dragRef.current = { pointerId: e.pointerId, lastX: e.clientX, lastY: e.clientY };
		setPanning(true);
	};

	const onStagePointerMove: React.PointerEventHandler<HTMLDivElement> = (e) => {
		const drag = dragRef.current;
		if (!drag || drag.pointerId !== e.pointerId) return;
		const dx = e.clientX - drag.lastX;
		const dy = e.clientY - drag.lastY;
		drag.lastX = e.clientX;
		drag.lastY = e.clientY;
		if (dx !== 0 || dy !== 0) panBy(dx, dy);
	};

	const endStagePointer: React.PointerEventHandler<HTMLDivElement> = (e) => {
		activePointersRef.current.delete(e.pointerId);
		if (dragRef.current?.pointerId === e.pointerId) {
			dragRef.current = null;
			setPanning(false);
		}
	};

	const onStageDoubleClick: React.MouseEventHandler<HTMLDivElement> = (e) => {
		if (Date.now() - lastTouchToggleRef.current < 400) return;
		const vp = viewportRef.current;
		if (!vp) return;
		const rect = vp.getBoundingClientRect();
		toggleDoubleClickZoom({ x: e.clientX - rect.left, y: e.clientY - rect.top });
	};

	const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
		const target = e.target as HTMLElement | null;
		if (target && (target.tagName === "INPUT" || target.tagName === "TEXTAREA")) return;
		if (e.metaKey || e.ctrlKey || e.altKey) return;
		if (e.key === "+" || e.key === "=") {
			e.preventDefault();
			stepBy("in");
		} else if (e.key === "-" || e.key === "_") {
			e.preventDefault();
			stepBy("out");
		} else if (e.key === "0") {
			e.preventDefault();
			fitToViewport();
		} else if (e.key === "1") {
			e.preventDefault();
			zoomToScale(1);
		} else if (e.key === "ArrowLeft") {
			e.preventDefault();
			panBy(48, 0);
		} else if (e.key === "ArrowRight") {
			e.preventDefault();
			panBy(-48, 0);
		} else if (e.key === "ArrowUp") {
			e.preventDefault();
			panBy(0, 48);
		} else if (e.key === "ArrowDown") {
			e.preventDefault();
			panBy(0, -48);
		}
	};

	const content = natural ? contentSizeFor(natural, rotation) : null;
	const showFitLabel = fitMode && fitZoomState < 0.99;
	const stageCursor =
		loadError || !ready
			? "cursor-default"
			: panning
				? "cursor-grabbing"
				: canPan
					? "cursor-grab"
					: "cursor-zoom-in";
	const displayName = baseName(name);

	return (
		<div
			data-slot="image-viewer"
			tabIndex={0}
			onKeyDown={onKeyDown}
			className="flex min-h-0 min-w-0 flex-1 flex-col outline-none"
		>
			<div
				data-slot="image-toolbar"
				className="flex min-h-9 flex-none flex-wrap items-center gap-1.5 border-b border-line-soft px-2.5 py-1 text-sm text-muted-foreground"
			>
				{natural ? (
					<span data-slot="image-dims" className="font-mono text-xs tabular-nums text-muted-foreground">
						{natural.width} × {natural.height}
					</span>
				) : null}
				<div className="ms-auto flex items-center gap-0.5">
					<HoverTooltip>
						<TooltipTrigger
							render={
								<Button
									variant="ghost"
									size="icon-xs"
									data-action="image-zoom-out"
									disabled={loadError || !ready || !canZoomOut}
									onClick={() => stepBy("out")}
									aria-label="Zoom out"
								>
									<MinusIcon />
								</Button>
							}
						/>
						<TooltipContent>
							Zoom out<Kbd>-</Kbd>
						</TooltipContent>
					</HoverTooltip>
					<HoverTooltip>
						<TooltipTrigger
							render={
								<Button
									variant="ghost"
									size="xs"
									data-action="image-zoom-fit"
									className="min-w-12"
									disabled={loadError || !ready}
									onClick={toggleFitOrActual}
									aria-label={showFitLabel ? "Actual size (100%)" : `Zoom ${zoomPct}%, fit to pane`}
								>
									<span className="font-mono tabular-nums">{showFitLabel ? "Fit" : `${zoomPct}%`}</span>
								</Button>
							}
						/>
						<TooltipContent>
							{showFitLabel ? (
								<>
									Actual size (100%)<Kbd>1</Kbd>
								</>
							) : (
								<>
									Fit to pane<Kbd>0</Kbd>
								</>
							)}
						</TooltipContent>
					</HoverTooltip>
					<HoverTooltip>
						<TooltipTrigger
							render={
								<Button
									variant="ghost"
									size="icon-xs"
									data-action="image-zoom-in"
									disabled={loadError || !ready || !canZoomIn}
									onClick={() => stepBy("in")}
									aria-label="Zoom in"
								>
									<PlusIcon />
								</Button>
							}
						/>
						<TooltipContent>
							Zoom in<Kbd>+</Kbd>
						</TooltipContent>
					</HoverTooltip>
					<HoverTooltip>
						<TooltipTrigger
							render={
								<Button
									variant="ghost"
									size="icon-xs"
									data-action="image-rotate"
									disabled={loadError || !ready}
									onClick={rotateClockwise}
									aria-label="Rotate clockwise"
								>
									<RotateCwIcon />
								</Button>
							}
						/>
						<TooltipContent>Rotate 90°</TooltipContent>
					</HoverTooltip>
					<HoverTooltip>
						<TooltipTrigger
							render={
								<Button
									variant="ghost"
									size="icon-xs"
									data-action="image-expand"
									disabled={loadError || !ready}
									onClick={() => setLightboxOpen(true)}
									aria-label="Open full screen"
								>
									<Maximize2Icon />
								</Button>
							}
						/>
						<TooltipContent>Full screen</TooltipContent>
					</HoverTooltip>
				</div>
			</div>

			<div
				ref={setViewportEl}
				data-slot="image-stage"
				tabIndex={-1}
				onDoubleClick={onStageDoubleClick}
				onPointerDown={onStagePointerDown}
				onPointerMove={onStagePointerMove}
				onPointerUp={endStagePointer}
				onPointerCancel={endStagePointer}
				className={cn(
					"relative min-h-0 min-w-0 flex-1 overflow-hidden bg-muted/30 select-none touch-none outline-none",
					stageCursor,
				)}
			>
				{loadError ? (
					<div className="flex size-full items-center justify-center p-6">
						<Empty>
							<EmptyHeader>
								<EmptyMedia variant="icon">
									<ImageOffIcon />
								</EmptyMedia>
								<EmptyTitle>Could not load image</EmptyTitle>
								<EmptyDescription>{displayName}</EmptyDescription>
							</EmptyHeader>
						</Empty>
					</div>
				) : (
					<>
						{!ready ? <Skeleton className="absolute inset-3.5 rounded-md" aria-hidden /> : null}
						<div
							ref={layerRef}
							data-slot="image-layer"
							style={{
								transformOrigin: "0 0",
								willChange: "transform",
								width: content?.width,
								height: content?.height,
							}}
							className={cn("absolute top-0 left-0", !ready && "opacity-0")}
						>
							<img
								ref={imgRef}
								src={src}
								alt={name}
								draggable={false}
								onContextMenu={onMediaContextMenu("image", src)}
								onLoad={(e) => {
									const el = e.currentTarget;
									if (el.naturalWidth > 0 && el.naturalHeight > 0) {
										const size = { width: el.naturalWidth, height: el.naturalHeight };
										naturalRef.current = size;
										setNatural(size);
										setLoadError(false);
										fitToViewport(size, true);
									}
								}}
								onError={() => {
									setReady(false);
									setLoadError(true);
								}}
								style={
									natural
										? rotation === 0
											? { width: natural.width, height: natural.height }
											: {
													position: "absolute",
													left: "50%",
													top: "50%",
													width: natural.width,
													height: natural.height,
													transform: `translate(-50%, -50%) rotate(${rotation}deg)`,
												}
										: undefined
								}
								className="block max-w-none rounded-md shadow-xs ring-1 ring-border/60 select-none"
							/>
						</div>
					</>
				)}
			</div>

			{lightboxOpen ? (
				<LightboxDialog
					open
					onOpenChange={setLightboxOpen}
					src={src}
					alt={name}
					title={displayName}
					onContextMenu={onMediaContextMenu("image", src)}
					{...lightboxActions(src, where)}
				/>
			) : null}
		</div>
	);
}
