import type { Meta, StoryObj } from "@storybook/react-vite";
import { type ComponentProps, type RefObject, useRef, useState } from "react";
import { expect, fn, waitFor, within } from "storybook/test";
import { useResizeObserver } from "usehooks-ts";
import { PanelLeftIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { SidebarProvider } from "@/components/ui/sidebar";
import type { Standing } from "../standing.ts";
import { ActivityRow as Row, type CallingAgent } from "./activity-row.tsx";

const calling = (list: Array<[string, Standing, string?]>) => list.map(([id, standing, color]) => ({ agent: { id, color }, standing }));

/** Twelve agents call: waits (`!`), failed (`×`), unread (green), working (grey), and queued — unsorted to prove priority wins. */
const TWELVE = calling([
	["scout", "working", "#e0805a"],
	["home", "queued"],
	["news", "unread"],
	["finance", "waits", "#7a6ff0"],
	["coder", "working", "#3aa675"],
	["notes", "failed"],
	["mail", "waits"],
	["photos", "unread", "#c0508a"],
	["books", "working"],
	["calendar", "failed", "#4c8bf5"],
	["web", "working", "#d4a72c"],
	["ops", "working"],
]);

const meta = {
	title: "Components/ActivityRow",
	component: Row,
	parameters: { layout: "centered" },
	args: {
		calling: calling([
			["scout", "working", "#e0805a"],
			["finance", "waits", "#7a6ff0"],
		]),
		onOpen: fn(),
		onClearUnread: fn(),
	},
	render: (args) => (
		<SidebarProvider className="min-h-0 w-64 flex-col p-2">
			<Row {...args} />
		</SidebarProvider>
	),
} satisfies Meta<typeof Row>;
export default meta;
type Story = StoryObj<typeof meta>;

/** Wide enough for all active agents unstacked: spaced side by side, `!` first, each directly clickable with no popover. */
export const ActivityRowUnstacked: Story = {
	args: {
		calling: calling([
			["scout", "working", "#e0805a"],
			["news", "unread", "#3aa675"],
			["finance", "waits", "#7a6ff0"],
		]),
		availableWidth: 160,
	},
	play: async ({ canvasElement, userEvent, args }) => {
		const row = canvasElement.querySelector<HTMLElement>("[data-slot=activity-row]")!;
		await expect(row).toHaveAttribute("data-activity-layout", "unstacked");
		const avatars = [...row.querySelectorAll<HTMLElement>("[data-activity]")];
		await expect(avatars.map((el) => [el.getAttribute("data-activity"), el.getAttribute("data-standing")])).toEqual([
			["finance", "waits"],
			["news", "unread"],
			["scout", "working"],
		]);
		await userEvent.click(avatars[1]);
		await expect(args.onOpen).toHaveBeenCalledWith("news");
		await expect(document.querySelector("[data-slot=activity-popover]")).toBeNull();
	},
};

/** Tighter space where all icons still fit stacked (no `+N`): overlapped with `!` on top, each still opens its agent directly. */
export const ActivityRow: Story = {
	args: { availableWidth: 56 },
	play: async ({ canvasElement, userEvent, args }) => {
		const row = canvasElement.querySelector<HTMLElement>("[data-slot=activity-row]")!;
		await expect(row).toHaveAttribute("data-activity-layout", "stacked");
		const avatars = [...row.querySelectorAll<HTMLElement>("[data-activity]")];
		await expect(avatars.map((el) => [el.getAttribute("data-activity"), el.getAttribute("data-standing")])).toEqual([
			["finance", "waits"],
			["scout", "working"],
		]);
		await userEvent.click(avatars[0]);
		await expect(args.onOpen).toHaveBeenCalledWith("finance");
		await expect(document.querySelector("[data-slot=activity-popover]")).toBeNull();
	},
};

/** More agents call than fit: stacked preview + `+N`, clicking opens the Activity grid popover with `! > failed > unread > working > queued` and a one-click Clear new action. */
export const ActivityRowOverflow: Story = {
	args: { calling: TWELVE, availableWidth: 72 },
	render: (args) => <OverflowInteractive {...args} />,
	play: async ({ canvasElement, userEvent, args }) => {
		const trigger = await waitFor(() => canvasElement.querySelector<HTMLElement>("[data-activity-more]")!);
		await expect(trigger).toHaveAttribute("data-activity-layout", "overflow");
		await expect(Number(trigger.getAttribute("data-activity-more"))).toBe(TWELVE.length - 2);
		await expect(trigger).toHaveAttribute("data-standing", "waits");
		const preview = [...trigger.querySelectorAll<HTMLElement>("[data-activity]")].map((el) => el.getAttribute("data-activity"));
		await expect(preview).toEqual(["finance", "mail"]);
		await userEvent.click(trigger);
		const popover = await waitFor(() => document.querySelector<HTMLElement>("[data-slot=activity-popover]")!);
		const items = [...popover.querySelectorAll<HTMLElement>("[data-activity-item]")];
		await expect(items).toHaveLength(TWELVE.length);
		await expect(items.map((el) => el.getAttribute("data-standing"))).toEqual([
			"waits",
			"waits",
			"failed",
			"failed",
			"unread",
			"unread",
			"working",
			"working",
			"working",
			"working",
			"working",
			"queued",
		]);
		const clearBtn = within(popover).getByRole("button", { name: "Clear 2 new answers" });
		await userEvent.click(clearBtn);
		await expect(args.onClearUnread).toHaveBeenCalledTimes(1);
		await waitFor(() => expect(popover.querySelectorAll("[data-activity-item]")).toHaveLength(TWELVE.length - 2));
		await expect(popover.querySelector("[data-action=clear-unread]")).toBeNull();
		await userEvent.click(within(popover).getByRole("button", { name: /finance · needs you/ }));
		await expect(args.onOpen).toHaveBeenCalledWith("finance");
	},
};

export const SharedNames: Story = {
	args: {
		calling: [...calling([["regional-planning-east", "waits"], ["regional-planning-west", "waits"]]), ...TWELVE],
		availableWidth: 72,
	},
};

function OverflowInteractive(args: ComponentProps<typeof Row>) {
	const [list, setList] = useState(args.calling);
	return (
		<SidebarProvider className="min-h-0 w-64 flex-col p-2">
			<Row
				{...args}
				calling={list}
				onClearUnread={() => {
					args.onClearUnread?.();
					setList((prev) => prev.filter((c) => c.standing !== "unread"));
				}}
			/>
		</SidebarProvider>
	);
}

/** Mixed multi-state agents: cycling top-right attention ticker (`!` → `×` → count), bottom-right working dot, and bottom-left draft badge. */
export const ActivityRowMixedStates: Story = {
	args: {
		calling: [
			{ agent: { id: "dev", color: "#d9534f" }, standing: "waits", status: { waits: 1, failed: 1, unread: 2, working: 1, queued: 0, draft: 1, background: 0 } },
			{ agent: { id: "scout", color: "#e0805a" }, standing: "unread", status: { waits: 0, failed: 0, unread: 3, working: 1, queued: 0, draft: 0, background: 0 } },
			{ agent: { id: "notes", color: "#4a7fd9" }, standing: "failed", status: { waits: 0, failed: 2, unread: 1, working: 0, queued: 1, draft: 1, background: 0 } },
			{ agent: { id: "sec", color: "#3e7b6e" }, standing: "draft", status: { waits: 0, failed: 0, unread: 0, working: 0, queued: 0, draft: 2, background: 0 } },
		],
		availableWidth: 200,
	},
};

/** Nobody calls: nothing is drawn. */
export const ActivityRowQuiet: Story = { args: { calling: [] } };

/** Nobody calls, then twelve agents do: the stacked trigger comes up with `!` on top and `+10`. */
export const ActivityRowComesUp: Story = {
	render: (args) => <ComesUp onOpen={args.onOpen} />,
	play: async ({ canvasElement, userEvent, canvas }) => {
		await expect(canvasElement.querySelector("[data-slot=activity-row]")).toBeNull();
		await userEvent.click(canvas.getByRole("button", { name: "Twelve agents call" }));
		const trigger = await waitFor(() => canvasElement.querySelector<HTMLElement>("[data-activity-more]")!);
		await expect(Number(trigger.getAttribute("data-activity-more"))).toBe(10);
		await expect(trigger.querySelector("[data-activity=finance]")).toHaveAttribute("data-standing", "waits");
	},
};

function ComesUp({ onOpen }: { onOpen: (id: string) => void }) {
	const [list, setList] = useState<typeof TWELVE>([]);
	return (
		<SidebarProvider className="min-h-0 w-64 flex-col gap-2 p-2">
			<Button variant="outline" onClick={() => setList(TWELVE)}>Twelve agents call</Button>
			<Row calling={list} onOpen={onOpen} availableWidth={72} />
		</SidebarProvider>
	);
}

const VARIATION_ROWS: Array<{ label: string; scope: string[]; calling: CallingAgent[] }> = [
	{ label: "No activity", scope: [], calling: [] },
	{ label: "1 active (!)", scope: [], calling: calling([["finance", "waits", "#7a6ff0"]]) },
	{ label: "2 active (!, green)", scope: [], calling: calling([["finance", "waits", "#7a6ff0"], ["dev", "unread", "#3aa675"]]) },
	{
		label: "4 active (!, ×, green, grey)",
		scope: [],
		calling: calling([
			["finance", "waits", "#7a6ff0"],
			["notes", "failed", "#e05a5a"],
			["dev", "unread", "#3aa675"],
			["scout", "working", "#e0805a"],
		]),
	},
	{ label: "12 active (overflow)", scope: [], calling: TWELVE },
	{
		label: "3 picked + 5 active",
		scope: ["dev", "finance", "scout"],
		calling: calling([
			["finance", "waits", "#7a6ff0"],
			["dev", "unread", "#3aa675"],
			["scout", "working", "#e0805a"],
			["mail", "working", "#d4a72c"],
			["coder", "queued", "#4c8bf5"],
		]),
	},
];

const VARIATION_WIDTHS = [240, 280, 340, 420] as const;

function TopBarPreview({ width, list, onOpen }: { width: number; scope: string[]; list: CallingAgent[]; onOpen: (id: string) => void }) {
	const box = useRef<HTMLDivElement>(null);
	const { width: avail } = useResizeObserver({ ref: box as RefObject<HTMLDivElement> });
	return (
		<div
			className="relative flex h-12 shrink-0 items-center gap-0.5 rounded-lg border border-sidebar-border bg-sidebar pt-2.5 pr-2 pb-1.5"
			style={{ width, paddingLeft: 76 }}
		>
			<div aria-hidden className="pointer-events-none absolute top-5 left-4 flex items-center gap-2">
				<span className="size-3 rounded-full bg-destructive/75" />
				<span className="size-3 rounded-full bg-warn/75" />
				<span className="size-3 rounded-full bg-primary/75" />
			</div>
			<div ref={box} className="flex min-w-0 flex-1 items-center justify-end">
				<Row sidebarHint="below" calling={list} onOpen={onOpen} availableWidth={avail} />
			</div>
			<Button variant="ghost" size="icon-sm" className="flex-none" aria-label="Hide the sidebar">
				<PanelLeftIcon />
			</Button>
		</div>
	);
}

/** Compare activity at four sidebar widths. Keep each preview at its labeled width. */
export const ActivityVariations: Story = {
	parameters: { layout: "fullscreen" },
	render: (args) => (
		<SidebarProvider className="h-dvh min-h-0 overflow-y-auto bg-background p-2 text-sm sm:p-4">
			<div className="grid min-w-0 flex-1 grid-cols-[repeat(auto-fit,minmax(min(100%,38rem),1fr))] content-start gap-6">
				{VARIATION_WIDTHS.map((width) => (
					<section key={width} className="@container flex min-w-0 flex-col gap-2">
						<h2 className="text-xs font-medium text-muted-foreground tabular-nums">{width}px {width === 240 ? "(min)" : width === 280 ? "(default)" : ""}</h2>
						<div className="flex flex-row-reverse overflow-x-auto">
							<div className="flex min-w-full flex-none flex-col gap-2">
								{VARIATION_ROWS.map((r) => (
									<div key={r.label} className="flex flex-col gap-1 @min-[38rem]:flex-row @min-[38rem]:items-center @min-[38rem]:gap-4">
										<div className="sticky left-0 w-fit text-xs text-muted-foreground @min-[38rem]:w-40">{r.label}</div>
										<TopBarPreview width={width} scope={r.scope} list={r.calling} onOpen={args.onOpen} />
									</div>
								))}
							</div>
						</div>
					</section>
				))}
			</div>
		</SidebarProvider>
	),
};
