// Lazy-loaded PDF viewer for FileView (Code panel, Home > Files, Trash): renders pages via
// pdfjs-dist to HiDPI <canvas> with a selectable TextLayer overlay, fit-to-width scaling, zoom,
// rotation, page navigation, and password unlock. Runs with zero CSP relaxation (no object-src,
// no frame-src, no eval, no WASM, no network) and works identically on Electron, Preview, Web
// (opaque-origin iframe via main-thread fake worker fallback), Android, and iOS.
import { ChevronLeftIcon, ChevronRightIcon, FileIcon, LockIcon, MinusIcon, PlusIcon, RotateCwIcon } from "lucide-react";
import type { PDFDocumentProxy, PDFPageProxy } from "pdfjs-dist";
import { type CSSProperties, type FormEvent, type KeyboardEvent, memo, type ReactNode, useCallback, useEffect, useRef, useState } from "react";
import { HoverTooltip } from "@/components/hover-tooltip";
import { Button } from "@/components/ui/button";
import { Empty, EmptyContent, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from "@/components/ui/empty";
import { Field, FieldError } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { cn } from "@/lib/utils";
import pdfWorkerUrl from "./pdf-worker.ts?worker&url";
import { errText, size as formatSize } from "./text.ts";

/** Largest PDF rendered inline in the app; larger files offer Download / Share instead. */
export const MAX_PDF_BYTES = 50 * 1024 * 1024;

/** Maximum backing pixels per rendered page canvas (4096×4096, safe for iOS WKWebView). */
const MAX_CANVAS_PIXELS = 16_777_216;
/** Standard PDF-point-to-CSS-pixel ratio (96 dpi / 72 pt) so 100% matches native viewers. */
const PDF_TO_CSS = 96 / 72;
const ZOOM_STOPS = [0.5, 0.75, 1, 1.25, 1.5, 2, 2.5, 3] as const;
const MIN_ZOOM = ZOOM_STOPS[0];
const MAX_ZOOM = ZOOM_STOPS[ZOOM_STOPS.length - 1];
const FIT_MAX_SCALE = 2.0;
const PAGE_PAD_X = 28; // p-3.5 (14px) on each side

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

function nextZoom(current: number, dir: 1 | -1): number {
	if (dir > 0) return ZOOM_STOPS.find((z) => z > current + 0.02) ?? MAX_ZOOM;
	for (let i = ZOOM_STOPS.length - 1; i >= 0; i--) {
		if (ZOOM_STOPS[i] < current - 0.02) return ZOOM_STOPS[i];
	}
	return MIN_ZOOM;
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
			setRendered(false);
			return;
		}
		let cancelled = false;
		let renderTask: ReturnType<PDFPageProxy["render"]> | undefined;
		let textLayer: InstanceType<PdfModule["TextLayer"]> | undefined;

		void (async () => {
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

				targetCanvas.width = Math.max(1, Math.floor(viewport.width * dpr));
				targetCanvas.height = Math.max(1, Math.floor(viewport.height * dpr));

				renderTask = page.render({
					canvas: targetCanvas,
					viewport,
					transform: dpr !== 1 ? [dpr, 0, 0, dpr, 0, 0] : undefined,
				});
				await renderTask.promise;
				if (cancelled) return;
				setRendered(true);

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
			}
		})();

		return () => {
			cancelled = true;
			renderTask?.cancel();
			textLayer?.cancel();
		};
	}, [active, doc, onMeasure, pageNumber, pdfjs, rotation, scale]);

	return (
		<div
			ref={wrapRef}
			data-slot="pdf-page"
			data-page={pageNumber}
			className="relative mx-auto shrink-0 overflow-hidden rounded-xs bg-white shadow-sm ring-1 ring-border/60"
			style={{ width: cssWidth, height: cssHeight }}
		>
			<canvas ref={canvasRef} className={cn("block size-full transition-opacity duration-150", rendered ? "opacity-100" : "opacity-0")} />
			<div
				ref={textRef}
				className="pine-pdf-text"
				style={{ "--total-scale-factor": scale, "--scale-round-x": "1px", "--scale-round-y": "1px" } as CSSProperties}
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
	const [scrollEl, setScrollEl] = useState<HTMLDivElement | null>(null);
	const [viewportWidth, setViewportWidth] = useState(0);
	const pageEls = useRef(new Map<number, HTMLDivElement>());
	const pageDims = useRef(new Map<number, PageDims>());
	const activeTaskRef = useRef<ReturnType<PdfModule["getDocument"]> | undefined>(undefined);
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
			const anchor = scrollEl.scrollTop + scrollEl.clientHeight * 0.3;
			let current = 1;
			for (let n = 1; n <= numPages; n++) {
				const el = pageEls.current.get(n);
				if (!el) continue;
				if (el.offsetTop <= anchor) current = n;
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

	const jumpTo = useCallback(
		(target: number) => {
			const clamped = Math.max(1, Math.min(numPages || 1, Math.round(target)));
			setPage(clamped);
			setPageInput(String(clamped));
			const el = pageEls.current.get(clamped);
			if (el && scrollEl) {
				scrollEl.scrollTo({ top: Math.max(0, el.offsetTop - 14), behavior: "auto" });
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
		const next = nextZoom(effectiveZoom, dir);
		setZoomMode("manual");
		setManualZoom(next);
	};

	const toggleFit = () => {
		if (zoomMode === "fit") {
			setZoomMode("manual");
			setManualZoom(1);
		} else {
			setZoomMode("fit");
		}
	};

	const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
		const target = e.target as HTMLElement | null;
		if (target && (target.tagName === "INPUT" || target.tagName === "TEXTAREA")) return;
		if (e.key === "+" || e.key === "=") {
			e.preventDefault();
			stepZoom(1);
		} else if (e.key === "-" || e.key === "_") {
			e.preventDefault();
			stepZoom(-1);
		} else if (e.key === "0") {
			e.preventDefault();
			setZoomMode("fit");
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
								<Button variant="ghost" size="icon-xs" data-action="pdf-zoom-out" disabled={effectiveZoom <= MIN_ZOOM + 0.01} onClick={() => stepZoom(-1)} aria-label="Zoom out">
									<MinusIcon />
								</Button>
							}
						/>
						<TooltipContent>Zoom out</TooltipContent>
					</HoverTooltip>
					<HoverTooltip>
						<TooltipTrigger
							render={
								<Button variant="ghost" size="xs" data-action="pdf-zoom-fit" className="min-w-12 tabular-nums" onClick={toggleFit} aria-label={zoomMode === "fit" ? "Zoom to 100%" : "Fit to width"}>
									{zoomMode === "fit" ? "Fit" : `${Math.round(manualZoom * 100)}%`}
								</Button>
							}
						/>
						<TooltipContent>{zoomMode === "fit" ? "Actual size (100%)" : "Fit to width"}</TooltipContent>
					</HoverTooltip>
					<HoverTooltip>
						<TooltipTrigger
							render={
								<Button variant="ghost" size="icon-xs" data-action="pdf-zoom-in" disabled={effectiveZoom >= MAX_ZOOM - 0.01} onClick={() => stepZoom(1)} aria-label="Zoom in">
									<PlusIcon />
								</Button>
							}
						/>
						<TooltipContent>Zoom in</TooltipContent>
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
				className="flex min-h-0 min-w-0 flex-1 flex-col gap-3.5 overflow-auto bg-muted/30 p-3.5"
			>
				{Array.from({ length: numPages }, (_, i) => (
					<PdfPage
						key={i + 1}
						pdfjs={pdfjs}
						doc={doc}
						pageNumber={i + 1}
						scale={scale}
						rotation={rotation}
						defaultDims={defaultDims}
						scrollRoot={scrollEl}
						onMeasure={onMeasure}
						registerEl={registerEl}
					/>
				))}
			</div>
		</div>
	);
}

export default PdfViewer;
