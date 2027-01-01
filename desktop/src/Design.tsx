import {
	FolderOpenIcon,
	PaletteIcon,
	PlusIcon,
	ShieldAlertIcon,
	UploadIcon,
	XIcon,
} from "lucide-react";
import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import type { PanelImperativeHandle } from "react-resizable-panels";
import {
	type CssTokenUpdate,
	DESIGN_IMAGE_RE,
	DESIGN_PRESETS,
	type DesignFrameLayout,
	type DesignPatchOp,
	type DesignPin,
	type DesignPreset,
	type DesignScope,
	type DesignSelection,
	type DesignState,
	type DesignWorkspaceInfo,
	type HtmlNode,
	isDesignHtmlFile,
	isDesignImageFile,
	patchCssModeToken,
	patchCssModeTokens,
	patchCssToken,
	patchHtml,
	patchHtmlModeTokens,
	selectorOf,
} from "../../src/design.ts";
import { importDtcgResolver, isDtcgResolverDocument, serializeDtcgResolver } from "../../src/design-resolver.ts";
import { importDtcgTokens, serializeDtcgTokens } from "../../src/design-tokens.ts";
import { ConfirmDialog } from "@/components/confirm-dialog";
import { CursorOverlay } from "@/components/cursor-overlay";
import { Button } from "@/components/ui/button";
import { Empty, EmptyContent, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from "@/components/ui/empty";
import { ResizableHandle, ResizablePanel, ResizablePanelGroup } from "@/components/ui/resizable";
import { Skeleton } from "@/components/ui/skeleton";
import {
	attachPanZoomGestures,
	clampZoom,
	fitCameraToRect,
	panCamera,
	resolveWheelGesture,
	type WheelInput,
	zoomCameraAt,
} from "@/lib/pan-zoom";
import { cn } from "@/lib/utils";
import { api, bytesOf, media } from "./api.ts";
import { bridge } from "./bridge.ts";
import { DISK, store, type Tab } from "./model.ts";
import { errText } from "./text.ts";
import { FrameHeader, FrameMenu } from "./design/frame-header.tsx";
import { DesignInspector } from "./design/inspector.tsx";
import { PendingPinPopover } from "./design/pending-pin.tsx";
import { DesignToolbar } from "./design/toolbar.tsx";
import {
	analyzeBundle,
	arrayBufferToBase64,
	basenameOf,
	clearCachedWorkspaceView,
	decodeBase64Text,
	downloadBlob,
	effectiveTokensForMode,
	type BoxRect,
	type FrameAnalysis,
	type FrameBundle,
	getCachedWorkspaceView,
	IMAGE_NODE_ID,
	INSPECTOR_H_DEFAULT,
	INSPECTOR_H_KEY,
	INSPECTOR_H_MIN,
	INSPECTOR_W_DEFAULT,
	INSPECTOR_W_KEY,
	INSPECTOR_W_MIN,
	INSPECTOR_WIDE_AT,
	type InspectorTab,
	MAX_ZOOM,
	MIN_ZOOM,
	type OverlayBox,
	type PendingPin,
	readStoredPx,
	RESIZE_HANDLES,
	type ResizeDir,
	sameAssets,
	sameStrings,
	sameWorkspace,
	setCachedWorkspaceView,
	type ToolMode,
	writeStoredPx,
	ZOOM_BOUNDS,
} from "./design/types.ts";
import { agentName } from "./agent-names.ts";

interface FrameConnection {
	port: MessagePort;
	ready: boolean;
	rendered?: { html: string; assets: FrameBundle["assets"] };
	scripted?: boolean;
	pinRects?: Record<string, BoxRect>;
}

// Dirty flags for split imperative canvas painting (avoids touching frames/headers/pins on hover).
const DIRTY_CAMERA = 1;
const DIRTY_SELECTION = 2;
const DIRTY_HOVER = 4;
const DIRTY_PINS = 8;
const DIRTY_ALL = DIRTY_CAMERA | DIRTY_SELECTION | DIRTY_HOVER | DIRTY_PINS;

/** Fine-grained selector over `Tab`: ignores streaming tokens, composer edits, and unrelated tab touches. */
function useTabDesignState(tab: Tab) {
	const snapRef = useRef<{
		agent: string;
		design: DesignState;
		focusSeq: number;
		agentTick: number;
		codeTick: number;
	} | null>(null);
	const getSnapshot = useCallback(() => {
		const prev = snapRef.current;
		const focusSeq = tab.designFocus?.seq ?? 0;
		if (
			prev &&
			prev.agent === tab.agent &&
			prev.design === tab.design &&
			prev.focusSeq === focusSeq &&
			prev.agentTick === tab.designAgentTick &&
			prev.codeTick === tab.codeTick
		) {
			return prev;
		}
		const next = {
			agent: tab.agent,
			design: tab.design,
			focusSeq,
			agentTick: tab.designAgentTick,
			codeTick: tab.codeTick,
		};
		snapRef.current = next;
		return next;
	}, [tab]);
	return useSyncExternalStore(tab.subscribe, getSnapshot);
}

/**
 * Memoized HTML artboard stage: only re-renders when its dimensions or remount key change.
 * The iframe starts at `opacity-0` and is revealed imperatively on first `rendered` message
 * so the white artboard paper never flashes unstyled HTML during boot or scripted reload.
 */
const HtmlFrameStage = memo(function HtmlFrameStage({
	file,
	frameKey,
	width,
	height,
	setStageEl,
	setIframeEl,
}: {
	file: string;
	frameKey: number;
	width: number;
	height: number;
	setStageEl: (file: string, el: HTMLDivElement | null) => void;
	setIframeEl: (file: string, el: HTMLIFrameElement | null) => void;
}) {
	const bindStage = useCallback((el: HTMLDivElement | null) => setStageEl(file, el), [file, setStageEl]);
	const bindIframe = useCallback((el: HTMLIFrameElement | null) => setIframeEl(file, el), [file, setIframeEl]);
	const stageStyle = useMemo<React.CSSProperties>(
		() => ({
			width: `${width}px`,
			height: `${height}px`,
			transformOrigin: "0 0",
			willChange: "transform",
			backfaceVisibility: "hidden",
		}),
		[width, height],
	);
	const frameStyle = useMemo<React.CSSProperties>(
		() => ({
			width: `${width}px`,
			height: `${height}px`,
		}),
		[width, height],
	);
	return (
		<div
			ref={bindStage}
			data-slot="design-stage"
			data-frame-file={file}
			data-frame-kind="html"
			style={stageStyle}
			className="absolute top-0 left-0 bg-white shadow-md ring-1 ring-black/10 dark:ring-white/15"
		>
			<iframe
				key={frameKey}
				ref={bindIframe}
				src="design.html"
				title={file}
				sandbox="allow-scripts"
				style={frameStyle}
				className="block border-0 bg-white opacity-0"
			/>
		</div>
	);
});

/**
 * Memoized image frame stage: displays a reference image directly on the infinite canvas.
 */
const ImageFrameStage = memo(function ImageFrameStage({
	file,
	src,
	width,
	height,
	setStageEl,
}: {
	file: string;
	src: string;
	width: number;
	height: number;
	setStageEl: (file: string, el: HTMLDivElement | null) => void;
}) {
	const bindStage = useCallback((el: HTMLDivElement | null) => setStageEl(file, el), [file, setStageEl]);
	const stageStyle = useMemo<React.CSSProperties>(
		() => ({
			width: `${width}px`,
			height: `${height}px`,
			transformOrigin: "0 0",
			willChange: "transform",
			backfaceVisibility: "hidden",
		}),
		[width, height],
	);
	return (
		<div
			ref={bindStage}
			data-slot="design-stage"
			data-frame-file={file}
			data-frame-kind="image"
			style={stageStyle}
			className="absolute top-0 left-0 overflow-hidden bg-muted/40 shadow-md ring-1 ring-black/10 dark:ring-white/15"
		>
			<img
				src={src}
				alt={file}
				draggable={false}
				decoding="async"
				className="pointer-events-none block size-full object-contain select-none"
			/>
		</div>
	);
});

export const DesignPanel = memo(function DesignPanel({ tab, active = true }: { tab: Tab; active?: boolean }) {
	const { agent, design, focusSeq, agentTick, codeTick } = useTabDesignState(tab);
	const rawFullscreen = useSyncExternalStore(store.subscribe, () => store.designFullscreen && store.codeView === "design");
	const fullscreen = active && rawFullscreen;
	const activeRef = useRef(active);
	activeRef.current = active;
	const designCursors = useSyncExternalStore(
		store.subscribe,
		() => store.roomCursorsOf(`${tab.agent}:${tab.session}`),
	);
	const lastDesignCursorSentRef = useRef(0);
	const fullscreenRef = useRef(fullscreen);
	fullscreenRef.current = fullscreen;
	const diskTick = useSyncExternalStore(DISK.subscribe, DISK.version);

	const session = tab.session;
	const activeSlug = design.workspace;
	const activeScope: DesignScope = design.scope ?? "agent";
	const activeCacheKey = activeSlug ? `${activeScope}:${activeSlug}` : undefined;
	const activeFile = design.activeFile;
	const selection = design.selection;

	// Synchronously seed from workspace LRU cache on first mount for instant, zero-flash reopen.
	const cacheOwner = `${store.service.host ?? ""}\0${store.home ?? ""}\0${agent}\0${session}`;
	const initialCache = activeCacheKey ? getCachedWorkspaceView(cacheOwner, activeCacheKey) : undefined;

	const fileInputRef = useRef<HTMLInputElement>(null);
	const fileInputTargetRef = useRef<{ target: "current" | "new"; scope: DesignScope }>({ target: "current", scope: "session" });
	const zoomReadoutRef = useRef<HTMLSpanElement>(null);
	const canvasSize = useRef({ width: 0, height: 0 });
	const shieldRef = useRef<HTMLDivElement>(null);
	const hoverBoxRef = useRef<HTMLDivElement>(null);
	const hoverTagRef = useRef<HTMLDivElement>(null);
	const selectBoxRef = useRef<HTMLDivElement>(null);
	const selectTagRef = useRef<HTMLDivElement>(null);
	const handleElsRef = useRef<Array<HTMLDivElement | null>>([]);
	const pinElsRef = useRef<Map<string, HTMLButtonElement>>(new Map());
	const canvasRef = useRef<HTMLDivElement>(null);
	const [canvasEl, setCanvasElState] = useState<HTMLDivElement | null>(null);
	const setCanvasEl = useCallback((el: HTMLDivElement | null) => {
		canvasRef.current = el;
		setCanvasElState(el);
	}, []);
	const [panelEl, setPanelEl] = useState<HTMLDivElement | null>(null);
	const [inspectorWide, setInspectorWide] = useState(true);
	const inspectorPanelRef = useRef<PanelImperativeHandle>(null);

	useEffect(() => {
		if (!panelEl) return;
		const update = () => {
			if (!panelEl.clientWidth) return;
			setInspectorWide(panelEl.clientWidth >= INSPECTOR_WIDE_AT);
		};
		update();
		const ro = new ResizeObserver(update);
		ro.observe(panelEl);
		return () => ro.disconnect();
	}, [panelEl]);

	const keepInspectorSize = useCallback(
		(layout: Record<string, number>) => {
			if (!panelEl) return;
			const share = layout["design-inspector-panel"];
			if (typeof share !== "number") return;
			const room = inspectorWide ? panelEl.clientWidth : panelEl.clientHeight;
			if (room <= 0) return;
			const px = (share * room) / 100;
			writeStoredPx(inspectorWide ? INSPECTOR_W_KEY : INSPECTOR_H_KEY, px);
		},
		[panelEl, inspectorWide],
	);

	// Per-frame DOM and MessageChannel registries.
	const stageElsRef = useRef<Map<string, HTMLDivElement>>(new Map());
	const stageDimsRef = useRef<Map<string, { w: number; h: number }>>(new Map());
	const headerElsRef = useRef<Map<string, HTMLDivElement>>(new Map());
	const iframeElsRef = useRef<Map<string, HTMLIFrameElement>>(new Map());
	const portsRef = useRef(new Map<string, FrameConnection>());

	// Workspaces list & active workspace state.
	const [workspaces, setWorkspaces] = useState<DesignWorkspaceInfo[]>([]);
	const [workspace, setWorkspace] = useState<DesignWorkspaceInfo | undefined>(initialCache?.workspace);
	const workspaceRef = useRef<DesignWorkspaceInfo | undefined>(initialCache?.workspace);
	workspaceRef.current = workspace;

	const [bundles, setBundles] = useState<Record<string, FrameBundle>>(initialCache?.bundles ?? {});
	const bundlesRef = useRef<Record<string, FrameBundle>>(initialCache?.bundles ?? {});
	bundlesRef.current = bundles;

	const [loadError, setLoadError] = useState<string | undefined>(undefined);
	const [saving, setSaving] = useState(false);
	const [exporting, setExporting] = useState<string | undefined>(undefined);
	const [mode, setMode] = useState<ToolMode>("select");
	const modeRef = useRef<ToolMode>("select");
	modeRef.current = mode;

	const [inspectorOpen, setInspectorOpen] = useState(true);
	const [inspectorTab, setInspectorTab] = useState<InspectorTab>("style");
	const [inlineEditing, setInlineEditing] = useState(false);
	const inlineEditingRef = useRef(false);
	inlineEditingRef.current = inlineEditing;
	// Host-initiated inline edit target: text-edit commits from the artboard iframe are accepted
	// only for the exact (file, nodeId) opened by an explicit user double-click.
	const editingTargetRef = useRef<{ file: string; nodeId?: string } | undefined>(undefined);

	// Space-pan and canvas drag-pan live in refs (zero React re-renders during Space hold or canvas drag).
	const spaceHeldRef = useRef(false);
	const draggingPanRef = useRef(false);
	const [droppingFile, setDroppingFile] = useState(false);
	const [deletingWorkspace, setDeletingWorkspace] = useState(false);
	const [deletingFrame, setDeletingFrame] = useState<string | undefined>(undefined);
	const [pendingPin, setPendingPin] = useState<PendingPin | undefined>(undefined);
	const pendingPinRef = useRef<PendingPin | undefined>(undefined);
	pendingPinRef.current = pendingPin;
	const [extScriptsByFile, setExtScriptsByFile] = useState<Record<string, string[]>>({});
	const [dismissedExtBanner, setDismissedExtBanner] = useState(false);

	const [frameKeys, setFrameKeys] = useState<Record<string, number>>({});
	const [bootTick, setBootTick] = useState(0);

	// Per-frame undo/redo history (captures inline HTML and any linked CSS asset touched by a token edit/import).
	type FrameHistoryEntry = { html: string; assets?: Record<string, string> };
	const [historyByFile, setHistoryByFile] = useState<Record<string, { past: FrameHistoryEntry[]; future: FrameHistoryEntry[] }>>({});
	const historyByFileRef = useRef(historyByFile);
	historyByFileRef.current = historyByFile;
	const [activeModeByFile, setActiveModeByFile] = useState<Record<string, string>>({});
	const activeModeByFileRef = useRef(activeModeByFile);
	activeModeByFileRef.current = activeModeByFile;

	// Live mutable frame rects (for smooth 60fps dragging/resizing before persisting).
	const liveFramesRef = useRef<DesignFrameLayout[]>(
		initialCache?.workspace?.frames.map((f) => ({ ...f })) ?? [],
	);
	const frameDragActiveRef = useRef(false);

	// Camera & screen-space overlay refs.
	const cameraRef = useRef(initialCache?.camera ? { ...initialCache.camera } : { zoom: 1, x: 32, y: 48 });
	const hoverOverlayRef = useRef<OverlayBox | null>(null);
	const selectOverlayRef = useRef<OverlayBox | null>(null);
	const hoveredFrameRef = useRef<string | undefined>(undefined);
	const paintRafRef = useRef<number | undefined>(undefined);
	const paintDirtyRef = useRef(0);
	const hoverRafRef = useRef<number | undefined>(undefined);
	const pendingHoverRef = useRef<{ file: string; x: number; y: number } | null>(null);

	const activeFileRef = useRef(activeFile);
	activeFileRef.current = activeFile;
	const selectionRef = useRef<DesignSelection | undefined>(selection);
	selectionRef.current = selection;

	const frames = workspace?.frames ?? [];
	const frameMap = useMemo(() => new Map(frames.map((f) => [f.file, f])), [frames]);
	const frameMapRef = useRef(frameMap);
	frameMapRef.current = frameMap;

	const activeFrame = (activeFile ? frameMap.get(activeFile) : undefined) ?? frames[0];
	const resolvedActiveFile = activeFrame?.file;

	// Keep liveFrames synced with workspace frames unless a frame drag/resize is actively mutating them.
	if (!frameDragActiveRef.current) {
		liveFramesRef.current = frames.map((f) => ({ ...f }));
	}

	const workspacePins = useMemo(() => {
		if (!workspace) return [];
		return design.pins.filter((p) => !p.file || frameMap.has(p.file));
	}, [design.pins, workspace, frameMap]);
	const workspacePinsRef = useRef(workspacePins);
	workspacePinsRef.current = workspacePins;

	// Single-pass WeakMap-cached HTML analysis (parsed tree + CSS tokens + instrumented HTML) per frame.
	const analysisByFile = useMemo(() => {
		const map = new Map<string, FrameAnalysis>();
		for (const [file, b] of Object.entries(bundles)) {
			map.set(file, analyzeBundle(b));
		}
		return map;
	}, [bundles]);
	const analysisByFileRef = useRef(analysisByFile);
	analysisByFileRef.current = analysisByFile;

	const activeBundle = resolvedActiveFile ? bundles[resolvedActiveFile] : undefined;
	const activeAnalysis = resolvedActiveFile ? analysisByFile.get(resolvedActiveFile) : undefined;
	const activeParsed = activeAnalysis?.parsed;
	const activeTokens = activeAnalysis?.tokens ?? [];
	const activeModes = activeAnalysis?.modes ?? [];
	const activeModeId = resolvedActiveFile
		? (activeModeByFile[resolvedActiveFile] ?? activeAnalysis?.initialMode ?? "default")
		: "default";
	const activeEffective = useMemo(
		() => (activeAnalysis ? effectiveTokensForMode(activeAnalysis, activeModeId) : undefined),
		[activeAnalysis, activeModeId],
	);

	const allExternalScripts = useMemo(() => {
		const set = new Set<string>();
		for (const list of Object.values(extScriptsByFile)) for (const s of list) set.add(s);
		return [...set];
	}, [extScriptsByFile]);

	const syncShieldState = useCallback(() => {
		const el = shieldRef.current;
		if (!el) return;
		const passThrough = (modeRef.current === "preview" && !spaceHeldRef.current && !draggingPanRef.current) || inlineEditingRef.current;
		el.style.pointerEvents = passThrough ? "none" : "auto";
		el.style.cursor = draggingPanRef.current
			? "grabbing"
			: spaceHeldRef.current
				? "grab"
				: modeRef.current === "annotate"
					? "crosshair"
					: "";
	}, []);

	const sendToFrame = useCallback((file: string, msg: Record<string, unknown>) => {
		try {
			portsRef.current.get(file)?.port.postMessage(msg);
		} catch {}
	}, []);

	const sendModeToFrame = useCallback(
		(file: string, modeId: string) => {
			const analysis = analysisByFileRef.current.get(file);
			if (!analysis) return;
			const eff = effectiveTokensForMode(analysis, modeId);
			sendToFrame(file, {
				type: "set-mode",
				mode: eff.mode,
				allModes: analysis.modes,
				overrides:
					eff.mode.apply.kind === "media"
						? (analysis.tokensByMode[eff.mode.id] ?? []).map((t) => ({ name: t.name, value: t.value }))
						: undefined,
			});
		},
		[sendToFrame],
	);

	const onModeChange = useCallback(
		(file: string, modeId: string) => {
			activeModeByFileRef.current = { ...activeModeByFileRef.current, [file]: modeId };
			setActiveModeByFile((prev) => (prev[file] === modeId ? prev : { ...prev, [file]: modeId }));
			sendModeToFrame(file, modeId);
		},
		[sendModeToFrame],
	);

	const setStageEl = useCallback((file: string, el: HTMLDivElement | null) => {
		if (el) {
			stageElsRef.current.set(file, el);
			const c = cameraRef.current;
			const frame = liveFramesRef.current.find((f) => f.file === file);
			if (frame) {
				el.style.transform = `translate3d(${c.x + frame.x * c.zoom}px, ${c.y + frame.y * c.zoom}px, 0) scale(${c.zoom})`;
				stageDimsRef.current.set(file, { w: frame.width, h: frame.height });
			}
		} else {
			stageElsRef.current.delete(file);
			stageDimsRef.current.delete(file);
		}
	}, []);

	const setHeaderEl = useCallback((file: string, el: HTMLDivElement | null) => {
		if (el) {
			headerElsRef.current.set(file, el);
			const c = cameraRef.current;
			const frame = liveFramesRef.current.find((f) => f.file === file);
			if (frame) {
				el.style.transform = `translate3d(${c.x + frame.x * c.zoom}px, ${c.y + frame.y * c.zoom}px, 0)`;
				el.style.width = `${Math.max(0, frame.width * c.zoom)}px`;
			}
		} else {
			headerElsRef.current.delete(file);
		}
	}, []);

	const setIframeEl = useCallback((file: string, el: HTMLIFrameElement | null) => {
		if (el) {
			iframeElsRef.current.set(file, el);
			return;
		}
		// A file can reopen under the same name. Its next iframe needs a fresh handshake.
		iframeElsRef.current.delete(file);
		const connection = portsRef.current.get(file);
		if (connection) {
			connection.port.onmessage = null;
			connection.port.close();
			portsRef.current.delete(file);
		}
		if (editingTargetRef.current?.file === file) {
			editingTargetRef.current = undefined;
			setInlineEditing(false);
		}
	}, []);

	// Split imperative DOM painters (each updates only its own elements).
	const placeScreenBox = useCallback(
		(box: HTMLDivElement | null, tag: HTMLDivElement | null, data: OverlayBox | null, hide: boolean) => {
			if (!box) return;
			if (!data || hide) {
				box.style.display = "none";
				return;
			}
			const frame = liveFramesRef.current.find((f) => f.file === data.file);
			if (!frame) {
				box.style.display = "none";
				return;
			}
			const c = cameraRef.current;
			const sx = c.x + (frame.x + data.rect.x) * c.zoom;
			const sy = c.y + (frame.y + data.rect.y) * c.zoom;
			const sw = data.rect.width * c.zoom;
			const sh = data.rect.height * c.zoom;
			if (sw < 1 || sh < 1) {
				box.style.display = "none";
				return;
			}
			box.style.display = "block";
			box.style.transform = `translate3d(${sx}px, ${sy}px, 0)`;
			box.style.width = `${sw}px`;
			box.style.height = `${sh}px`;
			if (!tag) return;
			const { width, height } = canvasSize.current;
			tag.hidden = sx + sw <= 0 || sy + sh <= 0 || sx >= width || sy >= height;
			if (tag.hidden) return;
			const label = typeof data.label === "string" ? data.label : "";
			const split = label.lastIndexOf(" · ");
			const name = split < 0 ? label : label.slice(0, split);
			const dimensions = split < 0 ? "" : label.slice(split);
			if (tag.children[0].textContent !== name) tag.children[0].textContent = name;
			if (tag.children[1].textContent !== dimensions) tag.children[1].textContent = dimensions;
			const right = Math.min(width, c.x + (frame.x + frame.width) * c.zoom);
			const left = Math.max(0, Math.min(sx, right - 108));
			tag.style.left = `${left - sx - 2}px`;
			tag.style.maxWidth = `${Math.min(width - left, Math.max(108, right - left))}px`;
			tag.style.top = sy >= 24 ? "-26px" : `${Math.min(height - 20 - sy, sh + 4)}px`;
		},
		[],
	);

	const paintHover = useCallback(() => {
		const isPreview = modeRef.current === "preview";
		placeScreenBox(hoverBoxRef.current, hoverTagRef.current, hoverOverlayRef.current, isPreview || inlineEditingRef.current);
	}, [placeScreenBox]);

	const paintSelection = useCallback(() => {
		const isPreview = modeRef.current === "preview";
		const sel = selectOverlayRef.current;
		placeScreenBox(selectBoxRef.current, selectTagRef.current, sel, isPreview);
		if (selectBoxRef.current) {
			const canResize = Boolean(sel && !sel.dynamic && !sel.nodeId.startsWith("dyn") && modeRef.current === "select" && !inlineEditingRef.current);
			const w = (sel?.rect.width ?? 0) * cameraRef.current.zoom;
			const h = (sel?.rect.height ?? 0) * cameraRef.current.zoom;
			// The 2px border leaves four fewer pixels between opposite handle centres.
			for (const handle of handleElsRef.current) {
				if (!handle) continue;
				const dir = handle.dataset.handle!;
				const visible = w < 12 && h < 12 ? dir === "se"
					: w < 12 ? dir === "n" || dir === "s"
					: h < 12 ? dir === "e" || dir === "w"
					: dir.length === 2 || (dir === "n" || dir === "s" ? w : h) >= 20;
				const display = canResize && visible ? "" : "none";
				if (handle.style.display !== display) handle.style.display = display;
			}
		}
	}, [placeScreenBox]);

	const paintPins = useCallback(() => {
		const c = cameraRef.current;
		const list = liveFramesRef.current;
		const byFile = new Map<string, DesignFrameLayout>();
		for (const f of list) byFile.set(f.file, f);
		for (const pin of workspacePinsRef.current) {
			const el = pinElsRef.current.get(pin.id);
			if (!el) continue;
			const frame = byFile.get(pin.file);
			if (!frame) {
				el.style.display = "none";
				continue;
			}
			const liveRect = pin.nodeId ? portsRef.current.get(pin.file)?.pinRects?.[pin.nodeId] : undefined;
			const fx = liveRect ? liveRect.x + liveRect.width / 2 : pin.x;
			const fy = liveRect ? liveRect.y + Math.min(20, liveRect.height / 2) : pin.y;
			const sx = c.x + (frame.x + fx) * c.zoom;
			const sy = c.y + (frame.y + fy) * c.zoom;
			el.style.display = "flex";
			el.style.transform = `translate3d(${sx - 11}px, ${sy - 11}px, 0)`;
		}
	}, []);

	const paintCamera = useCallback(() => {
		const c = cameraRef.current;
		const list = liveFramesRef.current;
		for (const f of list) {
			const sx = c.x + f.x * c.zoom;
			const sy = c.y + f.y * c.zoom;
			const stage = stageElsRef.current.get(f.file);
			if (stage) {
				stage.style.transform = `translate3d(${sx}px, ${sy}px, 0) scale(${c.zoom})`;
				const prevDim = stageDimsRef.current.get(f.file);
				if (!prevDim || prevDim.w !== f.width || prevDim.h !== f.height) {
					stage.style.width = `${f.width}px`;
					stage.style.height = `${f.height}px`;
					stageDimsRef.current.set(f.file, { w: f.width, h: f.height });
				}
			}
			const header = headerElsRef.current.get(f.file);
			if (header) {
				header.style.transform = `translate3d(${sx}px, ${sy}px, 0)`;
				header.style.width = `${Math.max(0, f.width * c.zoom)}px`;
			}
		}
		if (zoomReadoutRef.current) {
			zoomReadoutRef.current.textContent = `${Math.round(c.zoom * 100)}%`;
		}
		paintSelection();
		paintHover();
		paintPins();
	}, [paintHover, paintPins, paintSelection]);

	const schedulePaint = useCallback(
		(mask = DIRTY_ALL) => {
			paintDirtyRef.current |= mask;
			if (paintRafRef.current !== undefined) return;
			paintRafRef.current = requestAnimationFrame(() => {
				paintRafRef.current = undefined;
				const dirty = paintDirtyRef.current;
				paintDirtyRef.current = 0;
				if (dirty & DIRTY_CAMERA) {
					paintCamera();
				} else {
					if (dirty & DIRTY_SELECTION) paintSelection();
					if (dirty & DIRTY_HOVER) paintHover();
					if (dirty & DIRTY_PINS) paintPins();
				}
			});
		},
		[paintCamera, paintHover, paintPins, paintSelection],
	);

	// Re-paint pins & overlays after React commits frame/pin/mode changes.
	useLayoutEffect(() => {
		paintCamera();
	}, [frames, workspacePins, mode, inlineEditing, paintCamera]);

	useEffect(() => {
		syncShieldState();
	}, [mode, inlineEditing, syncShieldState]);

	// Cleanup rAFs on unmount.
	useEffect(() => {
		return () => {
			if (paintRafRef.current !== undefined) cancelAnimationFrame(paintRafRef.current);
			if (hoverRafRef.current !== undefined) cancelAnimationFrame(hoverRafRef.current);
			paintRafRef.current = hoverRafRef.current = undefined;
		};
	}, []);

	const clearSelection = useCallback(() => {
		const prev = selectionRef.current;
		if (prev && prev.nodeId !== IMAGE_NODE_ID) {
			sendToFrame(prev.file, { type: "select", nodeId: undefined });
		}
		selectionRef.current = undefined;
		selectOverlayRef.current = null;
		schedulePaint(DIRTY_SELECTION);
		void store.updateDesign(tab, { selection: null });
	}, [schedulePaint, sendToFrame, tab]);

	// Keep screen-space selection box synced when selection is cleared externally (e.g. composer chip ×).
	useEffect(() => {
		if (!selection) {
			if (selectOverlayRef.current) {
				const prevFile = selectOverlayRef.current.file;
				selectOverlayRef.current = null;
				sendToFrame(prevFile, { type: "select", nodeId: undefined });
				schedulePaint(DIRTY_SELECTION);
			}
		} else if (selection.nodeId === IMAGE_NODE_ID) {
			const frame = frameMap.get(selection.file);
			if (frame) {
				selectOverlayRef.current = {
					file: frame.file,
					nodeId: IMAGE_NODE_ID,
					rect: { x: 0, y: 0, width: frame.width, height: frame.height },
					label: `${frame.label || basenameOf(frame.file)} · ${Math.round(frame.width)}×${Math.round(frame.height)}`,
				};
				schedulePaint(DIRTY_SELECTION);
			}
		}
	}, [selection, frameMap, schedulePaint, sendToFrame]);

	// Fetch workspace list lazily (on mount/agent switch, when picker opens, on CRUD, or on agent updates).
	const refreshWorkspaces = useCallback(async () => {
		try {
			const res = await api.designWorkspaces(agent, session);
			setWorkspaces(res.workspaces);
		} catch {}
	}, [agent, session]);

	useEffect(() => {
		void refreshWorkspaces();
	}, [refreshWorkspaces]);

	// Load active workspace metadata + ETag-validated HTML bundles.
	const loadSeqRef = useRef(0);
	const openKeyRef = useRef<string | undefined | null>(activeCacheKey);
	const stillOpen = useCallback(
		(slug: string, sc: DesignScope) =>
			openKeyRef.current === `${sc}:${slug}` &&
			tab.design.workspace === slug &&
			(tab.design.scope ?? "agent") === sc &&
			tab.agent === agent &&
			tab.session === session,
		[tab, agent, session],
	);
	const loadWorkspace = useCallback(
		async (slug: string, sc: DesignScope, resetState: boolean) => {
			if (!stillOpen(slug, sc)) return;
			const seq = ++loadSeqRef.current;
			setLoadError(undefined);
			const opts = { session, scope: sc };
			try {
				const { workspace: ws } = await api.designWorkspace(agent, slug, opts);
				if (seq !== loadSeqRef.current) return;
				const scopedWs: DesignWorkspaceInfo = { ...ws, scope: sc };
				if (!sameWorkspace(workspaceRef.current, scopedWs) || workspaceRef.current?.scope !== sc) {
					setWorkspace(scopedWs);
					workspaceRef.current = scopedWs;
				}
				const htmlFrames = scopedWs.frames.filter((f) => f.kind === "html");
				const currentBundles = resetState ? {} : bundlesRef.current;
				const loaded = await Promise.all(
					htmlFrames.map(async (f) => {
						const prev = currentBundles[f.file];
						try {
							const b = await api.designBundleIfChanged(agent, slug, f.file, prev?.etag, opts);
							if (b.unchanged) {
								if (prev) return [f.file, prev] as const;
								// Cache had no local bundle despite etag: fetch full bundle.
								const full = await api.designBundle(agent, slug, f.file, opts);
								return [f.file, { file: full.file, html: full.html, assets: full.assets, etag: full.etag }] as const;
							}
							return [f.file, { file: b.file, html: b.html, assets: b.assets, etag: b.etag }] as const;
						} catch {
							return prev ? ([f.file, prev] as const) : undefined;
						}
					}),
				);
				if (seq !== loadSeqRef.current) return;
				setBundles((prev) => {
					const next: Record<string, FrameBundle> = {};
					let changed = false;
					for (const item of loaded) {
						if (!item) continue;
						const [file, b] = item;
						const old = prev[file];
						// Don't replace an edit made while the bundle was in flight.
						const edited = !resetState && old && old !== currentBundles[file];
						const same = old === b || (old && old.etag === b.etag && old.html === b.html && sameAssets(old.assets, b.assets));
						next[file] = edited || same ? old : b;
						if (next[file] !== old) changed = true;
					}
					return !changed && Object.keys(prev).length === Object.keys(next).length ? prev : next;
				});
			} catch (e) {
				if (seq !== loadSeqRef.current) return;
				const msg = errText(e);
				if (resetState || workspaceRef.current?.slug !== slug || workspaceRef.current?.scope !== sc) {
					setLoadError(msg);
					setWorkspace(undefined);
					setBundles({});
				}
			}
		},
		[agent, session, stillOpen],
	);

	// Cache the committed pair, not a snapshot taken before React runs the state updater.
	useEffect(() => {
		if (workspace && activeCacheKey && workspace.slug === activeSlug && (workspace.scope ?? activeScope) === activeScope) {
			setCachedWorkspaceView(cacheOwner, activeCacheKey, { workspace, bundles });
		}
	}, [cacheOwner, activeCacheKey, activeSlug, activeScope, workspace, bundles]);

	// Switch workspace cleanly when `tab.design.workspace` or `tab.design.scope` changes (with instant cache restore).
	const autoFit = useRef(!initialCache?.camera);

	useLayoutEffect(() => {
		const switched = openKeyRef.current !== activeCacheKey;
		openKeyRef.current = activeCacheKey;
		const cached = activeCacheKey ? getCachedWorkspaceView(cacheOwner, activeCacheKey) : undefined;
		if (switched) {
			selectOverlayRef.current = null;
			hoverOverlayRef.current = null;
			pendingHoverRef.current = null;
			hoveredFrameRef.current = undefined;
			pointerSessionRef.current = frameDragRef.current = resizeDragRef.current = undefined;
			frameDragActiveRef.current = draggingPanRef.current = false;
			setPendingPin(undefined);
			setDeletingWorkspace(false);
			setDeletingFrame(undefined);
			setHistoryByFile({});
			setActiveModeByFile({});
			setExtScriptsByFile({});
			setDismissedExtBanner(false);
			setFrameKeys({});
			setLoadError(undefined);
			autoFit.current = !cached?.camera;
			if (cached?.camera) cameraRef.current = { ...cached.camera };
			setWorkspace(cached?.workspace);
			setBundles(cached?.bundles ?? {});
			schedulePaint(DIRTY_ALL);
		}
		if (activeSlug) void loadWorkspace(activeSlug, activeScope, !cached?.workspace);
		return () => {
			openKeyRef.current = null;
			loadSeqRef.current++;
		};
	}, [activeCacheKey, activeSlug, activeScope, agent, cacheOwner, loadWorkspace, schedulePaint]);

	useEffect(() => {
		if (!workspace) return;
		const retain = <T,>(record: Record<string, T>) => {
			const gone = Object.keys(record).filter((file) => !frameMap.has(file));
			if (!gone.length) return record;
			const next = { ...record };
			for (const file of gone) delete next[file];
			return next;
		};
		setHistoryByFile(retain);
		setActiveModeByFile(retain);
		setExtScriptsByFile(retain);
		setFrameKeys(retain);
	}, [workspace, frameMap]);

	// Hot-reload active workspace ONLY on external disk/code/agent changes (never on clicks or self-saves).
	const selfCodeTickRef = useRef(-1);
	const ticksRef = useRef({ activeCacheKey, codeTick, diskTick, agentTick });
	useEffect(() => {
		const prev = ticksRef.current;
		ticksRef.current = { activeCacheKey, codeTick, diskTick, agentTick };
		if (agentTick !== prev.agentTick) void refreshWorkspaces();
		if (!activeSlug || !activeCacheKey || activeCacheKey !== prev.activeCacheKey) return;
		if (diskTick !== prev.diskTick || agentTick !== prev.agentTick || (codeTick !== prev.codeTick && codeTick !== selfCodeTickRef.current)) {
			void loadWorkspace(activeSlug, activeScope, false);
		}
	}, [codeTick, diskTick, agentTick, activeCacheKey, activeSlug, activeScope, loadWorkspace, refreshWorkspaces]);

	// Push instrumented HTML to each booted HTML iframe when its bundle changes.
	useEffect(() => {
		if (!workspace) return;
		for (const f of workspace.frames) {
			if (f.kind !== "html") continue;
			const connection = portsRef.current.get(f.file);
			const b = bundles[f.file];
			if (!connection?.ready || !b) continue;

			const analysis = analysisByFile.get(f.file) ?? analyzeBundle(b);
			const prev = connection.rendered;
			const assetsUnchanged = prev && sameAssets(prev.assets, b.assets);
			if (assetsUnchanged && prev.html === analysis.instrumentedHtml) continue;
			// Scripts can leave listeners behind, even before the frame reports that rendering finished.
			if (prev && connection.scripted !== false) {
				connection.ready = false;
				setFrameKeys((cur) => ({ ...cur, [f.file]: (cur[f.file] ?? 0) + 1 }));
				continue;
			}
			connection.scripted = undefined;
			connection.rendered = { html: analysis.instrumentedHtml, assets: b.assets };
			const framePins = workspacePinsRef.current.filter((p) => p.file === f.file);
			sendToFrame(f.file, {
				type: "render",
				file: b.file,
				html: analysis.instrumentedHtml,
				...(assetsUnchanged ? {} : { assets: b.assets }),
				selectedId: selectionRef.current?.file === f.file ? selectionRef.current.nodeId : undefined,
				mode: modeRef.current,
				pinNodeIds: framePins.map((p) => p.nodeId).filter((id): id is string => Boolean(id)),
			});
		}
	}, [workspace, bundles, analysisByFile, bootTick, sendToFrame]);

	// Sync tool mode to all booted HTML iframes.
	useEffect(() => {
		for (const file of portsRef.current.keys()) {
			sendToFrame(file, { type: "mode", mode });
		}
		if (mode === "preview") {
			hoverOverlayRef.current = null;
			editingTargetRef.current = undefined;
			setInlineEditing(false);
		}
		schedulePaint(DIRTY_SELECTION | DIRTY_HOVER);
	}, [mode, schedulePaint, sendToFrame]);

	// Re-measure pin anchor elements across all booted HTML iframes when pins or selection change.
	useEffect(() => {
		for (const file of portsRef.current.keys()) {
			const ids = workspacePins
				.filter((p) => p.file === file)
				.map((p) => p.nodeId)
				.filter((id): id is string => Boolean(id));
			sendToFrame(file, {
				type: "measure",
				selectedId: selection?.file === file ? selection.nodeId : undefined,
				pinNodeIds: ids,
			});
		}
	}, [workspacePins, selection?.file, selection?.nodeId, sendToFrame]);

	// Camera helpers.
	const setCamera = useCallback(
		(nextZoom: number, nextPan: { x: number; y: number }, syncPaint = false) => {
			if (!syncPaint) autoFit.current = false;
			cameraRef.current = {
				zoom: clampZoom(nextZoom, ZOOM_BOUNDS),
				x: nextPan.x,
				y: nextPan.y,
			};
			const ws = workspaceRef.current;
			if (ws) setCachedWorkspaceView(cacheOwner, `${ws.scope ?? activeScope}:${ws.slug}`, { camera: { ...cameraRef.current } });
			if (syncPaint) paintCamera();
			else schedulePaint(DIRTY_ALL);
		},
		[cacheOwner, activeScope, paintCamera, schedulePaint],
	);

	const panBy = useCallback(
		(dx: number, dy: number) => {
			const next = panCamera(cameraRef.current, dx, dy);
			setCamera(next.zoom, next);
		},
		[setCamera],
	);

	const zoomByFactor = useCallback(
		(factor: number, focal: { x: number; y: number; space: "viewport" | "world" }) => {
			const next = zoomCameraAt(cameraRef.current, factor, focal, ZOOM_BOUNDS);
			setCamera(next.zoom, next);
		},
		[setCamera],
	);

	const zoomToCenter = useCallback(
		(nextZoom: number) => {
			const el = canvasRef.current;
			const cx = el ? el.clientWidth / 2 : 0;
			const cy = el ? el.clientHeight / 2 : 0;
			const factor = nextZoom / (cameraRef.current.zoom || 1);
			zoomByFactor(factor, { x: cx, y: cy, space: "viewport" });
		},
		[zoomByFactor],
	);

	const zoomStep = useCallback(
		(delta: number) => {
			zoomToCenter(Math.round((cameraRef.current.zoom + delta) * 100) / 100);
		},
		[zoomToCenter],
	);

	const applyWheel = useCallback(
		(w: WheelInput) => {
			const act = resolveWheelGesture(w);
			if (act.kind === "zoom") zoomByFactor(act.factor, act.focal);
			else panBy(act.dx, act.dy);
		},
		[panBy, zoomByFactor],
	);

	// Fit & center ALL frames inside the canvas viewport (supports synchronous pre-paint fit).
	const fitAllFrames = useCallback(
		(syncPaint = false) => {
			const el = canvasRef.current;
			const list = liveFramesRef.current;
			if (!el || el.clientWidth < 40 || el.clientHeight < 40 || !list.length) return;
			let minX = Infinity;
			let minY = Infinity;
			let maxX = -Infinity;
			let maxY = -Infinity;
			for (const f of list) {
				if (f.x < minX) minX = f.x;
				if (f.y < minY) minY = f.y;
				if (f.x + f.width > maxX) maxX = f.x + f.width;
				if (f.y + f.height > maxY) maxY = f.y + f.height;
			}
			const fit = fitCameraToRect(
				{ width: el.clientWidth, height: el.clientHeight },
				{ x: minX, y: minY, width: Math.max(100, maxX - minX), height: Math.max(100, maxY - minY) },
				{ padLeft: 28, padRight: 28, padTop: 52, padBottom: 36, minZoom: MIN_ZOOM, maxZoom: 1, roundZoom: true },
			);
			setCamera(fit.zoom, { x: Math.round(fit.x), y: Math.round(fit.y) }, syncPaint);
		},
		[setCamera],
	);

	const fitFrameOnCanvas = useCallback(
		(file: string) => {
			const el = canvasRef.current;
			const frame = liveFramesRef.current.find((f) => f.file === file);
			if (!el || el.clientWidth < 40 || el.clientHeight < 40 || !frame) return;
			autoFit.current = false;
			const fit = fitCameraToRect(
				{ width: el.clientWidth, height: el.clientHeight },
				{ x: frame.x, y: frame.y, width: Math.max(100, frame.width), height: Math.max(100, frame.height) },
				{ padLeft: 32, padRight: 32, padTop: 52, padBottom: 36, minZoom: MIN_ZOOM, maxZoom: 1, roundZoom: false },
			);
			setCamera(fit.zoom, { x: Math.round(fit.x), y: Math.round(fit.y) });
		},
		[setCamera],
	);

	const zoomToZone = useCallback(
		(file: string, rect: BoxRect) => {
			const el = canvasRef.current;
			const frame = liveFramesRef.current.find((f) => f.file === file);
			if (!el || el.clientWidth < 40 || el.clientHeight < 40 || !frame) return;
			if (rect.width <= 0 || rect.height <= 0) return;
			autoFit.current = false;
			// Frame the target element with generous surrounding context, clamped inside its artboard.
			const padX = Math.max(96, Math.min(240, rect.width * 0.5));
			const padY = Math.max(72, Math.min(200, rect.height * 0.65));
			const x0 = Math.max(0, rect.x - padX);
			const y0 = Math.max(0, rect.y - padY);
			const x1 = Math.min(frame.width, rect.x + rect.width + padX);
			const y1 = Math.min(frame.height, rect.y + rect.height + padY);
			const fit = fitCameraToRect(
				{ width: el.clientWidth, height: el.clientHeight },
				{
					x: frame.x + x0,
					y: frame.y + y0,
					width: Math.max(40, x1 - x0),
					height: Math.max(40, y1 - y0),
				},
				{ padLeft: 36, padRight: 36, padTop: 56, padBottom: 40, minZoom: MIN_ZOOM, maxZoom: Math.min(MAX_ZOOM, 1.8), roundZoom: false },
			);
			setCamera(fit.zoom, { x: Math.round(fit.x), y: Math.round(fit.y) });
		},
		[setCamera],
	);

	// Keep the canvas fitted while the split and script notice settle. A restored camera or a gesture takes precedence.
	useLayoutEffect(() => {
		if (!canvasEl) return;
		const resize = () => {
			if (!canvasEl.clientWidth || !canvasEl.clientHeight) return;
			canvasSize.current = { width: canvasEl.clientWidth, height: canvasEl.clientHeight };
			if (autoFit.current) fitAllFrames(true);
			else schedulePaint(DIRTY_SELECTION | DIRTY_HOVER);
		};
		resize();
		const ro = new ResizeObserver(resize);
		ro.observe(canvasEl);
		return () => ro.disconnect();
	}, [canvasEl, workspace?.slug, fitAllFrames, schedulePaint]);

	// Release Space-pan if hidden while held, and refresh screen-space overlays when shown again.
	useEffect(() => {
		if (!active) {
			if (spaceHeldRef.current) {
				spaceHeldRef.current = false;
				syncShieldState();
			}
			return;
		}
		schedulePaint(DIRTY_SELECTION | DIRTY_HOVER);
	}, [active, schedulePaint, syncShieldState]);

	// Jump to & pulse a workspace, frame, or element when clicked in Composer chips, OwnerTurn, Notes tab, or assistant deliverables.
	const handledFocusSeqRef = useRef(0);
	const pendingZoneZoomRef = useRef<string | null>(null);
	useEffect(() => {
		const focus = tab.designFocus;
		if (!focus || !workspace || focus.seq === handledFocusSeqRef.current) return;
		if (focus.workspace && workspace.slug !== focus.workspace) return;
		const targetFile = focus.file;
		if (focus.kind === "shared" || !targetFile || !frameMap.has(targetFile)) {
			if (focus.kind === "shared" && targetFile && !Object.keys(bundlesRef.current).length && frames.some((f) => f.kind === "html")) {
				return;
			}
			pendingZoneZoomRef.current = null;
			handledFocusSeqRef.current = focus.seq;
			clearSelection();
			fitAllFrames(false);
			if (focus.kind === "shared") {
				const curBundles = bundlesRef.current;
				const curActive = activeFileRef.current ?? frames[0]?.file;
				if (targetFile && !(curActive && curBundles[curActive]?.assets[targetFile])) {
					const ownerFrame = frames.find((f) => curBundles[f.file]?.assets[targetFile]);
					if (ownerFrame) void store.updateDesign(tab, { open: true, activeFile: ownerFrame.file, selection: null });
				}
				setInspectorOpen(true);
				setInspectorTab("tokens");
			}
			return;
		}
		const frame = frameMap.get(targetFile)!;
		fitFrameOnCanvas(targetFile);
		const wantsZone = Boolean((focus.nodeId && focus.nodeId !== IMAGE_NODE_ID) || focus.selector || focus.lines);
		if (frame.kind !== "html" || !wantsZone) {
			pendingZoneZoomRef.current = null;
			handledFocusSeqRef.current = focus.seq;
			clearSelection();
			return;
		}
		const conn = portsRef.current.get(targetFile);
		if (!conn?.ready || !conn.rendered) return;
		const parsed = analysisByFile.get(targetFile)?.parsed;
		let resolvedNodeId = focus.nodeId && focus.nodeId !== IMAGE_NODE_ID && (!parsed || parsed.byId.has(focus.nodeId))
			? focus.nodeId
			: undefined;
		if (!resolvedNodeId && focus.lines && parsed) {
			let best: HtmlNode | undefined;
			for (const node of parsed.nodes) {
				if (node.tag === "html" || node.tag === "head" || node.tag === "body" || node.tag === "style" || node.tag === "script") continue;
				if (node.lineStart <= focus.lines.start && node.lineEnd >= focus.lines.end) {
					if (!best || (node.lineEnd - node.lineStart) <= (best.lineEnd - best.lineStart)) best = node;
				}
			}
			resolvedNodeId = best?.nodeId;
		}
		handledFocusSeqRef.current = focus.seq;
		if (resolvedNodeId) {
			pendingZoneZoomRef.current = targetFile;
			sendToFrame(targetFile, { type: "select", nodeId: resolvedNodeId, scroll: true });
		} else if (focus.selector) {
			pendingZoneZoomRef.current = targetFile;
			sendToFrame(targetFile, { type: "select-selector", selector: focus.selector, scroll: true });
		} else {
			pendingZoneZoomRef.current = null;
		}
	}, [focusSeq, tab, workspace, frames, frameMap, analysisByFile, bootTick, clearSelection, fitFrameOnCanvas, fitAllFrames, sendToFrame]);

	// Persist HTML edits for a specific HTML frame (suppresses self-triggered hot-reload).
	const commitHtml = useCallback(
		async (file: string, nextHtml: string, pushUndo = true, preBuiltBundle?: FrameBundle) => {
			const ws = workspaceRef.current;
			const cur = bundlesRef.current[file];
			if (!ws || !cur || nextHtml === cur.html) return;
			const prevHtml = cur.html;
			if (pushUndo) {
				setHistoryByFile((h) => {
					const entry = h[file] ?? { past: [], future: [] };
					return { ...h, [file]: { past: [...entry.past.slice(-39), { html: prevHtml }], future: [] } };
				});
			}
			const nextBundle: FrameBundle = preBuiltBundle ?? { ...cur, html: nextHtml, etag: undefined };
			setBundles((prev) => ({ ...prev, [file]: nextBundle }));
			setSaving(true);
			try {
				await api.writeDesignFrame(agent, ws.slug, file, nextHtml, { session, scope: ws.scope ?? activeScope });
				selfCodeTickRef.current = tab.codeTick + 1;
				tab.codeTick++;
				tab.touch();
			} catch (e) {
				store.flash(`Could not save design edit: ${errText(e)}`, "bad");
				setBundles((prev) => prev[file] === nextBundle ? { ...prev, [file]: cur } : prev);
			} finally {
				setSaving(false);
			}
		},
		[agent, session, activeScope, tab],
	);

	// Apply a structural or direct style/text/attr/token patch.
	// Style, text, attr, and token patches use the surgical `patch-dom` fast path: instant 0ms DOM update
	// on BOTH static and scripted pages without DOM morphing or iframe remount!
	const applyPatch = useCallback(
		(file: string, op: DesignPatchOp) => {
			const cur = bundlesRef.current[file];
			if (!cur) return;
			// External linked stylesheet token edit (e.g. `tokens.css`): patch the CSS file and broadcast live to all frames that link it.
			if (op.op === "setToken" && op.file && cur.assets[op.file]) {
				const cssFile = op.file;
				const ws = workspaceRef.current;
				if (!ws) return;
				const prevCss = decodeBase64Text(cur.assets[cssFile].data);
				const modeSel = op.modeSelector?.trim();
				const patched = modeSel && modeSel !== ":root"
					? patchCssModeToken(prevCss, modeSel, op.name, op.value)
					: patchCssToken(prevCss, op.name, op.value);
				if (!patched.changed) return;
				setHistoryByFile((h) => {
					const entry = h[file] ?? { past: [], future: [] };
					return {
						...h,
						[file]: { past: [...entry.past.slice(-39), { html: cur.html, assets: { [cssFile]: prevCss } }], future: [] },
					};
				});
				const nextAsset = {
					mime: cur.assets[cssFile].mime,
					data: arrayBufferToBase64(new TextEncoder().encode(patched.css).buffer),
				};
				const nextByFrame: Record<string, FrameBundle> = {};
				for (const [frameFile, b] of Object.entries(bundlesRef.current)) {
					if (!b.assets[cssFile]) continue;
					const nextAssets = { ...b.assets, [cssFile]: nextAsset };
					nextByFrame[frameFile] = { ...b, assets: nextAssets, etag: undefined };
					const conn = portsRef.current.get(frameFile);
					if (conn?.ready && conn.rendered) {
						conn.rendered = { html: conn.rendered.html, assets: nextAssets };
						sendToFrame(frameFile, {
							type: "patch-dom",
							op: "setToken",
							name: op.name,
							value: op.value,
							...(op.mode ? { mode: op.mode } : {}),
						});
					}
				}
				setBundles((prev) => ({ ...prev, ...nextByFrame }));
				setSaving(true);
				void api
					.writeDesignFrame(agent, ws.slug, cssFile, patched.css, { session, scope: ws.scope ?? activeScope })
					.then(() => {
						selfCodeTickRef.current = tab.codeTick + 1;
						tab.codeTick++;
						tab.touch();
					})
					.catch((e) => store.flash(`Could not save design edit: ${errText(e)}`, "bad"))
					.finally(() => setSaving(false));
				return;
			}
			const res = patchHtml(cur.html, op);
			if (!res.changed) return;
			if (op.op === "delete") clearSelection();

			const nextBundle: FrameBundle = { ...cur, html: res.html, etag: undefined };
			const connection = portsRef.current.get(file);

			if (
				connection?.ready && connection.rendered &&
				(op.op === "setStyle" || op.op === "setText" || op.op === "setAttr" || op.op === "setToken")
			) {
				const nextAnalysis = analyzeBundle(nextBundle);
				connection.rendered = { html: nextAnalysis.instrumentedHtml, assets: cur.assets };
				if (op.op === "setStyle") {
					sendToFrame(file, { type: "patch-dom", op: "setStyle", nodeId: op.nodeId, styles: op.styles });
				} else if (op.op === "setText") {
					sendToFrame(file, { type: "patch-dom", op: "setText", nodeId: op.nodeId, text: op.text });
				} else if (op.op === "setAttr") {
					sendToFrame(file, { type: "patch-dom", op: "setAttr", nodeId: op.nodeId, name: op.name, value: op.value });
				} else if (op.op === "setToken") {
					sendToFrame(file, {
						type: "patch-dom",
						op: "setToken",
						name: op.name,
						value: op.value,
						...(op.mode ? { mode: op.mode } : {}),
					});
				}
			}

			void commitHtml(file, res.html, true, nextBundle);
		},
		[agent, session, activeScope, clearSelection, commitHtml, sendToFrame, tab],
	);

	const applyHistoryEntry = useCallback(
		async (file: string, target: FrameHistoryEntry) => {
			const ws = workspaceRef.current;
			const cur = bundlesRef.current[file];
			if (!ws || !cur) return;
			const writes: Array<Promise<unknown>> = [];
			const nextByFrame: Record<string, FrameBundle> = {};

			if (target.assets && Object.keys(target.assets).length) {
				const encodedAssets: Record<string, { mime: string; data: string }> = {};
				for (const [cssFile, cssText] of Object.entries(target.assets)) {
					const mime = cur.assets[cssFile]?.mime ?? "text/css; charset=utf-8";
					encodedAssets[cssFile] = {
						mime,
						data: arrayBufferToBase64(new TextEncoder().encode(cssText).buffer),
					};
					writes.push(api.writeDesignFrame(agent, ws.slug, cssFile, cssText, { session, scope: ws.scope ?? activeScope }));
				}
				for (const [frameFile, b] of Object.entries(bundlesRef.current)) {
					let touched = false;
					const nextAssets = { ...b.assets };
					for (const [cssFile, asset] of Object.entries(encodedAssets)) {
						if (!b.assets[cssFile]) continue;
						nextAssets[cssFile] = asset;
						touched = true;
					}
					if (touched) {
						nextByFrame[frameFile] = { ...b, assets: nextAssets, etag: undefined };
					}
				}
			}

			const baseActive = nextByFrame[file] ?? cur;
			if (target.html !== cur.html) {
				nextByFrame[file] = { ...baseActive, html: target.html, etag: undefined };
				writes.push(api.writeDesignFrame(agent, ws.slug, file, target.html, { session, scope: ws.scope ?? activeScope }));
			}

			if (!writes.length) return;
			setBundles((prev) => ({ ...prev, ...nextByFrame }));
			setSaving(true);
			try {
				await Promise.all(writes);
				selfCodeTickRef.current = tab.codeTick + 1;
				tab.codeTick++;
				tab.touch();
			} catch (e) {
				store.flash(`Could not save design edit: ${errText(e)}`, "bad");
			} finally {
				setSaving(false);
			}
		},
		[agent, tab],
	);

	const captureHistoryFor = (cur: FrameBundle, template: FrameHistoryEntry): FrameHistoryEntry => {
		if (!template.assets) return { html: cur.html };
		const assets: Record<string, string> = {};
		for (const cssFile of Object.keys(template.assets)) {
			if (cur.assets[cssFile]) assets[cssFile] = decodeBase64Text(cur.assets[cssFile].data);
		}
		return Object.keys(assets).length ? { html: cur.html, assets } : { html: cur.html };
	};

	const activeHistory = resolvedActiveFile ? historyByFile[resolvedActiveFile] : undefined;

	const undo = useCallback(() => {
		const file = activeFileRef.current ?? workspaceRef.current?.frames[0]?.file;
		if (!file) return;
		const curBundle = bundlesRef.current[file];
		const entry = historyByFileRef.current[file];
		if (!curBundle || !entry?.past.length) return;
		const prev = entry.past[entry.past.length - 1];
		const reverse = captureHistoryFor(curBundle, prev);
		setHistoryByFile((h) => ({
			...h,
			[file]: { past: entry.past.slice(0, -1), future: [reverse, ...entry.future.slice(0, 39)] },
		}));
		void applyHistoryEntry(file, prev);
	}, [applyHistoryEntry]);

	const redo = useCallback(() => {
		const file = activeFileRef.current ?? workspaceRef.current?.frames[0]?.file;
		if (!file) return;
		const curBundle = bundlesRef.current[file];
		const entry = historyByFileRef.current[file];
		if (!curBundle || !entry?.future.length) return;
		const next = entry.future[0];
		const reverse = captureHistoryFor(curBundle, next);
		setHistoryByFile((h) => ({
			...h,
			[file]: { past: [...entry.past.slice(-39), reverse], future: entry.future.slice(1) },
		}));
		void applyHistoryEntry(file, next);
	}, [applyHistoryEntry]);

	const exportTokens = useCallback((file: string, format: "tokens" | "resolver" = "tokens") => {
		const cur = bundlesRef.current[file];
		const ws = workspaceRef.current;
		const analysis = cur ? analyzeBundle(cur) : undefined;
		if (!analysis) {
			store.flash("No CSS tokens to export.", "bad", 3000);
			return;
		}
		const frameStem = basenameOf(file).replace(/\.html?$/i, "");
		const rawStem = frameStem && frameStem.toLowerCase() !== "index" ? frameStem : (ws?.slug || frameStem || "design");
		const safeStem = rawStem.replace(/[^a-zA-Z0-9._-]+/g, "-").replace(/^-+|-+$/g, "") || "design";

		if (format === "resolver") {
			const baseTokens = analysis.tokensByMode.default ?? analysis.tokens;
			const nonDefaultModes = analysis.modes
				.filter((m) => m.id !== "default")
				.map((m) => ({
					id: m.id,
					label: m.label,
					tokens: analysis.tokensByMode[m.id] ?? [],
				}));
			if (!baseTokens.length && !nonDefaultModes.some((m) => m.tokens.length > 0)) {
				store.flash("No CSS tokens to export.", "bad", 3000);
				return;
			}
			const filename = `${safeStem}.resolver.json`;
			const json = serializeDtcgResolver(baseTokens, nonDefaultModes, {
				name: ws?.name || safeStem,
				description: `${ws?.name || safeStem} design tokens resolver (W3C DTCG Resolver 2025.10)`,
			});
			downloadBlob(new Blob([json], { type: "application/json; charset=utf-8" }), filename);
			store.flash(`Exported ${filename}`, "good", 2000);
			return;
		}

		const modeId = activeModeByFileRef.current[file] ?? analysis.initialMode ?? "default";
		const eff = effectiveTokensForMode(analysis, modeId);
		const tokens = eff.tokens;
		if (!tokens.length) {
			store.flash("No CSS tokens to export.", "bad", 3000);
			return;
		}
		const filename = `${safeStem}.tokens.json`;
		const modeNote = eff.mode.id !== "default" ? ` · ${eff.mode.label} mode` : "";
		const json = serializeDtcgTokens(tokens, {
			description: `${ws?.name || safeStem} design tokens${modeNote} (W3C DTCG 2025.10, Figma Variables compatible)`,
		});
		downloadBlob(new Blob([json], { type: "application/json; charset=utf-8" }), filename);
		store.flash(`Exported ${filename}`, "good", 2000);
	}, []);

	const importTokens = useCallback(
		(file: string, rawJson: string, filename: string): { ok: boolean; error?: string } => {
			const ws = workspaceRef.current;
			const cur = bundlesRef.current[file];
			if (!ws || !cur) {
				const error = "Open an HTML artboard before importing tokens.";
				store.flash(error, "bad", 5000);
				return { ok: false, error };
			}
			let parsedJson: unknown;
			try {
				parsedJson = JSON.parse(rawJson);
			} catch (e) {
				const error = `Invalid JSON: ${e instanceof Error ? e.message : String(e)}`;
				store.flash(error, "bad", 6000);
				return { ok: false, error };
			}

			const analysis = analyzeBundle(cur);
			const existingBaseByName = new Map(analysis.tokens.map((t) => [t.name, t]));
			const allExistingTokens = [...analysis.tokens, ...Object.values(analysis.tokensByMode).flat()];
			const linkedFiles = [...new Set(allExistingTokens.map((t) => t.file).filter((f): f is string => Boolean(f)))];
			const hasInlineTokens = allExistingTokens.some((t) => !t.file);
			const defaultExternalCss = !hasInlineTokens && linkedFiles.length === 1 && cur.assets[linkedFiles[0]]
				? linkedFiles[0]
				: undefined;

			type ImportBatch = {
				modeId: string;
				modeSelector?: string;
				tokens: ReadonlyArray<{ name: string; value: string }>;
			};

			let batches: ImportBatch[];
			let skippedCount = 0;
			let isResolver = false;
			let totalImportedTokens = 0;
			let importedModesCount = 0;
			let activeModeLabel: string | undefined;

			if (isDtcgResolverDocument(parsedJson)) {
				isResolver = true;
				const res = importDtcgResolver(parsedJson as Record<string, unknown>, analysis.tokens, analysis.tokensByMode);
				if (!res.ok) {
					store.flash(res.error, "bad", 6000);
					return { ok: false, error: res.error };
				}
				skippedCount = res.skipped.length;
				batches = [];
				if (res.base.length) {
					batches.push({ modeId: "default", modeSelector: ":root", tokens: res.base });
				}
				for (const mode of res.modes) {
					if (!mode.tokens.length) continue;
					const existingMode = analysis.modes.find(
						(m) => m.id !== "default" && (m.id === mode.id || m.id === mode.context.toLowerCase()),
					);
					batches.push({
						modeId: existingMode?.id ?? mode.id,
						modeSelector: existingMode?.selector || mode.selector,
						tokens: mode.tokens,
					});
					importedModesCount++;
				}
				totalImportedTokens = res.base.length + res.modes.reduce((sum, m) => sum + m.tokens.length, 0);
			} else {
				const modeId = activeModeByFileRef.current[file] ?? analysis.initialMode ?? "default";
				const eff = effectiveTokensForMode(analysis, modeId);
				const activeMode = eff.mode;
				const existingForImport = activeMode.id !== "default"
					? [...(analysis.tokensByMode[activeMode.id] ?? []), ...analysis.tokens]
					: analysis.tokens;
				const parsed = importDtcgTokens(
					parsedJson && typeof parsedJson === "object" && !Array.isArray(parsedJson)
						? (parsedJson as Record<string, unknown>)
						: rawJson,
					existingForImport,
				);
				if (!parsed.ok) {
					store.flash(parsed.error, "bad", 6000);
					return { ok: false, error: parsed.error };
				}
				skippedCount = parsed.skipped.length;
				totalImportedTokens = parsed.tokens.length;
				if (activeMode.id !== "default") activeModeLabel = activeMode.label;
				batches = [
					{
						modeId: activeMode.id,
						modeSelector: activeMode.id !== "default" ? activeMode.selector : undefined,
						tokens: parsed.tokens,
					},
				];
			}

			let nextHtml = cur.html;
			let htmlChanged = false;
			const prevCssByFile: Record<string, string> = {};
			const workingCssByFile: Record<string, string> = {};
			const changedCssSet = new Set<string>();
			let totalUpdated = 0;
			let totalAdded = 0;
			const singleBatchHtmlUpdates: CssTokenUpdate[] = [];
			const singleBatchCssUpdates = new Map<string, CssTokenUpdate[]>();

			for (const batch of batches) {
				const modeExistingByName = new Map((analysis.tokensByMode[batch.modeId] ?? []).map((t) => [t.name, t]));
				const htmlUpdates: CssTokenUpdate[] = [];
				const cssUpdatesByFile = new Map<string, CssTokenUpdate[]>();

				for (const tok of batch.tokens) {
					const existing = modeExistingByName.get(tok.name) ?? existingBaseByName.get(tok.name);
					const targetCss = existing?.file && cur.assets[existing.file]
						? existing.file
						: !existing && defaultExternalCss
							? defaultExternalCss
							: undefined;
					if (targetCss) {
						const list = cssUpdatesByFile.get(targetCss) ?? [];
						list.push({ name: tok.name, value: tok.value });
						cssUpdatesByFile.set(targetCss, list);
					} else {
						htmlUpdates.push({ name: tok.name, value: tok.value });
					}
				}

				if (batches.length === 1) {
					singleBatchHtmlUpdates.push(...htmlUpdates);
					for (const [cssFile, list] of cssUpdatesByFile) singleBatchCssUpdates.set(cssFile, list);
				}

				if (htmlUpdates.length) {
					const htmlRes = patchHtmlModeTokens(nextHtml, batch.modeSelector, htmlUpdates);
					if (htmlRes.changed) {
						nextHtml = htmlRes.html;
						htmlChanged = true;
						totalUpdated += htmlRes.updated;
						totalAdded += htmlRes.added;
					}
				}
				for (const [cssFile, updates] of cssUpdatesByFile) {
					if (!(cssFile in prevCssByFile)) {
						const asset = cur.assets[cssFile];
						if (!asset) continue;
						const decoded = decodeBase64Text(asset.data);
						prevCssByFile[cssFile] = decoded;
						workingCssByFile[cssFile] = decoded;
					}
					const cssRes = patchCssModeTokens(workingCssByFile[cssFile], batch.modeSelector, updates);
					if (cssRes.changed) {
						workingCssByFile[cssFile] = cssRes.css;
						changedCssSet.add(cssFile);
						totalUpdated += cssRes.updated;
						totalAdded += cssRes.added;
					}
				}
			}

			const modeLabelPart = isResolver && importedModesCount > 0
				? ` + ${importedModesCount} ${importedModesCount === 1 ? "mode" : "modes"}`
				: activeModeLabel
					? ` into ${activeModeLabel}`
					: "";
			const changedCssFiles = [...changedCssSet];
			if (!htmlChanged && !changedCssFiles.length) {
				const skipNote = skippedCount ? `, ${skippedCount} skipped` : "";
				store.flash(
					`Imported ${totalImportedTokens} tokens${modeLabelPart} from ${filename} (already up to date${skipNote})`,
					"good",
					2400,
				);
				return { ok: true };
			}

			// Push a single atomic undo entry for the whole import.
			const undoPrevCss: Record<string, string> = {};
			for (const cssFile of changedCssFiles) undoPrevCss[cssFile] = prevCssByFile[cssFile];
			const prevEntry: FrameHistoryEntry = changedCssFiles.length
				? { html: cur.html, assets: undoPrevCss }
				: { html: cur.html };
			setHistoryByFile((h) => {
				const entry = h[file] ?? { past: [], future: [] };
				return { ...h, [file]: { past: [...entry.past.slice(-39), prevEntry], future: [] } };
			});

			const prevBundles = bundlesRef.current;
			const nextByFrame: Record<string, FrameBundle> = {};
			const encodedAssets: Record<string, { mime: string; data: string }> = {};
			for (const cssFile of changedCssFiles) {
				encodedAssets[cssFile] = {
					mime: cur.assets[cssFile].mime,
					data: arrayBufferToBase64(new TextEncoder().encode(workingCssByFile[cssFile]).buffer),
				};
			}

			// Plain `:root` imports use the 0ms `patch-dom` fast path; multi-mode / mode-scoped
			// imports let the render effect sync full stylesheets so mode switching reflects new rules.
			const canFastPatchDom = !isResolver && !activeModeLabel;
			for (const [frameFile, b] of Object.entries(prevBundles)) {
				let touchedCss = false;
				let nextAssets = b.assets;
				if (changedCssFiles.length) {
					const copied = { ...b.assets };
					for (const cssFile of changedCssFiles) {
						if (!b.assets[cssFile]) continue;
						copied[cssFile] = encodedAssets[cssFile];
						touchedCss = true;
					}
					if (touchedCss) nextAssets = copied;
				}
				const isActive = frameFile === file && htmlChanged;
				if (!isActive && !touchedCss) continue;
				const nextBundle: FrameBundle = {
					...b,
					html: isActive ? nextHtml : b.html,
					assets: nextAssets,
					etag: undefined,
				};
				nextByFrame[frameFile] = nextBundle;

				const conn = portsRef.current.get(frameFile);
				if (canFastPatchDom && conn?.ready && conn.rendered) {
					const nextAnalysis = analyzeBundle(nextBundle);
					conn.rendered = { html: nextAnalysis.instrumentedHtml, assets: nextAssets };
					const domTokens: Array<{ name: string; value: string }> = [];
					if (isActive) domTokens.push(...singleBatchHtmlUpdates);
					for (const cssFile of changedCssFiles) {
						if (!b.assets[cssFile]) continue;
						domTokens.push(...(singleBatchCssUpdates.get(cssFile) ?? []));
					}
					if (domTokens.length) {
						sendToFrame(frameFile, { type: "patch-dom", op: "setTokens", tokens: domTokens });
					}
				}
			}

			setBundles((prev) => ({ ...prev, ...nextByFrame }));
			setSaving(true);

			const writes: Array<Promise<unknown>> = [];
			const writeOpts = { session, scope: ws.scope ?? activeScope };
			if (htmlChanged) writes.push(api.writeDesignFrame(agent, ws.slug, file, nextHtml, writeOpts));
			for (const cssFile of changedCssFiles) {
				writes.push(api.writeDesignFrame(agent, ws.slug, cssFile, workingCssByFile[cssFile], writeOpts));
			}
			void Promise.all(writes)
				.then(() => {
					selfCodeTickRef.current = tab.codeTick + 1;
					tab.codeTick++;
					tab.touch();
				})
				.catch((e) => {
					store.flash(`Could not save imported tokens: ${errText(e)}`, "bad", 6000);
				})
				.finally(() => setSaving(false));

			const parts: string[] = [];
			if (totalUpdated) parts.push(`${totalUpdated} updated`);
			if (totalAdded) parts.push(`${totalAdded} added`);
			if (skippedCount) parts.push(`${skippedCount} skipped`);
			const summary = parts.length ? ` (${parts.join(", ")})` : "";
			store.flash(`Imported ${totalImportedTokens} tokens${modeLabelPart} from ${filename}${summary}`, "good", 3000);
			return { ok: true };
		},
		[agent, session, activeScope, sendToFrame, tab],
	);

	// Persist frame layout updates (`x`, `y`, `width`, `height`, `label`, `preset`).
	const persistFrames = useCallback(
		async (nextFrames: DesignFrameLayout[]) => {
			const ws = workspaceRef.current;
			if (!ws) return;
			liveFramesRef.current = nextFrames.map((f) => ({ ...f }));
			setWorkspace((cur) => (cur && cur.slug === ws.slug ? { ...cur, frames: nextFrames } : cur));
			schedulePaint(DIRTY_ALL);
			try {
				const res = await api.updateDesignLayout(agent, ws.slug, nextFrames, { session, scope: ws.scope ?? activeScope });
				setWorkspace((cur) => cur?.slug === ws.slug && cur.frames === nextFrames && !sameWorkspace(cur, res.workspace) ? res.workspace : cur);
			} catch (e) {
				store.flash(`Could not save layout: ${errText(e)}`, "bad");
			}
		},
		[agent, schedulePaint],
	);

	const selectImageFrame = useCallback(
		(frame: DesignFrameLayout) => {
			const prev = selectionRef.current;
			if (prev && prev.nodeId !== IMAGE_NODE_ID) {
				sendToFrame(prev.file, { type: "select", nodeId: undefined });
			}
			const rect: BoxRect = { x: 0, y: 0, width: frame.width, height: frame.height };
			selectOverlayRef.current = {
				file: frame.file,
				nodeId: IMAGE_NODE_ID,
				rect,
				label: `${frame.label || basenameOf(frame.file)} · ${Math.round(frame.width)}×${Math.round(frame.height)}`,
			};
			const sel: DesignSelection = {
				file: frame.file,
				nodeId: IMAGE_NODE_ID,
				tag: "img",
				classes: [],
				selector: frame.file,
				rect,
				source: "canvas",
			};
			selectionRef.current = sel;
			schedulePaint(DIRTY_SELECTION);
			void store.updateDesign(tab, { open: true, activeFile: frame.file, selection: sel });
			setInspectorOpen(true);
			setInspectorTab("style");
		},
		[schedulePaint, sendToFrame, tab],
	);

	// Handle validated messages arriving exclusively over a frame's private MessageChannel port.
	const onFrameMessageRef = useRef<(file: string, m: Record<string, unknown>) => void>(() => {});
	onFrameMessageRef.current = (file: string, m: Record<string, unknown>) => {
		if (m.type === "rendered" || m.type === "rects") {
			const connection = portsRef.current.get(file);
			if (!connection) return;
			if (m.type === "rendered") {
				const iframe = iframeElsRef.current.get(file);
				if (iframe && iframe.style.opacity !== "1") iframe.style.opacity = "1";
				connection.scripted = Boolean(m.hasScripts);
				const ext = Array.isArray(m.externalScripts) ? m.externalScripts.map(String) : [];
				setExtScriptsByFile((prev) => (sameStrings(prev[file] ?? [], ext) ? prev : { ...prev, [file]: ext }));
				const analysis = analysisByFileRef.current.get(file);
				const chosen = activeModeByFileRef.current[file];
				if (analysis && (chosen !== undefined || analysis.initialMode !== "default")) {
					sendModeToFrame(file, chosen ?? analysis.initialMode);
				}
			}
			const wanted = selectionRef.current;
			if (wanted && wanted.file === file) {
				const selBox = m.selected && typeof m.selected === "object" ? (m.selected as Omit<OverlayBox, "file">) : null;
				selectOverlayRef.current = selBox && selBox.nodeId === wanted.nodeId ? { ...selBox, file } : null;
			}
			if (m.pinRects && typeof m.pinRects === "object") {
				connection.pinRects = m.pinRects as Record<string, BoxRect>;
			}
			schedulePaint(DIRTY_SELECTION | DIRTY_PINS);
			return;
		}
		if (m.type === "hovered") {
			if (hoveredFrameRef.current && hoveredFrameRef.current !== file) return;
			const target = m.target && typeof m.target === "object" ? (m.target as Omit<OverlayBox, "file">) : null;
			hoverOverlayRef.current = target ? { ...target, file } : null;
			schedulePaint(DIRTY_HOVER);
			return;
		}
		if (m.type === "selected-rect" && m.rect && typeof m.nodeId === "string") {
			if (selectionRef.current?.file !== file || selectionRef.current?.nodeId !== m.nodeId) return;
			selectOverlayRef.current = {
				file,
				nodeId: m.nodeId,
				rect: m.rect as BoxRect,
				label: typeof m.label === "string" ? m.label : selectOverlayRef.current?.label ?? "",
				dynamic: Boolean(m.dynamic),
			};
			schedulePaint(DIRTY_SELECTION);
			return;
		}
		if (m.type === "editing") {
			if (m.active) {
				const target = editingTargetRef.current;
				const nodeId = typeof m.nodeId === "string" ? m.nodeId : "";
				if (!target || target.file !== file || target.nodeId || !nodeId || nodeId.startsWith("dyn")) return;
				target.nodeId = nodeId;
				setInlineEditing(true);
				hoverOverlayRef.current = null;
			} else {
				if (editingTargetRef.current?.file === file) editingTargetRef.current = undefined;
				setInlineEditing(false);
			}
			schedulePaint(DIRTY_SELECTION | DIRTY_HOVER);
			return;
		}
		if (m.type === "wheel") {
			const frame = liveFramesRef.current.find((f) => f.file === file);
			applyWheel({
				deltaX: Number(m.deltaX ?? 0),
				deltaY: Number(m.deltaY ?? 0),
				deltaMode: Number(m.deltaMode ?? 0),
				ctrlKey: Boolean(m.ctrlKey),
				metaKey: Boolean(m.metaKey),
				shiftKey: Boolean(m.shiftKey),
				x: (frame?.x ?? 0) + Number(m.clientX ?? 0),
				y: (frame?.y ?? 0) + Number(m.clientY ?? 0),
				space: "world",
			});
			return;
		}
		if (m.type === "pinch" && typeof m.factor === "number") {
			const frame = liveFramesRef.current.find((f) => f.file === file);
			zoomByFactor(m.factor, {
				x: (frame?.x ?? 0) + Number(m.clientX ?? 0),
				y: (frame?.y ?? 0) + Number(m.clientY ?? 0),
				space: "world",
			});
			return;
		}
		if (m.type === "pan-delta") {
			panBy(Number(m.dx ?? 0), Number(m.dy ?? 0));
			return;
		}
		if (m.type === "space") {
			spaceHeldRef.current = Boolean(m.held);
			syncShieldState();
			return;
		}
		if (m.type === "selected") {
			if (!m.selection) {
				if (!m.silent && selectionRef.current?.file === file) clearSelection();
				return;
			}
			const raw = m.selection as Record<string, unknown>;
			const nodeId = typeof raw.nodeId === "string" ? raw.nodeId : undefined;
			if (m.silent && !m.pulse && (selectionRef.current?.file !== file || selectionRef.current?.nodeId !== nodeId)) return;
			const prevFile = selectionRef.current?.file;
			if (prevFile && prevFile !== file) sendToFrame(prevFile, { type: "select", nodeId: undefined });
			const parsed = analysisByFileRef.current.get(file)?.parsed;
			const parsedNode = nodeId ? parsed?.byId.get(nodeId) : undefined;
			const rect = typeof raw.rect === "object" && raw.rect ? (raw.rect as BoxRect) : undefined;
			const dynamic = Boolean(raw.dynamic || nodeId?.startsWith("dyn"));
			if (nodeId && rect) {
				selectOverlayRef.current = {
					file,
					nodeId,
					rect,
					label: typeof raw.label === "string" ? raw.label : `${String(raw.tag ?? "div")} · ${Math.round(rect.width)}×${Math.round(rect.height)}`,
					dynamic,
				};
				schedulePaint(DIRTY_SELECTION);
			}
			if (m.pulse && rect && pendingZoneZoomRef.current === file) {
				pendingZoneZoomRef.current = null;
				zoomToZone(file, rect);
			}
			const nextSel: DesignSelection = {
				file,
				nodeId,
				tag: String(raw.tag ?? parsedNode?.tag ?? "div"),
				id: typeof raw.id === "string" ? raw.id : undefined,
				classes: Array.isArray(raw.classes) ? raw.classes.map(String) : [],
				selector: String(raw.selector ?? (parsedNode && parsed ? selectorOf(parsedNode, parsed.byId) : "element")),
				lines: parsedNode ? { start: parsedNode.lineStart, end: parsedNode.lineEnd } : undefined,
				text: typeof raw.text === "string" ? raw.text : undefined,
				html: typeof raw.html === "string" ? raw.html : undefined,
				attrs: typeof raw.attrs === "object" && raw.attrs ? (raw.attrs as Record<string, string>) : undefined,
				styles: typeof raw.styles === "object" && raw.styles ? (raw.styles as Record<string, string>) : undefined,
				rect,
				source: "canvas",
			};
			selectionRef.current = nextSel;
			void store.updateDesign(tab, { open: true, activeFile: file, selection: nextSel });
			if (!m.silent) {
				setInspectorOpen(true);
				setInspectorTab("style");
			}
			return;
		}
		if (m.type === "text-edit" && typeof m.nodeId === "string" && typeof m.text === "string") {
			const target = editingTargetRef.current;
			if (!target || target.file !== file || target.nodeId !== m.nodeId) return;
			editingTargetRef.current = undefined;
			applyPatch(file, { op: "setText", nodeId: m.nodeId, text: m.text });
			return;
		}
		if (m.type === "resize") {
			// Resize commits are computed and applied directly in the host from pointer deltas.
			return;
		}
		if (m.type === "pin-at" && m.selection) {
			const raw = m.selection as Record<string, unknown>;
			const nodeId = typeof raw.nodeId === "string" ? raw.nodeId : undefined;
			const parsed = analysisByFileRef.current.get(file)?.parsed;
			const parsedNode = nodeId ? parsed?.byId.get(nodeId) : undefined;
			const rect = typeof raw.rect === "object" && raw.rect ? (raw.rect as BoxRect) : undefined;
			const dynamic = Boolean(raw.dynamic || nodeId?.startsWith("dyn"));
			if (nodeId && rect) {
				selectOverlayRef.current = {
					file,
					nodeId,
					rect,
					label: typeof raw.label === "string" ? raw.label : String(raw.tag ?? "div"),
					dynamic,
				};
				schedulePaint(DIRTY_SELECTION);
			}
			const sel: DesignSelection = {
				file,
				nodeId,
				tag: String(raw.tag ?? "div"),
				id: typeof raw.id === "string" ? raw.id : undefined,
				classes: Array.isArray(raw.classes) ? raw.classes.map(String) : [],
				selector: String(raw.selector ?? "element"),
				lines: parsedNode ? { start: parsedNode.lineStart, end: parsedNode.lineEnd } : undefined,
				text: typeof raw.text === "string" ? raw.text : undefined,
				html: typeof raw.html === "string" ? raw.html : undefined,
				styles: typeof raw.styles === "object" && raw.styles ? (raw.styles as Record<string, string>) : undefined,
				rect,
				source: "canvas",
			};
			selectionRef.current = sel;
			void store.updateDesign(tab, { open: true, activeFile: file, selection: sel });
			setPendingPin({ file, x: Number(m.x ?? 0), y: Number(m.y ?? 0), selection: sel });
			return;
		}
		if (m.type === "pin-click") {
			setInspectorOpen(true);
			setInspectorTab("notes");
			return;
		}
	};

	// Listen before a cached iframe can boot. Its ref owns the port until that iframe detaches.
	useLayoutEffect(() => {
		const onBootstrap = (e: MessageEvent) => {
			const m = e.data;
			if (!m || typeof m !== "object" || m.type !== "booted") return;
			let matchedFile: string | undefined;
			let matchedWin: Window | null = null;
			for (const [file, iframe] of iframeElsRef.current.entries()) {
				if (iframe.contentWindow && iframe.contentWindow === e.source) {
					matchedFile = file;
					matchedWin = iframe.contentWindow;
					break;
				}
			}
			if (!matchedFile || !matchedWin || portsRef.current.has(matchedFile)) return;
			const file = matchedFile;
			const { port1, port2 } = new MessageChannel();
			const connection: FrameConnection = { port: port1, ready: false };
			port1.onmessage = (pe: MessageEvent) => {
				const pm = pe.data;
				if (!pm || typeof pm !== "object" || portsRef.current.get(file) !== connection) return;
				if (pm.type === "port-ready") {
					connection.ready = true;
					setBootTick((tick) => tick + 1);
				} else if (connection.ready) onFrameMessageRef.current(file, pm);
			};
			matchedWin.postMessage({ type: "init-port" }, "*", [port2]);
			portsRef.current.set(file, connection);
		};
		window.addEventListener("message", onBootstrap);
		return () => window.removeEventListener("message", onBootstrap);
	}, []);

	// Attach non-passive wheel, WebKit gesture pinch, and mobile two-finger touch listeners directly to the canvas.
	useEffect(() => {
		if (!canvasEl) return;
		return attachPanZoomGestures(canvasEl, {
			onWheel: applyWheel,
			onZoom: (factor, focal) => zoomByFactor(factor, { x: focal.x, y: focal.y, space: "viewport" }),
			onPan: panBy,
		});
	}, [canvasEl, applyWheel, zoomByFactor, panBy]);

	// Space-pan (ref-based, zero React re-renders) + keyboard shortcuts (Delete, Duplicate, Escape).
	useEffect(() => {
		const isEditable = (t: EventTarget | null) => {
			if (!(t instanceof HTMLElement)) return false;
			const tag = t.tagName.toLowerCase();
			return tag === "input" || tag === "textarea" || tag === "select" || t.isContentEditable;
		};
		const OPEN_OVERLAY =
			"[data-slot=popover-content]:not([data-closed]), [data-slot=dropdown-menu-content]:not([data-closed]), [data-slot=dialog-content]:not([data-closed]), [data-slot=alert-dialog-content]:not([data-closed]), [data-slot=select-content]:not([data-closed]), [data-slot=context-menu-content]:not([data-closed])";
		const onKeyDown = (e: KeyboardEvent) => {
			if (!activeRef.current) return;
			if (inlineEditingRef.current || isEditable(e.target)) return;
			if (e.code === "Space" && !e.repeat && !e.metaKey && !e.ctrlKey && !e.altKey) {
				spaceHeldRef.current = true;
				syncShieldState();
				return;
			}
			const insideDesign = canvasRef.current && (e.target === canvasRef.current || canvasRef.current.contains(e.target as Node));
			const sel = selectionRef.current;
			if (e.key === "Escape" && !e.defaultPrevented) {
				if (document.querySelector(OPEN_OVERLAY)) return;
				if (pendingPinRef.current) {
					e.preventDefault();
					e.stopPropagation();
					setPendingPin(undefined);
					return;
				}
				if (sel && (insideDesign || fullscreenRef.current)) {
					e.preventDefault();
					e.stopPropagation();
					clearSelection();
					return;
				}
				if (fullscreenRef.current) {
					e.preventDefault();
					e.stopPropagation();
					store.setDesignFullscreen(false);
					return;
				}
			}
			if (!insideDesign) return;
			if ((e.key === "Backspace" || e.key === "Delete") && sel?.nodeId && sel.nodeId !== IMAGE_NODE_ID && !sel.nodeId.startsWith("dyn")) {
				e.preventDefault();
				applyPatch(sel.file, { op: "delete", nodeId: sel.nodeId });
			} else if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "d" && sel?.nodeId && sel.nodeId !== IMAGE_NODE_ID && !sel.nodeId.startsWith("dyn")) {
				e.preventDefault();
				applyPatch(sel.file, { op: "duplicate", nodeId: sel.nodeId });
			}
		};
		const onKeyUp = (e: KeyboardEvent) => {
			if (e.code === "Space" && spaceHeldRef.current) {
				spaceHeldRef.current = false;
				syncShieldState();
			}
		};
		const onBlur = () => {
			if (spaceHeldRef.current) {
				spaceHeldRef.current = false;
				syncShieldState();
			}
		};
		window.addEventListener("keydown", onKeyDown, true);
		window.addEventListener("keyup", onKeyUp);
		window.addEventListener("blur", onBlur);
		return () => {
			window.removeEventListener("keydown", onKeyDown, true);
			window.removeEventListener("keyup", onKeyUp);
			window.removeEventListener("blur", onBlur);
		};
	}, [applyPatch, clearSelection, syncShieldState]);

	// Convert screen pointer coords to world coords & find which frame (if any) was hit.
	const hitTestCanvas = useCallback((clientX: number, clientY: number) => {
		const el = canvasRef.current;
		if (!el) return null;
		const rect = el.getBoundingClientRect();
		const c = cameraRef.current;
		const wx = (clientX - rect.left - c.x) / c.zoom;
		const wy = (clientY - rect.top - c.y) / c.zoom;
		const list = liveFramesRef.current;
		for (let i = list.length - 1; i >= 0; i--) {
			const f = list[i];
			if (wx >= f.x && wy >= f.y && wx <= f.x + f.width && wy <= f.y + f.height) {
				return { wx, wy, frame: f, lx: wx - f.x, ly: wy - f.y };
			}
		}
		return { wx, wy, frame: undefined, lx: 0, ly: 0 };
	}, []);

	// Canvas pointer interaction shield (pan, rAF hover, click-to-select/annotate, dblclick-to-edit).
	const pointerSessionRef = useRef<
		| {
				pointerId: number;
				kind: "pan" | "pick";
				startX: number;
				startY: number;
				lastX: number;
				lastY: number;
				moved: boolean;
		  }
		| undefined
	>(undefined);

	const onShieldPointerDown = useCallback(
		(e: React.PointerEvent<HTMLDivElement>) => {
			canvasRef.current?.focus({ preventScroll: true });
			const isMiddle = e.button === 1;
			const isSpaceDrag = e.button === 0 && spaceHeldRef.current;
			if (isMiddle || isSpaceDrag) {
				e.preventDefault();
				pointerSessionRef.current = { pointerId: e.pointerId, kind: "pan", startX: e.clientX, startY: e.clientY, lastX: e.clientX, lastY: e.clientY, moved: true };
				draggingPanRef.current = true;
				syncShieldState();
				try {
					e.currentTarget.setPointerCapture(e.pointerId);
				} catch {}
				return;
			}
			if (e.button !== 0) return;
			const hit = hitTestCanvas(e.clientX, e.clientY);
			pointerSessionRef.current = {
				pointerId: e.pointerId,
				kind: hit?.frame ? "pick" : "pan",
				startX: e.clientX,
				startY: e.clientY,
				lastX: e.clientX,
				lastY: e.clientY,
				moved: false,
			};
			try {
				e.currentTarget.setPointerCapture(e.pointerId);
			} catch {}
		},
		[hitTestCanvas, syncShieldState],
	);

	const onShieldPointerMove = useCallback(
		(e: React.PointerEvent<HTMLDivElement>) => {
			if (workspaceRef.current && store.hasChatGuests(tab.agent, tab.session)) {
				const now = performance.now();
				if (now - lastDesignCursorSentRef.current >= 50) {
					lastDesignCursorSentRef.current = now;
					const rect = canvasRef.current?.getBoundingClientRect();
					if (rect && rect.width > 0 && rect.height > 0) {
						const x = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width));
						const y = Math.max(0, Math.min(1, (e.clientY - rect.top) / rect.height));
						void api.canvasCursor(tab.agent, tab.session, { surface: "design", targetId: workspaceRef.current.slug, x: +x.toFixed(4), y: +y.toFixed(4), visible: true }).catch(() => {});
					}
				}
			}
			const sess = pointerSessionRef.current;
			if (sess && sess.pointerId === e.pointerId) {
				const dx = e.clientX - sess.lastX;
				const dy = e.clientY - sess.lastY;
				sess.lastX = e.clientX;
				sess.lastY = e.clientY;
				if (!sess.moved && Math.hypot(e.clientX - sess.startX, e.clientY - sess.startY) >= 4) {
					sess.moved = true;
					if (sess.kind === "pan") {
						draggingPanRef.current = true;
						syncShieldState();
					}
				}
				if (sess.kind === "pan" && sess.moved && (dx || dy)) panBy(dx, dy);
				return;
			}
			if (modeRef.current === "preview" || inlineEditingRef.current) return;
			const hit = hitTestCanvas(e.clientX, e.clientY);
			if (!hit || !hit.frame) {
				if (hoveredFrameRef.current) {
					sendToFrame(hoveredFrameRef.current, { type: "hover-clear" });
					hoveredFrameRef.current = undefined;
				}
				if (hoverOverlayRef.current) {
					hoverOverlayRef.current = null;
					schedulePaint(DIRTY_HOVER);
				}
				pendingHoverRef.current = null;
				return;
			}
			const prevHov = hoveredFrameRef.current;
			if (prevHov && prevHov !== hit.frame.file) {
				sendToFrame(prevHov, { type: "hover-clear" });
			}
			hoveredFrameRef.current = hit.frame.file;
			if (hit.frame.kind === "image") {
				pendingHoverRef.current = null;
				hoverOverlayRef.current = {
					file: hit.frame.file,
					nodeId: IMAGE_NODE_ID,
					rect: { x: 0, y: 0, width: hit.frame.width, height: hit.frame.height },
					label: hit.frame.label || basenameOf(hit.frame.file),
				};
				schedulePaint(DIRTY_HOVER);
				return;
			}
			pendingHoverRef.current = { file: hit.frame.file, x: hit.lx, y: hit.ly };
			if (hoverRafRef.current === undefined) {
				hoverRafRef.current = requestAnimationFrame(() => {
					hoverRafRef.current = undefined;
					const next = pendingHoverRef.current;
					if (next) sendToFrame(next.file, { type: "hover", x: next.x, y: next.y });
				});
			}
		},
		[hitTestCanvas, panBy, schedulePaint, sendToFrame, syncShieldState],
	);

	const onShieldPointerUp = useCallback(
		(e: React.PointerEvent<HTMLDivElement>) => {
			const sess = pointerSessionRef.current;
			if (!sess || sess.pointerId !== e.pointerId) return;
			pointerSessionRef.current = undefined;
			if (draggingPanRef.current) {
				draggingPanRef.current = false;
				syncShieldState();
			}
			try {
				e.currentTarget.releasePointerCapture(e.pointerId);
			} catch {}
			if (sess.moved) return;
			const hit = hitTestCanvas(e.clientX, e.clientY);
			if (!hit?.frame) {
				if (selectionRef.current || selectOverlayRef.current) clearSelection();
				return;
			}
			const f = hit.frame;
			if (f.kind === "image") {
				if (modeRef.current === "annotate") {
					const sel: DesignSelection = {
						file: f.file,
						nodeId: IMAGE_NODE_ID,
						tag: "img",
						classes: [],
						selector: f.file,
						rect: { x: 0, y: 0, width: f.width, height: f.height },
						source: "canvas",
					};
					selectImageFrame(f);
					setPendingPin({ file: f.file, x: Math.round(hit.lx), y: Math.round(hit.ly), selection: sel });
				} else {
					selectImageFrame(f);
				}
				return;
			}
			if (activeFileRef.current !== f.file) {
				void store.updateDesign(tab, { activeFile: f.file });
			}
			sendToFrame(f.file, { type: "pick", x: hit.lx, y: hit.ly, annotate: modeRef.current === "annotate" });
		},
		[clearSelection, hitTestCanvas, selectImageFrame, sendToFrame, syncShieldState, tab],
	);

	const onShieldPointerLeave = useCallback(
		(e: React.PointerEvent<HTMLDivElement>) => {
			// Crossing onto a resize handle or pin button sitting above the shield shouldn't blink the hover box.
			const related = e.relatedTarget;
			if (related instanceof HTMLElement && related.closest("[data-handle], [data-pin-id]")) return;
			pendingHoverRef.current = null;
			if (hoveredFrameRef.current) {
				sendToFrame(hoveredFrameRef.current, { type: "hover-clear" });
				hoveredFrameRef.current = undefined;
			}
			if (hoverOverlayRef.current) {
				hoverOverlayRef.current = null;
				schedulePaint(DIRTY_HOVER);
			}
		},
		[schedulePaint, sendToFrame],
	);

	const onShieldDoubleClick = useCallback(
		(e: React.MouseEvent<HTMLDivElement>) => {
			if (modeRef.current !== "select") return;
			const hit = hitTestCanvas(e.clientX, e.clientY);
			if (!hit?.frame || hit.frame.kind !== "html") return;
			editingTargetRef.current = { file: hit.frame.file };
			sendToFrame(hit.frame.file, { type: "dblclick", x: hit.lx, y: hit.ly });
		},
		[hitTestCanvas, sendToFrame],
	);

	// Frame header drag-to-move on the infinite canvas.
	const frameDragRef = useRef<
		| {
				pointerId: number;
				file: string;
				startX: number;
				startY: number;
				origX: number;
				origY: number;
				moved: boolean;
		  }
		| undefined
	>(undefined);

	const onFrameHeaderPointerDown = useCallback(
		(file: string, e: React.PointerEvent<HTMLDivElement>) => {
			if (e.button !== 0) return;
			if ((e.target as HTMLElement).closest("button")) return;
			const frame = liveFramesRef.current.find((f) => f.file === file);
			if (!frame) return;
			e.preventDefault();
			e.stopPropagation();
			frameDragActiveRef.current = true;
			frameDragRef.current = {
				pointerId: e.pointerId,
				file,
				startX: e.clientX,
				startY: e.clientY,
				origX: frame.x,
				origY: frame.y,
				moved: false,
			};
			if (activeFileRef.current !== file) {
				void store.updateDesign(tab, { activeFile: file });
			}
			try {
				e.currentTarget.setPointerCapture(e.pointerId);
			} catch {}
		},
		[tab],
	);

	const onFrameHeaderPointerMove = useCallback(
		(e: React.PointerEvent<HTMLDivElement>) => {
			const d = frameDragRef.current;
			if (!d || d.pointerId !== e.pointerId) return;
			e.stopPropagation();
			const z = cameraRef.current.zoom || 1;
			const dx = (e.clientX - d.startX) / z;
			const dy = (e.clientY - d.startY) / z;
			if (!d.moved && Math.hypot(e.clientX - d.startX, e.clientY - d.startY) >= 3) {
				d.moved = true;
			}
			if (!d.moved) return;
			const frame = liveFramesRef.current.find((f) => f.file === d.file);
			if (!frame) return;
			frame.x = Math.round(d.origX + dx);
			frame.y = Math.round(d.origY + dy);
			schedulePaint(DIRTY_ALL);
		},
		[schedulePaint],
	);

	const onFrameHeaderPointerUp = useCallback(
		(e: React.PointerEvent<HTMLDivElement>) => {
			const d = frameDragRef.current;
			if (!d || d.pointerId !== e.pointerId) return;
			e.stopPropagation();
			frameDragRef.current = undefined;
			frameDragActiveRef.current = false;
			try {
				e.currentTarget.releasePointerCapture(e.pointerId);
			} catch {}
			if (d.moved) {
				void persistFrames(liveFramesRef.current.map((f) => ({ ...f })));
			} else {
				const frame = liveFramesRef.current.find((f) => f.file === d.file);
				if (frame?.kind === "image") selectImageFrame(frame);
			}
		},
		[persistFrames, selectImageFrame],
	);

	// Crisp 1× screen-space 8-handle resize (works for BOTH HTML elements and image frames).
	const resizeDragRef = useRef<
		| {
				pointerId: number;
				file: string;
				dir: ResizeDir;
				nodeId: string;
				startX: number;
				startY: number;
				startW: number;
				startH: number;
				origFrameX: number;
				origFrameY: number;
				positioned: boolean;
				startLeft: number;
				startTop: number;
				lastW?: string;
				lastH?: string;
				lastLeft?: string;
				lastTop?: string;
				moved?: boolean;
		  }
		| undefined
	>(undefined);

	const onHandlePointerDown = (dir: ResizeDir) => (e: React.PointerEvent<HTMLDivElement>) => {
		const sel = selectOverlayRef.current;
		if (!sel || sel.dynamic || sel.nodeId.startsWith("dyn") || modeRef.current !== "select") return;
		e.preventDefault();
		e.stopPropagation();
		const frame = liveFramesRef.current.find((f) => f.file === sel.file);
		const pos = selectionRef.current?.styles?.position;
		const positioned = pos === "absolute" || pos === "fixed" || pos === "relative";
		const startLeft = Number.parseFloat(selectionRef.current?.styles?.left ?? "") || 0;
		const startTop = Number.parseFloat(selectionRef.current?.styles?.top ?? "") || 0;
		if (sel.nodeId === IMAGE_NODE_ID) frameDragActiveRef.current = true;
		resizeDragRef.current = {
			pointerId: e.pointerId,
			file: sel.file,
			dir,
			nodeId: sel.nodeId,
			startX: e.clientX,
			startY: e.clientY,
			startW: sel.rect.width,
			startH: sel.rect.height,
			origFrameX: frame?.x ?? 0,
			origFrameY: frame?.y ?? 0,
			positioned,
			startLeft,
			startTop,
		};
		try {
			e.currentTarget.setPointerCapture(e.pointerId);
		} catch {}
	};

	const onHandlePointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
		const r = resizeDragRef.current;
		if (!r || r.pointerId !== e.pointerId) return;
		e.stopPropagation();
		const z = cameraRef.current.zoom || 1;
		const dx = (e.clientX - r.startX) / z;
		const dy = (e.clientY - r.startY) / z;
		const hasE = r.dir === "e" || r.dir === "ne" || r.dir === "se";
		const hasW = r.dir === "w" || r.dir === "nw" || r.dir === "sw";
		const hasS = r.dir === "s" || r.dir === "se" || r.dir === "sw";
		const hasN = r.dir === "n" || r.dir === "ne" || r.dir === "nw";

		if (r.nodeId === IMAGE_NODE_ID) {
			const frame = liveFramesRef.current.find((f) => f.file === r.file);
			if (!frame) return;
			r.moved = true;
			let nextW = r.startW;
			let nextH = r.startH;
			let nextX = r.origFrameX;
			let nextY = r.origFrameY;
			if (hasE) nextW = Math.max(40, Math.round(r.startW + dx));
			else if (hasW) {
				nextW = Math.max(40, Math.round(r.startW - dx));
				nextX = Math.round(r.origFrameX + (r.startW - nextW));
			}
			if (hasS) nextH = Math.max(40, Math.round(r.startH + dy));
			else if (hasN) {
				nextH = Math.max(40, Math.round(r.startH - dy));
				nextY = Math.round(r.origFrameY + (r.startH - nextH));
			}
			frame.x = nextX;
			frame.y = nextY;
			frame.width = nextW;
			frame.height = nextH;
			selectOverlayRef.current = {
				file: frame.file,
				nodeId: IMAGE_NODE_ID,
				rect: { x: 0, y: 0, width: nextW, height: nextH },
				label: `${frame.label || basenameOf(frame.file)} · ${nextW}×${nextH}`,
			};
			schedulePaint(DIRTY_ALL);
			return;
		}

		let width: string | undefined;
		let height: string | undefined;
		let left: string | undefined;
		let top: string | undefined;
		if (hasE) {
			width = `${Math.max(16, Math.round(r.startW + dx))}px`;
		} else if (hasW) {
			const nextW = Math.max(16, Math.round(r.startW - dx));
			width = `${nextW}px`;
			if (r.positioned) left = `${Math.round(r.startLeft + (r.startW - nextW))}px`;
		}
		if (hasS) {
			height = `${Math.max(16, Math.round(r.startH + dy))}px`;
		} else if (hasN) {
			const nextH = Math.max(16, Math.round(r.startH - dy));
			height = `${nextH}px`;
			if (r.positioned) top = `${Math.round(r.startTop + (r.startH - nextH))}px`;
		}
		r.lastW = width;
		r.lastH = height;
		r.lastLeft = left;
		r.lastTop = top;
		sendToFrame(r.file, { type: "resize-preview", nodeId: r.nodeId, width, height, left, top });
	};

	const onHandlePointerUp = (e: React.PointerEvent<HTMLDivElement>) => {
		const r = resizeDragRef.current;
		if (!r || r.pointerId !== e.pointerId) return;
		e.stopPropagation();
		resizeDragRef.current = undefined;
		try {
			e.currentTarget.releasePointerCapture(e.pointerId);
		} catch {}
		if (r.nodeId === IMAGE_NODE_ID) {
			frameDragActiveRef.current = false;
			if (r.moved) {
				void persistFrames(liveFramesRef.current.map((f) => ({ ...f })));
			}
			return;
		}
		if (r.lastW !== undefined || r.lastH !== undefined || r.lastLeft !== undefined || r.lastTop !== undefined) {
			const styles: Record<string, string | null> = {};
			if (r.lastW !== undefined) styles.width = r.lastW;
			if (r.lastH !== undefined) styles.height = r.lastH;
			if (r.lastLeft !== undefined) styles.left = r.lastLeft;
			if (r.lastTop !== undefined) styles.top = r.lastTop;
			if (Object.keys(styles).length) applyPatch(r.file, { op: "setStyle", nodeId: r.nodeId, styles });
		}
	};

	// Workspace & Frame CRUD actions.
	const createNewWorkspace = useCallback(
		async (chosenPreset: DesignPreset = "flyer-a4", chosenScope: DesignScope = "session") => {
			const label =
				chosenPreset === "flyer-a4" || chosenPreset === "flyer-letter"
					? "Untitled Flyer"
					: chosenPreset === "slide"
						? "Untitled Slide"
						: chosenPreset === "square" || chosenPreset === "story"
							? "Untitled Post"
							: "Untitled Design";
			try {
				const res = await api.createDesignWorkspace(agent, { name: label, preset: chosenPreset, session, scope: chosenScope });
				await refreshWorkspaces();
				await store.openDesign(tab, res.workspace.slug, res.workspace.frames[0]?.file, chosenScope);
				store.flash(`Created "${res.workspace.name}"`, "good", 2000);
			} catch (e) {
				store.flash(`Could not create design: ${errText(e)}`, "bad");
			}
		},
		[agent, session, refreshWorkspaces, tab],
	);

	const addFrameToWorkspace = useCallback(
		async (chosenPreset: DesignPreset) => {
			const ws = workspaceRef.current;
			if (!ws) return createNewWorkspace(chosenPreset, "session");
			const sc = ws.scope ?? activeScope;
			try {
				const res = await api.createDesignFrame(agent, { workspace: ws.slug, preset: chosenPreset, session, scope: sc });
				if (!stillOpen(ws.slug, sc)) return;
				setWorkspace(res.workspace);
				await store.updateDesign(tab, { open: true, activeFile: res.frame.file, files: res.workspace.frames.map((f) => f.file) });
				await loadWorkspace(ws.slug, sc, false);
				await refreshWorkspaces();
				store.flash(`Added ${res.frame.file}`, "good", 1800);
			} catch (e) {
				store.flash(`Could not add frame: ${errText(e)}`, "bad");
			}
		},
		[agent, session, activeScope, createNewWorkspace, loadWorkspace, refreshWorkspaces, stillOpen, tab],
	);

	const importLocalFiles = useCallback(
		async (files: FileList | File[], target: "current" | "new", chosenScope: DesignScope = "session") => {
			const accepted = [...files].filter(
				(f) => isDesignHtmlFile(f.name) || isDesignImageFile(f.name) || f.type === "text/html" || f.type.startsWith("image/"),
			);
			if (!accepted.length) {
				store.flash("Pick an HTML file or image (PNG, JPG, WebP, SVG, GIF) to load into Design.", "warn", 3200);
				return;
			}
			try {
				const curWs = workspaceRef.current;
				let targetWorkspace = target === "current" ? curWs?.slug : undefined;
				const targetScope: DesignScope = target === "current" && curWs ? (curWs.scope ?? activeScope) : chosenScope;
				let lastWorkspace: DesignWorkspaceInfo | undefined;
				let firstFrame: DesignFrameLayout | undefined;
				for (const file of accepted) {
					const isImg = isDesignImageFile(file.name) || (!isDesignHtmlFile(file.name) && file.type.startsWith("image/"));
					const data = isImg ? arrayBufferToBase64(await file.arrayBuffer()) : await file.text();
					const res = await api.importDesignFile(agent, {
						...(targetWorkspace ? { workspace: targetWorkspace } : {}),
						name: file.name,
						data,
						encoding: isImg ? "base64" : "utf8",
						session,
						scope: targetScope,
					});
					targetWorkspace = res.workspace.slug;
					lastWorkspace = res.workspace;
					if (!firstFrame) firstFrame = res.frame;
				}
				if (lastWorkspace) {
					await refreshWorkspaces();
					const alreadyOpen = tab.design.workspace === lastWorkspace.slug && (tab.design.scope ?? "agent") === targetScope;
					await store.openDesign(tab, lastWorkspace.slug, firstFrame?.file ?? lastWorkspace.frames[0]?.file, targetScope);
					if (alreadyOpen) await loadWorkspace(lastWorkspace.slug, targetScope, false);
					store.flash(
						accepted.length === 1 ? `Loaded ${firstFrame?.file ?? accepted[0].name}` : `Loaded ${accepted.length} files`,
						"good",
						2200,
					);
				}
			} catch (e) {
				store.flash(`Could not load file: ${errText(e)}`, "bad", 5000);
			}
		},
		[agent, session, activeScope, loadWorkspace, refreshWorkspaces, tab],
	);

	const openFolderIntoDesign = useCallback(async (chosenScope: DesignScope = "session") => {
		const chosen = await store.chooseFolder("Choose a folder to load into Design");
		if (!chosen) return;
		try {
			const res = await api.importDesignFolder(agent, chosen, undefined, { session, scope: chosenScope });
			await refreshWorkspaces();
			await store.openDesign(tab, res.workspace.slug, res.workspace.frames[0]?.file, chosenScope);
			store.flash(`Loaded "${res.workspace.name}" into Design`, "good", 2400);
		} catch (e) {
			store.flash(errText(e), "bad", 6000);
		}
	}, [agent, session, refreshWorkspaces, tab]);

	const renameCurrentWorkspace = useCallback(async () => {
		const ws = workspaceRef.current;
		if (!ws) return;
		const sc = ws.scope ?? activeScope;
		const typed = await store.pick({
			title: `Rename "${ws.name}"`,
			items: [],
			free: true,
			rename: true,
			placeholder: "Workspace name",
			initial: ws.name,
			selected: ws.name.length,
		});
		if (!typed?.trim() || typed.trim() === ws.name) return;
		try {
			const res = await api.renameDesignWorkspace(agent, ws.slug, typed.trim(), { session, scope: sc });
			if (!stillOpen(ws.slug, sc)) return;
			setWorkspace(res.workspace);
			await refreshWorkspaces();
			store.flash(`Renamed workspace to "${res.workspace.name}"`, "good", 2000);
		} catch (e) {
			store.flash(`Could not rename workspace: ${errText(e)}`, "bad");
		}
	}, [agent, session, activeScope, refreshWorkspaces, stillOpen]);

	const moveCurrentWorkspaceScope = useCallback(async (toScope: DesignScope) => {
		const ws = workspaceRef.current;
		if (!ws) return;
		const fromScope = ws.scope ?? activeScope;
		if (fromScope === toScope) return;
		try {
			const res = await api.moveDesignWorkspaceScope(agent, {
				session,
				workspace: ws.slug,
				scope: fromScope,
				toScope,
			});
			clearCachedWorkspaceView(cacheOwner, `${fromScope}:${ws.slug}`);
			await refreshWorkspaces();
			await store.openDesign(tab, res.workspace.slug, activeFileRef.current ?? res.workspace.frames[0]?.file, toScope);
			store.flash(
				toScope === "agent" ? `Moved "${res.workspace.name}" to ${agentName(agent)} (all sessions)` : `Moved "${res.workspace.name}" to this session`,
				"good",
				2400,
			);
		} catch (e) {
			store.flash(`Could not move workspace: ${errText(e)}`, "bad", 5000);
		}
	}, [agent, session, activeScope, cacheOwner, refreshWorkspaces, tab]);

	const confirmDeleteWorkspace = useCallback(async () => {
		const ws = workspaceRef.current;
		if (!ws) return;
		const slug = ws.slug;
		const sc = ws.scope ?? activeScope;
		const name = ws.name;
		try {
			await api.deleteDesignWorkspace(agent, slug, { session, scope: sc });
			clearCachedWorkspaceView(cacheOwner, `${sc}:${slug}`);
			if (!stillOpen(slug, sc)) return;
			loadSeqRef.current++;
			selectOverlayRef.current = null;
			hoverOverlayRef.current = null;
			setWorkspace(undefined);
			setBundles({});
			await store.updateDesign(tab, { open: true, workspace: null, scope: null, activeFile: null, files: [], selection: null, pins: [] });
			await refreshWorkspaces();
			store.flash(`Deleted "${name}"`, "good", 2200);
		} catch (e) {
			store.flash(`Could not delete workspace: ${errText(e)}`, "bad");
		}
	}, [agent, session, activeScope, cacheOwner, refreshWorkspaces, stillOpen, tab]);

	const renameFrame = useCallback(
		async (file: string) => {
			const ws = workspaceRef.current;
			if (!ws) return;
			const sc = ws.scope ?? activeScope;
			const dot = file.lastIndexOf(".");
			const typed = await store.pick({
				title: `Rename ${file}`,
				items: [],
				free: true,
				rename: true,
				placeholder: "New file name",
				initial: file,
				selected: dot > 0 ? dot : file.length,
			});
			if (!typed?.trim() || typed.trim() === file) return;
			try {
				const res = await api.renameDesignFrame(agent, ws.slug, file, typed.trim(), { session, scope: sc });
				if (!stillOpen(ws.slug, sc)) return;
				const nextPins = tab.design.pins.map((p) => (p.file === file ? { ...p, file: res.file } : p));
				setWorkspace(res.workspace);
				await store.updateDesign(tab, {
					open: true,
					activeFile: activeFileRef.current === file ? res.file : activeFileRef.current,
					files: res.workspace.frames.map((f) => f.file),
					pins: nextPins,
					selection: selectionRef.current?.file === file ? null : selectionRef.current,
				});
				await loadWorkspace(ws.slug, sc, false);
				store.flash(`Renamed to ${res.file}`, "good", 1800);
			} catch (e) {
				store.flash(`Could not rename frame: ${errText(e)}`, "bad");
			}
		},
		[agent, session, activeScope, loadWorkspace, stillOpen, tab],
	);

	const duplicateFrame = useCallback(
		async (file: string) => {
			const ws = workspaceRef.current;
			if (!ws) return;
			const sc = ws.scope ?? activeScope;
			try {
				const res = await api.duplicateDesignFrame(agent, ws.slug, file, { session, scope: sc });
				if (!stillOpen(ws.slug, sc)) return;
				setWorkspace(res.workspace);
				await store.updateDesign(tab, { open: true, activeFile: res.frame.file, files: res.workspace.frames.map((f) => f.file) });
				await loadWorkspace(ws.slug, sc, false);
				await refreshWorkspaces();
				store.flash(`Duplicated as ${res.frame.file}`, "good", 1800);
			} catch (e) {
				store.flash(`Could not duplicate frame: ${errText(e)}`, "bad");
			}
		},
		[agent, session, activeScope, loadWorkspace, refreshWorkspaces, stillOpen, tab],
	);

	const confirmDeleteFrame = useCallback(
		async (file: string) => {
			const ws = workspaceRef.current;
			if (!ws) return;
			const sc = ws.scope ?? activeScope;
			try {
				const res = await api.deleteDesignFrame(agent, ws.slug, file, { session, scope: sc });
				if (!stillOpen(ws.slug, sc)) return;
				if (selectionRef.current?.file === file) selectOverlayRef.current = null;
				const nextPins = tab.design.pins.filter((p) => p.file !== file);
				setWorkspace(res.workspace);
				await store.updateDesign(tab, {
					open: true,
					activeFile: activeFileRef.current === file ? (res.workspace.frames[0]?.file ?? null) : activeFileRef.current,
					files: res.workspace.frames.map((f) => f.file),
					pins: nextPins,
					selection: selectionRef.current?.file === file ? null : selectionRef.current,
				});
				await loadWorkspace(ws.slug, sc, false);
				await refreshWorkspaces();
				store.flash(`Deleted ${file}`, "good", 1800);
			} catch (e) {
				store.flash(`Could not delete frame: ${errText(e)}`, "bad");
			}
		},
		[agent, session, activeScope, loadWorkspace, refreshWorkspaces, stillOpen, tab],
	);

	const exportFrameHtml = useCallback(
		async (file: string) => {
			const ws = workspaceRef.current;
			if (!ws) return;
			try {
				const res = await api.designExport(agent, ws.slug, file, { session, scope: ws.scope ?? activeScope });
				downloadBlob(new Blob([res.html], { type: "text/html; charset=utf-8" }), res.name);
				store.flash(`Exported ${res.name}`, "good", 2000);
			} catch (e) {
				store.flash(`Export failed: ${errText(e)}`, "bad");
			}
		},
		[agent, session, activeScope],
	);

	const exportFrameFile = useCallback(
		async (file: string, format: "pdf" | "png", scale?: number) => {
			const ws = workspaceRef.current;
			if (!ws) return;
			const sc = ws.scope ?? activeScope;
			const frame = frameMapRef.current.get(file);
			const stem = basenameOf(file).replace(/\.html?$/i, "") || "design";
			const suggestedName = `${stem}.${format}`;
			const body = {
				workspace: ws.slug,
				session,
				scope: sc,
				file,
				format,
				...(frame ? { width: Math.round(frame.width), height: Math.round(frame.height) } : {}),
				...(scale ? { scale } : {}),
			};
			setExporting(format.toUpperCase());
			try {
				if (typeof bridge.download === "function") {
					const saved = await bridge.download(`/agents/${encodeURIComponent(agent)}/design/export`, body, suggestedName);
					if (!saved) return;
					const label = saved.split(/[/\\]/).pop() || suggestedName;
					store.flash(`Exported ${label}`, "good", 2400);
					return;
				}
				const res = await api.designExportFile(agent, body);
				const type = res.mime || (format === "pdf" ? "application/pdf" : "image/png");
				downloadBlob(new Blob([bytesOf(res.base64)], { type }), suggestedName);
				store.flash(`Exported ${suggestedName}`, "good", 2400);
			} catch (e) {
				store.flash(`Export failed: ${errText(e)}`, "bad", 6000);
			} finally {
				setExporting(undefined);
			}
		},
		[agent],
	);

	const updateFrameMeta = useCallback(
		(file: string, patch: Partial<DesignFrameLayout>) => {
			const ws = workspaceRef.current;
			if (!ws) return;
			const next = ws.frames.map((f) => (f.file === file ? { ...f, ...patch } : f));
			void persistFrames(next);
		},
		[persistFrames],
	);

	const applyFramePreset = useCallback(
		(file: string, chosenPreset: DesignPreset) => {
			const p = DESIGN_PRESETS.find((x) => x.id === chosenPreset);
			if (!p || !workspaceRef.current) return;
			updateFrameMeta(file, {
				preset: chosenPreset,
				...(p.width ? { width: p.width } : {}),
				...(p.height ? { height: p.height } : {}),
			});
		},
		[updateFrameMeta],
	);

	// Pins & quick notes.
	const savePendingPin = useCallback(
		async (note: string, sendNow = false) => {
			if (!pendingPin || !note.trim()) return;
			const s = pendingPin.selection;
			const trimmed = note.trim();
			setPendingPin(undefined);
			await store.addDesignPin(tab, {
				file: s.file,
				nodeId: s.nodeId === IMAGE_NODE_ID ? undefined : s.nodeId,
				tag: s.tag,
				selector: s.selector,
				lines: s.lines,
				text: s.text,
				html: s.html,
				styles: s.styles,
				note: trimmed,
				x: pendingPin.x,
				y: pendingPin.y,
				rect: s.rect,
				source: "canvas",
			});
			if (sendNow) {
				await store.submit(tab, "Apply the pinned design annotations.");
			}
		},
		[pendingPin, tab],
	);

	const addQuickNoteForSelection = useCallback(
		async (note: string, sendNow = false) => {
			const sel = selectionRef.current;
			if (!sel || !note.trim()) return;
			await store.addDesignPin(tab, {
				file: sel.file,
				nodeId: sel.nodeId === IMAGE_NODE_ID ? undefined : sel.nodeId,
				tag: sel.tag,
				selector: sel.selector,
				lines: sel.lines,
				text: sel.text,
				html: sel.html,
				styles: sel.styles,
				note: note.trim(),
				x: sel.rect ? Math.round(sel.rect.x + sel.rect.width / 2) : 24,
				y: sel.rect ? Math.round(sel.rect.y + 24) : 24,
				rect: sel.rect,
				source: "canvas",
			});
			if (sendNow) {
				await store.submit(tab, "Apply the design feedback on the pointed-out element.");
			}
		},
		[tab],
	);

	const selectLayerNode = useCallback(
		(node: HtmlNode) => {
			const file = activeFileRef.current ?? workspaceRef.current?.frames[0]?.file;
			const parsed = file ? analysisByFileRef.current.get(file)?.parsed : undefined;
			if (!file || !parsed) return;
			sendToFrame(file, { type: "select", nodeId: node.nodeId, scroll: true });
			const sel: DesignSelection = {
				file,
				nodeId: node.nodeId,
				tag: node.tag,
				id: node.attrs.find((a) => a.name === "id")?.value,
				classes: (node.attrs.find((a) => a.name === "class")?.value ?? "").split(/\s+/).filter(Boolean),
				selector: selectorOf(node, parsed.byId),
				lines: { start: node.lineStart, end: node.lineEnd },
				text: node.textPreview,
				source: "canvas",
			};
			selectionRef.current = sel;
			void store.updateDesign(tab, { open: true, activeFile: file, selection: sel });
		},
		[sendToFrame, tab],
	);

	// Selected element details.
	const isImageSelection = selection?.nodeId === IMAGE_NODE_ID;
	const selectedParsed = selection ? analysisByFile.get(selection.file)?.parsed : undefined;
	const selectedNode = selection?.nodeId && !isImageSelection ? selectedParsed?.byId.get(selection.nodeId) : undefined;

	const liveText = useCallback(
		(file: string, nodeId: string, text: string) => {
			sendToFrame(file, { type: "live-text", nodeId, text });
		},
		[sendToFrame],
	);

	const liveStyle = useCallback(
		(prop: string, value: string) => {
			const sel = selectionRef.current;
			if (!sel?.nodeId || sel.nodeId === IMAGE_NODE_ID || sel.nodeId.startsWith("dyn")) return;
			sendToFrame(sel.file, { type: "live-style", nodeId: sel.nodeId, styles: { [prop]: value } });
		},
		[sendToFrame],
	);

	const commitStyles = useCallback(
		(styles: Record<string, string | null>) => {
			const sel = selectionRef.current;
			if (!sel?.nodeId || sel.nodeId === IMAGE_NODE_ID || sel.nodeId.startsWith("dyn")) return;
			applyPatch(sel.file, { op: "setStyle", nodeId: sel.nodeId, styles });
		},
		[applyPatch],
	);

	const triggerFilePicker = useCallback((target: "current" | "new", chosenScope: DesignScope = "session") => {
		fileInputTargetRef.current = { target, scope: chosenScope };
		fileInputRef.current?.click();
	}, []);

	const onOpenWorkspace = useCallback(
		(slug: string, sc: DesignScope, firstFile?: string) => void store.openDesign(tab, slug, firstFile, sc),
		[tab],
	);
	const onCloseWorkspace = useCallback(
		() => void store.updateDesign(tab, { workspace: null, scope: null, activeFile: null, files: [], selection: null }),
		[tab],
	);
	const onRefreshWorkspace = useCallback(() => {
		const ws = workspaceRef.current;
		if (ws) void loadWorkspace(ws.slug, ws.scope ?? activeScope, false);
	}, [activeScope, loadWorkspace]);
	const onFitAll = useCallback(() => fitAllFrames(false), [fitAllFrames]);
	const onOpenNotes = useCallback(() => {
		setInspectorOpen(true);
		setInspectorTab("notes");
	}, []);
	const onToggleInspector = useCallback(() => setInspectorOpen((o) => !o), []);
	const onToggleFullscreen = useCallback(() => store.toggleDesignFullscreen(), []);
	const onDeleteWorkspaceClick = useCallback(() => setDeletingWorkspace(true), []);
	const onCancelPendingPin = useCallback(() => setPendingPin(undefined), []);
	const onFocusPin = useCallback((file: string, nodeId?: string) => store.focusDesignTarget(tab, { workspace: tab.design.workspace, scope: tab.design.scope, file, nodeId }), [tab]);
	const onRemovePin = useCallback((id: string) => void store.removeDesignPin(tab, id), [tab]);
	const onClearPins = useCallback(() => void store.clearDesignPins(tab), [tab]);
	const onSendAllPins = useCallback(() => void store.submit(tab, "Apply these design annotations."), [tab]);

	const frameActions = useMemo(() => ({
		exporting,
		onRename: renameFrame,
		onDuplicate: duplicateFrame,
		onExportFile: exportFrameFile,
		onExportHtml: exportFrameHtml,
		onDelete: setDeletingFrame,
	}), [exporting, renameFrame, duplicateFrame, exportFrameFile, exportFrameHtml]);
	const frameMenu = useMemo(() => activeFrame && <FrameMenu frame={activeFrame} {...frameActions} />, [activeFrame, frameActions]);
	const acceptAttr = `.html,.htm,text/html,${DESIGN_IMAGE_RE.source ? "image/*" : "image/*"}`;

	return (
		<div
			ref={setPanelEl}
			data-slot="design-panel"
			data-fullscreen={fullscreen || undefined}
			className={cn(
				"@container flex min-h-0 flex-1 flex-col overflow-hidden bg-background",
				fullscreen ? "fixed inset-0 z-50" : "relative",
			)}
			onDragOver={(e) => {
				if (e.dataTransfer.types.includes("Files")) {
					e.preventDefault();
					e.dataTransfer.dropEffect = "copy";
					if (!droppingFile) setDroppingFile(true);
				}
			}}
			onDragLeave={(e) => {
				if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setDroppingFile(false);
			}}
			onDrop={(e) => {
				e.preventDefault();
				setDroppingFile(false);
				if (e.dataTransfer.files?.length) {
					void importLocalFiles(e.dataTransfer.files, workspaceRef.current ? "current" : "new");
				}
			}}
		>
			<input
				ref={fileInputRef}
				type="file"
				accept={acceptAttr}
				multiple
				className="hidden"
				onChange={(e) => {
					const picked = e.target.files;
					if (picked?.length) void importLocalFiles(picked, fileInputTargetRef.current.target, fileInputTargetRef.current.scope);
					e.target.value = "";
				}}
			/>

			{droppingFile ? (
				<div className="pointer-events-none absolute inset-0 z-40 flex items-center justify-center bg-background/80 backdrop-blur-xs">
					<div className="flex flex-col items-center gap-2 rounded-xl border-2 border-dashed border-primary bg-card px-8 py-6 text-center shadow-lg">
						<UploadIcon className="size-6 text-primary" />
						<p className="text-sm font-medium">Drop HTML or image files</p>
						<p className="text-xs text-muted-foreground">
							{workspace ? `Adds to "${workspace.name}"` : `Copies into ${agentName(agent)}'s designs`}
						</p>
					</div>
				</div>
			) : null}

			<DesignToolbar
				agent={agent}
				workspace={workspace}
				workspaceScope={activeScope}
				workspaces={workspaces}
				activeFrame={activeFrame}
				mode={mode}
				inspectorOpen={inspectorOpen}
				inspectorWide={inspectorWide}
				fullscreen={fullscreen}
				canUndo={Boolean(activeHistory?.past.length)}
				canRedo={Boolean(activeHistory?.future.length)}
				saving={saving}
				exporting={exporting}
				pinCount={workspacePins.length}
				zoomReadoutRef={zoomReadoutRef}
				onPickerOpen={refreshWorkspaces}
				onOpenWorkspace={onOpenWorkspace}
				onCloseWorkspace={onCloseWorkspace}
				onCreateWorkspace={createNewWorkspace}
				onAddFrame={addFrameToWorkspace}
				onTriggerFilePicker={triggerFilePicker}
				onOpenFolder={openFolderIntoDesign}
				onRenameWorkspace={renameCurrentWorkspace}
				onMoveWorkspaceScope={moveCurrentWorkspaceScope}
				onRefreshWorkspace={onRefreshWorkspace}
				onFitAll={onFitAll}
				onDeleteWorkspace={onDeleteWorkspaceClick}
				onModeChange={setMode}
				onZoomStep={zoomStep}
				onUndo={undo}
				onRedo={redo}
				onOpenNotes={onOpenNotes}
				onExportFile={exportFrameFile}
				onExportHtml={exportFrameHtml}
				onToggleInspector={onToggleInspector}
				onToggleFullscreen={onToggleFullscreen}
			/>

			{/* Main Area: Multi-Frame Canvas + Resizable Inspector (right when wide, below when narrow) */}
			<div className="relative min-h-0 flex-1">
			{pendingPin ? (
				<PendingPinPopover
					pendingPin={pendingPin}
					onCancel={onCancelPendingPin}
					onSave={savePendingPin}
				/>
			) : null}
			<ResizablePanelGroup
				orientation={inspectorWide ? "horizontal" : "vertical"}
				className="min-h-0 [&:has([data-separator=active])_iframe]:pointer-events-none"
				onLayoutChanged={(layout, meta) => meta.isUserInteraction && keepInspectorSize(layout)}
			>
				<ResizablePanel id="design-canvas-panel" minSize={160} className="relative flex min-h-0 min-w-0 flex-col overflow-hidden bg-muted/35">
					{/* Floating External Scripts Notice */}
					{workspace && allExternalScripts.length > 0 && !dismissedExtBanner ? (
						<div className="flex flex-none items-center gap-2 border-b border-line-soft bg-warn-soft px-3 py-1.5 text-xs">
							<ShieldAlertIcon className="size-3.5 shrink-0 text-warn" />
							<span className="min-w-0 flex-1">
								External scripts blocked by sandbox ({allExternalScripts.length}). Bundle scripts locally for offline preview.
							</span>
							<Button variant="ghost" size="icon-xs" aria-label="Dismiss" onClick={() => setDismissedExtBanner(true)}>
								<XIcon />
							</Button>
						</div>
					) : null}

					{!activeSlug ? (
						<Empty data-state="no-workspace" className="m-auto max-w-md">
							<EmptyHeader>
								<EmptyMedia variant="icon">
									<PaletteIcon />
								</EmptyMedia>
								<EmptyTitle>Design canvas</EmptyTitle>
								<EmptyDescription>
									Create HTML artboards, load HTML or image files, or import a folder with an <code className="font-mono">index.html</code> to work side by side on one infinite canvas.
								</EmptyDescription>
							</EmptyHeader>
							<EmptyContent className="flex flex-col items-center gap-3">
								<div className="flex flex-wrap justify-center gap-2">
									<Button size="sm" data-action="design-new" onClick={() => void createNewWorkspace("flyer-a4")}>
										<PlusIcon data-icon="inline-start" />
										New design
									</Button>
									<Button size="sm" variant="outline" data-action="design-load-file" onClick={() => triggerFilePicker("new")}>
										<UploadIcon data-icon="inline-start" />
										Load file…
									</Button>
									<Button size="sm" variant="outline" data-action="design-open-folder" onClick={() => void openFolderIntoDesign()}>
										<FolderOpenIcon data-icon="inline-start" />
										Open folder…
									</Button>
								</div>
								{workspaces.length ? (() => {
									const sessWs = workspaces.filter((w) => w.scope === "session");
									const agentWs = workspaces.filter((w) => w.scope !== "session");
									return (
										<div data-slot="design-recent" className="flex w-full flex-col gap-3 pt-2">
											{sessWs.length ? (
												<div className="flex flex-col gap-1.5">
													<span className="text-center text-xs text-muted-foreground">This session</span>
													<div className="flex flex-wrap justify-center gap-1.5">
														{sessWs.slice(0, 8).map((w) => (
															<Button
																key={`session:${w.slug}`}
																size="xs"
																variant="secondary"
																className="max-w-56 text-xs"
																onClick={() => void store.openDesign(tab, w.slug, w.frames[0]?.file, "session")}
															>
																<span className="truncate">{w.name}</span>
																<span className="ml-1 font-mono text-[10px] text-muted-foreground">{w.frames.length}</span>
															</Button>
														))}
													</div>
												</div>
											) : null}
											{agentWs.length ? (
												<div className="flex flex-col gap-1.5">
													<span className="text-center text-xs text-muted-foreground">Agent ({agentName(agent)})</span>
													<div className="flex flex-wrap justify-center gap-1.5">
														{agentWs.slice(0, 8).map((w) => (
															<Button
																key={`agent:${w.slug}`}
																size="xs"
																variant="secondary"
																className="max-w-56 text-xs"
																onClick={() => void store.openDesign(tab, w.slug, w.frames[0]?.file, "agent")}
															>
																<span className="truncate">{w.name}</span>
																<span className="ml-1 font-mono text-[10px] text-muted-foreground">{w.frames.length}</span>
															</Button>
														))}
													</div>
												</div>
											) : null}
										</div>
									);
								})() : null}
							</EmptyContent>
						</Empty>
					) : loadError && !workspace ? (
						<Empty className="m-auto max-w-md">
							<EmptyHeader>
								<EmptyMedia variant="icon">
									<PaletteIcon />
								</EmptyMedia>
								<EmptyTitle>Could not open workspace</EmptyTitle>
								<EmptyDescription>{loadError}</EmptyDescription>
							</EmptyHeader>
							<EmptyContent className="flex-row flex-wrap justify-center gap-2">
								<Button size="sm" variant="outline" onClick={() => void loadWorkspace(activeSlug, activeScope, true)}>Try again</Button>
								<Button size="sm" variant="ghost" onClick={onCloseWorkspace}>
									Back to workspaces
								</Button>
							</EmptyContent>
						</Empty>
					) : !workspace ? (
						<div className="flex flex-1 flex-col items-center justify-center gap-3 p-8">
							<Skeleton className="h-6 w-48" />
							<Skeleton className="h-96 w-full max-w-2xl rounded-xl" />
						</div>
					) : workspace.frames.length === 0 ? (
						<Empty data-state="empty-workspace" className="m-auto max-w-md">
							<EmptyHeader>
								<EmptyMedia variant="icon">
									<PaletteIcon />
								</EmptyMedia>
								<EmptyTitle>{workspace.name} is empty</EmptyTitle>
								<EmptyDescription>Add a blank HTML artboard or load an HTML or image file into this workspace.</EmptyDescription>
							</EmptyHeader>
							<EmptyContent className="flex-row flex-wrap justify-center gap-2">
								<Button size="sm" onClick={() => void addFrameToWorkspace("flyer-a4")}>
									<PlusIcon data-icon="inline-start" />
									Add artboard
								</Button>
								<Button size="sm" variant="outline" onClick={() => triggerFilePicker("current")}>
									<UploadIcon data-icon="inline-start" />
									Load file…
								</Button>
							</EmptyContent>
						</Empty>
					) : (
						<div
							ref={setCanvasEl}
							tabIndex={-1}
							data-slot="design-canvas"
							className="relative isolate min-h-0 min-w-0 flex-1 overflow-hidden select-none touch-none outline-none"
						>
							{/* All workspace frames rendered side by side on the infinite canvas */}
							{frames.map((f) =>
								f.kind === "html" ? (
									<HtmlFrameStage
										key={`${workspace.slug}:${f.file}`}
										file={f.file}
										frameKey={frameKeys[f.file] ?? 0}
										width={f.width}
										height={f.height}
										setStageEl={setStageEl}
										setIframeEl={setIframeEl}
									/>
								) : (
									<ImageFrameStage
										key={f.file}
										file={f.file}
										src={media.designAsset(agent, workspace.slug, f.file, workspace.frameMtimes?.[f.file], { session, scope: workspace.scope ?? activeScope })}
										width={f.width}
										height={f.height}
										setStageEl={setStageEl}
									/>
								),
							)}

							{/* Transparent canvas interaction shield across the whole infinite canvas */}
							<div
								ref={shieldRef}
								data-slot="design-shield"
								onPointerDown={onShieldPointerDown}
								onPointerMove={onShieldPointerMove}
								onPointerUp={onShieldPointerUp}
								onPointerCancel={onShieldPointerUp}
								onPointerLeave={onShieldPointerLeave}
								onDoubleClick={onShieldDoubleClick}
								className="absolute inset-0 z-10"
							/>

							{/* Crisp 1× draggable frame headers */}
							{frames.map((f) => (
								<FrameHeader
									key={`hdr:${f.file}`}
									frame={f}
									focused={f.file === resolvedActiveFile}
									{...frameActions}
									setHeaderEl={setHeaderEl}
									onPointerDown={onFrameHeaderPointerDown}
									onPointerMove={onFrameHeaderPointerMove}
									onPointerUp={onFrameHeaderPointerUp}
								/>
							))}

							{/* Crisp 1× screen-space overlays: hover box, selection ring + 8 handles, workspace pins */}
							<div data-slot="design-overlays" className="pointer-events-none absolute inset-0 z-20 overflow-hidden">
								<CursorOverlay
									cursors={designCursors.filter((c) => c.surface === "design" && (!c.targetId || c.targetId === workspace.slug))}
									excludeActorId="host"
									mode="normalized"
								/>
								<div
									ref={hoverBoxRef}
									data-slot="design-hover-box"
									className="pointer-events-none absolute top-0 left-0 hidden box-border border-[1.5px] border-dashed border-sky-500 bg-sky-500/5"
								>
									<div
										ref={hoverTagRef}
										className="pointer-events-none absolute flex w-max overflow-hidden rounded bg-sky-600 px-1.5 py-0.5 font-mono text-[11px] leading-tight font-semibold whitespace-pre text-white shadow-xs"
									><span className="truncate" /><span className="shrink-0" /></div>
								</div>

								<div
									ref={selectBoxRef}
									data-slot="design-select-box"
									className="pointer-events-none absolute top-0 left-0 hidden box-border border-2 border-blue-600 bg-blue-600/5"
								>
									<div
										ref={selectTagRef}
										className="pointer-events-none absolute flex w-max overflow-hidden rounded bg-blue-600 px-1.5 py-0.5 font-mono text-[11px] leading-tight font-semibold whitespace-pre text-white shadow-xs"
									><span className="truncate" /><span className="shrink-0" /></div>
									{mode === "select" && !inlineEditing
										? RESIZE_HANDLES.map((h, i) => (
												<div
													key={h.dir}
													ref={(el) => {
														handleElsRef.current[i] = el;
													}}
													data-handle={h.dir}
													onPointerDown={onHandlePointerDown(h.dir)}
													onPointerMove={onHandlePointerMove}
													onPointerUp={onHandlePointerUp}
													onPointerCancel={onHandlePointerUp}
													className={cn(
														"pointer-events-auto absolute size-2 rounded-[2px] border-[1.5px] border-blue-600 bg-white shadow-xs",
														h.pos,
														h.cursor,
													)}
												/>
											))
										: null}
								</div>

								{mode !== "preview" && workspacePins.map((pin, idx) => (
									<button
										key={pin.id}
										type="button"
										data-pin-id={pin.id}
										title={`${pin.file}: ${pin.note}`}
										ref={(el) => {
											if (el) pinElsRef.current.set(pin.id, el);
											else pinElsRef.current.delete(pin.id);
										}}
										onClick={(e) => {
											e.stopPropagation();
											setInspectorOpen(true);
											setInspectorTab("notes");
										}}
										className="pointer-events-auto absolute top-0 left-0 hidden h-[22px] min-w-[22px] cursor-pointer items-center justify-center rounded-full border-2 border-white bg-amber-500 px-1 text-[11px] font-bold text-zinc-950 shadow-md transition-colors hover:bg-blue-600 hover:text-white"
									>
										{idx + 1}
									</button>
								))}
							</div>
						</div>
					)}
				</ResizablePanel>

				{/* Resizable Inspector Panel (right on wide viewports, bottom on narrow viewports) */}
				{inspectorOpen && activeFrame ? (
					<>
						<ResizableHandle
							key={inspectorWide ? "handle-right" : "handle-below"}
							data-slot="design-inspector-handle"
							withHandle
							disableDoubleClick
							title="Drag to resize the inspector (double-click to reset)"
							onDoubleClick={() => {
								const def = inspectorWide ? INSPECTOR_W_DEFAULT : INSPECTOR_H_DEFAULT;
								inspectorPanelRef.current?.resize(def);
								writeStoredPx(inspectorWide ? INSPECTOR_W_KEY : INSPECTOR_H_KEY, def);
							}}
						/>
						<ResizablePanel
							key={inspectorWide ? "inspector-right" : "inspector-below"}
							id="design-inspector-panel"
							panelRef={inspectorPanelRef}
							defaultSize={
								inspectorWide
									? readStoredPx(INSPECTOR_W_KEY, INSPECTOR_W_MIN, INSPECTOR_W_DEFAULT)
									: readStoredPx(INSPECTOR_H_KEY, INSPECTOR_H_MIN, INSPECTOR_H_DEFAULT)
							}
							minSize={inspectorWide ? INSPECTOR_W_MIN : INSPECTOR_H_MIN}
							maxSize={inspectorWide ? "60%" : "70%"}
							groupResizeBehavior="preserve-pixel-size"
							className="flex min-h-0 min-w-0 flex-col bg-background text-sm"
						>
							<DesignInspector
								inspectorTab={inspectorTab}
								onTabChange={setInspectorTab}
								activeFile={resolvedActiveFile}
								activeFrame={activeFrame}
								frameMenu={frameMenu}
								activeParsed={activeParsed}
								activeTokens={activeEffective?.tokens ?? activeTokens}
								activeModes={activeModes}
								activeModeId={activeEffective?.mode.id ?? activeModeId}
								overriddenTokenNames={activeEffective?.overriddenNames}
								onModeChange={onModeChange}
								selection={selection}
								selectedNode={selectedNode}
								workspacePins={workspacePins}
								onUpdateFrameMeta={updateFrameMeta}
								onApplyFramePreset={applyFramePreset}
								onClearSelection={clearSelection}
								onAddQuickNote={addQuickNoteForSelection}
								onLiveText={liveText}
								onLiveStyle={liveStyle}
								onCommitStyles={commitStyles}
								onApplyPatch={applyPatch}
								onImportTokens={importTokens}
								onExportTokens={exportTokens}
								onSelectLayerNode={selectLayerNode}
								onFocusPin={onFocusPin}
								onRemovePin={onRemovePin}
								onClearPins={onClearPins}
								onSendAllPins={onSendAllPins}
							/>
						</ResizablePanel>
					</>
				) : null}
			</ResizablePanelGroup>
			</div>

			<ConfirmDialog
				open={deletingWorkspace}
				onOpenChange={setDeletingWorkspace}
				title={workspace ? `Delete "${workspace.name}"?` : "Delete workspace?"}
				description={workspace ? `This permanently deletes the workspace and all ${workspace.frames.length} ${workspace.frames.length === 1 ? "frame" : "frames"} inside it.` : undefined}
				confirmLabel="Delete"
				confirmAction="design-delete-workspace-confirm"
				onConfirm={() => {
					setDeletingWorkspace(false);
					void confirmDeleteWorkspace();
				}}
			/>

			<ConfirmDialog
				open={Boolean(deletingFrame)}
				onOpenChange={(open) => !open && setDeletingFrame(undefined)}
				title={deletingFrame ? `Delete ${deletingFrame}?` : "Delete frame?"}
				description={deletingFrame && workspace ? `This permanently removes ${deletingFrame} from "${workspace.name}".` : undefined}
				confirmLabel="Delete"
				confirmAction="design-delete-frame-confirm"
				onConfirm={() => {
					const target = deletingFrame;
					setDeletingFrame(undefined);
					if (target) void confirmDeleteFrame(target);
				}}
			/>
		</div>
	);
});
