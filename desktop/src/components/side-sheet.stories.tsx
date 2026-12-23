import type { Meta, StoryObj } from "@storybook/react-vite";
import { useState } from "react";
import { GlobeIcon, XIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { AttentionDrawer } from "../Attention.tsx";
import { store } from "../model.ts";
import { SideSheet } from "./side-sheet.tsx";

// A pane of the window: a card in a group of the layout where the window has room, a sheet over the tab in front where it has none.
const meta = {
	title: "Components/SideSheet",
	component: SideSheet,
	args: {
		slot: "story-panel",
		title: "Browser",
		sheet: false,
		barClassName: "pl-3 text-sm font-medium",
		onClose: () => {},
		bar: (
			<>
				<GlobeIcon className="size-3.5 text-muted-foreground" />
				<span className="min-w-0 flex-1 truncate">Browser</span>
			</>
		),
		children: <p className="p-3 text-sm text-muted-foreground">What the panel shows.</p>,
	},
	parameters: { layout: "fullscreen" },
} satisfies Meta<typeof SideSheet>;
export default meta;
type Story = StoryObj<typeof meta>;

/** The docked group takes up to 480px. Close the panel, then reopen it with the button. */
export const Card: Story = {
	render: (args) => {
		const [state, setState] = useState<"initial" | "closed" | "reopened">("initial");
		const close = () => {
			args.onClose();
			setState("closed");
		};
		const bar = (
			<>
				{args.bar}
				<Button variant="ghost" size="icon-xs" aria-label="Close the browser" autoFocus={state === "reopened"} onClick={close}><XIcon /></Button>
			</>
		);
		return (
			<div className="flex h-96 max-w-120 p-1.5">
				{state === "closed"
					? <Button variant="outline" autoFocus onClick={() => setState("reopened")}>Reopen browser</Button>
					: <SideSheet {...args} onClose={close} bar={bar} />}
			</div>
		);
	},
};

/** Attention at the sheet’s width limit. Close it with Escape or the button, then reopen it with the bell. */
export const Sheet: Story = {
	args: { sheet: true },
	beforeEach: () => {
		const { attentionOpen, attentionFocus } = store;
		store.attentionOpen = true;
		return () => void Object.assign(store, { attentionOpen, attentionFocus });
	},
	render: ({ sheet }) => (
		<div className="flex h-12 items-center justify-end px-2">
			<Button variant="ghost" size="sm" onClick={() => store.toggleAttention()}>Attention</Button>
			<AttentionDrawer sheet={sheet} />
		</div>
	),
};
