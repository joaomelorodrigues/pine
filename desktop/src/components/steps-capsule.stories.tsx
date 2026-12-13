import type { Meta, StoryObj } from "@storybook/react-vite";
import { StepsCapsule, type StepItem } from "./steps-capsule";

const ACTIVE_STEPS: StepItem[] = [
	{ text: "PR #366 + PR #377 republished + upstream PRs (dotagents #14)", status: "done" },
	{ text: "PR #376 rendered, verified and republished in place (c526aa7)", status: "done" },
	{ text: "Single gallery gist created (eb686167) + background rules", status: "done" },
	{ text: "Produce and publish PR #379, #383 and #382 reels", status: "in_progress" },
	{ text: "Final audit + cleanup pass across all files and runs", status: "pending" },
];

const ALL_DONE: StepItem[] = ACTIVE_STEPS.map((s) => ({ ...s, status: "done" }));

function HeaderFrame({ width, items, live, defaultOpen }: { width: string; items: readonly StepItem[]; live: boolean; defaultOpen?: boolean }) {
	return (
		<div className="@container flex h-10 max-w-[calc(100vw-2rem)] items-center gap-2 rounded-lg border bg-background px-2 text-xs" style={{ width }}>
			<span className="min-w-0 flex-1 truncate px-2 text-foreground">main social</span>
			<div className="flex max-w-2/3 shrink-0 items-center gap-1">
				<StepsCapsule items={items} live={live} defaultOpen={defaultOpen} />
				<span className="shrink-0 px-2 text-muted-foreground tabular-nums"><span className="hidden @3xl:inline">176k · </span>17%</span>
			</div>
		</div>
	);
}

const meta: Meta<typeof StepsCapsule> = {
	title: "Components/StepsCapsule",
	component: StepsCapsule,
	parameters: { layout: "centered" },
};

export default meta;
type Story = StoryObj<typeof StepsCapsule>;

export const InProgress: Story = {
	render: () => <HeaderFrame width="720px" items={ACTIVE_STEPS} live />,
};

/** The pinned trigger stays marked when the pointer leaves the checklist. */
export const PopoverOpen: Story = {
	render: () => (
		<div className="pb-64">
			<HeaderFrame width="720px" items={ACTIVE_STEPS} live defaultOpen />
		</div>
	),
};

export const LongChecklist: Story = {
	render: () => (
		<div className="pb-96">
			<HeaderFrame
				width="340px"
				live={false}
				defaultOpen
				items={Array.from({ length: 21 }, (_, i) => ({
					text: i === 14 ? "Check the count on platform 15 against the station log before publishing the report." : `Count the passengers on platform ${i + 1}.`,
					status: i < 14 ? "done" : i === 14 ? "in_progress" : "pending",
				}))}
			/>
		</div>
	),
};

export const Paused: Story = {
	render: () => <HeaderFrame width="720px" items={ACTIVE_STEPS} live={false} />,
};

export const AllDone: Story = {
	render: () => <HeaderFrame width="720px" items={ALL_DONE} live={false} />,
};

export const MobileNarrow: Story = {
	render: () => <HeaderFrame width="340px" items={ACTIVE_STEPS} live />,
};
