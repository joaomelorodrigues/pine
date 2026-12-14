import {
	ArrowUpRightIcon,
	CheckIcon,
	ChevronDownIcon,
	ChevronLeftIcon,
	ChevronRightIcon,
	CopyIcon,
	HandIcon,
	ImageOffIcon,
	PaperclipIcon,
	PencilIcon,
	SquareIcon,
	Trash2Icon,
	Undo2Icon,
	XIcon,
	ZoomInIcon,
	ZoomOutIcon,
} from "lucide-react";
import {
	createContext,
	Fragment,
	type ReactNode,
	useCallback,
	useContext,
	useEffect,
	useId,
	useLayoutEffect,
	useMemo,
	useRef,
	useState,
} from "react";
import { HoverTooltip } from "@/components/hover-tooltip";
import { Attachment, AttachmentContent, AttachmentMedia, AttachmentTitle, AttachmentTrigger } from "@/components/ui/attachment";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { ButtonGroup } from "@/components/ui/button-group";
import { Dialog, DialogClose, DialogContent, DialogFooter, DialogHeader, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Empty, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from "@/components/ui/empty";
import { Kbd } from "@/components/ui/kbd";
import { ScrollArea, ScrollBar } from "@/components/ui/scroll-area";
import { Separator } from "@/components/ui/separator";
import { Skeleton } from "@/components/ui/skeleton";
import { Spinner } from "@/components/ui/spinner";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import {
	ANNOTATION_COLORS,
	type Annotation,
	type AnnotationTool,
	annotatedFilename,
	arrowHeadPoints,
	clampPointToImage,
	clampSlideIndex,
	drawAnnotationsToContext,
	isMeaningfulAnnotation,
	type LightboxSlide,
	lightboxZoomBounds,
	normalizeRect,
	resolveSwipeDirection,
	slideGroupBreaks,
	stepSlideIndex,
	strokeWidthForImage,
	toggleRelZoom,
	uniqueAnnotatedFilename,
	uniqueSlideFilename,
	ZOOM_STEPS,
} from "@/lib/lightbox";
import {
	attachPanZoomGestures,
	type Camera,
	clampCameraToBounds,
	fitCameraToRect,
	panCamera,
	type Point,
	resolveWheelGesture,
	type Size,
	stepZoom,
	viewportToWorld,
	zoomCameraAt,
} from "@/lib/pan-zoom";
import { cn } from "@/lib/utils";
import { anchorOf, MAX_SHARE_FILES, shareIcon } from "@/share";
import { shortcut } from "@/text";

export interface LightboxSlideEntry extends LightboxSlide {
	onContextMenu?: React.MouseEventHandler<HTMLImageElement>;
	/** Optional resolver that fetches a clean untainted Blob for daemon media URLs before canvas export. */
	resolveSourceBlob?: () => Promise<Blob>;
	/** Optional copy handler (defaults to browser Clipboard API when omitted). */
	onCopy?: (blob: Blob) => Promise<void>;
	/** Optional native share handler (macOS ShareMenu, iOS/Android share sheet, Web Share API). */
	onShare?: (blob: Blob, name: string, anchor?: { x: number; y: number; width: number; height: number }) => Promise<void>;
	/** Optional batch native share handler to share several images from a slideshow in one sheet. */
	onShareMany?: (files: Array<{ blob: Blob; name: string }>, anchor?: { x: number; y: number; width: number; height: number }) => Promise<void>;
	/** Optional handler to attach the (annotated) PNG image directly to the active conversation composer. */
	onAttach?: (file: File) => Promise<void>;
	/** Optional batch handler to attach several annotated PNG images from a slideshow in one step. */
	onAttachMany?: (files: File[]) => Promise<void>;
}

export interface LightboxDialogProps {
	open: boolean;
	onOpenChange: (open: boolean) => void;
	/** Optional stock `DialogTrigger` rendered inside the dialog root so clicking it opens the lightbox. */
	trigger?: ReactNode;
	/** Optional slideshow list. When omitted (or empty), the single `src` prop is shown as a 1-slide dialog. */
	slides?: readonly LightboxSlideEntry[];
	/** Slide index to show when opening a slideshow. */
	initialIndex?: number;
	src?: string;
	alt?: string;
	title?: string;
	/** Draw a bordered background surface behind transparent diagrams (e.g. Mermaid SVGs). */
	surface?: boolean;
	onContextMenu?: React.MouseEventHandler<HTMLImageElement>;
	/** Optional resolver that fetches a clean untainted Blob for daemon media URLs before canvas export. */
	resolveSourceBlob?: () => Promise<Blob>;
	/** Optional copy handler (defaults to browser Clipboard API when omitted). */
	onCopy?: (blob: Blob) => Promise<void>;
	/** Optional native share handler (macOS ShareMenu, iOS/Android share sheet, Web Share API). */
	onShare?: (blob: Blob, name: string, anchor?: { x: number; y: number; width: number; height: number }) => Promise<void>;
	/** Optional batch native share handler to share several images from a slideshow in one sheet. */
	onShareMany?: (files: Array<{ blob: Blob; name: string }>, anchor?: { x: number; y: number; width: number; height: number }) => Promise<void>;
	/** Optional handler to attach the (annotated) PNG image directly to the active conversation composer. */
	onAttach?: (file: File) => Promise<void>;
	/** Optional batch handler to attach several annotated PNG images from a slideshow in one step. */
	onAttachMany?: (files: File[]) => Promise<void>;
	/** `"attach"` adds the PNG as a new composer attachment; `"replace"` saves annotations back onto an existing attachment (shown only when annotated). */
	attachMode?: "attach" | "replace";
}

const STAGE_PAD = 12;

function loadImageElement(url: string): Promise<HTMLImageElement> {
	return new Promise((resolve, reject) => {
		const img = new Image();
		img.onload = () => resolve(img);
		img.onerror = () => reject(new Error("could not load image"));
		img.src = url;
	});
}

function slideKeyOf(slide: LightboxSlideEntry, idx: number): string {
	return slide.key ?? `${idx}:${slide.src}`;
}

function AnnotationSvg({ ann }: { ann: Annotation }) {
	if (ann.kind === "rect") {
		return <rect x={ann.x} y={ann.y} width={ann.width} height={ann.height} fill="none" stroke={ann.color} strokeWidth={ann.strokeWidth} strokeLinejoin="round" />;
	}
	if (ann.kind === "arrow") {
		const [left, right] = arrowHeadPoints(ann.x1, ann.y1, ann.x2, ann.y2, ann.strokeWidth);
		const d = `M ${ann.x1} ${ann.y1} L ${ann.x2} ${ann.y2} M ${left.x} ${left.y} L ${ann.x2} ${ann.y2} L ${right.x} ${right.y}`;
		return <path d={d} fill="none" stroke={ann.color} strokeWidth={ann.strokeWidth} strokeLinecap="round" strokeLinejoin="round" />;
	}
	if (ann.points.length < 2) return null;
	const pts = ann.points.map((p) => `${p.x},${p.y}`).join(" ");
	return <polyline points={pts} fill="none" stroke={ann.color} strokeWidth={ann.strokeWidth} strokeLinecap="round" strokeLinejoin="round" />;
}

// ---- Conversation / group gallery context ----------------------------------------------------------

interface RegisteredSlide {
	id: string;
	element: () => HTMLElement | null;
	entry: LightboxSlideEntry;
}

interface GalleryContextValue {
	register: (id: string, record: RegisteredSlide) => void;
	unregister: (id: string) => void;
	openSlide: (id: string) => void;
}

const LightboxGalleryContext = createContext<GalleryContextValue | null>(null);
const LightboxGroupContext = createContext<string | undefined>(undefined);

/** Tags descendant lightbox triggers with a shared message group id so the filmstrip separates different messages. */
export function LightboxGroupProvider({ groupId, children }: { groupId: string; children: ReactNode }) {
	return <LightboxGroupContext.Provider value={groupId}>{children}</LightboxGroupContext.Provider>;
}

function compareDomOrder(a: RegisteredSlide, b: RegisteredSlide): number {
	const ea = a.element();
	const eb = b.element();
	if (!ea || !eb || ea === eb) return 0;
	const pos = ea.compareDocumentPosition(eb);
	if (pos & Node.DOCUMENT_POSITION_FOLLOWING) return -1;
	if (pos & Node.DOCUMENT_POSITION_PRECEDING) return 1;
	return 0;
}

/**
 * Collects every mounted lightbox trigger (`ImageLightboxAttachment`, `ImageLightboxTrigger`,
 * exported image `DesignChip`, etc.) inside a conversation into a single continuous slideshow
 * ordered by DOM position, with zero re-renders while the dialog is closed.
 */
export function LightboxGalleryProvider({ children }: { children: ReactNode }) {
	const recordsRef = useRef<Map<string, RegisteredSlide>>(new Map());
	const [open, setOpen] = useState(false);
	const [slides, setSlides] = useState<LightboxSlideEntry[]>([]);
	const [initialIndex, setInitialIndex] = useState(0);

	const register = useCallback((id: string, record: RegisteredSlide) => {
		recordsRef.current.set(id, record);
	}, []);

	const unregister = useCallback((id: string) => {
		recordsRef.current.delete(id);
	}, []);

	const openSlide = useCallback((id: string) => {
		const ordered = [...recordsRef.current.values()]
			.filter((r) => r.element()?.isConnected)
			.sort(compareDomOrder);
		const idx = ordered.findIndex((r) => r.id === id);
		if (idx < 0) return;
		setSlides(ordered.map((r) => ({ ...r.entry, key: r.id })));
		setInitialIndex(idx);
		setOpen(true);
	}, []);

	const value = useMemo<GalleryContextValue>(
		() => ({ register, unregister, openSlide }),
		[register, unregister, openSlide],
	);

	return (
		<LightboxGalleryContext.Provider value={value}>
			{children}
			{open && slides.length > 0 ? (
				<LightboxDialog open={open} onOpenChange={setOpen} slides={slides} initialIndex={initialIndex} />
			) : null}
		</LightboxGalleryContext.Provider>
	);
}

// ---- LightboxDialog --------------------------------------------------------------------------------

/**
 * Controlled zoomable, pannable, annotatable lightbox dialog for single images, diagrams, or image slideshows.
 *
 * Uses a fixed viewport-sized frame centered via `inset-0 m-auto` and a single GPU-transformed
 * camera layer (`translate3d` + `scale` via `@/lib/pan-zoom`, shared with `Design.tsx`) so zooming
 * across any level never reflows or jumps.
 */
export function LightboxDialog({
	open,
	onOpenChange,
	trigger,
	slides,
	initialIndex = 0,
	src = "",
	alt = "",
	title,
	surface = false,
	onContextMenu,
	resolveSourceBlob,
	onCopy,
	onShare,
	onShareMany,
	onAttach,
	onAttachMany,
	attachMode = "attach",
}: LightboxDialogProps) {
	const items = useMemo<readonly LightboxSlideEntry[]>(() => {
		if (slides && slides.length > 0) return slides;
		return [{ src, alt, title, surface, onContextMenu, resolveSourceBlob, onCopy, onShare, onShareMany, onAttach, onAttachMany }];
	}, [slides, src, alt, title, surface, onContextMenu, resolveSourceBlob, onCopy, onShare, onShareMany, onAttach, onAttachMany]);

	const isSlideshow = items.length > 1;
	const [navState, setNavState] = useState<{ index: number; dir: -1 | 0 | 1 }>(() => ({
		index: clampSlideIndex(initialIndex, items.length),
		dir: 0,
	}));
	const safeIndex = clampSlideIndex(navState.index, items.length);
	const slideDir = navState.dir;
	const active = items[safeIndex] ?? items[0];
	const activeKey = slideKeyOf(active, safeIndex);
	const activeSrc = active.src;
	const activeAlt = active.alt ?? "";
	const activeTitle = active.title;
	const activeSurface = active.surface ?? false;
	const activeContextMenu = active.onContextMenu ?? onContextMenu;
	const activeOnCopy = active.onCopy ?? onCopy;
	const activeOnShare = active.onShare ?? onShare;
	const activeOnShareMany = active.onShareMany ?? onShareMany;
	const activeOnAttach = active.onAttach ?? onAttach;
	const activeOnAttachMany = active.onAttachMany ?? onAttachMany;
	const shareBtnRef = useRef<HTMLButtonElement>(null);

	const groupBreaks = useMemo(() => slideGroupBreaks(items), [items]);
	const hasPrev = isSlideshow && safeIndex > 0;
	const hasNext = isSlideshow && safeIndex < items.length - 1;

	const [viewportEl, setViewportEl] = useState<HTMLDivElement | null>(null);
	const [naturalState, setNaturalState] = useState<{ key: string; size: Size } | null>(null);
	const [loadedKey, setLoadedKey] = useState<string | null>(null);
	const [errorKey, setErrorKey] = useState<string | null>(null);
	const [failedKeys, setFailedKeys] = useState<Set<string>>(() => new Set());
	const [relZoomPct, setRelZoomPct] = useState(100);
	const [canZoomOut, setCanZoomOut] = useState(true);
	const [canZoomIn, setCanZoomIn] = useState(true);
	const [tool, setTool] = useState<AnnotationTool>("pan");
	const [color, setColor] = useState<string>(ANNOTATION_COLORS[0].value);
	const [annotationsByKey, setAnnotationsByKey] = useState<Record<string, Annotation[]>>({});
	const [draft, setDraft] = useState<Annotation | null>(null);
	const [spaceHeld, setSpaceHeld] = useState(false);
	const [panning, setPanning] = useState(false);
	const [busy, setBusy] = useState<"copy" | "share" | "attach" | null>(null);
	const [copied, setCopied] = useState(false);

	const loadError = !activeSrc || errorKey === activeKey || failedKeys.has(activeKey);
	const ready = loadedKey === activeKey && !loadError;
	const natural = naturalState?.key === activeKey && !loadError ? naturalState.size : null;

	const annotations = annotationsByKey[activeKey] ?? [];
	const setCurrentAnnotations = useCallback(
		(updater: Annotation[] | ((prev: Annotation[]) => Annotation[])) => {
			setAnnotationsByKey((map) => {
				const prev = map[activeKey] ?? [];
				const next = typeof updater === "function" ? updater(prev) : updater;
				if (next.length === 0) {
					if (!(activeKey in map)) return map;
					const { [activeKey]: _, ...rest } = map;
					return rest;
				}
				return { ...map, [activeKey]: next };
			});
		},
		[activeKey],
	);

	const imgRef = useRef<HTMLImageElement>(null);
	const layerRef = useRef<HTMLDivElement>(null);
	const thumbRefs = useRef<Map<number, HTMLButtonElement>>(new Map());
	const cameraRef = useRef<Camera>({ x: 0, y: 0, zoom: 1 });
	const fitZoomRef = useRef(1);
	const naturalRef = useRef<Size | null>(null);
	const viewportRef = useRef<HTMLDivElement | null>(null);
	const rafRef = useRef(0);
	const toolRef = useRef(tool);
	const colorRef = useRef(color);
	const spaceHeldRef = useRef(spaceHeld);
	const loadErrorRef = useRef(loadError);
	const activeKeyRef = useRef(activeKey);
	const prevSessionRef = useRef({ open, initialIndex, slides });
	const activePointersRef = useRef<Set<number>>(new Set());
	const dragRef = useRef<
		| { kind: "pan"; pointerId: number; lastX: number; lastY: number }
		| { kind: "swipe"; pointerId: number; startX: number; startY: number }
		| { kind: "draw"; pointerId: number; start: Point; strokeWidth: number; tool: Exclude<AnnotationTool, "pan">; color: string }
		| null
	>(null);
	const draftRef = useRef<Annotation | null>(null);
	const lastTouchToggleRef = useRef(0);
	const copiedTimerRef = useRef<number | undefined>(undefined);

	viewportRef.current = viewportEl;
	naturalRef.current = natural;
	toolRef.current = tool;
	colorRef.current = color;
	spaceHeldRef.current = spaceHeld;
	loadErrorRef.current = loadError;
	activeKeyRef.current = activeKey;
	draftRef.current = draft;

	const markFailed = useCallback((key: string) => {
		setFailedKeys((prev) => {
			if (prev.has(key)) return prev;
			const next = new Set(prev);
			next.add(key);
			return next;
		});
	}, []);

	const goToSlide = useCallback(
		(nextIndex: number) => {
			setNavState((cur) => {
				const clamped = clampSlideIndex(nextIndex, items.length);
				if (clamped === cur.index) return cur;
				return { index: clamped, dir: clamped > cur.index ? 1 : -1 };
			});
		},
		[items.length],
	);

	const goPrev = useCallback(() => {
		setNavState((cur) => {
			const next = stepSlideIndex(cur.index, items.length, "prev");
			return next === cur.index ? cur : { index: next, dir: -1 };
		});
	}, [items.length]);

	const goNext = useCallback(() => {
		setNavState((cur) => {
			const next = stepSlideIndex(cur.index, items.length, "next");
			return next === cur.index ? cur : { index: next, dir: 1 };
		});
	}, [items.length]);

	// Reset session-scoped state only when the dialog opens/closes or receives a new slideshow session.
	// Skipping the initial mount avoids clearing synchronous image onError/onLoad events fired on first paint.
	useEffect(() => {
		const prev = prevSessionRef.current;
		if (prev.open === open && prev.initialIndex === initialIndex && prev.slides === slides) return;
		prevSessionRef.current = { open, initialIndex, slides };
		setNavState({ index: clampSlideIndex(initialIndex, items.length), dir: 0 });
		setTool("pan");
		setAnnotationsByKey({});
		setFailedKeys(new Set());
		setLoadedKey(null);
		setErrorKey(null);
		setNaturalState(null);
		setSpaceHeld(false);
	}, [open, initialIndex, slides, items.length]);

	// The dialog portal can mount after the first render. Reveal the initial slide and keyboard
	// focus immediately; only animate when following a change elsewhere in the gallery.
	useLayoutEffect(() => {
		if (!open || !isSlideshow || !viewportEl) return;
		const el = thumbRefs.current.get(safeIndex);
		const animate = slideDir && el !== document.activeElement && !window.matchMedia("(prefers-reduced-motion: reduce)").matches;
		el?.scrollIntoView({ behavior: animate ? "smooth" : "instant", block: "nearest", inline: "center" });
	}, [open, isSlideshow, viewportEl, safeIndex, slideDir]);

	const flushCamera = useCallback(() => {
		rafRef.current = 0;
		const layer = layerRef.current;
		const c = cameraRef.current;
		if (layer) {
			layer.style.transform = `translate3d(${c.x}px, ${c.y}px, 0) scale(${c.zoom})`;
		}
		const fit = fitZoomRef.current || 1;
		const bounds = lightboxZoomBounds(fit);
		const pct = Math.max(1, Math.round((c.zoom / fit) * 100));
		setRelZoomPct((prev) => (prev === pct ? prev : pct));
		setCanZoomOut(c.zoom > bounds.min + 1e-4);
		setCanZoomIn(c.zoom < bounds.max - 1e-4);
	}, []);

	const schedulePaint = useCallback(() => {
		if (!rafRef.current) rafRef.current = requestAnimationFrame(flushCamera);
	}, [flushCamera]);

	const commitCamera = useCallback(
		(next: Camera, immediate = false) => {
			const vp = viewportRef.current;
			const nat = naturalRef.current;
			const clamped = vp && nat ? clampCameraToBounds(next, { width: vp.clientWidth, height: vp.clientHeight }, nat, STAGE_PAD) : next;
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
		(nat?: Size | null, immediate = false) => {
			const vp = viewportRef.current;
			const size = nat ?? naturalRef.current;
			if (!vp || !size || vp.clientWidth < 16 || vp.clientHeight < 16) return;
			const fit = fitCameraToRect(
				{ width: vp.clientWidth, height: vp.clientHeight },
				{ x: 0, y: 0, width: size.width, height: size.height },
				{ padLeft: STAGE_PAD, padTop: STAGE_PAD, minZoom: 0.01, maxZoom: 1 },
			);
			fitZoomRef.current = fit.zoom;
			commitCamera(fit, immediate);
			setLoadedKey(activeKeyRef.current);
		},
		[commitCamera],
	);

	// Reset transient per-slide interaction state whenever the dialog opens, closes, or switches slide.
	useEffect(() => {
		if (rafRef.current) {
			cancelAnimationFrame(rafRef.current);
			rafRef.current = 0;
		}
		setRelZoomPct(100);
		setDraft(null);
		setPanning(false);
		setCopied(false);
		dragRef.current = null;
		activePointersRef.current.clear();
		return () => {
			if (rafRef.current) cancelAnimationFrame(rafRef.current);
			if (copiedTimerRef.current) window.clearTimeout(copiedTimerRef.current);
		};
	}, [open, activeKey, activeSrc]);

	// Measure cached images (or catch synchronously-failed images) before paint so transitions have zero flash.
	useLayoutEffect(() => {
		if (!open || !viewportEl || loadError) return;
		const img = imgRef.current;
		if (!img || !img.complete) return;
		if (img.naturalWidth > 0 && img.naturalHeight > 0) {
			const size = { width: img.naturalWidth, height: img.naturalHeight };
			naturalRef.current = size;
			setNaturalState({ key: activeKey, size });
			setErrorKey((prev) => (prev === activeKey ? null : prev));
			fitToViewport(size, true);
		} else if (activeSrc) {
			setLoadedKey((prev) => (prev === activeKey ? null : prev));
			setErrorKey(activeKey);
			markFailed(activeKey);
		}
	}, [open, activeKey, activeSrc, viewportEl, loadError, fitToViewport, markFailed]);

	// Keep fitted images fitted (and zoomed images clamped) when the window or dialog resizes.
	useEffect(() => {
		if (!open || !viewportEl) return;
		const ro = new ResizeObserver(() => {
			const nat = naturalRef.current;
			if (!nat || viewportEl.clientWidth < 16 || viewportEl.clientHeight < 16) return;
			const prevFit = fitZoomRef.current || 1;
			const rel = cameraRef.current.zoom / prevFit;
			const nextFit = fitCameraToRect(
				{ width: viewportEl.clientWidth, height: viewportEl.clientHeight },
				{ x: 0, y: 0, width: nat.width, height: nat.height },
				{ padLeft: STAGE_PAD, padTop: STAGE_PAD, minZoom: 0.01, maxZoom: 1 },
			);
			fitZoomRef.current = nextFit.zoom;
			if (Math.abs(rel - 1) < 0.02) {
				commitCamera(nextFit, true);
			} else {
				const bounds = lightboxZoomBounds(nextFit.zoom);
				const z = Math.min(bounds.max, Math.max(bounds.min, nextFit.zoom * rel));
				commitCamera({ ...cameraRef.current, zoom: z }, true);
			}
		});
		ro.observe(viewportEl);
		return () => ro.disconnect();
	}, [open, viewportEl, commitCamera]);

	const zoomByFactorAt = useCallback(
		(factor: number, focal: Point) => {
			if (loadErrorRef.current) return;
			const bounds = lightboxZoomBounds(fitZoomRef.current);
			const next = zoomCameraAt(cameraRef.current, factor, { x: focal.x, y: focal.y, space: "viewport" }, bounds);
			commitCamera(next);
		},
		[commitCamera],
	);

	const panBy = useCallback(
		(dx: number, dy: number) => {
			if (loadErrorRef.current) return;
			commitCamera(panCamera(cameraRef.current, dx, dy));
		},
		[commitCamera],
	);

	const zoomToRelative = useCallback(
		(nextRel: number, focal?: Point) => {
			if (loadErrorRef.current) return;
			const vp = viewportRef.current;
			const fit = fitZoomRef.current || 1;
			const target = fit * nextRel;
			const c = cameraRef.current;
			const center = focal ?? (vp ? { x: vp.clientWidth / 2, y: vp.clientHeight / 2 } : { x: 0, y: 0 });
			if (Math.abs(nextRel - 1) < 0.001) {
				fitToViewport();
				return;
			}
			zoomByFactorAt(target / c.zoom, center);
		},
		[fitToViewport, zoomByFactorAt],
	);

	// Shared multi-platform pan/zoom gestures (wheel, Safari trackpad gesture*, mobile 2-finger pinch/pan, double-tap).
	useEffect(() => {
		if (!open || !viewportEl) return;
		return attachPanZoomGestures(viewportEl, {
			onWheel: (w) => {
				const act = resolveWheelGesture(w);
				if (act.kind === "zoom") zoomByFactorAt(act.factor, act.focal);
				else panBy(act.dx, act.dy);
			},
			onZoom: zoomByFactorAt,
			onPan: panBy,
			onDoubleTap: (focal) => {
				if (toolRef.current !== "pan" || loadErrorRef.current) return;
				lastTouchToggleRef.current = Date.now();
				const rel = cameraRef.current.zoom / (fitZoomRef.current || 1);
				zoomToRelative(toggleRelZoom(rel), focal);
			},
		});
	}, [open, viewportEl, zoomByFactorAt, panBy, zoomToRelative]);

	// Keyboard shortcuts (←/→/Home/End slide nav, +/-/0 zoom, Cmd/Ctrl+Z undo, Space temporary pan, V/R/A/D tools).
	useEffect(() => {
		if (!open) return;
		const onKeyDown = (e: KeyboardEvent) => {
			if (e.altKey) return;
			const target = e.target as HTMLElement | null;
			if (target && (target.tagName === "INPUT" || target.tagName === "TEXTAREA" || target.tagName === "SELECT" || target.isContentEditable)) {
				return;
			}
			// This listener runs in capture, before Base UI's roving focus and native button activation.
			if (e.code === "Space" && target?.closest("button")) return;
			if (isSlideshow && !e.metaKey && !e.ctrlKey) {
				if (target?.closest('[data-slot="toggle-group"], [role="tablist"]') && ["ArrowLeft", "ArrowRight", "Home", "End"].includes(e.key)) return;
				if (e.key === "ArrowLeft") {
					e.preventDefault();
					e.stopPropagation();
					goPrev();
					return;
				}
				if (e.key === "ArrowRight") {
					e.preventDefault();
					e.stopPropagation();
					goNext();
					return;
				}
				if (e.key === "Home") {
					e.preventDefault();
					e.stopPropagation();
					goToSlide(0);
					return;
				}
				if (e.key === "End") {
					e.preventDefault();
					e.stopPropagation();
					goToSlide(items.length - 1);
					return;
				}
			}
			if (e.code === "Space" && !e.repeat && !e.metaKey && !e.ctrlKey) {
				e.preventDefault();
				setSpaceHeld(true);
				return;
			}
			if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "z" && !e.shiftKey) {
				e.preventDefault();
				setCurrentAnnotations((prev) => (prev.length ? prev.slice(0, -1) : prev));
				return;
			}
			if (e.metaKey || e.ctrlKey) return;
			if (e.key === "+" || e.key === "=") {
				e.preventDefault();
				const rel = cameraRef.current.zoom / (fitZoomRef.current || 1);
				zoomToRelative(stepZoom(rel, ZOOM_STEPS, "in"));
			} else if (e.key === "-" || e.key === "_") {
				e.preventDefault();
				const rel = cameraRef.current.zoom / (fitZoomRef.current || 1);
				zoomToRelative(stepZoom(rel, ZOOM_STEPS, "out"));
			} else if (e.key === "0") {
				e.preventDefault();
				fitToViewport();
			} else if (e.key.toLowerCase() === "v" || e.key.toLowerCase() === "h") {
				setTool("pan");
			} else if (e.key.toLowerCase() === "r") {
				setTool("rect");
			} else if (e.key.toLowerCase() === "a") {
				setTool("arrow");
			} else if (e.key.toLowerCase() === "d") {
				setTool("draw");
			}
		};
		const onKeyUp = (e: KeyboardEvent) => {
			if (e.code === "Space") setSpaceHeld(false);
		};
		const onBlur = () => setSpaceHeld(false);
		window.addEventListener("keydown", onKeyDown, true);
		window.addEventListener("keyup", onKeyUp);
		window.addEventListener("blur", onBlur);
		return () => {
			window.removeEventListener("keydown", onKeyDown, true);
			window.removeEventListener("keyup", onKeyUp);
			window.removeEventListener("blur", onBlur);
		};
	}, [open, isSlideshow, items.length, goPrev, goNext, goToSlide, setCurrentAnnotations, zoomToRelative, fitToViewport]);

	const pointerToImage = (clientX: number, clientY: number): Point | null => {
		const vp = viewportRef.current;
		const nat = naturalRef.current;
		if (!vp || !nat) return null;
		const rect = vp.getBoundingClientRect();
		const world = viewportToWorld(cameraRef.current, { x: clientX - rect.left, y: clientY - rect.top });
		return clampPointToImage(world, nat);
	};

	const onStagePointerDown: React.PointerEventHandler<HTMLDivElement> = (e) => {
		if (e.pointerType === "mouse" && e.button !== 0) return;
		e.currentTarget.focus({ preventScroll: true });
		activePointersRef.current.add(e.pointerId);
		// Second touch finger starting a pinch cancels any single-finger drag/draw/swipe cleanly.
		if (activePointersRef.current.size > 1) {
			dragRef.current = null;
			setDraft(null);
			setPanning(false);
			return;
		}
		const effectiveTool = spaceHeldRef.current ? "pan" : toolRef.current;
		const relZoom = cameraRef.current.zoom / (fitZoomRef.current || 1);
		// On touch at 100% fit (or on a failed slide), horizontal swipe flips slides cleanly instead of panning a fitted image.
		if (isSlideshow && effectiveTool === "pan" && e.pointerType === "touch" && (loadErrorRef.current || relZoom <= 1.05)) {
			e.currentTarget.setPointerCapture(e.pointerId);
			dragRef.current = { kind: "swipe", pointerId: e.pointerId, startX: e.clientX, startY: e.clientY };
			return;
		}
		if (loadErrorRef.current) return;
		if (effectiveTool === "pan") {
			e.currentTarget.setPointerCapture(e.pointerId);
			dragRef.current = { kind: "pan", pointerId: e.pointerId, lastX: e.clientX, lastY: e.clientY };
			setPanning(true);
			return;
		}
		const nat = naturalRef.current;
		const start = pointerToImage(e.clientX, e.clientY);
		if (!nat || !start) return;
		e.preventDefault();
		e.currentTarget.setPointerCapture(e.pointerId);
		const strokeWidth = strokeWidthForImage(nat, fitZoomRef.current);
		const col = colorRef.current;
		dragRef.current = { kind: "draw", pointerId: e.pointerId, start, strokeWidth, tool: effectiveTool, color: col };
		if (effectiveTool === "rect") {
			setDraft({ kind: "rect", color: col, strokeWidth, x: start.x, y: start.y, width: 0, height: 0 });
		} else if (effectiveTool === "arrow") {
			setDraft({ kind: "arrow", color: col, strokeWidth, x1: start.x, y1: start.y, x2: start.x, y2: start.y });
		} else {
			setDraft({ kind: "draw", color: col, strokeWidth, points: [start] });
		}
	};

	const onStagePointerMove: React.PointerEventHandler<HTMLDivElement> = (e) => {
		const drag = dragRef.current;
		if (!drag || drag.pointerId !== e.pointerId) return;
		if (drag.kind === "swipe") return;
		if (drag.kind === "pan") {
			const dx = e.clientX - drag.lastX;
			const dy = e.clientY - drag.lastY;
			drag.lastX = e.clientX;
			drag.lastY = e.clientY;
			panBy(dx, dy);
			return;
		}
		const pt = pointerToImage(e.clientX, e.clientY);
		if (!pt) return;
		if (drag.tool === "rect") {
			const r = normalizeRect(drag.start, pt);
			setDraft({ kind: "rect", color: drag.color, strokeWidth: drag.strokeWidth, ...r });
		} else if (drag.tool === "arrow") {
			setDraft({ kind: "arrow", color: drag.color, strokeWidth: drag.strokeWidth, x1: drag.start.x, y1: drag.start.y, x2: pt.x, y2: pt.y });
		} else {
			setDraft((prev) => {
				if (!prev || prev.kind !== "draw") return prev;
				const last = prev.points[prev.points.length - 1];
				if (last && Math.hypot(pt.x - last.x, pt.y - last.y) < 1.5) return prev;
				return { ...prev, points: [...prev.points, pt] };
			});
		}
	};

	const endStagePointer: React.PointerEventHandler<HTMLDivElement> = (e) => {
		activePointersRef.current.delete(e.pointerId);
		const drag = dragRef.current;
		if (!drag || drag.pointerId !== e.pointerId) return;
		dragRef.current = null;
		if (drag.kind === "swipe") {
			const dir = resolveSwipeDirection(e.clientX - drag.startX, e.clientY - drag.startY);
			if (dir === "prev") goPrev();
			else if (dir === "next") goNext();
			return;
		}
		if (drag.kind === "pan") {
			setPanning(false);
			return;
		}
		const finished = draftRef.current;
		setDraft(null);
		if (finished && isMeaningfulAnnotation(finished)) {
			setCurrentAnnotations((prev) => [...prev, finished]);
		}
	};

	const onStageDoubleClick: React.MouseEventHandler<HTMLDivElement> = (e) => {
		if (toolRef.current !== "pan" || spaceHeldRef.current || loadErrorRef.current) return;
		if (Date.now() - lastTouchToggleRef.current < 400) return;
		const vp = viewportRef.current;
		if (!vp) return;
		const rect = vp.getBoundingClientRect();
		const rel = cameraRef.current.zoom / (fitZoomRef.current || 1);
		zoomToRelative(toggleRelZoom(rel), { x: e.clientX - rect.left, y: e.clientY - rect.top });
	};

	const renderSlidePngBlob = useCallback(
		async (slide: LightboxSlideEntry, slideAnnotations: readonly Annotation[], liveImg: HTMLImageElement | null): Promise<Blob> => {
			const resolver = slide.resolveSourceBlob ?? resolveSourceBlob;
			let sourceImg: HTMLImageElement;
			let revokeUrl: string | undefined;
			if (resolver) {
				try {
					const blob = await resolver();
					revokeUrl = URL.createObjectURL(blob);
					sourceImg = await loadImageElement(revokeUrl);
				} catch {
					if (liveImg && liveImg.complete && liveImg.naturalWidth) {
						sourceImg = liveImg;
					} else {
						sourceImg = await loadImageElement(slide.src);
					}
				}
			} else if (liveImg && liveImg.complete && liveImg.naturalWidth) {
				sourceImg = liveImg;
			} else {
				sourceImg = await loadImageElement(slide.src);
			}
			try {
				const w = sourceImg.naturalWidth || sourceImg.width;
				const h = sourceImg.naturalHeight || sourceImg.height;
				const canvas = document.createElement("canvas");
				canvas.width = w;
				canvas.height = h;
				const ctx = canvas.getContext("2d");
				if (!ctx) throw new Error("no canvas context");
				ctx.drawImage(sourceImg, 0, 0, w, h);
				if (slideAnnotations.length) drawAnnotationsToContext(ctx, slideAnnotations);
				return await new Promise<Blob>((resolve, reject) => {
					canvas.toBlob((blob) => (blob ? resolve(blob) : reject(new Error("could not encode png"))), "image/png");
				});
			} finally {
				if (revokeUrl) URL.revokeObjectURL(revokeUrl);
			}
		},
		[resolveSourceBlob],
	);

	const annotatedSlides = useMemo(
		() =>
			items
				.map((slide, idx) => {
					const key = slideKeyOf(slide, idx);
					const notes = annotationsByKey[key];
					const attachMany = slide.onAttachMany ?? onAttachMany;
					const attachOne = slide.onAttach ?? onAttach;
					return notes && notes.length > 0 && !failedKeys.has(key) && (attachMany || attachOne)
						? { slide, idx, key, notes, attachMany, attachOne }
						: null;
				})
				.filter((entry): entry is NonNullable<typeof entry> => entry !== null),
		[items, annotationsByKey, failedKeys, onAttachMany, onAttach],
	);

	const annotatedShareSlides = useMemo(
		() =>
			items
				.map((slide, idx) => {
					const key = slideKeyOf(slide, idx);
					const notes = annotationsByKey[key];
					const shareMany = slide.onShareMany ?? onShareMany;
					const shareOne = slide.onShare ?? onShare;
					return notes && notes.length > 0 && !failedKeys.has(key) && (shareMany || shareOne)
						? { slide, idx, key, notes, shareMany, shareOne }
						: null;
				})
				.filter((entry): entry is NonNullable<typeof entry> => entry !== null),
		[items, annotationsByKey, failedKeys, onShareMany, onShare],
	);

	const shareableSlides = useMemo(
		() =>
			items
				.map((slide, idx) => {
					const key = slideKeyOf(slide, idx);
					const notes = annotationsByKey[key] ?? [];
					const shareMany = slide.onShareMany ?? onShareMany;
					const shareOne = slide.onShare ?? onShare;
					return !failedKeys.has(key) && (shareMany || shareOne)
						? { slide, idx, key, notes, shareMany, shareOne }
						: null;
				})
				.filter((entry): entry is NonNullable<typeof entry> => entry !== null),
		[items, annotationsByKey, failedKeys, onShareMany, onShare],
	);

	const handleCopy = async () => {
		if (busy || loadError || !ready) return;
		setBusy("copy");
		try {
			const blob = await renderSlidePngBlob(active, annotations, imgRef.current);
			if (activeOnCopy) {
				await activeOnCopy(blob);
			} else if (typeof ClipboardItem !== "undefined" && navigator.clipboard?.write) {
				await navigator.clipboard.write([new ClipboardItem({ "image/png": blob })]);
			}
			setCopied(true);
			if (copiedTimerRef.current) window.clearTimeout(copiedTimerRef.current);
			copiedTimerRef.current = window.setTimeout(() => setCopied(false), 1500);
		} catch {
			// Copy errors are surfaced by onCopy when present.
		} finally {
			setBusy(null);
		}
	};

	const shareSlideBatch = async (
		entries: ReadonlyArray<{
			slide: LightboxSlideEntry;
			key: string;
			notes: readonly Annotation[];
			shareMany?: LightboxSlideEntry["onShareMany"];
			shareOne?: LightboxSlideEntry["onShare"];
		}>,
	) => {
		if (busy || !entries.length) return;
		setBusy("share");
		try {
			const anchor = anchorOf(shareBtnRef.current);
			const usedNames = new Set<string>();
			const exported: Array<{ blob: Blob; name: string }> = [];
			for (const entry of entries) {
				if (exported.length >= MAX_SHARE_FILES) break;
				try {
					const blob = await renderSlidePngBlob(entry.slide, entry.notes, entry.key === activeKey ? imgRef.current : null);
					const base = (entry.slide.title || entry.slide.alt || "image").trim() || "image";
					const name = entry.notes.length > 0 ? uniqueAnnotatedFilename(base, usedNames) : uniqueSlideFilename(base, usedNames);
					exported.push({ blob, name });
				} catch {
					setFailedKeys((prev) => {
						if (prev.has(entry.key)) return prev;
						const next = new Set(prev);
						next.add(entry.key);
						return next;
					});
				}
			}
			if (!exported.length) return;
			const batchShare = entries.find((e) => e.shareMany)?.shareMany ?? activeOnShareMany;
			if (exported.length === 1 && activeOnShare && !batchShare) {
				await activeOnShare(exported[0].blob, exported[0].name, anchor);
			} else if (batchShare) {
				await batchShare(exported, anchor);
			} else if (entries[0]?.shareOne) {
				await entries[0].shareOne(exported[0].blob, exported[0].name, anchor);
			}
		} catch {
			// Share errors are surfaced by onShare / onShareMany.
		} finally {
			setBusy(null);
		}
	};

	const handleShareCurrent = async () => {
		if ((!activeOnShare && !activeOnShareMany) || busy || loadError || !ready) return;
		setBusy("share");
		try {
			const blob = await renderSlidePngBlob(active, annotations, imgRef.current);
			const base = (activeTitle || activeAlt || "image").trim() || "image";
			const name = annotations.length > 0 ? annotatedFilename(base) : base.toLowerCase().endsWith(".png") ? base : `${base}.png`;
			const anchor = anchorOf(shareBtnRef.current);
			if (activeOnShare) await activeOnShare(blob, name, anchor);
			else if (activeOnShareMany) await activeOnShareMany([{ blob, name }], anchor);
		} catch {
			// Share errors are surfaced by onShare.
		} finally {
			setBusy(null);
		}
	};

	const handleSharePrimary = async () => {
		if (annotatedShareSlides.length > 0) {
			await shareSlideBatch(annotatedShareSlides);
			return;
		}
		await handleShareCurrent();
	};

	const handleAttach = async () => {
		if (busy) return;
		if (annotatedSlides.length > 0) {
			setBusy("attach");
			try {
				const usedNames = new Set<string>();
				const files: Array<{ file: File; attachOne?: (file: File) => Promise<void> }> = [];
				for (const entry of annotatedSlides) {
					const blob = await renderSlidePngBlob(entry.slide, entry.notes, entry.key === activeKey ? imgRef.current : null);
					const name = uniqueAnnotatedFilename(entry.slide.title || entry.slide.alt, usedNames);
					files.push({ file: new File([blob], name, { type: "image/png" }), attachOne: entry.attachOne });
				}
				const batchAttach = annotatedSlides[0]?.attachMany;
				if (batchAttach) {
					await batchAttach(files.map((f) => f.file));
				} else {
					for (const { file, attachOne } of files) {
						if (attachOne) await attachOne(file);
					}
				}
				onOpenChange(false);
			} finally {
				setBusy(null);
			}
			return;
		}
		if ((!activeOnAttach && !activeOnAttachMany) || loadError || !ready) return;
		setBusy("attach");
		try {
			const blob = await renderSlidePngBlob(active, annotations, imgRef.current);
			const file = new File([blob], annotatedFilename(activeTitle || activeAlt), { type: "image/png" });
			if (activeOnAttachMany) await activeOnAttachMany([file]);
			else if (activeOnAttach) await activeOnAttach(file);
			onOpenChange(false);
		} finally {
			setBusy(null);
		}
	};

	const heading = activeTitle ?? (activeAlt || "Picture");
	const annotatedCount = annotatedSlides.length;
	const annotatedShareCount = annotatedShareSlides.length;
	const isReplace = attachMode === "replace";
	const hasAttachAction = isReplace ? annotatedCount > 0 : annotatedCount > 0 || Boolean(activeOnAttach || activeOnAttachMany);
	const hasShareAction = annotatedShareCount > 0 || Boolean(activeOnShare || activeOnShareMany);
	const canBatchShare =
		isSlideshow &&
		Boolean(activeOnShareMany || shareableSlides.some((e) => e.shareMany)) &&
		shareableSlides.length > 1;
	const attachLabel = isReplace
		? annotatedCount > 1
			? `Save ${annotatedCount}`
			: "Save"
		: annotatedCount > 1
			? `Attach ${annotatedCount} annotated`
			: annotatedCount === 1
				? "Attach annotated"
				: "Attach";
	const annotatedShareLabel =
		annotatedShareCount > MAX_SHARE_FILES
			? `Share first ${MAX_SHARE_FILES} annotated`
			: annotatedShareCount > 1
				? `Share ${annotatedShareCount} annotated`
				: "Share annotated";
	const sharePrimaryLabel = annotatedShareCount > 0 ? annotatedShareLabel : "Share";
	const shareAllLabel =
		shareableSlides.length > MAX_SHARE_FILES
			? `Share first ${MAX_SHARE_FILES} of ${shareableSlides.length}`
			: `Share all (${shareableSlides.length})`;
	const annotating = tool !== "pan" && !spaceHeld && !loadError;
	const showPalette = !loadError && (tool !== "pan" || annotations.length > 0);
	const relZoom = cameraRef.current.zoom / (fitZoomRef.current || 1);
	const stageCursor = loadError ? "cursor-default" : annotating ? "cursor-crosshair" : panning ? "cursor-grabbing" : "cursor-grab";
	const stopStageEvent = (e: React.SyntheticEvent) => e.stopPropagation();

	return (
		<Dialog open={open} onOpenChange={onOpenChange}>
			{trigger}
			<DialogContent
				showCloseButton={false}
				className="inset-0 m-auto flex h-[calc(100dvh-1.5rem)] w-[calc(100vw-1rem)] max-w-none translate-x-0 translate-y-0 flex-col sm:h-[calc(100dvh-2rem)] sm:w-[calc(100vw-2rem)] sm:max-w-none"
			>
				<DialogHeader className="flex-row items-center justify-between gap-2">
					<div className="flex min-w-0 flex-1 items-center gap-2">
						<DialogTitle className="min-w-0 truncate">{heading}</DialogTitle>
						{isSlideshow ? (
							<Badge variant="secondary" data-slot="lightbox-counter" className="shrink-0">
								<span className="font-mono tabular-nums">
									{safeIndex + 1} / {items.length}
								</span>
							</Badge>
						) : null}
					</div>
					<div className="flex shrink-0 items-center gap-1">
						<ButtonGroup>
							<HoverTooltip>
								<TooltipTrigger
									render={
										<Button
											variant="ghost"
											size="icon-xs"
											aria-label="Zoom out"
											disabled={loadError || !ready || !canZoomOut}
											onClick={() => zoomToRelative(stepZoom(relZoom, ZOOM_STEPS, "out"))}
										/>
									}
								>
									<ZoomOutIcon />
								</TooltipTrigger>
								<TooltipContent side="bottom">
									Zoom out<Kbd>-</Kbd>
								</TooltipContent>
							</HoverTooltip>
							<HoverTooltip>
								<TooltipTrigger
									render={
										<Button
											variant="ghost"
											size="xs"
											aria-label={`Zoom ${relZoomPct}%, reset to fit`}
											disabled={loadError || !ready}
											className="min-w-11 px-1.5"
											onClick={() => fitToViewport()}
										/>
									}
								>
									<span className="font-mono tabular-nums">{relZoomPct}%</span>
								</TooltipTrigger>
								<TooltipContent side="bottom">
									Fit to screen<Kbd>0</Kbd>
								</TooltipContent>
							</HoverTooltip>
							<HoverTooltip>
								<TooltipTrigger
									render={
										<Button
											variant="ghost"
											size="icon-xs"
											aria-label="Zoom in"
											disabled={loadError || !ready || !canZoomIn}
											onClick={() => zoomToRelative(stepZoom(relZoom, ZOOM_STEPS, "in"))}
										/>
									}
								>
									<ZoomInIcon />
								</TooltipTrigger>
								<TooltipContent side="bottom">
									Zoom in<Kbd>+</Kbd>
								</TooltipContent>
							</HoverTooltip>
						</ButtonGroup>
						<Separator orientation="vertical" className="mx-0.5 my-auto h-4" />
						<HoverTooltip>
							<TooltipTrigger
								render={<DialogClose render={<Button variant="ghost" size="icon-xs" aria-label="Close" />} />}
							>
								<XIcon />
							</TooltipTrigger>
							<TooltipContent side="bottom">
								Close<Kbd>esc</Kbd>
							</TooltipContent>
						</HoverTooltip>
					</div>
				</DialogHeader>

				<div
					ref={setViewportEl}
					data-slot="lightbox-stage"
					tabIndex={-1}
					className={cn(
						"relative min-h-0 min-w-0 flex-1 overflow-hidden rounded-md select-none touch-none",
						activeSurface ? "border bg-background" : "bg-muted/30",
						stageCursor,
					)}
					onDoubleClick={onStageDoubleClick}
					onPointerDown={onStagePointerDown}
					onPointerMove={onStagePointerMove}
					onPointerUp={endStagePointer}
					onPointerCancel={endStagePointer}
				>
					{isSlideshow ? (
						<>
							<HoverTooltip>
								<TooltipTrigger
									render={
										<Button
											variant="outline"
											size="icon-sm"
											data-action="lightbox-prev"
											aria-label="Previous image"
											disabled={!hasPrev}
											onClick={goPrev}
											onPointerDown={stopStageEvent}
											onDoubleClick={stopStageEvent}
											className="absolute inset-y-0 left-3 z-10 my-auto hidden rounded-full bg-card/95 shadow-xs sm:inline-flex"
										/>
									}
								>
									<ChevronLeftIcon />
								</TooltipTrigger>
								<TooltipContent side="right">
									Previous<Kbd>←</Kbd>
								</TooltipContent>
							</HoverTooltip>
							<HoverTooltip>
								<TooltipTrigger
									render={
										<Button
											variant="outline"
											size="icon-sm"
											data-action="lightbox-next"
											aria-label="Next image"
											disabled={!hasNext}
											onClick={goNext}
											onPointerDown={stopStageEvent}
											onDoubleClick={stopStageEvent}
											className="absolute inset-y-0 right-3 z-10 my-auto hidden rounded-full bg-card/95 shadow-xs sm:inline-flex"
										/>
									}
								>
									<ChevronRightIcon />
								</TooltipTrigger>
								<TooltipContent side="left">
									Next<Kbd>→</Kbd>
								</TooltipContent>
							</HoverTooltip>
						</>
					) : null}

					<div
						key={activeKey}
						data-slot="lightbox-slide"
						data-direction={slideDir > 0 ? "next" : slideDir < 0 ? "prev" : "none"}
						className={cn(
							"absolute inset-0",
							(ready || loadError) &&
								slideDir > 0 &&
								"motion-safe:animate-in motion-safe:fade-in-0 motion-safe:slide-in-from-right-8 motion-safe:duration-200 motion-safe:ease-out",
							(ready || loadError) &&
								slideDir < 0 &&
								"motion-safe:animate-in motion-safe:fade-in-0 motion-safe:slide-in-from-left-8 motion-safe:duration-200 motion-safe:ease-out",
						)}
					>
						{loadError ? (
							<div className="flex size-full items-center justify-center p-6">
								<Empty className="border-0">
									<EmptyHeader>
										<EmptyMedia variant="icon">
											<ImageOffIcon />
										</EmptyMedia>
										<EmptyTitle>Could not load image</EmptyTitle>
										<EmptyDescription>{heading}</EmptyDescription>
									</EmptyHeader>
								</Empty>
							</div>
						) : (
							<>
								{!ready ? <Skeleton className="absolute inset-4 rounded-md" /> : null}
								<div
									ref={layerRef}
									style={{ transformOrigin: "0 0", willChange: "transform" }}
									className={cn("absolute top-0 left-0", !ready && "opacity-0")}
								>
									<img
										ref={imgRef}
										src={activeSrc}
										alt={activeAlt}
										draggable={false}
										onContextMenu={activeContextMenu}
										onLoad={(e) => {
											const el = e.currentTarget;
											if (el.naturalWidth > 0 && el.naturalHeight > 0) {
												const size = { width: el.naturalWidth, height: el.naturalHeight };
												naturalRef.current = size;
												setNaturalState({ key: activeKey, size });
												setErrorKey((prev) => (prev === activeKey ? null : prev));
												fitToViewport(size, true);
											}
										}}
										onError={() => {
											setLoadedKey((prev) => (prev === activeKey ? null : prev));
											setErrorKey(activeKey);
											markFailed(activeKey);
										}}
										className="block max-w-none rounded-md select-none"
									/>
									{natural && (annotations.length > 0 || draft) ? (
										<svg
											aria-hidden
											viewBox={`0 0 ${natural.width} ${natural.height}`}
											width={natural.width}
											height={natural.height}
											className="pointer-events-none absolute inset-0 size-full overflow-visible"
										>
											{annotations.map((ann, idx) => (
												<AnnotationSvg key={idx} ann={ann} />
											))}
											{draft ? <AnnotationSvg ann={draft} /> : null}
										</svg>
									) : null}
								</div>
							</>
						)}
					</div>
				</div>

				{isSlideshow ? (
					<div data-slot="lightbox-filmstrip" className="flex shrink-0 items-center gap-1">
						<Button
							variant="ghost"
							size="icon-sm"
							data-action="lightbox-prev-mobile"
							aria-label="Previous image"
							disabled={!hasPrev}
							onClick={goPrev}
							className="shrink-0 sm:hidden"
						>
							<ChevronLeftIcon />
						</Button>
						<ScrollArea className="group/filmstrip min-w-0 flex-1">
							<div role="tablist" aria-label="Images" className="mx-auto flex w-max items-center gap-2 px-1 py-0.5 group-data-[has-overflow-x]/filmstrip:pb-3">
								{items.map((slide, idx) => {
									const key = slideKeyOf(slide, idx);
									const isActive = idx === safeIndex;
									const isFailed = !slide.src || failedKeys.has(key);
									const hasNotes = (annotationsByKey[key]?.length ?? 0) > 0;
									const label = slide.title ?? (slide.alt || `Image ${idx + 1}`);
									return (
										<Fragment key={key}>
											{groupBreaks.has(idx) ? (
												<Separator orientation="vertical" data-slot="lightbox-group-separator" className="my-auto h-6 shrink-0" />
											) : null}
											<HoverTooltip>
												<TooltipTrigger
													render={
														<button
															ref={(el) => {
																if (el) thumbRefs.current.set(idx, el);
																else thumbRefs.current.delete(idx);
															}}
															type="button"
															role="tab"
															aria-selected={isActive}
															tabIndex={isActive ? 0 : -1}
															onKeyDown={(e) => {
																if (e.metaKey || e.ctrlKey || e.altKey) return;
																const next = e.key === "Home" ? 0 : e.key === "End" ? items.length - 1
																	: e.key === "ArrowRight" ? idx + 1 : e.key === "ArrowLeft" ? idx - 1 : undefined;
																if (next === undefined) return;
																e.preventDefault();
																e.stopPropagation();
																const dest = clampSlideIndex(next, items.length);
																goToSlide(dest);
																thumbRefs.current.get(dest)?.focus({ preventScroll: true });
															}}
															aria-label={`${label} (${idx + 1} of ${items.length})`}
															data-slot="lightbox-thumb"
															data-active={isActive ? "" : undefined}
															onClick={() => goToSlide(idx)}
															className={cn(
																"relative flex size-11 shrink-0 cursor-pointer items-center justify-center overflow-hidden rounded-lg bg-muted outline-none transition-[opacity,border-color] duration-150 sm:size-12",
																isFailed && "bg-destructive/10 text-destructive",
																isActive ? "border-2 border-selection-mark p-0.5" : "border border-border opacity-60 hover:opacity-100",
																isFailed && !isActive && "border-dashed border-destructive/30",
															)}
														/>
													}
												>
													{isFailed ? (
														<ImageOffIcon className="size-4 shrink-0" aria-hidden />
													) : (
														<img
															src={slide.src}
															alt=""
															draggable={false}
															onError={() => markFailed(key)}
															className={cn("size-full object-cover select-none", isActive && "rounded-sm")}
														/>
													)}
													{hasNotes ? (
														<span
															aria-hidden
															data-slot="lightbox-thumb-annotated"
															className="absolute top-1 right-1 size-1.5 rounded-full bg-primary"
														/>
													) : null}
												</TooltipTrigger>
												<TooltipContent side="top">{label}</TooltipContent>
											</HoverTooltip>
										</Fragment>
									);
								})}
							</div>
							<ScrollBar orientation="horizontal" />
						</ScrollArea>
						<Button
							variant="ghost"
							size="icon-sm"
							data-action="lightbox-next-mobile"
							aria-label="Next image"
							disabled={!hasNext}
							onClick={goNext}
							className="shrink-0 sm:hidden"
						>
							<ChevronRightIcon />
						</Button>
					</div>
				) : null}

				<DialogFooter className="flex-row flex-wrap items-center justify-between gap-2.5 sm:justify-between">
					<div className="flex max-w-full flex-wrap items-center justify-between gap-2 sm:justify-start">
						<ToggleGroup
							variant="outline"
							size="sm"
							spacing={0}
							value={[tool]}
							disabled={loadError}
							onValueChange={(next) => {
								const picked = next[0] as AnnotationTool | undefined;
								if (picked) setTool(picked);
							}}
							aria-label="Lightbox tool"
						>
							<HoverTooltip>
								<TooltipTrigger render={<ToggleGroupItem value="pan" aria-label="Pan and zoom" />}>
									<HandIcon />
								</TooltipTrigger>
								<TooltipContent>
									Pan & zoom<Kbd>V</Kbd>
								</TooltipContent>
							</HoverTooltip>
							<HoverTooltip>
								<TooltipTrigger render={<ToggleGroupItem value="rect" aria-label="Rectangle" />}>
									<SquareIcon />
								</TooltipTrigger>
								<TooltipContent>
									Draw rectangle<Kbd>R</Kbd>
								</TooltipContent>
							</HoverTooltip>
							<HoverTooltip>
								<TooltipTrigger render={<ToggleGroupItem value="arrow" aria-label="Arrow" />}>
									<ArrowUpRightIcon />
								</TooltipTrigger>
								<TooltipContent>
									Draw arrow<Kbd>A</Kbd>
								</TooltipContent>
							</HoverTooltip>
							<HoverTooltip>
								<TooltipTrigger render={<ToggleGroupItem value="draw" aria-label="Freehand draw" />}>
									<PencilIcon />
								</TooltipTrigger>
								<TooltipContent>
									Freehand draw<Kbd>D</Kbd>
								</TooltipContent>
							</HoverTooltip>
						</ToggleGroup>

						{showPalette ? (
							<>
								<Separator orientation="vertical" className="my-auto hidden h-5 sm:block" />
								<ToggleGroup
									size="sm"
									spacing={0.5}
									value={[color]}
									onValueChange={(next) => {
										const picked = next[0];
										if (picked) setColor(picked);
									}}
									aria-label="Annotation color"
								>
									{ANNOTATION_COLORS.map((c) => (
										<HoverTooltip key={c.id}>
											<TooltipTrigger render={<ToggleGroupItem value={c.value} aria-label={c.label} className="px-0" />}>
												<span
													className="size-3.5 rounded-full border border-foreground/20"
													style={{ backgroundColor: c.value }}
												/>
											</TooltipTrigger>
											<TooltipContent>{c.label}</TooltipContent>
										</HoverTooltip>
									))}
								</ToggleGroup>
							</>
						) : null}
					</div>

					<div
						className={cn(
							"flex grow flex-wrap items-center gap-2 sm:justify-between",
							annotations.length > 0 && !loadError ? "justify-between" : "justify-end",
						)}
					>
						{annotations.length > 0 && !loadError ? (
							<div className="flex items-center gap-2">
								<Separator orientation="vertical" className="my-auto hidden h-5 sm:block" />
								<ButtonGroup>
									<HoverTooltip>
										<TooltipTrigger
											render={
												<Button
													variant="ghost"
													size="icon-xs"
													aria-label="Undo annotation"
													onClick={() => setCurrentAnnotations((prev) => prev.slice(0, -1))}
												/>
											}
										>
											<Undo2Icon />
										</TooltipTrigger>
										<TooltipContent>
											Undo<Kbd>{shortcut("⌘Z")}</Kbd>
										</TooltipContent>
									</HoverTooltip>
									<HoverTooltip>
										<TooltipTrigger
											render={
												<Button variant="ghost" size="icon-xs" aria-label="Clear annotations" onClick={() => setCurrentAnnotations([])} />
											}
										>
											<Trash2Icon />
										</TooltipTrigger>
										<TooltipContent>Clear annotations</TooltipContent>
									</HoverTooltip>
								</ButtonGroup>
							</div>
						) : (
							<span className="hidden sm:block" />
						)}

						<div className="flex items-center gap-1.5">
							<Button variant="ghost" size="xs" disabled={loadError || busy !== null} onClick={() => void handleCopy()}>
								{busy === "copy" ? (
									<Spinner data-icon="inline-start" />
								) : copied ? (
									<CheckIcon data-icon="inline-start" />
								) : (
									<CopyIcon data-icon="inline-start" />
								)}
								{copied ? "Copied" : "Copy"}
							</Button>
							{hasShareAction ? (() => {
								const ShareGlyph = shareIcon();
								const primaryBtn = (
									<Button
										ref={shareBtnRef}
										variant="ghost"
										size="xs"
										data-action="share"
										disabled={busy !== null || (annotatedShareCount === 0 && (loadError || !ready))}
										onClick={() => void handleSharePrimary()}
									>
										{busy === "share" ? <Spinner data-icon="inline-start" /> : <ShareGlyph data-icon="inline-start" />}
										{sharePrimaryLabel}
									</Button>
								);
								if (!canBatchShare) return primaryBtn;
								return (
									<ButtonGroup>
										{primaryBtn}
										<DropdownMenu>
											<DropdownMenuTrigger
												render={
													<Button
														variant="ghost"
														size="icon-xs"
														data-action="share-more"
														aria-label="More share options"
														disabled={busy !== null}
													/>
												}
											>
												<ChevronDownIcon />
											</DropdownMenuTrigger>
											<DropdownMenuContent side="top" align="end" className="w-fit min-w-44">
												<DropdownMenuItem disabled={loadError || !ready} onClick={() => void handleShareCurrent()}>
													Share this image
												</DropdownMenuItem>
												{annotatedShareCount > 0 ? (
													<DropdownMenuItem onClick={() => void shareSlideBatch(annotatedShareSlides)}>
														{annotatedShareLabel}
													</DropdownMenuItem>
												) : null}
												<DropdownMenuItem onClick={() => void shareSlideBatch(shareableSlides)}>
													{shareAllLabel}
												</DropdownMenuItem>
											</DropdownMenuContent>
										</DropdownMenu>
									</ButtonGroup>
								);
							})() : null}
							{hasAttachAction ? (
								<Button
									key={annotatedCount > 0 ? "annotated" : "plain"}
									variant={annotatedCount > 0 ? "default" : "secondary"}
									size="xs"
									disabled={busy !== null || (annotatedCount === 0 && loadError)}
									onClick={() => void handleAttach()}
								>
									{busy === "attach" ? (
										<Spinner data-icon="inline-start" />
									) : isReplace ? (
										<CheckIcon data-icon="inline-start" />
									) : (
										<PaperclipIcon data-icon="inline-start" />
									)}
									{attachLabel}
								</Button>
							) : null}
						</div>
					</div>
				</DialogFooter>
			</DialogContent>
		</Dialog>
	);
}

/** Shared registration hook for triggers mounted inside a `LightboxGalleryProvider`. Pass `null` to skip registration. */
export function useGalleryRegistration(
	elementRef: React.RefObject<HTMLElement | null>,
	entry: LightboxSlideEntry | null,
): { gallery: GalleryContextValue | null; id: string } {
	const gallery = useContext(LightboxGalleryContext);
	const groupId = useContext(LightboxGroupContext);
	const id = useId();
	const entryRef = useRef<LightboxSlideEntry | null>(null);
	entryRef.current = entry ? (groupId && !entry.groupId ? { ...entry, groupId } : entry) : null;

	useLayoutEffect(() => {
		if (!gallery || !entryRef.current) return;
		gallery.register(id, {
			id,
			element: () => elementRef.current,
			entry: entryRef.current,
		});
		return () => gallery.unregister(id);
	}, [gallery, id, elementRef, entry?.src, entry?.alt, entry?.title, entry?.surface, entry?.groupId, groupId, entry?.onContextMenu, entry?.resolveSourceBlob, entry?.onCopy, entry?.onShare, entry?.onShareMany, entry?.onAttach, entry?.onAttachMany]);

	return { gallery, id };
}

/** Clickable image attachment card (stock `Attachment` + `AttachmentTrigger`) that opens in the lightbox dialog. */
export function ImageLightboxAttachment({
	src,
	alt = "",
	ariaLabel,
	size,
	orientation = "vertical",
	className,
	onContextMenu,
	resolveSourceBlob,
	onCopy,
	onShare,
	onShareMany,
	onAttach,
	onAttachMany,
}: {
	src: string;
	alt?: string;
	ariaLabel?: string;
	size?: "default" | "sm" | "xs";
	orientation?: "horizontal" | "vertical";
	className?: string;
	onContextMenu?: React.MouseEventHandler<HTMLElement>;
	resolveSourceBlob?: () => Promise<Blob>;
	onCopy?: (blob: Blob) => Promise<void>;
	onShare?: (blob: Blob, name: string, anchor?: { x: number; y: number; width: number; height: number }) => Promise<void>;
	onShareMany?: (files: Array<{ blob: Blob; name: string }>, anchor?: { x: number; y: number; width: number; height: number }) => Promise<void>;
	onAttach?: (file: File) => Promise<void>;
	onAttachMany?: (files: File[]) => Promise<void>;
}) {
	const [open, setOpen] = useState(false);
	const triggerRef = useRef<HTMLDivElement>(null);
	const { gallery, id } = useGalleryRegistration(triggerRef, {
		src,
		alt,
		onContextMenu,
		resolveSourceBlob,
		onCopy,
		onShare,
		onShareMany,
		onAttach,
		onAttachMany,
	});
	const label = ariaLabel || (alt ? `Enlarge ${alt}` : "Enlarge picture");

	if (gallery) {
		return (
			<Attachment ref={triggerRef} size={size} orientation={orientation} className={className} onContextMenu={onContextMenu}>
				<AttachmentMedia variant="image">
					<img src={src} alt={alt} draggable={false} />
				</AttachmentMedia>
				{alt ? (
					<AttachmentContent>
						<AttachmentTitle>{alt}</AttachmentTitle>
					</AttachmentContent>
				) : null}
				<AttachmentTrigger aria-label={label} onClick={() => gallery.openSlide(id)} />
			</Attachment>
		);
	}

	return (
		<LightboxDialog
			open={open}
			onOpenChange={setOpen}
			trigger={
				<Attachment size={size} orientation={orientation} className={className} onContextMenu={onContextMenu}>
					<AttachmentMedia variant="image">
						<img src={src} alt={alt} draggable={false} />
					</AttachmentMedia>
					{alt ? (
						<AttachmentContent>
							<AttachmentTitle>{alt}</AttachmentTitle>
						</AttachmentContent>
					) : null}
					<DialogTrigger render={<AttachmentTrigger aria-label={label} />} />
				</Attachment>
			}
			src={src}
			alt={alt}
			onContextMenu={onContextMenu}
			resolveSourceBlob={resolveSourceBlob}
			onCopy={onCopy}
			onShare={onShare}
			onShareMany={onShareMany}
			onAttach={onAttach}
			onAttachMany={onAttachMany}
		/>
	);
}

/** Clickable image that opens enlarged in a zoomable, annotatable lightbox dialog. */
export function ImageLightboxTrigger({
	src,
	alt = "",
	ariaLabel,
	draggable,
	imageClassName,
	onContextMenu,
	resolveSourceBlob,
	onCopy,
	onShare,
	onShareMany,
	onAttach,
	onAttachMany,
}: {
	src: string;
	alt?: string;
	ariaLabel?: string;
	draggable?: boolean;
	imageClassName?: string;
	onContextMenu?: React.MouseEventHandler<HTMLImageElement>;
	resolveSourceBlob?: () => Promise<Blob>;
	onCopy?: (blob: Blob) => Promise<void>;
	onShare?: (blob: Blob, name: string, anchor?: { x: number; y: number; width: number; height: number }) => Promise<void>;
	onShareMany?: (files: Array<{ blob: Blob; name: string }>, anchor?: { x: number; y: number; width: number; height: number }) => Promise<void>;
	onAttach?: (file: File) => Promise<void>;
	onAttachMany?: (files: File[]) => Promise<void>;
}) {
	const [open, setOpen] = useState(false);
	const buttonRef = useRef<HTMLButtonElement>(null);
	const { gallery, id } = useGalleryRegistration(buttonRef, {
		src,
		alt,
		onContextMenu,
		resolveSourceBlob,
		onCopy,
		onShare,
		onShareMany,
		onAttach,
		onAttachMany,
	});
	const label = ariaLabel || (alt ? `Enlarge ${alt}` : "Enlarge picture");

	if (gallery) {
		return (
			<button
				ref={buttonRef}
				type="button"
				aria-label={label}
				onClick={() => gallery.openSlide(id)}
				className="block max-w-full cursor-zoom-in rounded-md outline-none focus-visible:ring-1 focus-visible:ring-ring"
			>
				<img className={imageClassName} src={src} alt={alt} draggable={draggable} onContextMenu={onContextMenu} />
			</button>
		);
	}

	return (
		<LightboxDialog
			open={open}
			onOpenChange={setOpen}
			trigger={
				<DialogTrigger
					render={
						<button
							type="button"
							aria-label={label}
							className="block max-w-full cursor-zoom-in rounded-md outline-none focus-visible:ring-1 focus-visible:ring-ring"
						/>
					}
				>
					<img className={imageClassName} src={src} alt={alt} draggable={draggable} onContextMenu={onContextMenu} />
				</DialogTrigger>
			}
			src={src}
			alt={alt}
			onContextMenu={onContextMenu}
			resolveSourceBlob={resolveSourceBlob}
			onCopy={onCopy}
			onShare={onShare}
			onShareMany={onShareMany}
			onAttach={onAttach}
			onAttachMany={onAttachMany}
		/>
	);
}
