// Live iOS Simulator & Android Emulator/device view inside the Code pane (CodePanel.tsx).
// Completely non-intrusive: probes nothing until this tab is opened or an agent starts a device,
// pauses frame capture when hidden, and forwards live pointer down/move/up, wheel scroll, keys,
// and hardware buttons through the daemon's authenticated control API.
import {
	ArrowLeftIcon,
	ChevronDownIcon,
	FrameIcon,
	HomeIcon,
	LockIcon,
	PowerIcon,
	RefreshCwIcon,
	RotateCwIcon,
	SmartphoneIcon,
	SquareIcon,
} from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { HoverTooltip } from "@/components/hover-tooltip";
import { Pulse } from "@/components/pulse";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { ButtonGroup } from "@/components/ui/button-group";
import {
	DropdownMenu,
	DropdownMenuContent,
	DropdownMenuGroup,
	DropdownMenuItem,
	DropdownMenuLabel,
	DropdownMenuSeparator,
	DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Empty, EmptyContent, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from "@/components/ui/empty";
import { Skeleton } from "@/components/ui/skeleton";
import { TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { cn } from "@/lib/utils";
import { api, media, type SimulatorChrome, type SimulatorDevice, type SimulatorState } from "./api.ts";
import { store, type Tab, useModel } from "./model.ts";
import { errText } from "./text.ts";

const SPECIAL_KEYS = new Set(["Enter", "Backspace", "Delete", "Escape", "Tab", "ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight"]);

function deviceSublabel(d: SimulatorDevice): string {
	return [d.runtime, d.kind === "device" ? (d.wifi ? "Wi-Fi" : "USB") : undefined, d.state === "booted" ? "Booted" : undefined].filter(Boolean).join(" · ");
}

function fitRect(availW: number, availH: number, aspect: number): { w: number; h: number } {
	if (availW <= 0 || availH <= 0 || aspect <= 0) return { w: 0, h: 0 };
	const w = Math.min(availW, availH * aspect);
	return { w, h: w / aspect };
}

export function SimulatorView({ tab, active = true }: { tab: Tab; active?: boolean }) {
	useModel(tab);
	const canvasRef = useRef<HTMLCanvasElement>(null);
	const stageRef = useRef<HTMLDivElement>(null);
	const [state, setState] = useState<SimulatorState>();
	const [error, setError] = useState<string>();
	const [acting, setActing] = useState(false);
	const [enabling, setEnabling] = useState(false);
	const [drawn, setDrawn] = useState(false);
	const [probed, setProbed] = useState(false);
	const [showFrame, setShowFrame] = useState(true);
	const [chromeFailedId, setChromeFailedId] = useState<string>();
	const [frameSize, setFrameSize] = useState<{ w: number; h: number }>();
	const [stageSize, setStageSize] = useState<{ w: number; h: number }>({ w: 0, h: 0 });

	const { agent } = tab;
	const session = tab.viewSession;
	const lastAct = useRef(0);
	const drawnRef = useRef(false);
	drawnRef.current = drawn;
	const lastPictureRef = useRef<HTMLImageElement | null>(null);
	const draggingRef = useRef(false);
	const pointerQueue = useRef<{ inflight: boolean; nextMove?: { x: number; y: number }; pendingUp?: { x: number; y: number }; lastSentAt: number }>({
		inflight: false,
		lastSentAt: 0,
	});
	const wheelQueue = useRef<{ dx: number; dy: number; x: number; y: number; timer?: number }>({ dx: 0, dy: 0, x: 0.5, y: 0.5 });
	const textQueue = useRef<{ buf: string; timer?: number }>({ buf: "" });
	const lookNow = useRef<() => void>(undefined);

	const applyState = (next: SimulatorState | undefined) => {
		if (!next) return;
		setState(next);
		setError(undefined);
		if (next.open && !tab.simulatorActive) {
			tab.simulatorActive = true;
			tab.touch();
		}
		if (next.error) store.flash(next.error, "warn", 6000);
	};

	const sendOp = async (op: Record<string, unknown>, markBusy = false) => {
		lastAct.current = performance.now();
		if (markBusy) setActing(true);
		try {
			applyState(await api.simulatorInput(agent, session, op));
		} catch (e) {
			setError(errText(e));
		} finally {
			if (markBusy) setActing(false);
		}
	};

	const refreshDevices = async () => {
		setActing(true);
		setProbed(true);
		try {
			applyState(await api.simulatorDevices(agent, session));
		} catch (e) {
			setError(errText(e));
		} finally {
			setActing(false);
		}
	};

	const enableServer = async () => {
		setEnabling(true);
		try {
			await api.addMcp("simulator", {
				pine: "simulator",
				description: "Boot, view, and drive iOS simulators and Android emulators or USB/Wi-Fi devices.",
			});
			await refreshDevices();
		} catch (e) {
			setError(errText(e));
		} finally {
			setEnabling(false);
		}
	};

	// Poll lightweight state while the tab is visible; trigger one lazy device discovery when idle and empty.
	useEffect(() => {
		if (!active) return;
		let over = false;
		let inflight = false;
		let again = false;
		let didAutoProbe = false;
		let timer: number | undefined;
		setState(undefined);
		setError(undefined);
		setDrawn(false);
		setProbed(false);

		const schedule = (ms: number) => {
			window.clearTimeout(timer);
			if (!over) timer = window.setTimeout(look, ms);
		};

		const look = () => {
			if (over) return;
			if (inflight) return void (again = true);
			window.clearTimeout(timer);
			timer = undefined;
			inflight = true;
			again = false;
			void api
				.simulator(agent, session)
				.then(async (s) => {
					if (over) return;
					if (!s.open && !s.devices.length && !s.missing && s.available !== false && !didAutoProbe) {
						didAutoProbe = true;
						setProbed(true);
						try {
							const probedState = await api.simulatorDevices(agent, session);
							if (!over) applyState(probedState);
							return;
						} catch {
							// Fall through to base state.
						}
					}
					applyState(s);
				})
				.catch((e) => {
					if (!over) setError(errText(e));
				})
				.finally(() => {
					inflight = false;
					if (over) return;
					if (again) look();
					else schedule(document.hidden ? 3000 : 1200);
				});
		};

		lookNow.current = look;
		look();
		return () => {
			over = true;
			lookNow.current = undefined;
			window.clearTimeout(timer);
		};
	}, [agent, session, active]);

	// Wake immediately after agent simulator tool calls.
	useEffect(() => {
		if (tab.codeTick) {
			lastAct.current = performance.now();
			lookNow.current?.();
		}
	}, [tab.codeTick]);

	// Clean up debounced queues on unmount.
	useEffect(
		() => () => {
			window.clearTimeout(textQueue.current.timer);
			window.clearTimeout(wheelQueue.current.timer);
		},
		[],
	);

	// Track available stage size so both native Apple chrome and fallback hardware bezels fit pixel-accurately.
	const open = state?.open === true;
	useEffect(() => {
		const el = stageRef.current;
		if (!el || !open) return;
		const measure = () => {
			const w = el.clientWidth;
			const h = el.clientHeight;
			setStageSize((prev) => (prev.w === w && prev.h === h ? prev : { w, h }));
		};
		measure();
		const ro = new ResizeObserver(measure);
		ro.observe(el);
		return () => ro.disconnect();
	}, [open]);

	// Adaptive live frame loop: ~30 fps while dragging or right after interaction, ~3 fps at rest, paused when hidden or inactive.
	useEffect(() => {
		if (!open || !active) {
			if (!open) {
				setDrawn(false);
				setFrameSize(undefined);
			}
			return;
		}
		setFrameSize(undefined);
		lastPictureRef.current = null;
		let n = 0;
		let timer: number | undefined;
		let stopped = false;
		const picture = new Image();
		const next = (after: number) => {
			if (!stopped) timer = window.setTimeout(load, after);
		};
		const load = () => {
			if (stopped) return;
			if (document.hidden) return next(1000);
			picture.src = media.simulator(agent, session, ++n);
		};
		picture.onload = () => {
			if (stopped) return;
			const c = canvasRef.current;
			if (c && picture.naturalWidth > 0 && picture.naturalHeight > 0) {
				if (c.width !== picture.naturalWidth || c.height !== picture.naturalHeight) {
					c.width = picture.naturalWidth;
					c.height = picture.naturalHeight;
				}
				c.getContext("2d")?.drawImage(picture, 0, 0);
				lastPictureRef.current = picture;
				setDrawn(true);
				const nw = picture.naturalWidth;
				const nh = picture.naturalHeight;
				setFrameSize((prev) => (prev && prev.w === nw && prev.h === nh ? prev : { w: nw, h: nh }));
			}
			const activeRecently = draggingRef.current || performance.now() - lastAct.current < 2500;
			next(activeRecently ? 33 : 350);
		};
		picture.onerror = () => next(drawnRef.current ? 600 : 250);
		load();
		return () => {
			stopped = true;
			window.clearTimeout(timer);
			picture.onload = picture.onerror = null;
			picture.removeAttribute("src");
		};
	}, [open, active, agent, session, state?.device?.id]);

	const pointOf = (e: { clientX: number; clientY: number; currentTarget: HTMLCanvasElement }) => {
		const rect = e.currentTarget.getBoundingClientRect();
		const x = rect.width > 0 ? Math.min(Math.max((e.clientX - rect.left) / rect.width, 0), 1) : 0.5;
		const y = rect.height > 0 ? Math.min(Math.max((e.clientY - rect.top) / rect.height, 0), 1) : 0.5;
		return { x, y };
	};

	// Drain queued live pointer moves / final up without dropping the release event or piling up HTTP requests.
	const drainPointer = async () => {
		const q = pointerQueue.current;
		if (q.inflight) return;
		while (q.nextMove || q.pendingUp) {
			if (q.pendingUp) {
				const up = q.pendingUp;
				q.pendingUp = undefined;
				q.nextMove = undefined;
				q.inflight = true;
				try {
					await api.simulatorInput(agent, session, { do: "pointer_up", x: up.x, y: up.y });
				} catch {
					// ignore transient release errors
				} finally {
					q.inflight = false;
					lastAct.current = performance.now();
				}
				continue;
			}
			if (q.nextMove) {
				const mv = q.nextMove;
				q.nextMove = undefined;
				q.inflight = true;
				q.lastSentAt = performance.now();
				try {
					await api.simulatorInput(agent, session, { do: "pointer_move", x: mv.x, y: mv.y });
				} catch {
					// ignore transient move errors
				} finally {
					q.inflight = false;
					lastAct.current = performance.now();
				}
			}
		}
	};

	const onPointerDown = (e: React.PointerEvent<HTMLCanvasElement>) => {
		if (e.button !== 0 || !open) return;
		e.currentTarget.focus();
		e.currentTarget.setPointerCapture(e.pointerId);
		const pt = pointOf(e);
		draggingRef.current = true;
		lastAct.current = performance.now();
		const q = pointerQueue.current;
		q.nextMove = undefined;
		q.pendingUp = undefined;
		q.inflight = true;
		q.lastSentAt = performance.now();
		void api
			.simulatorInput(agent, session, { do: "pointer_down", x: pt.x, y: pt.y })
			.catch(() => {})
			.finally(() => {
				q.inflight = false;
				lastAct.current = performance.now();
				void drainPointer();
			});
	};

	const onPointerMove = (e: React.PointerEvent<HTMLCanvasElement>) => {
		if (!draggingRef.current || !open) return;
		const pt = pointOf(e);
		lastAct.current = performance.now();
		const q = pointerQueue.current;
		q.nextMove = pt;
		if (!q.inflight && performance.now() - q.lastSentAt >= 24) {
			void drainPointer();
		}
	};

	const finishPointer = (e: React.PointerEvent<HTMLCanvasElement>) => {
		if (!draggingRef.current) return;
		draggingRef.current = false;
		const pt = pointOf(e);
		lastAct.current = performance.now();
		const q = pointerQueue.current;
		q.pendingUp = pt;
		void drainPointer();
	};

	const onWheel = (e: React.WheelEvent<HTMLCanvasElement>) => {
		if (!open) return;
		const pt = pointOf(e);
		const q = wheelQueue.current;
		q.x = pt.x;
		q.y = pt.y;
		q.dx += e.deltaX;
		q.dy += e.deltaY;
		window.clearTimeout(q.timer);
		q.timer = window.setTimeout(() => {
			const rect = canvasRef.current?.getBoundingClientRect();
			const rw = rect?.width || 360;
			const rh = rect?.height || 760;
			// Natural scroll: scrolling down drags content up (finger moves upward).
			const dxRatio = Math.max(-0.6, Math.min(0.6, -q.dx / rw));
			const dyRatio = Math.max(-0.6, Math.min(0.6, -q.dy / rh));
			const x1 = q.x;
			const y1 = q.y;
			q.dx = 0;
			q.dy = 0;
			if (Math.hypot(dxRatio, dyRatio) < 0.015) return;
			const x2 = Math.min(Math.max(x1 + dxRatio, 0.04), 0.96);
			const y2 = Math.min(Math.max(y1 + dyRatio, 0.04), 0.96);
			void sendOp({ do: "swipe", x1, y1, x2, y2, durationMs: 180 });
		}, 45);
	};

	const onKeyDown = (e: React.KeyboardEvent<HTMLCanvasElement>) => {
		if (!open || e.metaKey || e.ctrlKey || e.altKey) return;
		if (SPECIAL_KEYS.has(e.key)) {
			e.preventDefault();
			void sendOp({ do: "key", key: e.key });
			return;
		}
		if (e.key.length === 1) {
			e.preventDefault();
			textQueue.current.buf += e.key;
			window.clearTimeout(textQueue.current.timer);
			textQueue.current.timer = window.setTimeout(() => {
				const text = textQueue.current.buf;
				textQueue.current.buf = "";
				if (text) void sendOp({ do: "text", text });
			}, 90);
		}
	};

	const devices = state?.devices ?? [];
	const iosDevices = devices.filter((d) => d.platform === "ios");
	const androidDevices = devices.filter((d) => d.platform === "android");
	const activeDevice = state?.device;
	const unavailable = state?.available === false;
	const notConfigured = unavailable && state?.unavailableReason === "not-configured";
	const busyLabel = state?.busy ?? (acting ? "Working…" : undefined);

	// Decide between Option 2 (native Apple .devicechrome) and Option 1 (CSS/SVG metallic bezel fallback).
	const chrome: SimulatorChrome | undefined = state?.chrome;
	const effectiveFrame = frameSize ?? (state?.width && state?.height ? { w: state.width, h: state.height } : undefined);
	const frameLandscape = effectiveFrame ? effectiveFrame.w > effectiveFrame.h : false;
	const chromeLandscape = chrome ? chrome.screen.width * chrome.width > chrome.screen.height * chrome.height : false;
	const useNativeChrome =
		showFrame &&
		Boolean(chrome) &&
		chrome!.id !== chromeFailedId &&
		(!effectiveFrame || frameLandscape === chromeLandscape);

	// Form-factor metrics for the CSS/SVG hardware bezel fallback (Android phones/tablets, non-macOS, or unchromed iOS).
	const isTablet =
		/ipad|tablet/i.test(activeDevice?.name ?? "") ||
		(effectiveFrame ? Math.min(effectiveFrame.w, effectiveFrame.h) / Math.max(effectiveFrame.w, effectiveFrame.h) > 0.62 : false);
	const screenAspect = effectiveFrame ? effectiveFrame.w / effectiveFrame.h : isTablet ? 3 / 4 : 9 / 19.5;

	// Compute pixel-exact frame dimensions inside the stage so canvas, bezel, and hardware buttons never clip or distort.
	const nativeFit = useNativeChrome && chrome ? fitRect(stageSize.w, stageSize.h, chrome.width / chrome.height) : { w: 0, h: 0 };
	const fallbackSidePad = 8; // Room for protruding physical side buttons.
	const fallbackAvailW = Math.max(0, stageSize.w - fallbackSidePad * 2);
	const fallbackAvailH = Math.max(0, stageSize.h);
	const fallbackBezelFrac = isTablet ? 0.042 : 0.046;
	const fallbackBezel = Math.max(
		isTablet ? 9 : 7,
		Math.min(isTablet ? 20 : 14, Math.round(Math.min(fallbackAvailW, fallbackAvailH) * fallbackBezelFrac)),
	);
	const fallbackScreen =
		!useNativeChrome && showFrame
			? fitRect(Math.max(0, fallbackAvailW - fallbackBezel * 2), Math.max(0, fallbackAvailH - fallbackBezel * 2), screenAspect)
			: { w: 0, h: 0 };
	const fallbackFit =
		fallbackScreen.w > 0 && fallbackScreen.h > 0
			? { w: fallbackScreen.w + fallbackBezel * 2, h: fallbackScreen.h + fallbackBezel * 2 }
			: { w: 0, h: 0 };
	const fallbackShort = Math.min(fallbackScreen.w, fallbackScreen.h);
	const fallbackRail = Math.max(2, Math.round(fallbackBezel * 0.24));
	const fallbackInnerRadius = Math.round(fallbackShort * (isTablet ? 0.032 : 0.115));
	const fallbackOuterRadius = fallbackInnerRadius + fallbackBezel;
	const fallbackScreenW = fallbackScreen.w;
	const fallbackScreenH = fallbackScreen.h;
	const fallbackIsAndroid = activeDevice?.platform === "android";

	// Repaint the last loaded frame immediately if the canvas remounts across frame modes (native / fallback / raw).
	const frameMode = !showFrame ? "raw" : useNativeChrome && nativeFit.w > 0 ? "native" : fallbackFit.w > 0 ? "fallback" : "raw";
	useEffect(() => {
		const pic = lastPictureRef.current;
		const c = canvasRef.current;
		if (!pic || !c || !pic.complete || pic.naturalWidth <= 0 || pic.naturalHeight <= 0) return;
		if (c.width !== pic.naturalWidth || c.height !== pic.naturalHeight) {
			c.width = pic.naturalWidth;
			c.height = pic.naturalHeight;
		}
		c.getContext("2d")?.drawImage(pic, 0, 0);
	}, [frameMode]);

	const canvasEl = (
		<canvas
			ref={canvasRef}
			tabIndex={0}
			aria-label={activeDevice ? `${activeDevice.name} screen` : "Simulator screen"}
			className={cn(
				"cursor-pointer touch-none bg-black select-none outline-none",
				showFrame
					? useNativeChrome
						? "absolute block"
						: "block h-full w-full"
					: "max-h-full max-w-full rounded-xl border border-line-soft object-contain",
				!drawn && "sr-only",
			)}
			style={
				showFrame && useNativeChrome && chrome
					? {
							left: `${chrome.screen.x * 100}%`,
							top: `${chrome.screen.y * 100}%`,
							width: `${chrome.screen.width * 100}%`,
							height: `${chrome.screen.height * 100}%`,
							borderRadius:
								chrome.screen.radiusX > 0 ? `${chrome.screen.radiusX * 100}% / ${chrome.screen.radiusY * 100}%` : undefined,
						}
					: showFrame && !useNativeChrome
						? { borderRadius: `${fallbackInnerRadius}px` }
						: undefined
			}
			onPointerDown={onPointerDown}
			onPointerMove={onPointerMove}
			onPointerUp={finishPointer}
			onPointerCancel={finishPointer}
			onWheel={onWheel}
			onKeyDown={onKeyDown}
		/>
	);

	return (
		<div data-slot="simulator-panel" className="flex min-h-0 flex-1 flex-col bg-background">
			<div className="flex h-10 flex-none items-center gap-1.5 border-b border-line-soft px-2">
				<DropdownMenu>
					<DropdownMenuTrigger
						render={
							<Button variant="ghost" size="sm" className="max-w-56 justify-start gap-1.5 font-normal" disabled={unavailable}>
								<SmartphoneIcon className="size-3.5 shrink-0 text-muted-foreground" />
								<span className="truncate">{activeDevice ? activeDevice.name : "Choose device"}</span>
								{activeDevice ? (
									<Badge variant="secondary" className="ms-0.5 uppercase">
										{activeDevice.platform}
									</Badge>
								) : null}
								<ChevronDownIcon className="ms-auto size-3.5 shrink-0 text-muted-foreground" />
							</Button>
						}
					/>
					<DropdownMenuContent align="start" className="max-h-80 min-w-60 overflow-y-auto">
						{iosDevices.length > 0 ? (
							<DropdownMenuGroup>
								<DropdownMenuLabel>iOS Simulators</DropdownMenuLabel>
								{iosDevices.map((d) => (
									<DropdownMenuItem
										key={d.id}
										onClick={() => void sendOp({ do: "boot", id: d.id, platform: "ios" }, true)}
									>
										<div className="flex min-w-0 flex-1 flex-col">
											<span className={cn("truncate", activeDevice?.id === d.id && "font-medium")}>{d.name}</span>
											{deviceSublabel(d) ? <span className="truncate text-xs text-muted-foreground">{deviceSublabel(d)}</span> : null}
										</div>
										{d.state === "booted" ? <Badge variant="secondary">On</Badge> : null}
									</DropdownMenuItem>
								))}
							</DropdownMenuGroup>
						) : null}
						{iosDevices.length > 0 && androidDevices.length > 0 ? <DropdownMenuSeparator /> : null}
						{androidDevices.length > 0 ? (
							<DropdownMenuGroup>
								<DropdownMenuLabel>Android</DropdownMenuLabel>
								{androidDevices.map((d) => (
									<DropdownMenuItem
										key={d.id}
										onClick={() => void sendOp({ do: "boot", id: d.id, platform: "android" }, true)}
									>
										<div className="flex min-w-0 flex-1 flex-col">
											<span className={cn("truncate", activeDevice?.id === d.id && "font-medium")}>{d.name}</span>
											{deviceSublabel(d) ? <span className="truncate text-xs text-muted-foreground">{deviceSublabel(d)}</span> : null}
										</div>
										{d.state === "booted" ? <Badge variant="secondary">On</Badge> : null}
									</DropdownMenuItem>
								))}
							</DropdownMenuGroup>
						) : null}
						{devices.length === 0 ? (
							<DropdownMenuGroup>
								<DropdownMenuItem disabled>No simulators or devices found</DropdownMenuItem>
							</DropdownMenuGroup>
						) : null}
						<DropdownMenuSeparator />
						<DropdownMenuGroup>
							<DropdownMenuItem onClick={() => void refreshDevices()}>
								<RefreshCwIcon />
								Refresh devices
							</DropdownMenuItem>
						</DropdownMenuGroup>
					</DropdownMenuContent>
				</DropdownMenu>

				<HoverTooltip>
					<TooltipTrigger
						render={
							<Button variant="ghost" size="icon-sm" aria-label="Refresh devices" disabled={acting || unavailable} onClick={() => void refreshDevices()}>
								<RefreshCwIcon />
							</Button>
						}
					/>
					<TooltipContent>Refresh devices</TooltipContent>
				</HoverTooltip>

				{open ? (
					<ButtonGroup className="ms-auto">
						<HoverTooltip>
							<TooltipTrigger
								render={
									<Button variant="ghost" size="icon-sm" aria-label="Back" onClick={() => void sendOp({ do: "button", button: "back" })}>
										<ArrowLeftIcon />
									</Button>
								}
							/>
							<TooltipContent>{activeDevice?.platform === "ios" ? "Swipe back" : "Back"}</TooltipContent>
						</HoverTooltip>
						<HoverTooltip>
							<TooltipTrigger
								render={
									<Button variant="ghost" size="icon-sm" aria-label="Home" onClick={() => void sendOp({ do: "button", button: "home" })}>
										<HomeIcon />
									</Button>
								}
							/>
							<TooltipContent>Home</TooltipContent>
						</HoverTooltip>
						{activeDevice?.platform === "android" ? (
							<HoverTooltip>
								<TooltipTrigger
									render={
										<Button variant="ghost" size="icon-sm" aria-label="Recents" onClick={() => void sendOp({ do: "button", button: "recents" })}>
											<SquareIcon />
										</Button>
									}
								/>
								<TooltipContent>Recents</TooltipContent>
							</HoverTooltip>
						) : null}
						<HoverTooltip>
							<TooltipTrigger
								render={
									<Button variant="ghost" size="icon-sm" aria-label="Rotate" onClick={() => void sendOp({ do: "button", button: "rotate_right" })}>
										<RotateCwIcon />
									</Button>
								}
							/>
							<TooltipContent>Rotate</TooltipContent>
						</HoverTooltip>
						<HoverTooltip>
							<TooltipTrigger
								render={
									<Button variant="ghost" size="icon-sm" aria-label="Lock" onClick={() => void sendOp({ do: "button", button: "lock" })}>
										<LockIcon />
									</Button>
								}
							/>
							<TooltipContent>Lock screen</TooltipContent>
						</HoverTooltip>
						<HoverTooltip>
							<TooltipTrigger
								render={
									<Button
										variant="ghost"
										size="icon-sm"
										aria-label={showFrame ? "Hide device frame" : "Show device frame"}
										aria-pressed={showFrame}
										className={cn(showFrame && "bg-accent/70 text-accent-foreground")}
										onClick={() => setShowFrame((v) => !v)}
									>
										<FrameIcon />
									</Button>
								}
							/>
							<TooltipContent>{showFrame ? "Hide device frame" : "Show device frame"}</TooltipContent>
						</HoverTooltip>
						{activeDevice?.kind !== "device" ? (
							<HoverTooltip>
								<TooltipTrigger
									render={
										<Button
											variant="ghost"
											size="icon-sm"
											aria-label="Shut down simulator"
											onClick={() => void sendOp({ do: "shutdown" }, true)}
										>
											<PowerIcon />
										</Button>
									}
								/>
								<TooltipContent>Shut down</TooltipContent>
							</HoverTooltip>
						) : null}
					</ButtonGroup>
				) : null}
			</div>

			{busyLabel ? (
				<div className="flex flex-none items-center gap-2 border-b border-line-soft bg-muted/40 px-3 py-1.5 text-xs text-muted-foreground">
					<Pulse />
					<span className="truncate">{busyLabel}</span>
				</div>
			) : null}

			<div className="relative flex min-h-0 flex-1 items-center justify-center overflow-hidden p-4">
				{unavailable ? (
					<Empty>
						<EmptyHeader>
							<EmptyMedia variant="icon">
								<SmartphoneIcon />
							</EmptyMedia>
							<EmptyTitle>{notConfigured ? "Simulator server isn't enabled" : "Simulator requires auto or bypass mode"}</EmptyTitle>
							<EmptyDescription>
								{error
									? error
									: notConfigured
										? "The bundled simulator MCP server isn't configured in pine.json yet. Enable it below to boot and drive iOS simulators or Android emulators."
										: "Local simulators and emulators run outside the agent sandbox. Switch this conversation to auto or bypass mode to use them."}
							</EmptyDescription>
						</EmptyHeader>
						{notConfigured ? (
							<EmptyContent>
								<Button variant="outline" size="sm" disabled={enabling} onClick={() => void enableServer()}>
									{enabling ? "Enabling…" : "Enable simulator"}
								</Button>
							</EmptyContent>
						) : null}
					</Empty>
				) : open ? (
					<div ref={stageRef} className="relative flex h-full w-full items-center justify-center">
						{!drawn ? (
							<Skeleton className={cn("h-[min(100%,34rem)] rounded-[2.25rem]", isTablet ? "aspect-[3/4]" : "aspect-[9/19.5]")} />
						) : null}
						{showFrame && useNativeChrome && chrome && nativeFit.w > 0 ? (
							<div
								data-slot="simulator-chrome"
								className={cn("relative select-none", !drawn && "sr-only")}
								style={{
									width: `${nativeFit.w}px`,
									height: `${nativeFit.h}px`,
									filter: "drop-shadow(0 14px 28px rgba(0, 0, 0, 0.36))",
								}}
							>
								<img
									src={media.simulatorChrome(agent, session, chrome.id)}
									alt=""
									draggable={false}
									onError={() => setChromeFailedId(chrome.id)}
									className="pointer-events-none absolute inset-0 h-full w-full select-none"
								/>
								{canvasEl}
								{chrome.buttons.map((b) => (
									<HoverTooltip key={b.id}>
										<TooltipTrigger
											render={
												<button
													type="button"
													aria-label={b.label}
													onClick={() => void sendOp({ do: "button", button: b.action })}
													className="absolute cursor-pointer rounded-sm bg-transparent transition-colors outline-none hover:bg-white/20 active:bg-white/30"
													style={{
														left: `${b.x * 100}%`,
														top: `${b.y * 100}%`,
														width: `${b.width * 100}%`,
														height: `${b.height * 100}%`,
														minWidth: "10px",
														minHeight: "10px",
													}}
												/>
											}
										/>
										<TooltipContent>{b.label}</TooltipContent>
									</HoverTooltip>
								))}
							</div>
						) : showFrame && fallbackFit.w > 0 ? (
							<div
								data-slot="simulator-bezel"
								className={cn("relative select-none", !drawn && "sr-only")}
								style={{
									width: `${fallbackFit.w}px`,
									height: `${fallbackFit.h}px`,
								}}
							>
								{/* Protruding physical hardware buttons (Android: Volume + Power on right; iOS fallback: Volume left, Power right) */}
								<HoverTooltip>
									<TooltipTrigger
										render={
											<button
												type="button"
												aria-label="Volume Up"
												onClick={() => void sendOp({ do: "button", button: "volume_up" })}
												className={cn(
													"absolute w-[3.5px] cursor-pointer transition-transform outline-none",
													fallbackIsAndroid
														? "-right-[3px] rounded-r-[2px] active:translate-x-[-0.5px]"
														: "-left-[3px] rounded-l-[2px] active:translate-x-[0.5px]",
												)}
												style={{
													top: fallbackIsAndroid ? "21%" : "23%",
													height: isTablet ? "6%" : "8.5%",
													background: "linear-gradient(180deg, #4b4b52 0%, #2b2b30 50%, #222226 100%)",
													boxShadow: "inset 0 0 0 0.5px rgba(255,255,255,0.18)",
												}}
											/>
										}
									/>
									<TooltipContent>Volume Up</TooltipContent>
								</HoverTooltip>
								<HoverTooltip>
									<TooltipTrigger
										render={
											<button
												type="button"
												aria-label="Volume Down"
												onClick={() => void sendOp({ do: "button", button: "volume_down" })}
												className={cn(
													"absolute w-[3.5px] cursor-pointer transition-transform outline-none",
													fallbackIsAndroid
														? "-right-[3px] rounded-r-[2px] active:translate-x-[-0.5px]"
														: "-left-[3px] rounded-l-[2px] active:translate-x-[0.5px]",
												)}
												style={{
													top: fallbackIsAndroid ? "30.5%" : "33%",
													height: isTablet ? "6%" : "8.5%",
													background: "linear-gradient(180deg, #4b4b52 0%, #2b2b30 50%, #222226 100%)",
													boxShadow: "inset 0 0 0 0.5px rgba(255,255,255,0.18)",
												}}
											/>
										}
									/>
									<TooltipContent>Volume Down</TooltipContent>
								</HoverTooltip>
								<HoverTooltip>
									<TooltipTrigger
										render={
											<button
												type="button"
												aria-label="Sleep/Wake"
												onClick={() => void sendOp({ do: "button", button: "lock" })}
												className="absolute -right-[3px] w-[3.5px] cursor-pointer rounded-r-[2px] transition-transform outline-none active:translate-x-[-0.5px]"
												style={{
													top: fallbackIsAndroid ? "42%" : "29%",
													height: isTablet ? "7%" : "11%",
													background: "linear-gradient(180deg, #525259 0%, #2d2d33 50%, #222226 100%)",
													boxShadow: "inset 0 0 0 0.5px rgba(255,255,255,0.2)",
												}}
											/>
										}
									/>
									<TooltipContent>Sleep/Wake</TooltipContent>
								</HoverTooltip>

								{/* Metallic chassis rail + matte black glass bezel with concentric radii */}
								<div
									className="relative h-full w-full"
									style={{
										borderRadius: `${fallbackOuterRadius}px`,
										padding: `${fallbackRail}px`,
										background: "linear-gradient(145deg, #47474e 0%, #26262b 28%, #1c1c20 68%, #34343a 100%)",
										boxShadow:
											"inset 0 0 0 1px rgba(255,255,255,0.16), 0 18px 38px rgba(0,0,0,0.44), 0 2px 8px rgba(0,0,0,0.26)",
									}}
								>
									<div
										className="relative flex h-full w-full items-center justify-center bg-[#08080a]"
										style={{
											borderRadius: `${Math.max(0, fallbackOuterRadius - fallbackRail)}px`,
											padding: `${Math.max(0, fallbackBezel - fallbackRail)}px`,
											boxShadow: "inset 0 0 0 1px rgba(0,0,0,0.9)",
										}}
									>
										<div
											className="relative overflow-hidden bg-black"
											style={{
												width: `${fallbackScreenW}px`,
												height: `${fallbackScreenH}px`,
												borderRadius: `${fallbackInnerRadius}px`,
											}}
										>
											{canvasEl}
											{/* Subtle top camera pinhole on portrait Android phones only (iOS renders its own Dynamic Island). */}
											{fallbackIsAndroid && !isTablet && !frameLandscape ? (
												<div
													aria-hidden
													className="pointer-events-none absolute top-[2.1%] left-1/2 -translate-x-1/2 rounded-full bg-[#09090b] ring-1 ring-white/10"
													style={{
														width: `${Math.max(7, Math.round(fallbackShort * 0.032))}px`,
														height: `${Math.max(7, Math.round(fallbackShort * 0.032))}px`,
													}}
												/>
											) : null}
										</div>
										{/* Subtle top earpiece slit in the upper bezel for portrait phones. */}
										{!isTablet && !frameLandscape ? (
											<div
												aria-hidden
												className="pointer-events-none absolute left-1/2 -translate-x-1/2 rounded-full bg-white/12"
												style={{
													top: `${Math.max(2, Math.round((fallbackBezel - fallbackRail) * 0.32))}px`,
													width: `${Math.max(22, Math.round(fallbackShort * 0.14))}px`,
													height: "2px",
												}}
											/>
										) : null}
									</div>
								</div>
							</div>
						) : (
							canvasEl
						)}
					</div>
				) : (
					<Empty>
						<EmptyHeader>
							<EmptyMedia variant="icon">
								<SmartphoneIcon />
							</EmptyMedia>
							<EmptyTitle>{probed || devices.length ? "No simulator running" : "Checking devices…"}</EmptyTitle>
							<EmptyDescription>
								{error
									? error
									: devices.length > 0
										? "Pick an iOS simulator, Android emulator, or connected phone below — or ask the agent to boot and test your app."
										: "No booted simulators or Android devices found yet."}
							</EmptyDescription>
						</EmptyHeader>
						<EmptyContent className="flex flex-col items-center gap-2">
							{devices.length > 0 ? (
								<div className="flex flex-wrap justify-center gap-2">
									{devices.slice(0, 4).map((d) => (
										<Button
											key={d.id}
											variant="outline"
											size="sm"
											disabled={acting}
											onClick={() => void sendOp({ do: "boot", id: d.id, platform: d.platform }, true)}
										>
											{d.name}
											<Badge variant="secondary" className="uppercase">
												{d.platform}
											</Badge>
										</Button>
									))}
								</div>
							) : (
								<div className="flex max-w-sm flex-col gap-1.5 text-center text-xs text-muted-foreground">
									{state?.missing?.ios ? <p>{state.missing.ios}</p> : null}
									{state?.missing?.android ? <p>{state.missing.android}</p> : null}
									<div className="flex justify-center pt-1">
										<Button variant="outline" size="sm" disabled={acting} onClick={() => void refreshDevices()}>
											<RefreshCwIcon />
											Check again
										</Button>
									</div>
								</div>
							)}
						</EmptyContent>
					</Empty>
				)}
			</div>
		</div>
	);
}
