// A list beside what is chosen in it, for the side panel's Changes and Files: the list keeps its place while files are
// read, and its edge is dragged. Where the panel is narrow one of the two is shown, as the Files tab does (HomeFiles.tsx).
import { type ReactNode, type RefObject, useLayoutEffect, useRef, useState } from "react";
import type { Layout, PanelImperativeHandle } from "react-resizable-panels";
import { ResizableHandle, ResizablePanel, ResizablePanelGroup } from "@/components/ui/resizable";
import { bridge } from "./bridge.ts";
import { store } from "./model.ts";

/** From how wide a panel (in rem) the list and the file stand side by side: the least of both, with some room. */
const SIDE_BY_SIDE = 35;
const LIST_WIDTH = 272;
const LIST_MIN = 180;
const LIST_MAX = 480;
const DETAIL_MIN = 280;
const LIST_KEY = "pine.list.width";

/** Whether an element is at least so wide (in rem), as it is measured and whenever that changes. */
export function useRoomFor(ref: RefObject<HTMLElement | null>, rem: number): boolean {
	const [wide, setWide] = useState(true);
	useLayoutEffect(() => {
		const el = ref.current;
		if (!el) return;
		const measure = () => el.clientWidth && setWide(el.clientWidth >= rem * (parseFloat(getComputedStyle(document.documentElement).fontSize) || 16));
		measure();
		const seen = new ResizeObserver(measure);
		seen.observe(el);
		return () => seen.disconnect();
	}, [ref, rem]);
	return wide;
}

/** Whether the panel has room for both, measured on the element `ref` is given to. */
export function useSideBySide(): [ref: RefObject<HTMLDivElement | null>, wide: boolean] {
	const ref = useRef<HTMLDivElement>(null);
	return [ref, useRoomFor(ref, SIDE_BY_SIDE)];
}

/** `detail`: what is chosen, if anything; `empty` stands in its place beside the list while nothing is. */
export function SplitView({ frame, wide, list, detail, empty }: { frame: RefObject<HTMLDivElement | null>; wide: boolean; list: ReactNode; detail?: ReactNode; empty: ReactNode }) {
	const panel = useRef<PanelImperativeHandle>(null);
	const keep = (px: number) => (store.setPanelWidth("list", px), typeof bridge.windowLayout !== "function" && localStorage.setItem(LIST_KEY, String(px)));
	const kept = (layout: Layout) => {
		const share = layout.list;
		const room = frame.current?.clientWidth;
		if (share !== undefined && room) keep(Math.round((share * room) / 100));
	};
	const width = Math.min(LIST_MAX, Math.max(LIST_MIN, store.widthOf("list") ?? (Number(localStorage.getItem(LIST_KEY)) || LIST_WIDTH)));
	return (
		<div ref={frame} data-slot="split-view" data-wide={wide || undefined} className="flex min-h-0 min-w-0 flex-1">
			{/* One group across the width where the two part, so that crossing it keeps the open file mounted in place. */}
			<ResizablePanelGroup orientation="horizontal" onLayoutChanged={(layout, meta) => wide && meta.isUserInteraction && kept(layout)}>
				{wide || !detail ? (
					<ResizablePanel id="list" className="flex min-w-0 flex-col" panelRef={panel} defaultSize={wide ? width : undefined} minSize={wide ? LIST_MIN : undefined} maxSize={wide ? LIST_MAX : undefined} groupResizeBehavior="preserve-pixel-size">
						{list}
					</ResizablePanel>
				) : null}
				{wide ? <ResizableHandle disableDoubleClick onDoubleClick={() => (panel.current?.resize(LIST_WIDTH), keep(LIST_WIDTH))} title="Drag to resize the list" /> : null}
				{wide || detail ? (
					<ResizablePanel id="detail" className="flex min-w-0 flex-col" minSize={wide ? DETAIL_MIN : undefined}>
						{detail ?? empty}
					</ResizablePanel>
				) : null}
			</ResizablePanelGroup>
		</div>
	);
}
