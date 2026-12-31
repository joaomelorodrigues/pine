// Interactive HTML Canvas playground panel (Code panel > Canvas) + Shared Design viewer for guests.
// Works seamlessly across:
// 1. Owner conversations (`tab.kind === "chat"`)
// 2. Pine P2P live-share guest tabs (`tab.kind === "live-share"`)
// 3. Browser guest share views (`GuestConversation.tsx`)
import {
	AlertTriangleIcon,
	CodeIcon,
	FolderInputIcon,
	LayersIcon,
	Maximize2Icon,
	MessageSquarePlusIcon,
	Minimize2Icon,
	PlusIcon,
	RefreshCwIcon,
	SparklesIcon,
	Trash2Icon,
	UsersIcon,
	XIcon,
} from "lucide-react";
import { type ReactNode, useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
	actorColorFor,
	blankCanvasHtml,
	type CanvasDoc,
	type CanvasError,
	type CanvasSessionState,
	type CanvasStateOp,
	type CanvasUpdateEvent,
	EMPTY_CANVAS_STATE,
	type SharedDesignFrame,
	type SharedDesignPin,
	type SharedDesignSnapshot,
	type SurfaceCursor,
} from "../../src/canvas.ts";
import { instrumentHtml } from "../../src/design.ts";
import { shareRoleCanChat, shareRoleCanInteract, type ShareRole } from "../../src/live-links.ts";
import { ConfirmDialog } from "@/components/confirm-dialog";
import { CursorOverlay } from "@/components/cursor-overlay";
import { HoverTooltip } from "@/components/hover-tooltip";
import { SurfaceShareControl } from "@/components/surface-share-popover";
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from "@/components/ui/alert-dialog";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Empty, EmptyContent, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from "@/components/ui/empty";
import { Input } from "@/components/ui/input";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { ScrollArea } from "@/components/ui/scroll-area";
import { Select, SelectContent, SelectGroup, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Skeleton } from "@/components/ui/skeleton";
import { TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { cn } from "@/lib/utils";
import { api } from "./api.ts";
import { bridge } from "./bridge.ts";
import { store, type Tab, useModel } from "./model.ts";
import { errText } from "./text.ts";

export interface CanvasTransport {
	mode: "owner" | "live-share" | "web-guest";
	readOnly: boolean;
	me: { id: string; name: string; color: string; kind: "host" | "guest" | "agent"; role: "owner" | "chat" | "interact" | "viewer" };
	list: () => Promise<{ state: CanvasSessionState; cursors: SurfaceCursor[] }>;
	getDoc: (id: string) => Promise<{ doc: CanvasDoc; cursors: SurfaceCursor[] }>;
	getAsset?: (id: string, file: string) => Promise<{ path: string; mime: string; hash: string; data: string }>;
	write?: (opts: { id?: string; title?: string; html?: string; open?: boolean }) => Promise<{ doc: CanvasDoc }>;
	sync?: (id: string) => Promise<{ doc: CanvasDoc; changed: boolean }>;
	importFolder?: (sourceDir: string) => Promise<{ doc: CanvasDoc }>;
	patchState?: (id: string, ops: CanvasStateOp[]) => Promise<{ id: string; rev: number; state: Record<string, unknown> }>;
	deleteCanvas?: (id: string) => Promise<{ state: CanvasSessionState }>;
	setOpen?: (patch: { open?: boolean; activeId?: string }) => Promise<{ state: CanvasSessionState }>;
	reportErrors?: (id: string, version: number, errors: Array<{ kind: "console" | "uncaught" | "blocked"; text: string }>) => void;
	sendCursor: (payload: { targetId: string; x?: number; y?: number; visible?: boolean; data?: unknown }) => void;
	sendToAgent?: (payload: { id: string; text?: string; data?: unknown; target?: string }) => Promise<unknown>;
	runResult?: (payload: { runId: string; ok: boolean; value?: unknown; error?: string }) => void;
}

interface PendingDownload {
	filename: string;
	dataBase64: string;
	bytes: number;
}

function triggerOctetDownload(filename: string, dataBase64: string): void {
	const cleanName = filename.replace(/[\\/:*?"<>|\x00-\x1f]/g, "_").slice(0, 200) || "canvas-export.bin";
	const raw = atob(dataBase64);
	const bytes = new Uint8Array(raw.length);
	for (let i = 0; i < raw.length; i++) bytes[i] = raw.charCodeAt(i);
	const blob = new Blob([bytes], { type: "application/octet-stream" });
	const url = URL.createObjectURL(blob);
	const a = document.createElement("a");
	a.href = url;
	a.download = cleanName;
	a.rel = "noopener";
	document.body.appendChild(a);
	a.click();
	a.remove();
	window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export function CanvasSurface({
	transport,
	externalState,
	externalDocEvent,
	externalCursors,
	externalRun,
	fullscreen,
	onToggleFullscreen,
	hideHeader = false,
	renderShareControl,
}: {
	transport: CanvasTransport;
	externalState?: CanvasSessionState;
	externalDocEvent?: { seq: number; event: CanvasUpdateEvent };
	externalCursors?: SurfaceCursor[];
	externalRun?: { seq: number; canvasId: string; runId: string; code: string };
	fullscreen?: boolean;
	onToggleFullscreen?: () => void;
	hideHeader?: boolean;
	renderShareControl?: (doc: CanvasDoc) => ReactNode;
}) {
	const followHost = transport.mode !== "owner";
	const [sessionState, setSessionState] = useState<CanvasSessionState>(externalState ?? EMPTY_CANVAS_STATE);
	const [selectedId, setSelectedId] = useState<string | undefined>(externalState?.activeId);
	const [doc, setDoc] = useState<CanvasDoc | null>(null);
	const [loading, setLoading] = useState(true);
	const [error, setError] = useState<string | null>(null);
	const [cursors, setCursors] = useState<SurfaceCursor[]>(externalCursors ?? []);
	const [showCode, setShowCode] = useState(false);
	const [codeDraft, setCodeDraft] = useState("");
	const [savingCode, setSavingCode] = useState(false);
	const [confirmDelete, setConfirmDelete] = useState(false);
	const [pendingDownload, setPendingDownload] = useState<PendingDownload | null>(null);
	const [reloadKey, setReloadKey] = useState(0);

	const iframeRef = useRef<HTMLIFrameElement | null>(null);
	const portRef = useRef<MessagePort | null>(null);
	const portReadyRef = useRef(false);
	const docRef = useRef<CanvasDoc | null>(null);
	const renderedKeyRef = useRef<string>("");
	const renderSeqRef = useRef(0);
	const assetCacheRef = useRef<Map<string, { mime: string; hash: string; data: string }>>(new Map());
	const transportRef = useRef(transport);
	transportRef.current = transport;
	docRef.current = doc;

	// Sync external state / cursors pushed from daemon or WebRTC share channel.
	useEffect(() => {
		if (!externalState) return;
		setSessionState(externalState);
		if (followHost) {
			setSelectedId(externalState.activeId ?? externalState.items[0]?.id);
		} else if (externalState.activeId) {
			setSelectedId((prev) => prev ?? externalState.activeId);
		}
	}, [externalState, followHost]);

	useEffect(() => {
		if (!externalCursors) return;
		setCursors(externalCursors);
	}, [externalCursors]);

	const loadList = useCallback(async () => {
		try {
			const res = await transportRef.current.list();
			setSessionState(res.state);
			if (res.cursors?.length) setCursors(res.cursors);
			setSelectedId((prev) => {
				if (followHost) return res.state.activeId ?? res.state.items[0]?.id;
				if (prev && res.state.items.some((i) => i.id === prev)) return prev;
				return res.state.activeId ?? res.state.items[0]?.id;
			});
			setError(null);
		} catch (e) {
			setError(errText(e));
		} finally {
			setLoading(false);
		}
	}, [followHost]);

	useEffect(() => {
		void loadList();
	}, [loadList]);

	const activeId = followHost
		? (sessionState.activeId ?? sessionState.items[0]?.id)
		: (selectedId && sessionState.items.some((i) => i.id === selectedId) ? selectedId : sessionState.activeId ?? sessionState.items[0]?.id);

	const loadDoc = useCallback(async (id: string) => {
		try {
			const res = await transportRef.current.getDoc(id);
			setDoc(res.doc);
			setCodeDraft(res.doc.html);
			if (res.cursors?.length) setCursors(res.cursors);
			setError(null);
		} catch (e) {
			setError(errText(e));
		}
	}, []);

	useEffect(() => {
		if (!activeId) {
			setDoc(null);
			renderedKeyRef.current = "";
			return;
		}
		const summary = sessionState.items.find((i) => i.id === activeId);
		const cur = docRef.current;
		if (!cur || cur.id !== activeId || (summary && summary.version > cur.version)) {
			void loadDoc(activeId);
		}
	}, [activeId, sessionState.items, loadDoc]);

	// Apply live pushed canvas updates (new version, live state patch, errors, delete) without reloading needlessly.
	useEffect(() => {
		if (!externalDocEvent) return;
		const ev = externalDocEvent.event;
		if (ev.kind === "list" || ev.kind === "delete") {
			setSessionState(ev.state);
			if (followHost) {
				const hostActive = ev.state.activeId ?? ev.state.items[0]?.id;
				setSelectedId(hostActive);
				if (!hostActive || (ev.kind === "delete" && docRef.current?.id === ev.id)) setDoc(null);
			} else if (ev.kind === "delete" && docRef.current?.id === ev.id) {
				setDoc(null);
				setSelectedId(ev.state.activeId ?? ev.state.items[0]?.id);
			} else if (ev.kind === "list" && ev.state.activeId && ev.state.open) {
				setSelectedId(ev.state.activeId);
			}
			return;
		}
		if (ev.kind === "doc") {
			if (ev.sessionState) setSessionState(ev.sessionState);
			const nextActive = ev.sessionState?.activeId ?? ev.doc.id;
			if (followHost) {
				setSelectedId(nextActive);
				if (nextActive === ev.doc.id) {
					setDoc(ev.doc);
					setCodeDraft(ev.doc.html);
				}
			} else if (ev.open !== false || docRef.current?.id === ev.doc.id || !docRef.current) {
				setSelectedId(ev.doc.id);
				setDoc(ev.doc);
				setCodeDraft(ev.doc.html);
			}
			return;
		}
		if (ev.kind === "state") {
			if (docRef.current && docRef.current.id === ev.id) {
				const next = { ...docRef.current, rev: ev.rev, state: ev.state };
				setDoc(next);
				if (portRef.current && portReadyRef.current) {
					portRef.current.postMessage({ type: "canvas-state", id: ev.id, rev: ev.rev, state: ev.state, by: ev.by });
				}
			}
			return;
		}
		if (ev.kind === "errors") {
			if (docRef.current && docRef.current.id === ev.id && docRef.current.version === ev.version) {
				setDoc({ ...docRef.current, errors: ev.errors, errorCount: ev.errors.length });
			}
		}
	}, [externalDocEvent]);

	// Forward agent `canvas.run` requests to the live iframe.
	useEffect(() => {
		if (!externalRun) return;
		if (!docRef.current || docRef.current.id !== externalRun.canvasId) return;
		if (portRef.current && portReadyRef.current) {
			portRef.current.postMessage({ type: "canvas-run", runId: externalRun.runId, code: externalRun.code });
		}
	}, [externalRun]);

	const activeCursors = useMemo(
		() => cursors.filter((c) => c.surface === "canvas" && (!activeId || c.targetId === activeId)),
		[cursors, activeId],
	);

	// Push presence updates into the iframe whenever cursors/presence change.
	useEffect(() => {
		if (!activeId || !portRef.current || !portReadyRef.current) return;
		portRef.current.postMessage({ type: "canvas-presence-update", id: activeId, entries: activeCursors });
	}, [activeId, activeCursors]);

	// Send HTML + referenced disk assets + state into the sandboxed iframe whenever doc id/version changes or port becomes ready.
	const pushRenderToFrame = useCallback(
		(targetDoc: CanvasDoc, force = false) => {
			if (!portRef.current || !portReadyRef.current) return;
			const key = `${targetDoc.id}@v${targetDoc.version}:${reloadKey}:${transportRef.current.readOnly ? "ro" : "rw"}`;
			if (!force && renderedKeyRef.current === key) return;
			renderedKeyRef.current = key;
			const seq = ++renderSeqRef.current;

			const run = async () => {
				const assetEntries = targetDoc.assets ?? [];
				const toPreload = assetEntries.filter((a) => a.referenced || a.size <= 2 * 1024 * 1024);
				const assets: Record<string, { mime: string; data: string }> = {};
				const placeholderMap: Record<string, string> = {};
				const fetchAsset = transportRef.current.getAsset;

				if (toPreload.length && fetchAsset) {
					await Promise.all(
						toPreload.map(async (entry) => {
							const cacheKey = `${targetDoc.id}:${entry.path}`;
							const cached = assetCacheRef.current.get(cacheKey);
							if (cached && cached.hash === entry.hash) {
								assets[entry.path] = { mime: cached.mime, data: cached.data };
								placeholderMap[entry.path] = `pine-asset://${entry.path}`;
								return;
							}
							try {
								const loaded = await fetchAsset(targetDoc.id, entry.path);
								assetCacheRef.current.set(cacheKey, { mime: loaded.mime, hash: loaded.hash, data: loaded.data });
								assets[entry.path] = { mime: loaded.mime, data: loaded.data };
								placeholderMap[entry.path] = `pine-asset://${entry.path}`;
							} catch {}
						}),
					);
				}

				if (seq !== renderSeqRef.current || !portRef.current || !portReadyRef.current) return;
				const html = Object.keys(placeholderMap).length
					? instrumentHtml(targetDoc.html, { baseFile: "index.html", assetMap: placeholderMap, stripScripts: false }).html
					: targetDoc.html;
				portRef.current.postMessage({
					type: "canvas-render",
					id: targetDoc.id,
					version: targetDoc.version,
					html,
					assets,
					state: targetDoc.state,
					rev: targetDoc.rev,
					me: transportRef.current.me,
					presence: activeCursors,
					readOnly: transportRef.current.readOnly,
				});
			};
			void run();
		},
		[activeCursors, reloadKey],
	);

	useEffect(() => {
		if (doc) pushRenderToFrame(doc);
	}, [doc?.id, doc?.version, reloadKey, transport.readOnly, pushRenderToFrame]);

	const handleFrameLoad = useCallback(() => {
		const iframe = iframeRef.current;
		if (!iframe?.contentWindow) return;
		portRef.current?.close();
		portReadyRef.current = false;
		renderedKeyRef.current = "";

		const channel = new MessageChannel();
		portRef.current = channel.port1;
		channel.port1.onmessage = (ev: MessageEvent) => {
			const m = ev.data;
			if (!m || typeof m !== "object") return;
			if (m.type === "port-ready") {
				portReadyRef.current = true;
				if (docRef.current) pushRenderToFrame(docRef.current, true);
				return;
			}
			if (m.type === "canvas-patch" && typeof m.id === "string" && Array.isArray(m.ops)) {
				void transportRef.current.patchState?.(m.id, m.ops).catch((e) => {
					setError(errText(e));
				});
				return;
			}
			if (m.type === "canvas-cursor" && typeof m.id === "string") {
				transportRef.current.sendCursor({
					targetId: m.id,
					...(typeof m.x === "number" ? { x: m.x } : {}),
					...(typeof m.y === "number" ? { y: m.y } : {}),
					visible: typeof m.visible === "boolean" ? m.visible : true,
				});
				return;
			}
			if (m.type === "canvas-presence" && typeof m.id === "string") {
				transportRef.current.sendCursor({ targetId: m.id, data: m.data });
				return;
			}
			if (m.type === "canvas-errors" && typeof m.id === "string" && typeof m.version === "number" && Array.isArray(m.errors)) {
				transportRef.current.reportErrors?.(m.id, m.version, m.errors);
				return;
			}
			if (m.type === "canvas-send" && typeof m.id === "string" && typeof m.reqId === "string") {
				const send = transportRef.current.sendToAgent;
				if (!send) {
					channel.port1.postMessage({
						type: "canvas-send-result",
						reqId: m.reqId,
						ok: false,
						error: transportRef.current.readOnly
							? "Read-only viewer cannot send to the agent."
							: "Standalone surface guests cannot send to the agent.",
					});
					return;
				}
				void send({
					id: m.id,
					...(typeof m.text === "string" ? { text: m.text } : {}),
					...("data" in m ? { data: m.data } : {}),
					...(typeof m.target === "string" ? { target: m.target } : {}),
				})
					.then(() => channel.port1.postMessage({ type: "canvas-send-result", reqId: m.reqId, ok: true }))
					.catch((e) => channel.port1.postMessage({ type: "canvas-send-result", reqId: m.reqId, ok: false, error: errText(e) }));
				return;
			}
			if (m.type === "canvas-load-asset" && typeof m.id === "string" && typeof m.reqId === "string" && typeof m.path === "string") {
				const fetchAsset = transportRef.current.getAsset;
				if (!fetchAsset) {
					channel.port1.postMessage({ type: "canvas-asset-result", reqId: m.reqId, ok: false, error: "Canvas assets unavailable." });
					return;
				}
				const cacheKey = `${m.id}:${m.path}`;
				const entry = docRef.current?.assets?.find((a) => a.path === m.path);
				const cached = assetCacheRef.current.get(cacheKey);
				if (cached && (!entry || cached.hash === entry.hash)) {
					channel.port1.postMessage({ type: "canvas-asset-result", reqId: m.reqId, ok: true, path: m.path, mime: cached.mime, data: cached.data });
					return;
				}
				void fetchAsset(m.id, m.path)
					.then((loaded) => {
						assetCacheRef.current.set(cacheKey, { mime: loaded.mime, hash: loaded.hash, data: loaded.data });
						channel.port1.postMessage({ type: "canvas-asset-result", reqId: m.reqId, ok: true, path: loaded.path, mime: loaded.mime, data: loaded.data });
					})
					.catch((e) => channel.port1.postMessage({ type: "canvas-asset-result", reqId: m.reqId, ok: false, error: errText(e) }));
				return;
			}
			if (m.type === "canvas-download" && typeof m.filename === "string" && typeof m.dataBase64 === "string") {
				const approxBytes = Math.floor((m.dataBase64.length * 3) / 4);
				setPendingDownload({ filename: m.filename, dataBase64: m.dataBase64, bytes: approxBytes });
				return;
			}
			if (m.type === "canvas-run-result" && typeof m.runId === "string") {
				transportRef.current.runResult?.({
					runId: m.runId,
					ok: Boolean(m.ok),
					...("value" in m ? { value: m.value } : {}),
					...(typeof m.error === "string" ? { error: m.error } : {}),
				});
			}
		};
		channel.port1.start();
		iframe.contentWindow.postMessage({ type: "init-port" }, "*", [channel.port2]);
	}, [pushRenderToFrame]);

	useEffect(() => {
		return () => {
			portRef.current?.close();
			portRef.current = null;
			portReadyRef.current = false;
		};
	}, []);

	const handleCreateNew = async () => {
		if (!transport.write) return;
		try {
			const n = sessionState.items.length + 1;
			const title = n === 1 ? "Playground" : `Playground ${n}`;
			const res = await transport.write({ title, html: blankCanvasHtml(title), open: true });
			setDoc(res.doc);
			setCodeDraft(res.doc.html);
			setSelectedId(res.doc.id);
			await loadList();
		} catch (e) {
			setError(errText(e));
		}
	};

	const handleImportFolder = async () => {
		if (!transport.importFolder) return;
		try {
			const dir = await store.chooseFolder("Import an HTML folder into Canvas");
			if (!dir) return;
			const res = await transport.importFolder(dir);
			setDoc(res.doc);
			setCodeDraft(res.doc.html);
			setSelectedId(res.doc.id);
			await loadList();
		} catch (e) {
			setError(errText(e));
		}
	};

	const handleReload = async () => {
		if (doc && transport.sync) {
			try {
				const res = await transport.sync(doc.id);
				setDoc(res.doc);
				setCodeDraft(res.doc.html);
			} catch {}
		}
		setReloadKey((k) => k + 1);
	};

	const handleSaveCode = async () => {
		if (!doc || !transport.write || savingCode) return;
		setSavingCode(true);
		try {
			const res = await transport.write({ id: doc.id, title: doc.title, html: codeDraft, open: true });
			setDoc(res.doc);
			setShowCode(false);
		} catch (e) {
			setError(errText(e));
		} finally {
			setSavingCode(false);
		}
	};

	const handleAskFixErrors = async () => {
		if (!doc || !transport.sendToAgent || !doc.errors.length) return;
		try {
			await transport.sendToAgent({
				id: doc.id,
				text: `Fix the runtime error(s) in canvas "${doc.title}" (${doc.id})`,
				data: { errors: doc.errors.slice(0, 5) },
			});
		} catch (e) {
			setError(errText(e));
		}
	};

	const viewers = useMemo(() => {
		const seen = new Map<string, SurfaceCursor>();
		for (const c of activeCursors) {
			if (c.actorId !== transport.me.id) seen.set(c.actorId, c);
		}
		return [...seen.values()];
	}, [activeCursors, transport.me.id]);

	const selectItems = useMemo(
		() => sessionState.items.map((item) => ({ value: item.id, label: item.title })),
		[sessionState.items],
	);
	const activeItem = sessionState.items.find((i) => i.id === activeId);
	const activeTitle = doc?.title ?? activeItem?.title ?? "Canvas";

	useEffect(() => {
		if (!fullscreen || !onToggleFullscreen) return;
		const onKey = (e: KeyboardEvent) => {
			if (e.key === "Escape") {
				e.preventDefault();
				onToggleFullscreen();
			}
		};
		window.addEventListener("keydown", onKey);
		return () => window.removeEventListener("keydown", onKey);
	}, [fullscreen, onToggleFullscreen]);

	if (loading && !sessionState.items.length) {
		return (
			<div className="flex flex-1 flex-col gap-3 p-4">
				<Skeleton className="h-8 w-56" />
				<Skeleton className="min-h-0 flex-1 w-full rounded-md" />
			</div>
		);
	}

	return (
		<div
			data-slot="canvas"
			data-fullscreen={fullscreen || undefined}
			className={cn(
				"flex min-h-0 flex-1 flex-col overflow-hidden bg-background text-sm",
				fullscreen ? "fixed inset-0 z-50" : "relative",
			)}
		>
			{/* Top toolbar */}
			{!hideHeader ? (
			<div
				className={cn(
					"flex h-10 shrink-0 items-center gap-1.5 border-b px-2.5",
					fullscreen && [
						"h-12 pt-2 [-webkit-app-region:drag] [&_button]:[-webkit-app-region:no-drag]",
						document.documentElement.dataset.platform === "darwin"
							? "pl-[max(0.625rem,var(--spacing-window-buttons))]"
							: "pr-[max(0.625rem,var(--spacing-window-controls))]",
					],
				)}
			>
				{sessionState.items.length > 0 && !followHost ? (
					<Select
						items={selectItems}
						value={activeId ?? ""}
						onValueChange={(v) => {
							if (!v) return;
							setSelectedId(v);
							void transport.setOpen?.({ open: true, activeId: v }).catch(() => {});
						}}
					>
						<SelectTrigger size="sm" aria-label="Which canvas" title={activeTitle} className="min-w-0 max-w-48">
							<SelectValue className="min-w-0" placeholder="Select canvas">
								<span className="truncate">{activeItem?.title ?? doc?.title ?? "Select canvas"}</span>
							</SelectValue>
						</SelectTrigger>
						<SelectContent
							alignItemWithTrigger={false}
							align="start"
							className="w-auto min-w-(--anchor-width) max-w-[min(24rem,var(--available-width))]"
						>
							<SelectGroup>
								{sessionState.items.map((item) => (
									<SelectItem key={item.id} value={item.id}>
										<span className="min-w-0 flex-1 wrap-anywhere whitespace-normal">{item.title}</span>
										<span className="shrink-0 self-start text-xs leading-5 text-muted-foreground tabular-nums">v{item.version}</span>
									</SelectItem>
								))}
							</SelectGroup>
						</SelectContent>
					</Select>
				) : (
					<span className="min-w-0 max-w-48 truncate px-1 text-xs font-medium text-foreground/90" title={activeTitle}>
						{activeTitle}
					</span>
				)}

				{!followHost && !transport.readOnly && transport.write ? (
					<HoverTooltip>
						<TooltipTrigger render={<Button variant="ghost" size="icon-xs" onClick={() => void handleCreateNew()} aria-label="New canvas" />}>
							<PlusIcon />
						</TooltipTrigger>
						<TooltipContent>New interactive playground</TooltipContent>
					</HoverTooltip>
				) : null}

				{!followHost && transport.importFolder ? (
					<HoverTooltip>
						<TooltipTrigger render={<Button variant="ghost" size="icon-xs" onClick={() => void handleImportFolder()} aria-label="Import HTML folder" />}>
							<FolderInputIcon />
						</TooltipTrigger>
						<TooltipContent>Import HTML folder…</TooltipContent>
					</HoverTooltip>
				) : null}

				{doc ? (
					<Badge variant="secondary" className="h-5 font-mono text-[10px]">
						v{doc.version} · r{doc.rev}
					</Badge>
				) : null}

				{transport.readOnly ? (
					<Badge variant="outline" className="h-5 text-[10px]">
						View only
					</Badge>
				) : null}

				<span className="min-w-0 flex-1" />

				{/* Active participants / cursors indicator */}
				{viewers.length > 0 ? (
					<div className="flex items-center gap-1 pr-1" title={viewers.map((v) => v.name).join(", ")}>
						<UsersIcon className="size-3.5 text-muted-foreground" />
						<div className="flex -space-x-1">
							{viewers.slice(0, 4).map((v) => (
								<span
									key={v.actorId}
									className="inline-flex size-4 items-center justify-center rounded-full text-[9px] font-semibold text-white ring-1 ring-background"
									style={{ backgroundColor: v.color }}
									title={v.name}
								>
									{v.name.slice(0, 1).toUpperCase()}
								</span>
							))}
						</div>
					</div>
				) : null}

				{/* Runtime errors popover */}
				{doc && doc.errors.length > 0 ? (
					<Popover>
						<PopoverTrigger render={<Button variant="ghost" size="xs" className="h-7 gap-1 text-destructive" />}>
							<AlertTriangleIcon className="size-3.5" />
							<span>{doc.errors.length}</span>
						</PopoverTrigger>
						<PopoverContent align="end" className="w-80 p-3">
							<div className="flex flex-col gap-2">
								<div className="flex items-center justify-between gap-2">
									<span className="text-xs font-medium">Runtime errors (v{doc.version})</span>
									{!transport.readOnly && transport.sendToAgent ? (
										<Button size="xs" variant="secondary" onClick={() => void handleAskFixErrors()}>
											Ask agent to fix
										</Button>
									) : null}
								</div>
								<ScrollArea className="max-h-48">
									<div className="flex flex-col gap-1.5 font-mono text-[11px]">
										{doc.errors.map((err: CanvasError, i: number) => (
											<div key={`${err.at}:${i}`} className="rounded bg-muted px-2 py-1 wrap-anywhere text-destructive">
												[{err.kind}] {err.text}
											</div>
										))}
									</div>
								</ScrollArea>
							</div>
						</PopoverContent>
					</Popover>
				) : null}

				{doc ? (
					<>
						<HoverTooltip>
							<TooltipTrigger
								render={
									<Button
										variant={showCode ? "secondary" : "ghost"}
										size="icon-xs"
										onClick={() => {
											setCodeDraft(doc.html);
											setShowCode((s) => !s);
										}}
										aria-label="Inspect HTML source"
									/>
								}
							>
								<CodeIcon />
							</TooltipTrigger>
							<TooltipContent>{showCode ? "Back to live canvas" : "View / edit HTML"}</TooltipContent>
						</HoverTooltip>
						<HoverTooltip>
							<TooltipTrigger render={<Button variant="ghost" size="icon-xs" onClick={() => void handleReload()} aria-label="Reload canvas" />}>
								<RefreshCwIcon />
							</TooltipTrigger>
							<TooltipContent>Reload canvas</TooltipContent>
						</HoverTooltip>
					</>
				) : null}

				{doc && renderShareControl ? renderShareControl(doc) : null}

				{onToggleFullscreen ? (
					<HoverTooltip>
						<TooltipTrigger render={<Button variant="ghost" size="icon-xs" onClick={onToggleFullscreen} aria-label={fullscreen ? "Exit fullscreen" : "Fullscreen"} />}>
							{fullscreen ? <Minimize2Icon /> : <Maximize2Icon />}
						</TooltipTrigger>
						<TooltipContent>{fullscreen ? "Exit fullscreen" : "Fullscreen"}</TooltipContent>
					</HoverTooltip>
				) : null}

				{doc && !transport.readOnly && transport.deleteCanvas ? (
					<HoverTooltip>
						<TooltipTrigger render={<Button variant="ghost" size="icon-xs" onClick={() => setConfirmDelete(true)} aria-label="Delete canvas" />}>
							<Trash2Icon />
						</TooltipTrigger>
						<TooltipContent>Delete canvas</TooltipContent>
					</HoverTooltip>
				) : null}
			</div>
			) : null}

			{error ? (
				<div className="flex items-center justify-between gap-2 border-b bg-destructive/10 px-3 py-1.5 text-xs text-destructive">
					<span className="truncate">{error}</span>
					<Button variant="ghost" size="xs" onClick={() => setError(null)}>
						Dismiss
					</Button>
				</div>
			) : null}

			{/* Main stage */}
			{!doc ? (
				<Empty className="min-h-0 flex-1">
					<EmptyHeader>
						<EmptyMedia variant="icon">
							<SparklesIcon />
						</EmptyMedia>
						<EmptyTitle>Canvas playground</EmptyTitle>
						<EmptyDescription>
							{followHost
								? "Waiting for the host or an agent to open a canvas in this shared room."
								: "Ask any agent in this conversation to build a live app, drawing board, game, todo list, or interactive tool — everyone in the session sees and operates it together."}
						</EmptyDescription>
					</EmptyHeader>
					{!followHost && !transport.readOnly && transport.write ? (
						<EmptyContent>
							<div className="flex flex-wrap items-center justify-center gap-2">
								<Button size="sm" onClick={() => void handleCreateNew()}>
									<PlusIcon data-icon="inline-start" />
									New playground
								</Button>
								{transport.importFolder ? (
									<Button size="sm" variant="outline" onClick={() => void handleImportFolder()}>
										<FolderInputIcon data-icon="inline-start" />
										Import folder…
									</Button>
								) : null}
							</div>
						</EmptyContent>
					) : null}
				</Empty>
			) : showCode ? (
				<div className="flex min-h-0 flex-1 flex-col gap-2 p-3">
					<textarea
						value={codeDraft}
						onChange={(e) => setCodeDraft(e.target.value)}
						readOnly={transport.readOnly || !transport.write}
						spellCheck={false}
						className="min-h-0 flex-1 resize-none rounded-md border bg-muted/40 p-3 font-mono text-xs leading-relaxed outline-none"
					/>
					<div className="flex items-center justify-end gap-2">
						<Button size="sm" variant="ghost" onClick={() => setShowCode(false)}>
							Cancel
						</Button>
						{!transport.readOnly && transport.write ? (
							<Button size="sm" disabled={savingCode || codeDraft === doc.html} onClick={() => void handleSaveCode()}>
								Apply HTML
							</Button>
						) : null}
					</div>
				</div>
			) : (
				<div className="relative min-h-0 flex-1 overflow-hidden bg-background">
					<iframe
						key={`${doc.id}@v${doc.version}:${reloadKey}`}
						ref={iframeRef}
						src="design.html"
						sandbox="allow-scripts"
						title={doc.title}
						onLoad={handleFrameLoad}
						className="h-full w-full border-0 bg-transparent"
					/>
					<CursorOverlay cursors={activeCursors} excludeActorId={transport.me.id} mode="normalized" />
				</div>
			)}

			<ConfirmDialog
				open={confirmDelete}
				onOpenChange={setConfirmDelete}
				title={`Delete "${doc?.title ?? "canvas"}"?`}
				description="This removes the canvas HTML and its shared state for everyone in this conversation."
				confirmLabel="Delete"
				onConfirm={async () => {
					if (!doc || !transport.deleteCanvas) return;
					try {
						const res = await transport.deleteCanvas(doc.id);
						setSessionState(res.state);
						setDoc(null);
						setSelectedId(res.state.activeId ?? res.state.items[0]?.id);
					} catch (e) {
						setError(errText(e));
					}
				}}
			/>

			<AlertDialog
				open={Boolean(pendingDownload)}
				onOpenChange={(open) => {
					if (!open) setPendingDownload(null);
				}}
			>
				<AlertDialogContent>
					<AlertDialogHeader>
						<AlertDialogTitle>Save "{pendingDownload?.filename ?? "file"}"?</AlertDialogTitle>
						<AlertDialogDescription>
							This canvas wants to save a file ({pendingDownload ? Math.max(1, Math.round(pendingDownload.bytes / 1024)) : 0} KB) to your device.
						</AlertDialogDescription>
					</AlertDialogHeader>
					<AlertDialogFooter>
						<AlertDialogCancel>Cancel</AlertDialogCancel>
						<AlertDialogAction
							onClick={() => {
								if (!pendingDownload) return;
								triggerOctetDownload(pendingDownload.filename, pendingDownload.dataBase64);
								setPendingDownload(null);
							}}
						>
							Save
						</AlertDialogAction>
					</AlertDialogFooter>
				</AlertDialogContent>
			</AlertDialog>
		</div>
	);
}

/** Owner or Pine LiveShare tab wrapper used directly by CodePanel.tsx. */
export function CanvasPanel({ tab }: { tab: Tab }) {
	useModel(tab);
	useModel(store);

	const isLiveShare = tab.kind === "live-share";
	const shareId = tab.liveShareId ?? "";
	const snap = isLiveShare && shareId ? store.liveShareSnapshotOf(shareId) : undefined;
	const roomKey = isLiveShare ? `live:${shareId}` : `${tab.agent}:${tab.session}`;
	const cursors = store.roomCursorsOf(roomKey);
	const docEvent = store.canvasEventOf(roomKey);
	const runEvent = !isLiveShare ? store.canvasRunOf(roomKey) : undefined;

	const transport = useMemo<CanvasTransport>(() => {
		if (isLiveShare && shareId) {
			const canInteract = shareRoleCanInteract(snap?.role);
			const canChat = shareRoleCanChat(snap?.role);
			const readOnly = !canInteract;
			const guestName = store.remoteShareDisplayName || "Guest";
			const actorId = `guest:${snap?.shareId ?? shareId}`;
			return {
				mode: "live-share",
				readOnly,
				me: {
					id: actorId,
					name: guestName,
					color: actorColorFor(actorId),
					kind: "guest",
					role: canChat ? "chat" : canInteract ? "interact" : "viewer",
				},
				list: () => api.remoteShareCanvasList(shareId),
				getDoc: (id) => api.remoteShareCanvasDoc(shareId, id),
				getAsset: (id, file) => api.remoteShareCanvasAsset(shareId, id, file),
				write: canChat ? (opts) => api.remoteShareCanvasWrite(shareId, opts) : undefined,
				patchState: canInteract ? (id, ops) => api.remoteShareCanvasPatch(shareId, id, ops) : undefined,
				reportErrors: canInteract ? (id, version, errors) => void api.remoteShareCanvasErrors(shareId, id, version, errors).catch(() => {}) : undefined,
				sendCursor: (payload) => void api.remoteShareCursor(shareId, { surface: "canvas", ...payload }).catch(() => {}),
				sendToAgent: canChat ? (payload) => api.remoteShareCanvasSend(shareId, payload) : undefined,
			};
		}
		return {
			mode: "owner",
			readOnly: false,
			me: {
				id: "host",
				name: store.hostDisplayName || "You",
				color: actorColorFor("host"),
				kind: "host",
				role: "owner",
			},
			list: () => api.canvasList(tab.agent, tab.session),
			getDoc: (id) => api.canvasDoc(tab.agent, tab.session, id),
			getAsset: (id, file) => api.canvasAsset(tab.agent, tab.session, id, file),
			write: (opts) => api.canvasWrite(tab.agent, tab.session, opts),
			sync: (id) => api.canvasSync(tab.agent, tab.session, id),
			importFolder: (sourceDir) => api.canvasImportFolder(tab.agent, tab.session, sourceDir),
			patchState: (id, ops) => api.canvasPatch(tab.agent, tab.session, id, ops),
			deleteCanvas: (id) => api.canvasDelete(tab.agent, tab.session, id),
			setOpen: (patch) => api.canvasOpen(tab.agent, tab.session, patch),
			reportErrors: (id, version, errors) => void api.canvasErrors(tab.agent, tab.session, id, version, errors).catch(() => {}),
			sendCursor: (payload) => void api.canvasCursor(tab.agent, tab.session, { surface: "canvas", ...payload }).catch(() => {}),
			sendToAgent: (payload) => api.canvasSend(tab.agent, tab.session, payload),
			runResult: (payload) => void api.canvasRunResult(tab.agent, tab.session, payload).catch(() => {}),
		};
	}, [isLiveShare, shareId, snap?.role, snap?.shareId, tab.agent, tab.session]);

	return (
		<CanvasSurface
			transport={transport}
			externalState={isLiveShare ? snap?.canvas : tab.canvas}
			externalDocEvent={docEvent}
			externalCursors={cursors}
			externalRun={runEvent}
			fullscreen={store.designFullscreen && store.codeView === "canvas"}
			onToggleFullscreen={() => store.setCanvasFullscreen(!store.designFullscreen)}
			renderShareControl={
				!isLiveShare
					? (doc) => (
							<SurfaceShareControl
								agent={tab.agent}
								session={tab.session}
								target={{ kind: "canvas", canvasId: doc.id }}
								label={doc.title}
								compact
							/>
						)
					: undefined
			}
		/>
	);
}

/** Shared Design frame viewer with live multi-user cursors and optional guest review pins. */
export function SharedDesignView({
	fetchDesign,
	sendCursor,
	externalSnapshot,
	cursors,
	myActorId,
	canPin = false,
	onAddPin,
	hideHeader = false,
	allowFrameSwitch = false,
	pinMode: controlledPinMode,
	onPinModeChange,
}: {
	fetchDesign: () => Promise<{ snapshot: SharedDesignSnapshot | null; cursors: SurfaceCursor[] }>;
	sendCursor: (payload: { targetId: string; x?: number; y?: number; visible?: boolean }) => void;
	externalSnapshot?: SharedDesignSnapshot | null;
	cursors: SurfaceCursor[];
	myActorId: string;
	canPin?: boolean;
	onAddPin?: (payload: { file: string; x: number; y: number; note: string }) => Promise<unknown>;
	hideHeader?: boolean;
	allowFrameSwitch?: boolean;
	pinMode?: boolean;
	onPinModeChange?: (active: boolean) => void;
}) {
	const [snapshot, setSnapshot] = useState<SharedDesignSnapshot | null>(externalSnapshot ?? null);
	const [loading, setLoading] = useState(externalSnapshot === undefined);
	const [selectedFile, setSelectedFile] = useState<string | undefined>(undefined);
	const [localPinMode, setLocalPinMode] = useState(false);
	const [draftPin, setDraftPin] = useState<{ x: number; y: number; note: string } | null>(null);
	const [savingPin, setSavingPin] = useState(false);
	const [pinError, setPinError] = useState<string | null>(null);
	const [openPinId, setOpenPinId] = useState<string | null>(null);
	const iframeRef = useRef<HTMLIFrameElement | null>(null);
	const portRef = useRef<MessagePort | null>(null);
	const portReadyRef = useRef(false);
	const lastMoveRef = useRef(0);

	const pinMode = controlledPinMode ?? localPinMode;
	const setPinMode = (v: boolean) => {
		if (onPinModeChange) onPinModeChange(v);
		else setLocalPinMode(v);
		if (!v) setDraftPin(null);
	};

	useEffect(() => {
		if (externalSnapshot !== undefined) {
			setSnapshot(externalSnapshot);
			setLoading(false);
		}
	}, [externalSnapshot]);

	const reload = useCallback(async () => {
		setLoading(true);
		try {
			const res = await fetchDesign();
			setSnapshot(res.snapshot);
		} finally {
			setLoading(false);
		}
	}, [fetchDesign]);

	useEffect(() => {
		void reload();
	}, [reload]);

	const frame: SharedDesignFrame | undefined = useMemo(() => {
		if (!snapshot?.frames.length) return undefined;
		if (allowFrameSwitch && selectedFile) {
			const picked = snapshot.frames.find((f) => f.file === selectedFile);
			if (picked) return picked;
		}
		return snapshot.frames.find((f) => f.file === snapshot.activeFile) ?? snapshot.frames[0];
	}, [snapshot, allowFrameSwitch, selectedFile]);

	const framePins: SharedDesignPin[] = useMemo(() => {
		if (!snapshot?.pins?.length || !frame) return [];
		return snapshot.pins.filter((p) => p.file === frame.file);
	}, [snapshot?.pins, frame]);

	useEffect(() => {
		if (!frame || frame.kind !== "html" || !frame.html || !portRef.current || !portReadyRef.current) return;
		portRef.current.postMessage({
			type: "render",
			file: frame.file,
			html: frame.html,
			assets: frame.assets ?? {},
			mode: "preview",
		});
	}, [frame]);

	const onLoad = useCallback(() => {
		const iframe = iframeRef.current;
		if (!iframe?.contentWindow) return;
		portRef.current?.close();
		portReadyRef.current = false;
		const ch = new MessageChannel();
		portRef.current = ch.port1;
		ch.port1.onmessage = (ev: MessageEvent) => {
			if (ev.data?.type === "port-ready") {
				portReadyRef.current = true;
				if (frame?.kind === "html" && frame.html) {
					ch.port1.postMessage({
						type: "render",
						file: frame.file,
						html: frame.html,
						assets: frame.assets ?? {},
						mode: "preview",
					});
				}
			}
		};
		ch.port1.start();
		iframe.contentWindow.postMessage({ type: "init-port" }, "*", [ch.port2]);
	}, [frame]);

	useEffect(() => () => { portRef.current?.close(); }, []);

	const designCursors = useMemo(
		() => cursors.filter((c) => c.surface === "design" && (!snapshot || !c.targetId || c.targetId === snapshot.workspace)),
		[cursors, snapshot],
	);

	const submitPin = async () => {
		if (!draftPin || !frame || !onAddPin || savingPin) return;
		const note = draftPin.note.trim();
		if (!note) return;
		setSavingPin(true);
		setPinError(null);
		try {
			await onAddPin({ file: frame.file, x: draftPin.x, y: draftPin.y, note });
			setDraftPin(null);
			setPinMode(false);
			await reload();
		} catch (e) {
			setPinError(errText(e));
		} finally {
			setSavingPin(false);
		}
	};

	if (loading && !snapshot) {
		return (
			<div className="flex flex-1 flex-col gap-3 p-4">
				<Skeleton className="h-8 w-48" />
				<Skeleton className="min-h-0 flex-1 w-full rounded-md" />
			</div>
		);
	}

	if (!snapshot || !frame) {
		return (
			<Empty className="min-h-0 flex-1">
				<EmptyHeader>
					<EmptyMedia variant="icon">
						<LayersIcon />
					</EmptyMedia>
					<EmptyTitle>No shared design open</EmptyTitle>
					<EmptyDescription>When the host opens a Design workspace, its artboards appear here live.</EmptyDescription>
				</EmptyHeader>
			</Empty>
		);
	}

	const pct = (v: number) => `${Math.round(v * 10000) / 100}%`;

	return (
		<div className="flex min-h-0 flex-1 flex-col overflow-hidden text-sm">
			{!hideHeader ? (
				<div className="flex h-10 shrink-0 items-center gap-2 border-b px-2.5">
					<span className="truncate text-xs font-medium">{snapshot.name}</span>
					{allowFrameSwitch && snapshot.frames.length > 1 ? (
						<Select
							value={frame.file}
							onValueChange={(v) => {
								if (v) setSelectedFile(v);
							}}
						>
							<SelectTrigger size="sm" aria-label="Which frame" className="h-7 max-w-44 text-xs">
								<SelectValue>
									<span className="truncate">{frame.label || frame.file}</span>
								</SelectValue>
							</SelectTrigger>
							<SelectContent align="start" alignItemWithTrigger={false}>
								<SelectGroup>
									{snapshot.frames.map((f) => (
										<SelectItem key={f.file} value={f.file}>
											{f.label || f.file}
										</SelectItem>
									))}
								</SelectGroup>
							</SelectContent>
						</Select>
					) : (
						<Badge variant="secondary" className="h-5 text-[10px]">
							{frame.label || frame.file}
						</Badge>
					)}
					{framePins.length > 0 ? (
						<Badge variant="outline" className="h-5 text-[10px]">
							{framePins.length} {framePins.length === 1 ? "pin" : "pins"}
						</Badge>
					) : null}
					<span className="min-w-0 flex-1" />
					{canPin && onAddPin ? (
						<Button
							variant={pinMode ? "secondary" : "ghost"}
							size="xs"
							aria-pressed={pinMode}
							onClick={() => setPinMode(!pinMode)}
						>
							<MessageSquarePlusIcon data-icon="inline-start" />
							{pinMode ? "Cancel pin" : "Drop pin"}
						</Button>
					) : null}
					<Button variant="ghost" size="icon-xs" onClick={() => void reload()} aria-label="Refresh design">
						<RefreshCwIcon />
					</Button>
				</div>
			) : allowFrameSwitch && snapshot.frames.length > 1 ? (
				<div className="flex h-9 shrink-0 items-center gap-1.5 overflow-x-auto border-b border-line-soft bg-muted/20 px-3">
					{snapshot.frames.map((f) => {
						const active = f.file === frame.file;
						const count = (snapshot.pins ?? []).filter((p) => p.file === f.file).length;
						return (
							<Button
								key={f.file}
								size="xs"
								variant={active ? "secondary" : "ghost"}
								onClick={() => setSelectedFile(f.file)}
								className="shrink-0 gap-1"
							>
								<span>{f.label || f.file}</span>
								{count > 0 ? (
									<Badge variant="outline" className="h-4 px-1 text-[10px] tabular-nums">
										{count}
									</Badge>
								) : null}
							</Button>
						);
					})}
				</div>
			) : null}

			{pinError ? (
				<div className="flex items-center justify-between gap-2 border-b bg-destructive/10 px-3 py-1.5 text-xs text-destructive">
					<span className="truncate">{pinError}</span>
					<Button variant="ghost" size="xs" onClick={() => setPinError(null)}>
						Dismiss
					</Button>
				</div>
			) : null}

			<div
				className="relative min-h-0 flex-1 overflow-auto bg-muted/20"
				onPointerMove={(e) => {
					const now = performance.now();
					if (now - lastMoveRef.current < 50) return;
					lastMoveRef.current = now;
					const r = e.currentTarget.getBoundingClientRect();
					const x = Math.max(0, Math.min(1, (e.clientX - r.left) / Math.max(1, r.width)));
					const y = Math.max(0, Math.min(1, (e.clientY - r.top) / Math.max(1, r.height)));
					sendCursor({ targetId: snapshot.workspace, x: +x.toFixed(4), y: +y.toFixed(4), visible: true });
				}}
				onPointerLeave={() => sendCursor({ targetId: snapshot.workspace, visible: false })}
			>
				{frame.kind === "html" ? (
					<iframe
						ref={iframeRef}
						src="design.html"
						sandbox="allow-scripts"
						title={frame.label || frame.file}
						onLoad={onLoad}
						className="h-full w-full border-0 bg-background"
					/>
				) : frame.imageDataUrl ? (
					<div className="flex h-full w-full items-center justify-center p-4">
						<img src={frame.imageDataUrl} alt={frame.label || frame.file} className="max-h-full max-w-full rounded object-contain shadow-sm" />
					</div>
				) : null}

				{pinMode && canPin && onAddPin ? (
					<div
						data-slot="design-pin-capture"
						className="absolute inset-0 z-10 cursor-crosshair bg-primary/5"
						onClick={(e) => {
							const r = e.currentTarget.getBoundingClientRect();
							const x = Math.max(0.02, Math.min(0.98, (e.clientX - r.left) / Math.max(1, r.width)));
							const y = Math.max(0.02, Math.min(0.98, (e.clientY - r.top) / Math.max(1, r.height)));
							setDraftPin({ x: +x.toFixed(4), y: +y.toFixed(4), note: "" });
							setOpenPinId(null);
						}}
					>
						<div className="pointer-events-none absolute top-3 left-1/2 -translate-x-1/2 rounded-full border border-border bg-popover/95 px-3 py-1 text-xs font-medium text-foreground shadow-sm backdrop-blur-xs">
							Click anywhere on the frame to drop a review pin
						</div>
					</div>
				) : null}

				{framePins.map((pin, idx) => (
					<Popover
						key={pin.id}
						open={openPinId === pin.id}
						onOpenChange={(open) => setOpenPinId(open ? pin.id : null)}
					>
						<PopoverTrigger
							render={
								<button
									type="button"
									data-shared-pin={pin.id}
									aria-label={`Pin ${idx + 1}${pin.author ? ` by ${pin.author}` : ""}: ${pin.note}`}
									style={{
										left: pct(pin.x),
										top: pct(pin.y),
										backgroundColor: pin.authorColor || undefined,
									}}
									className={cn(
										"absolute z-20 flex h-6 min-w-6 -translate-x-1/2 -translate-y-1/2 cursor-pointer items-center justify-center rounded-full border-2 border-white px-1 text-[11px] font-bold shadow-md transition-transform hover:scale-110",
										pin.authorColor ? "text-white" : "bg-amber-500 text-zinc-950",
									)}
								/>
							}
						>
							{idx + 1}
						</PopoverTrigger>
						<PopoverContent side="top" align="center" className="w-64 p-2.5 text-xs">
							<div className="flex flex-col gap-1">
								<div className="flex items-center justify-between gap-2">
									<Badge variant="secondary" className="h-4 px-1.5 text-[10px]">
										#{idx + 1} · {pin.author || "Host"}
									</Badge>
								</div>
								<p className="select-text whitespace-pre-wrap wrap-anywhere text-foreground">{pin.note}</p>
							</div>
						</PopoverContent>
					</Popover>
				))}

				{draftPin ? (
					<div
						data-slot="design-draft-pin"
						style={{
							left: pct(Math.min(0.82, Math.max(0.18, draftPin.x))),
							top: pct(Math.min(0.82, Math.max(0.12, draftPin.y))),
						}}
						className="absolute z-30 w-64 -translate-x-1/2 translate-y-2 rounded-lg border border-border bg-popover p-2.5 shadow-lg"
						onClick={(e) => e.stopPropagation()}
					>
						<div className="mb-1.5 flex items-center justify-between gap-2">
							<span className="text-xs font-medium text-foreground">Add review pin</span>
							<Button
								variant="ghost"
								size="icon-xs"
								aria-label="Cancel pin"
								onClick={() => setDraftPin(null)}
							>
								<XIcon />
							</Button>
						</div>
						<Input
							autoFocus
							value={draftPin.note}
							placeholder="Write a review note…"
							onChange={(e) => setDraftPin((prev) => (prev ? { ...prev, note: e.target.value } : null))}
							onKeyDown={(e) => {
								if (e.key === "Enter" && !e.nativeEvent.isComposing) void submitPin();
								if (e.key === "Escape") setDraftPin(null);
							}}
							className="h-8 text-xs"
						/>
						<div className="mt-2 flex items-center justify-end gap-1.5">
							<Button size="xs" variant="ghost" onClick={() => setDraftPin(null)}>
								Cancel
							</Button>
							<Button
								size="xs"
								disabled={savingPin || !draftPin.note.trim()}
								onClick={() => void submitPin()}
							>
								{savingPin ? "Saving…" : "Save pin"}
							</Button>
						</div>
					</div>
				) : null}

				<CursorOverlay cursors={designCursors} excludeActorId={myActorId} mode="normalized" />
			</div>
		</div>
	);
}

/** Convenience wrapper for Pine `LiveShareTab` Design tab inside CodePanel.tsx. */
export function LiveShareDesignPanel({ tab }: { tab: Tab }) {
	useModel(tab);
	useModel(store);
	const shareId = tab.liveShareId ?? "";
	const snap = shareId ? store.liveShareSnapshotOf(shareId) : undefined;
	const roomKey = `live:${shareId}`;
	const cursors = store.roomCursorsOf(roomKey);
	const externalSnapshot = store.liveShareDesignOf(shareId);
	const myActorId = `guest:${snap?.shareId ?? shareId}`;
	const canPin = shareRoleCanInteract(snap?.role);

	const fetchDesign = useCallback(() => api.remoteShareDesign(shareId), [shareId]);
	const sendCursor = useCallback(
		(payload: { targetId: string; x?: number; y?: number; visible?: boolean }) => {
			void api.remoteShareCursor(shareId, { surface: "design", ...payload }).catch(() => {});
		},
		[shareId],
	);
	const onAddPin = useCallback(
		async (payload: { file: string; x: number; y: number; note: string }) => {
			await api.remoteShareDesignPin(shareId, payload);
		},
		[shareId],
	);

	return (
		<SharedDesignView
			fetchDesign={fetchDesign}
			sendCursor={sendCursor}
			externalSnapshot={externalSnapshot}
			cursors={cursors}
			myActorId={myActorId}
			canPin={canPin}
			onAddPin={canPin ? onAddPin : undefined}
		/>
	);
}

/** Convenience factory for Web browser GuestConversation.tsx & GuestSurfaceView.tsx. */
export function createWebGuestCanvasTransport(opts: {
	shareId: string;
	role: ShareRole;
	guestName: string;
}): CanvasTransport {
	const canInteract = shareRoleCanInteract(opts.role);
	const canChat = shareRoleCanChat(opts.role);
	const readOnly = !canInteract;
	const actorId = `guest:${opts.shareId}`;
	return {
		mode: "web-guest",
		readOnly,
		me: {
			id: actorId,
			name: opts.guestName || "Guest",
			color: actorColorFor(actorId),
			kind: "guest",
			role: canChat ? "chat" : canInteract ? "interact" : "viewer",
		},
		list: () => bridge.guestShareCanvasList?.() ?? Promise.resolve({ state: EMPTY_CANVAS_STATE, cursors: [] }),
		getDoc: (id) => {
			if (!bridge.guestShareCanvasGet) return Promise.reject(new Error("Canvas unavailable"));
			return bridge.guestShareCanvasGet(id);
		},
		getAsset: (id, file) => {
			if (!bridge.guestShareCanvasAsset) return Promise.reject(new Error("Canvas assets unavailable"));
			return bridge.guestShareCanvasAsset(id, file);
		},
		write: canChat && bridge.guestShareCanvasWrite ? (p) => bridge.guestShareCanvasWrite!({ ...p, name: opts.guestName }) : undefined,
		patchState: canInteract && bridge.guestShareCanvasPatch ? (id, ops) => bridge.guestShareCanvasPatch!(id, ops, opts.guestName) : undefined,
		reportErrors: canInteract ? (id, version, errors) => bridge.guestShareCanvasErrors?.(id, version, errors, opts.guestName) : undefined,
		sendCursor: (payload) => bridge.guestShareCursor?.({ surface: "canvas", ...payload, name: opts.guestName }),
		sendToAgent: canChat && bridge.guestShareCanvasSend ? (p) => bridge.guestShareCanvasSend!({ ...p, name: opts.guestName }) : undefined,
	};
}

export { cn };
