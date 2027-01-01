// Lazy-loaded PDF viewer for FileView (Code panel, Home > Files, Trash): renders pages via
// pdfjs-dist to HiDPI <canvas> with a selectable TextLayer overlay, fit-to-width scaling, zoom,
// rotation, page navigation, and password unlock. Runs with zero CSP relaxation (no object-src,
// no frame-src, no eval, no WASM, no network) and works identically on Electron, Preview, Web
// (opaque-origin iframe via main-thread fake worker fallback), Android, and iOS.
import { ChevronLeftIcon, ChevronRightIcon, FileIcon, HandIcon, LockIcon, MinusIcon, PlusIcon, RotateCwIcon } from "lucide-react";
import type { PDFDocumentProxy, PDFPageProxy } from "pdfjs-dist";
import { type CSSProperties, type FormEvent, type KeyboardEvent, memo, type ReactNode, useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { HoverTooltip } from "@/components/hover-tooltip";
import { Button } from "@/components/ui/button";
import { Empty, EmptyContent, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from "@/components/ui/empty";
import { Field, FieldError } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Kbd } from "@/components/ui/kbd";
import { Skeleton } from "@/components/ui/skeleton";
import { TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { attachPanZoomGestures, clampZoom, type Point, stepZoomInBounds, wheelZoomFactor } from "@/lib/pan-zoom";
import { cn } from "@/lib/utils";
import pdfWorkerUrl from "./pdf-worker.ts?worker&url";
import { errText, size as formatSize } from "./text.ts";

/** Largest PDF rendered inline in the app; larger files offer Download / Share instead. */
export const MAX_PDF_BYTES = 50 * 1024 * 1024;

/** Maximum backing pixels per rendered page canvas (4096×4096, safe for iOS WKWebView). */
const MAX_CANVAS_PIXELS = 16_777_216;
/** Standard PDF-point-to-CSS-pixel ratio (96 dpi / 72 pt) so 100% matches native viewers. */
const PDF_TO_CSS = 96 / 72;
const ZOOM_STOPS = [0.25, 0.5, 0.75, 1, 1.25, 1.5, 2, 2.5, 3, 4, 5] as const;
const MIN_ZOOM = ZOOM_STOPS[0];
const MAX_ZOOM = ZOOM_STOPS[ZOOM_STOPS.length - 1];
const ZOOM_BOUNDS = { min: MIN_ZOOM, max: MAX_ZOOM } as const;
const FIT_MAX_SCALE = 2.0;
const PAGE_PAD_X = 28; // p-3.5 (14px) on each side
/** Wait briefly before re-rasterizing already-visible pages during continuous pinch/wheel zoom. */
const RENDER_SETTLE_MS = 120;

type PdfModule = typeof import("pdfjs-dist/legacy/build/pdf.mjs");
type PageDims = { width: number; height: number };

let pdfModulePromise: Promise<PdfModule> | undefined;

function resolveWorkerUrl(): string {
	try {
		return new URL(pdfWorkerUrl, document.baseURI).href;
	} catch {
		return pdfWorkerUrl;
	}
}

function loadPdfJs(): Promise<PdfModule> {
	return (pdfModulePromise ??= import("pdfjs-dist/legacy/build/pdf.mjs").then(async (lib) => {
		const url = resolveWorkerUrl();
		lib.GlobalWorkerOptions.workerSrc = url;
		// In opaque-origin sandboxed iframes (web client), `new Worker()` is blocked by origin policy.
		// Pre-importing the single worker bundle registers `globalThis.pdfjsWorker.WorkerMessageHandler`
		// so pdfjs uses its built-in fake worker without duplicating the worker chunk.
		if (typeof window !== "undefined" && window.origin === "null" && !(globalThis as { pdfjsWorker?: unknown }).pdfjsWorker) {
			await import(/* @vite-ignore */ url);
		}
		return lib;
	}));
}

function isCancelled(err: unknown): boolean {
	return Boolean(err && typeof err === "object" && "name" in err && ((err as { name: unknown }).name === "RenderingCancelledException" || (err as { name: unknown }).name === "AbortException"));
}

function isPasswordError(err: unknown): { wrong: boolean } | undefined {
	if (!err || typeof err !== "object" || (err as { name?: unknown }).name !== "PasswordException") return undefined;
	return { wrong: (err as { code?: unknown }).code === 2 };
}

export interface PdfViewerProps {
	/** Loads the raw PDF bytes on demand. */
	load: () => Promise<Uint8Array>;
	/** File size in bytes from disk metadata. */
	size: number;
	/** File path / display name. */
	name: string;
	/** Stable version token (e.g. `mtime:size`) that changes only when this PDF changes on disk. */
	version?: string;
	/** Fallback actions (Download / Share) when the PDF is too large or cannot be shown. */
	fallbackActions?: ReactNode;
}

const PdfPage = memo(function PdfPage({
	pdfjs,
	doc,
	pageNumber,
	scale,
	rotation,
	panActive,
	defaultDims,
	scrollRoot,
	onMeasure,
	registerEl,
}: {
	pdfjs: PdfModule;
	doc: PDFDocumentProxy;
	pageNumber: number;
	scale: number;
	rotation: number;
	panActive: boolean;
	defaultDims: PageDims;
	scrollRoot: HTMLDivElement | null;
	onMeasure: (pageNumber: number, dims: PageDims) => void;
	registerEl: (pageNumber: number, el: HTMLDivElement | null) => void;
}) {
	const wrapRef = useRef<HTMLDivElement>(null);
	const canvasRef = useRef<HTMLCanvasElement>(null);
	const textRef = useRef<HTMLDivElement>(null);
	const [active, setActive] = useState(pageNumber <= 2);
	const [dims, setDims] = useState<PageDims | undefined>();
	const [rendered, setRendered] = useState(false);
	const [renderedScale, setRenderedScale] = useState<number>();
	const lastRenderMetaRef = useRef<{ doc: PDFDocumentProxy; pageNumber: number; rotation: number } | null>(null);

	useEffect(() => {
		const el = wrapRef.current;
		registerEl(pageNumber, el);
		return () => registerEl(pageNumber, null);
	}, [pageNumber, registerEl]);

	// Only keep canvases allocated for pages near the viewport so large PDFs stay low-memory.
	useEffect(() => {
		const el = wrapRef.current;
		if (!el || typeof IntersectionObserver === "undefined") {
			setActive(true);
			return;
		}
		const observer = new IntersectionObserver(
			(entries) => {
				const hit = entries[0]?.isIntersecting ?? false;
				setActive(hit);
			},
			{ root: scrollRoot, rootMargin: "600px 0px" },
		);
		observer.observe(el);
		return () => observer.disconnect();
	}, [scrollRoot]);

	const base = dims ?? defaultDims;
	const rotated = rotation % 180 !== 0;
	const cssWidth = Math.max(1, Math.round((rotated ? base.height : base.width) * scale));
	const cssHeight = Math.max(1, Math.round((rotated ? base.width : base.height) * scale));

	useEffect(() => {
		const canvas = canvasRef.current;
		const textEl = textRef.current;
		if (!active) {
			// Release GPU/RAM backing store when scrolled far out of view.
			if (canvas && (canvas.width || canvas.height)) {
				canvas.width = 0;
				canvas.height = 0;
			}
			if (textEl) textEl.replaceChildren();
			lastRenderMetaRef.current = null;
			setRendered(false);
			setRenderedScale(undefined);
			return;
		}

		const prevMeta = lastRenderMetaRef.current;
		const scaleOnlyChange = Boolean(
			prevMeta && prevMeta.doc === doc && prevMeta.pageNumber === pageNumber && prevMeta.rotation === rotation,
		);

		let cancelled = false;
		let renderTask: ReturnType<PDFPageProxy["render"]> | undefined;
		let textLayer: InstanceType<PdfModule["TextLayer"]> | undefined;

		const runRender = async () => {
			let offscreen: HTMLCanvasElement | undefined;
			try {
				const page = await doc.getPage(pageNumber);
				if (cancelled) return;
				const natural = page.getViewport({ scale: 1 });
				const measured = { width: natural.width, height: natural.height };
				setDims((prev) => (prev && prev.width === measured.width && prev.height === measured.height ? prev : measured));
				onMeasure(pageNumber, measured);

				const viewport = page.getViewport({ scale, rotation });
				const targetCanvas = canvasRef.current;
				if (!targetCanvas || cancelled) return;

				const rawDpr = Math.min(window.devicePixelRatio || 1, 2.5);
				const pixelArea = viewport.width * rawDpr * viewport.height * rawDpr;
				const dpr = pixelArea > MAX_CANVAS_PIXELS ? Math.max(0.5, rawDpr * Math.sqrt(MAX_CANVAS_PIXELS / pixelArea)) : rawDpr;
				const backingW = Math.max(1, Math.floor(viewport.width * dpr));
				const backingH = Math.max(1, Math.floor(viewport.height * dpr));

				// Render into a detached canvas first so the visible page stays sharp/scaled with zero white flash during zoom.
				offscreen = document.createElement("canvas");
				offscreen.width = backingW;
				offscreen.height = backingH;

				renderTask = page.render({
					canvas: offscreen,
					viewport,
					transform: dpr !== 1 ? [dpr, 0, 0, dpr, 0, 0] : undefined,
				});
				await renderTask.promise;
				if (cancelled) return;

				const liveCanvas = canvasRef.current;
				if (!liveCanvas) return;
				liveCanvas.width = offscreen.width;
				liveCanvas.height = offscreen.height;
				const ctx = liveCanvas.getContext("2d");
				if (ctx) ctx.drawImage(offscreen, 0, 0);

				lastRenderMetaRef.current = { doc, pageNumber, rotation };
				setRendered(true);
				setRenderedScale(scale);

				const targetText = textRef.current;
				if (targetText && !cancelled) {
					targetText.replaceChildren();
					textLayer = new pdfjs.TextLayer({
						textContentSource: page.streamTextContent(),
						container: targetText,
						viewport,
					});
					await textLayer.render();
				}
			} catch (err) {
				if (!cancelled && !isCancelled(err)) {
					setRendered(false);
				}
			} finally {
				if (offscreen) {
					offscreen.width = 0;
					offscreen.height = 0;
				}
			}
		};

		const timer = scaleOnlyChange ? window.setTimeout(() => void runRender(), RENDER_SETTLE_MS) : undefined;
		if (!scaleOnlyChange) void runRender();

		return () => {
			cancelled = true;
			if (timer !== undefined) window.clearTimeout(timer);
			renderTask?.cancel();
			textLayer?.cancel();
		};
	}, [active, doc, onMeasure, pageNumber, pdfjs, rotation, scale]);

	const textScaleFactor = renderedScale ?? scale;
	const textRatio = renderedScale && Math.abs(renderedScale - scale) > 1e-4 ? scale / renderedScale : 1;

	return (
		<div
			ref={wrapRef}
			data-slot="pdf-page"
			data-page={pageNumber}
			className="relative shrink-0 overflow-hidden rounded-xs bg-white shadow-sm ring-1 ring-border/60"
			style={{ width: cssWidth, height: cssHeight }}
		>
			<canvas ref={canvasRef} className={cn("block size-full transition-opacity duration-150", rendered ? "opacity-100" : "opacity-0")} />
			<div
				ref={textRef}
				className={cn("pine-pdf-text", panActive && "pointer-events-none select-none")}
				style={
					{
						"--total-scale-factor": textScaleFactor,
						"--scale-round-x": "1px",
						"--scale-round-y": "1px",
						transform: textRatio !== 1 ? `scale(${textRatio})` : undefined,
					} as CSSProperties
				}
			/>
		</div>
	);
});

export function PdfViewer({ load, size, name, version, fallbackActions }: PdfViewerProps) {
	const [bytes, setBytes] = useState<Uint8Array>();
	const [loadError, setLoadError] = useState<string>();
	const [pdfjs, setPdfjs] = useState<PdfModule>();
	const [doc, setDoc] = useState<PDFDocumentProxy>();
	const [numPages, setNumPages] = useState(0);
	const [defaultDims, setDefaultDims] = useState<PageDims>({ width: 612, height: 792 });
	const [passwordState, setPasswordState] = useState<{ needed: boolean; wrong: boolean }>({ needed: false, wrong: false });
	const [passwordDraft, setPasswordDraft] = useState("");
	const [passwordAttempt, setPasswordAttempt] = useState<{ value: string; seq: number }>();
	const [page, setPage] = useState(1);
	const [pageInput, setPageInput] = useState("1");
	const [zoomMode, setZoomMode] = useState<"fit" | "manual">("fit");
	const [manualZoom, setManualZoom] = useState(1);
	const [rotation, setRotation] = useState(0);
	const [panMode, setPanMode] = useState(false);
	const [spaceHeld, setSpaceHeld] = useState(false);
	const [panning, setPanning] = useState(false);
	const [scrollEl, setScrollEl] = useState<HTMLDivElement | null>(null);
	const [viewportWidth, setViewportWidth] = useState(0);
	const pageEls = useRef(new Map<number, HTMLDivElement>());
	const pageDims = useRef(new Map<number, PageDims>());
	const activeTaskRef = useRef<ReturnType<PdfModule["getDocument"]> | undefined>(undefined);
	const zoomAnchorRef = useRef<{ pageNumber: number; u: number; v: number; focalX: number; focalY: number } | null>(null);
	const dragRef = useRef<{ pointerId: number; lastX: number; lastY: number } | null>(null);
	const loadRef = useRef(load);
	loadRef.current = load;

	const tooLarge = size > MAX_PDF_BYTES;

	// Destroy the active PDF loading task on unmount.
	useEffect(
		() => () => {
			const prev = activeTaskRef.current;
			activeTaskRef.current = undefined;
			if (prev) void prev.destroy().catch(() => {});
		},
		[],
	);

	// Fetch PDF bytes on initial load and only when this file's `version` (mtime/size) actually changes.
	// Reloads keep the rendered pages visible in place until the new document is ready (no skeleton flash).
	useEffect(() => {
		if (tooLarge) return;
		let alive = true;
		void loadRef.current().then(
			(data) => {
				if (alive) {
					setLoadError(undefined);
					setBytes(data);
				}
			},
			(err) => {
				if (alive) setLoadError(errText(err));
			},
		);
		return () => {
			alive = false;
		};
	}, [tooLarge, name, version]);

	// Open the PDF document in pdfjs-dist (re-runs when bytes or password change).
	useEffect(() => {
		if (!bytes) return;
		let alive = true;
		let loadingTask: ReturnType<PdfModule["getDocument"]> | undefined;

		void (async () => {
			try {
				const lib = await loadPdfJs();
				if (!alive) return;
				setPdfjs(lib);
				// Always pass a fresh copy because pdfjs transfers the buffer to its worker.
				loadingTask = lib.getDocument({
					data: new Uint8Array(bytes),
					password: passwordAttempt?.value,
					useWasm: false,
					useSystemFonts: true,
					enableXfa: false,
					verbosity: lib.VerbosityLevel.ERRORS,
				});
				const nextDoc = await loadingTask.promise;
				if (!alive) {
					void loadingTask.destroy().catch(() => {});
					return;
				}
				const first = await nextDoc.getPage(1);
				if (!alive) {
					void loadingTask.destroy().catch(() => {});
					return;
				}
				const vp = first.getViewport({ scale: 1 });
				const firstDims = { width: vp.width, height: vp.height };
				pageDims.current.clear();
				pageDims.current.set(1, firstDims);
				const prevTask = activeTaskRef.current;
				activeTaskRef.current = loadingTask;
				setDefaultDims(firstDims);
				setNumPages(nextDoc.numPages);
				setPage((cur) => {
					const clamped = Math.max(1, Math.min(nextDoc.numPages, cur));
					setPageInput(String(clamped));
					return clamped;
				});
				setPasswordState({ needed: false, wrong: false });
				setLoadError(undefined);
				setDoc(nextDoc);
				if (prevTask && prevTask !== loadingTask) void prevTask.destroy().catch(() => {});
			} catch (err) {
				if (loadingTask) void loadingTask.destroy().catch(() => {});
				if (!alive) return;
				const pw = isPasswordError(err);
				if (pw) {
					setPasswordState({ needed: true, wrong: pw.wrong });
					setLoadError(undefined);
				} else if (!isCancelled(err)) {
					setLoadError(errText(err));
				}
			}
		})();

		return () => {
			alive = false;
			if (loadingTask && loadingTask !== activeTaskRef.current) {
				void loadingTask.destroy().catch(() => {});
			}
		};
	}, [bytes, passwordAttempt]);

	// Measure the scroll viewport width so fit-to-width updates cleanly on pane resize.
	useEffect(() => {
		if (!scrollEl) return;
		const measure = () => setViewportWidth(scrollEl.clientWidth);
		measure();
		if (typeof ResizeObserver === "undefined") return;
		const ro = new ResizeObserver(measure);
		ro.observe(scrollEl);
		return () => ro.disconnect();
	}, [scrollEl]);

	const registerEl = useCallback((pageNumber: number, el: HTMLDivElement | null) => {
		if (el) pageEls.current.set(pageNumber, el);
		else pageEls.current.delete(pageNumber);
	}, []);

	const onMeasure = useCallback((pageNumber: number, dims: PageDims) => {
		pageDims.current.set(pageNumber, dims);
	}, []);

	// Track which page sits near the top-third of the viewport while scrolling.
	useEffect(() => {
		if (!scrollEl || numPages <= 1) return;
		let raf = 0;
		const update = () => {
			raf = 0;
			const vpTop = scrollEl.getBoundingClientRect().top;
			const anchorY = vpTop + scrollEl.clientHeight * 0.3;
			let current = 1;
			for (let n = 1; n <= numPages; n++) {
				const el = pageEls.current.get(n);
				if (!el) continue;
				if (el.getBoundingClientRect().top <= anchorY) current = n;
				else break;
			}
			setPage((prev) => {
				if (prev !== current) setPageInput(String(current));
				return current;
			});
		};
		const onScroll = () => {
			if (!raf) raf = requestAnimationFrame(update);
		};
		scrollEl.addEventListener("scroll", onScroll, { passive: true });
		return () => {
			scrollEl.removeEventListener("scroll", onScroll);
			if (raf) cancelAnimationFrame(raf);
		};
	}, [scrollEl, numPages]);

	const rotated = rotation % 180 !== 0;
	const fitBaseWidth = rotated ? defaultDims.height : defaultDims.width;
	const availableWidth = Math.max(120, (viewportWidth || 640) - PAGE_PAD_X);
	const fitScale = Math.max(0.25, Math.min(FIT_MAX_SCALE * PDF_TO_CSS, availableWidth / fitBaseWidth));
	const scale = zoomMode === "fit" ? fitScale : manualZoom * PDF_TO_CSS;
	const effectiveZoom = scale / PDF_TO_CSS;
	const effectiveZoomRef = useRef(effectiveZoom);
	effectiveZoomRef.current = effectiveZoom;
	const pageRef = useRef(page);
	pageRef.current = page;
	const panActive = panMode || spaceHeld;

	const captureZoomAnchor = useCallback(
		(focal?: Point) => {
			if (!scrollEl) return;
			const vpRect = scrollEl.getBoundingClientRect();
			const fx = focal ? focal.x : vpRect.width / 2;
			const fy = focal ? focal.y : vpRect.height / 2;
			const clientX = vpRect.left + fx;
			const clientY = vpRect.top + fy;
			let bestPage = pageRef.current;
			let bestDist = Number.POSITIVE_INFINITY;
			let bestRect: DOMRect | undefined;
			for (const [n, el] of pageEls.current) {
				const r = el.getBoundingClientRect();
				const dy = clientY < r.top ? r.top - clientY : clientY > r.bottom ? clientY - r.bottom : 0;
				const dx = clientX < r.left ? r.left - clientX : clientX > r.right ? clientX - r.right : 0;
				const dist = dx + dy;
				if (dist < bestDist) {
					bestDist = dist;
					bestPage = n;
					bestRect = r;
					if (dist === 0) break;
				}
			}
			if (!bestRect || bestRect.width < 1 || bestRect.height < 1) return;
			zoomAnchorRef.current = {
				pageNumber: bestPage,
				u: (clientX - bestRect.left) / bestRect.width,
				v: (clientY - bestRect.top) / bestRect.height,
				focalX: fx,
				focalY: fy,
			};
		},
		[scrollEl],
	);

	// Restore scroll offsets synchronously after zoom commits so the point under the cursor stays pinned.
	useLayoutEffect(() => {
		const anchor = zoomAnchorRef.current;
		if (!anchor || !scrollEl) return;
		zoomAnchorRef.current = null;
		const el = pageEls.current.get(anchor.pageNumber);
		if (!el) return;
		const vpRect = scrollEl.getBoundingClientRect();
		const r = el.getBoundingClientRect();
		const nextClientX = r.left + anchor.u * r.width;
		const nextClientY = r.top + anchor.v * r.height;
		scrollEl.scrollLeft += nextClientX - (vpRect.left + anchor.focalX);
		scrollEl.scrollTop += nextClientY - (vpRect.top + anchor.focalY);
	}, [scale, rotation, scrollEl]);

	const zoomByFactorAt = useCallback(
		(factor: number, focal: Point) => {
			if (!Number.isFinite(factor) || factor <= 0) return;
			const cur = effectiveZoomRef.current;
			const next = clampZoom(cur * factor, ZOOM_BOUNDS);
			if (Math.abs(next - cur) < 1e-4) return;
			captureZoomAnchor(focal);
			effectiveZoomRef.current = next;
			setZoomMode("manual");
			setManualZoom(next);
		},
		[captureZoomAnchor],
	);

	// Multi-platform pinch zoom (Ctrl/Meta+wheel, Safari trackpad gesture*, mobile 2-finger pinch+pan)
	// while keeping plain wheel / two-finger trackpad scroll completely native in `overflow-auto`.
	useEffect(() => {
		if (!scrollEl) return;
		return attachPanZoomGestures(scrollEl, {
			shouldHandleWheel: (e) => e.ctrlKey || e.metaKey,
			onWheel: (w) => {
				zoomByFactorAt(wheelZoomFactor(w.deltaY, w.deltaMode), { x: w.x, y: w.y });
			},
			onZoom: zoomByFactorAt,
			onPan: (dx, dy) => {
				scrollEl.scrollLeft -= dx;
				scrollEl.scrollTop -= dy;
			},
		});
	}, [scrollEl, zoomByFactorAt]);

	// Clear temporary Space-bar pan mode on key release or window blur.
	useEffect(() => {
		if (!spaceHeld) return;
		const onKeyUp = (e: globalThis.KeyboardEvent) => {
			if (e.code === "Space") setSpaceHeld(false);
		};
		const onBlur = () => setSpaceHeld(false);
		window.addEventListener("keyup", onKeyUp);
		window.addEventListener("blur", onBlur);
		return () => {
			window.removeEventListener("keyup", onKeyUp);
			window.removeEventListener("blur", onBlur);
		};
	}, [spaceHeld]);

	const jumpTo = useCallback(
		(target: number) => {
			const clamped = Math.max(1, Math.min(numPages || 1, Math.round(target)));
			setPage(clamped);
			setPageInput(String(clamped));
			const el = pageEls.current.get(clamped);
			if (el && scrollEl) {
				const top = el.getBoundingClientRect().top - scrollEl.getBoundingClientRect().top + scrollEl.scrollTop - 14;
				scrollEl.scrollTo({ top: Math.max(0, top), behavior: "auto" });
			}
		},
		[numPages, scrollEl],
	);

	const commitPageInput = () => {
		const parsed = Number.parseInt(pageInput.trim(), 10);
		if (Number.isFinite(parsed)) jumpTo(parsed);
		else setPageInput(String(page));
	};

	const stepZoom = (dir: 1 | -1) => {
		const next = stepZoomInBounds(effectiveZoomRef.current, ZOOM_STOPS, ZOOM_BOUNDS, dir > 0 ? "in" : "out");
		if (Math.abs(next - effectiveZoomRef.current) < 1e-4) return;
		captureZoomAnchor();
		effectiveZoomRef.current = next;
		setZoomMode("manual");
		setManualZoom(next);
	};

	const toggleFit = () => {
		captureZoomAnchor();
		if (zoomMode === "fit") {
			effectiveZoomRef.current = 1;
			setZoomMode("manual");
			setManualZoom(1);
		} else {
			setZoomMode("fit");
		}
	};

	const onScrollPointerDown: React.PointerEventHandler<HTMLDivElement> = (e) => {
		if (!scrollEl) return;
		const isMiddle = e.pointerType === "mouse" && e.button === 1;
		const isLeft = e.pointerType === "mouse" && e.button === 0;
		const onBackdrop = !(e.target instanceof Element && e.target.closest('[data-slot="pdf-page"]'));
		if (!isMiddle && !(isLeft && (panActive || onBackdrop))) return;
		e.preventDefault();
		e.currentTarget.setPointerCapture(e.pointerId);
		dragRef.current = { pointerId: e.pointerId, lastX: e.clientX, lastY: e.clientY };
		setPanning(true);
	};

	const onScrollPointerMove: React.PointerEventHandler<HTMLDivElement> = (e) => {
		const drag = dragRef.current;
		if (!drag || drag.pointerId !== e.pointerId || !scrollEl) return;
		const dx = e.clientX - drag.lastX;
		const dy = e.clientY - drag.lastY;
		drag.lastX = e.clientX;
		drag.lastY = e.clientY;
		scrollEl.scrollLeft -= dx;
		scrollEl.scrollTop -= dy;
	};

	const endScrollPointer: React.PointerEventHandler<HTMLDivElement> = (e) => {
		if (dragRef.current?.pointerId === e.pointerId) {
			dragRef.current = null;
			setPanning(false);
		}
	};

	const onScrollDoubleClick: React.MouseEventHandler<HTMLDivElement> = (e) => {
		if (!panActive || !scrollEl) return;
		const rect = scrollEl.getBoundingClientRect();
		const focal = { x: e.clientX - rect.left, y: e.clientY - rect.top };
		captureZoomAnchor(focal);
		if (zoomMode === "fit" || effectiveZoomRef.current <= (fitScale / PDF_TO_CSS) * 1.05) {
			const next = clampZoom((fitScale / PDF_TO_CSS) * 2, ZOOM_BOUNDS);
			effectiveZoomRef.current = next;
			setZoomMode("manual");
			setManualZoom(next);
		} else {
			setZoomMode("fit");
		}
	};

	const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
		const target = e.target as HTMLElement | null;
		if (target && (target.tagName === "INPUT" || target.tagName === "TEXTAREA")) return;
		if (e.code === "Space" && !e.metaKey && !e.ctrlKey && !e.altKey) {
			if (target?.closest("button")) return;
			e.preventDefault();
			if (!e.repeat) setSpaceHeld(true);
			return;
		}
		if (e.metaKey || e.ctrlKey || e.altKey) return;
		if (e.key === "+" || e.key === "=") {
			e.preventDefault();
			stepZoom(1);
		} else if (e.key === "-" || e.key === "_") {
			e.preventDefault();
			stepZoom(-1);
		} else if (e.key === "0") {
			e.preventDefault();
			captureZoomAnchor();
			setZoomMode("fit");
		} else if (e.key === "1") {
			e.preventDefault();
			captureZoomAnchor();
			effectiveZoomRef.current = 1;
			setZoomMode("manual");
			setManualZoom(1);
		} else if (e.key.toLowerCase() === "h") {
			e.preventDefault();
			setPanMode((v) => !v);
		}
	};

	const onUnlock = (e: FormEvent) => {
		e.preventDefault();
		if (!passwordDraft) return;
		setPasswordAttempt((prev) => ({ value: passwordDraft, seq: (prev?.seq ?? 0) + 1 }));
	};

	if (tooLarge) {
		return (
			<div data-slot="pdf-viewer" className="flex min-h-0 flex-1 items-center justify-center p-4">
				<Empty>
					<EmptyHeader>
						<EmptyMedia variant="icon"><FileIcon /></EmptyMedia>
						<EmptyTitle>This PDF is too large to preview</EmptyTitle>
						<EmptyDescription>{formatSize(size)}. Inline preview supports PDFs up to {formatSize(MAX_PDF_BYTES)}.</EmptyDescription>
					</EmptyHeader>
					{fallbackActions ? <EmptyContent className="flex-row flex-wrap justify-center gap-2">{fallbackActions}</EmptyContent> : null}
				</Empty>
			</div>
		);
	}

	if (passwordState.needed) {
		return (
			<div data-slot="pdf-viewer" className="flex min-h-0 flex-1 items-center justify-center p-4">
				<Empty>
					<EmptyHeader>
						<EmptyMedia variant="icon"><LockIcon /></EmptyMedia>
						<EmptyTitle>This PDF is password-protected</EmptyTitle>
						<EmptyDescription>Enter the password to view {name.split("/").pop() ?? name}.</EmptyDescription>
					</EmptyHeader>
					<EmptyContent>
						<form onSubmit={onUnlock} className="flex w-full max-w-xs flex-col gap-2">
							<Field data-invalid={passwordState.wrong || undefined}>
								<Input
									type="password"
									value={passwordDraft}
									onChange={(e) => setPasswordDraft(e.target.value)}
									placeholder="PDF password"
									aria-label="PDF password"
									aria-invalid={passwordState.wrong || undefined}
									autoComplete="off"
									autoFocus
								/>
								{passwordState.wrong ? <FieldError>Incorrect password. Try again.</FieldError> : null}
							</Field>
							<Button type="submit" size="sm" disabled={!passwordDraft}>Unlock</Button>
						</form>
					</EmptyContent>
				</Empty>
			</div>
		);
	}

	if (loadError) {
		return (
			<div data-slot="pdf-viewer" className="flex min-h-0 flex-1 items-center justify-center p-4">
				<Empty>
					<EmptyHeader>
						<EmptyMedia variant="icon"><FileIcon /></EmptyMedia>
						<EmptyTitle>Could not open this PDF</EmptyTitle>
						<EmptyDescription>{loadError}</EmptyDescription>
					</EmptyHeader>
					{fallbackActions ? <EmptyContent className="flex-row flex-wrap justify-center gap-2">{fallbackActions}</EmptyContent> : null}
				</Empty>
			</div>
		);
	}

	if (!doc || !pdfjs) {
		return (
			<div data-slot="pdf-viewer" className="flex min-h-0 flex-1 flex-col">
				<div className="flex min-h-9 flex-none items-center justify-between gap-1.5 border-b border-line-soft px-2.5 py-1.5">
					<Skeleton className="h-5 w-24" />
					<Skeleton className="h-5 w-28" />
				</div>
				<div className="flex min-h-0 flex-1 flex-col items-center gap-3.5 overflow-hidden bg-muted/30 p-3.5" aria-hidden>
					<Skeleton className="aspect-[1/1.29] w-full max-w-xl rounded-xs" />
				</div>
			</div>
		);
	}

	return (
		<div
			data-slot="pdf-viewer"
			tabIndex={0}
			onKeyDown={onKeyDown}
			className="flex min-h-0 min-w-0 flex-1 flex-col outline-none"
		>
			<div
				data-slot="pdf-toolbar"
				className="flex min-h-9 flex-none flex-wrap items-center gap-1.5 border-b border-line-soft px-2.5 py-1 text-sm text-muted-foreground"
			>
				<div className="flex items-center gap-1">
					<HoverTooltip>
						<TooltipTrigger
							render={
								<Button variant="ghost" size="icon-xs" data-action="pdf-prev" disabled={page <= 1} onClick={() => jumpTo(page - 1)} aria-label="Previous page">
									<ChevronLeftIcon />
								</Button>
							}
						/>
						<TooltipContent>Previous page</TooltipContent>
					</HoverTooltip>
					<div className="flex items-center gap-1 text-xs tabular-nums">
						<input
							type="text"
							inputMode="numeric"
							aria-label="Page number"
							value={pageInput}
							onChange={(e) => setPageInput(e.target.value)}
							onBlur={commitPageInput}
							onKeyDown={(e) => {
								if (e.key === "Enter") {
									e.preventDefault();
									commitPageInput();
									e.currentTarget.blur();
								} else if (e.key === "Escape") {
									setPageInput(String(page));
									e.currentTarget.blur();
								}
							}}
							disabled={numPages <= 1}
							className="h-6 w-10 rounded-md border border-input bg-transparent px-1.5 text-center text-xs tabular-nums text-foreground outline-none focus-visible:border-ring focus-visible:ring-2 focus-visible:ring-ring/50 disabled:opacity-60"
						/>
						<span className="text-muted-foreground">/ {numPages}</span>
					</div>
					<HoverTooltip>
						<TooltipTrigger
							render={
								<Button variant="ghost" size="icon-xs" data-action="pdf-next" disabled={page >= numPages} onClick={() => jumpTo(page + 1)} aria-label="Next page">
									<ChevronRightIcon />
								</Button>
							}
						/>
						<TooltipContent>Next page</TooltipContent>
					</HoverTooltip>
				</div>

				<div className="ms-auto flex items-center gap-0.5">
					<HoverTooltip>
						<TooltipTrigger
							render={
								<Button
									variant={panMode ? "secondary" : "ghost"}
									size="icon-xs"
									data-action="pdf-pan"
									aria-pressed={panMode}
									onClick={() => setPanMode((v) => !v)}
									aria-label={panMode ? "Switch to text select" : "Pan tool"}
								>
									<HandIcon />
								</Button>
							}
						/>
						<TooltipContent>
							{panMode ? "Pan tool: on" : "Pan tool (or hold Space)"}<Kbd>H</Kbd>
						</TooltipContent>
					</HoverTooltip>
					<HoverTooltip>
						<TooltipTrigger
							render={
								<Button variant="ghost" size="icon-xs" data-action="pdf-zoom-out" disabled={effectiveZoom <= MIN_ZOOM + 0.01} onClick={() => stepZoom(-1)} aria-label="Zoom out">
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
								<Button variant="ghost" size="xs" data-action="pdf-zoom-fit" className="min-w-12" onClick={toggleFit} aria-label={zoomMode === "fit" ? "Zoom to 100%" : "Fit to width"}>
									<span className="font-mono tabular-nums">{zoomMode === "fit" ? "Fit" : `${Math.round(manualZoom * 100)}%`}</span>
								</Button>
							}
						/>
						<TooltipContent>
							{zoomMode === "fit" ? (
								<>
									Actual size (100%)<Kbd>1</Kbd>
								</>
							) : (
								<>
									Fit to width<Kbd>0</Kbd>
								</>
							)}
						</TooltipContent>
					</HoverTooltip>
					<HoverTooltip>
						<TooltipTrigger
							render={
								<Button variant="ghost" size="icon-xs" data-action="pdf-zoom-in" disabled={effectiveZoom >= MAX_ZOOM - 0.01} onClick={() => stepZoom(1)} aria-label="Zoom in">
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
								<Button variant="ghost" size="icon-xs" data-action="pdf-rotate" onClick={() => setRotation((r) => (r + 90) % 360)} aria-label="Rotate clockwise">
									<RotateCwIcon />
								</Button>
							}
						/>
						<TooltipContent>Rotate 90°</TooltipContent>
					</HoverTooltip>
				</div>
			</div>

			<div
				ref={setScrollEl}
				data-slot="pdf-pages"
				onPointerDown={onScrollPointerDown}
				onPointerMove={onScrollPointerMove}
				onPointerUp={endScrollPointer}
				onPointerCancel={endScrollPointer}
				onDoubleClick={onScrollDoubleClick}
				className={cn(
					"min-h-0 min-w-0 flex-1 overflow-auto bg-muted/30",
					panning ? "cursor-grabbing select-none" : panActive ? "cursor-grab select-none" : undefined,
				)}
			>
				<div className="mx-auto flex w-max min-w-full flex-col items-center gap-3.5 p-3.5">
					{Array.from({ length: numPages }, (_, i) => (
						<PdfPage
							key={i + 1}
							pdfjs={pdfjs}
							doc={doc}
							pageNumber={i + 1}
							scale={scale}
							rotation={rotation}
							panActive={panActive}
							defaultDims={defaultDims}
							scrollRoot={scrollEl}
							onMeasure={onMeasure}
							registerEl={registerEl}
						/>
					))}
				</div>
			</div>
		</div>
	);
}

export default PdfViewer;
