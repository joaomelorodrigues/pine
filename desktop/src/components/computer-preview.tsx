import { AppWindowIcon } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { PreviewCard } from "@/components/preview-card";
import { Spinner } from "@/components/ui/spinner";
import { cn } from "cn";
import { api, type ComputerMode, type ComputerPointer, type ComputerState, media } from "../api.ts";
import { store, type Tab, useModel } from "../model.ts";
import { errText } from "../text.ts";

/** Presentational inline live preview card shown in chat while Pine steers an app. */
export function ComputerPreviewCard({
	app,
	detail,
	mode = "background",
	active = false,
	hasFrame = false,
	frameSrc,
	canvasRef,
	pointer,
	onFocus,
}: {
	app: string;
	detail?: string;
	mode?: ComputerMode;
	active?: boolean;
	hasFrame?: boolean;
	/** Optional static image URL for stories or non-streaming renders. */
	frameSrc?: string;
	canvasRef?: React.RefObject<HTMLCanvasElement | null>;
	pointer?: ComputerPointer;
	onFocus?: () => void;
}) {
	const showFrame = Boolean(hasFrame || frameSrc);
	const caption = detail || (active ? (mode === "foreground" ? "On screen" : "Working in background") : "Finished");
	return (
		<PreviewCard
			dataSlot="computer-preview"
			dataMode={mode}
			icon={AppWindowIcon}
			title={app}
			description={caption}
			active={active}
			activeTone={mode === "foreground" ? "primary" : "info"}
			actionLabel={`Bring ${app} to front`}
			actionDataAttr="focus-computer-app"
			onAction={onFocus}
			media={
				<>
					{frameSrc ? (
						<img src={frameSrc} alt={`${app} preview`} className="size-full object-cover object-top" />
					) : (
						<canvas
							ref={canvasRef}
							className={cn("size-full object-cover object-top", !hasFrame && "hidden")}
						/>
					)}
					{!showFrame ? (
						<div className="flex size-full items-center justify-center text-muted-foreground">
							{active ? <Spinner className="size-4" /> : <AppWindowIcon className="size-5" />}
						</div>
					) : null}
					{showFrame && pointer ? (
						<span
							aria-hidden
							data-slot="computer-preview-pointer"
							style={{ left: `${pointer.x * 100}%`, top: `${pointer.y * 100}%` }}
							className="pointer-events-none absolute -translate-x-0.5 -translate-y-0.5 transition-all duration-150"
						>
							<svg viewBox="0 0 18 18" className="size-4 drop-shadow">
								<path
									d="M2.5 1.8L14.8 9.2L9.4 10.4L7.1 15.6L2.5 1.8Z"
									className="fill-foreground stroke-background"
									strokeWidth="1.4"
									strokeLinejoin="round"
								/>
							</svg>
						</span>
					) : null}
				</>
			}
		/>
	);
}

/** Connected inline live preview for a conversation currently (or just finished) steering an app. */
export function ComputerPreviewSlot({ tab }: { tab: Tab }) {
	useModel(tab);
	const canvasRef = useRef<HTMLCanvasElement>(null);
	const [state, setState] = useState<ComputerState>();
	const [drawn, setDrawn] = useState(false);
	const active = Boolean(tab.busy && tab.computerUse);
	const app = state?.app || tab.computerUse?.app || tab.computerPreviewApp;
	const visible = tab.kind === "chat" && !tab.computerPreviewHidden && Boolean(app);
	const drawnRef = useRef(drawn);
	drawnRef.current = drawn;

	// Poll /agents/:id/computer while active, plus settle once after finishing so the final frame lands.
	useEffect(() => {
		if (!visible) return;
		let over = false;
		let timer: number | undefined;
		let settleTries = 0;
		const fetchOnce = () => {
			void api.computer(tab.agent, tab.session).then(
				(next) => {
					if (over) return;
					setState(next);
					if (active) store.syncComputerMode(tab, next.mode, next.app);
					if (active || next.active) {
						timer = window.setTimeout(fetchOnce, 450);
					} else if (!next.hasFrame && settleTries++ < 4) {
						timer = window.setTimeout(fetchOnce, 400);
					}
				},
				() => {
					if (!over && active) timer = window.setTimeout(fetchOnce, 1000);
				},
			);
		};
		fetchOnce();
		return () => {
			over = true;
			window.clearTimeout(timer);
		};
	}, [visible, active, tab.agent, tab.session, tab.codeTick]);

	// Stream JPEG frames onto the canvas as soon as computer-use is active or a frame is available.
	const hasFrame = Boolean(state?.hasFrame);
	const streaming = visible && (active || Boolean(state?.active));
	const shouldLoad = visible && (streaming || hasFrame);
	useEffect(() => {
		if (!shouldLoad) return;
		let cancelled = false;
		let n = 0;
		let timer: number | undefined;
		const img = new Image();
		const schedule = (ms: number) => {
			if (!cancelled && streaming) timer = window.setTimeout(load, ms);
		};
		const load = () => {
			if (cancelled) return;
			if (document.hidden) return schedule(1000);
			img.src = media.computer(tab.agent, tab.session, ++n);
		};
		img.onload = () => {
			if (cancelled) return;
			const c = canvasRef.current;
			if (c && img.naturalWidth > 0 && img.naturalHeight > 0) {
				if (c.width !== img.naturalWidth || c.height !== img.naturalHeight) {
					c.width = img.naturalWidth;
					c.height = img.naturalHeight;
				}
				c.getContext("2d")?.drawImage(img, 0, 0);
				setDrawn(true);
			}
			schedule(250);
		};
		img.onerror = () => schedule(drawnRef.current ? 750 : 300);
		load();
		return () => {
			cancelled = true;
			window.clearTimeout(timer);
			img.onload = img.onerror = null;
			img.removeAttribute("src");
		};
	}, [shouldLoad, streaming, hasFrame, tab.agent, tab.session]);

	if (!visible || !app) return null;

	const freshPointer =
		state?.activity?.pointer && Date.now() - state.activity.at < 3000
			? state.activity.pointer
			: undefined;
	const detail = active
		? (state?.activity?.label ?? state?.window)
		: (state?.window ? `${state.window} · Finished` : "Finished");

	return (
		<ComputerPreviewCard
			app={app}
			detail={detail}
			mode={state?.mode ?? tab.computerUse?.mode ?? "background"}
			active={active}
			hasFrame={drawn}
			canvasRef={canvasRef}
			pointer={freshPointer}
			onFocus={() => {
				void api.computerFocus(tab.agent, tab.session).catch((e) => store.flash(errText(e), "warn", 4000));
			}}
		/>
	);
}
