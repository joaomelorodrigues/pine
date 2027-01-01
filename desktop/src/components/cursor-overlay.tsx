// Non-blocking multi-user cursor overlay rendered over Canvas playgrounds (normalized 0..1 coords)
// and Design canvases (world coords transformed through the active pan/zoom camera).
import { BotIcon } from "lucide-react";
import { useEffect, useState } from "react";
import { CURSOR_TTL_MS, type SurfaceCursor } from "../../../src/canvas.ts";

export interface CursorOverlayProps {
	cursors: SurfaceCursor[];
	/** Exclude the local viewer's own cursor so you don't see a duplicate pointer. */
	excludeActorId?: string;
	/**
	 * Coordinate mode:
	 * - `"normalized"`: `x, y` are in `[0, 1]` relative to the overlay box (Canvas iframe).
	 * - `"world"`: `x, y` are world coordinates transformed by `camera` (`screen = world * zoom + offset`).
	 */
	mode: "normalized" | "world";
	camera?: { x: number; y: number; zoom: number };
}

export function CursorOverlay({ cursors, excludeActorId, mode, camera }: CursorOverlayProps) {
	const [now, setNow] = useState(() => Date.now());

	// Periodic tick so idle cursors cleanly disappear after CURSOR_TTL_MS without polling when empty.
	useEffect(() => {
		if (!cursors.length) return;
		const id = window.setInterval(() => setNow(Date.now()), 1000);
		return () => window.clearInterval(id);
	}, [cursors.length]);

	const active = cursors.filter((c) => {
		if (excludeActorId && c.actorId === excludeActorId) return false;
		if (c.visible === false) return false;
		if (typeof c.x !== "number" || typeof c.y !== "number") return false;
		return now - c.ts <= CURSOR_TTL_MS;
	});

	if (!active.length) return null;

	return (
		<div className="pointer-events-none absolute inset-0 overflow-hidden select-none" aria-hidden="true">
			{active.map((c) => {
				const left =
					mode === "normalized"
						? `${Math.max(0, Math.min(1, c.x!)) * 100}%`
						: `${c.x! * (camera?.zoom ?? 1) + (camera?.x ?? 0)}px`;
				const top =
					mode === "normalized"
						? `${Math.max(0, Math.min(1, c.y!)) * 100}%`
						: `${c.y! * (camera?.zoom ?? 1) + (camera?.y ?? 0)}px`;

				const posStyle =
					mode === "normalized"
						? { left, top }
						: { transform: `translate3d(${left}, ${top}, 0)` };

				return (
					<div
						key={c.actorId}
						className={
							mode === "normalized"
								? "absolute transition-[left,top] duration-75 ease-out"
								: "absolute top-0 left-0 will-change-transform transition-transform duration-75 ease-out"
						}
						style={posStyle}
					>
						<svg
							width="16"
							height="18"
							viewBox="0 0 16 18"
							fill="none"
							className="-translate-x-[2px] -translate-y-[2px] drop-shadow-sm"
						>
							<path
								d="M1.5 1.5L6.2 15.6L8.7 10.2L14.3 8.1L1.5 1.5Z"
								fill={c.color}
								stroke="white"
								strokeWidth="1.25"
								strokeLinejoin="round"
							/>
						</svg>
						<div
							className="mt-0.5 ml-3 inline-flex max-w-44 items-center gap-1 rounded-full px-2 py-0.5 text-[11px] font-medium leading-tight text-white shadow-sm"
							style={{ backgroundColor: c.color }}
						>
							{c.actorKind === "agent" ? <BotIcon className="size-3 shrink-0" /> : null}
							<span className="truncate">{c.name}</span>
							{c.label ? <span className="truncate opacity-85">· {c.label}</span> : null}
						</div>
					</div>
				);
			})}
		</div>
	);
}
