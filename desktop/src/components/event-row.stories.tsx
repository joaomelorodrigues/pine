import type { Meta, StoryObj } from "@storybook/react-vite";
import { EventRow } from "./event-row.tsx";

const meta = {
	component: EventRow,
	decorators: [(Story) => <div className="mx-auto max-w-[calc(100vw-2rem)] py-7 sm:max-w-xl sm:px-7"><Story /></div>],
} satisfies Meta<typeof EventRow>;
export default meta;

type Story = StoryObj<typeof meta>;

/** A short plain-text event stays on a single flat trace line with no fold toggle. */
export const ShortPlain: Story = {
	args: {
		label: "scans: source/scans/added",
		body: "~/notes/today.md was written",
	},
};

/** A JSON event (like a Snatch Smart Guard alert) summarizes its key fields on one line and expands into Details / JSON. */
export const StructuredJson: Story = {
	args: {
		label: "snatch_alerts: source/snatch_alerts@snatch/message",
		body: JSON.stringify(
			{
				value: {
					flows: [
						{
							id: "flow-65a7b619",
							proc: "figma_agent",
							target: "desktop.figma.com:443",
							ip: "52.222.136.38",
							proto: "tcp",
							count: 3,
							expiresInSec: 21,
							sig: "com.figma.agent",
							parent: "launchd",
							path: "/Users/dev/Library/Application Support/Figma/FigmaAgent.app/Contents/MacOS/figma_agent",
						},
					],
				},
			},
			null,
			2,
		),
		steered: true,
		at: Date.parse("2026-12-09T11:19:47Z"),
	},
};

/** A pine system note (`notify`) folds multiline command output under a concise summary line. */
export const PineNote: Story = {
	args: {
		label: "terminal: ended",
		body: "Command: gh secret set TOKEN\nHow it went: it finished without an error after 2 s (exit code 0).\nThe last lines:\n| ✓ Set Actions secret TOKEN",
		pine: true,
	},
};

/** Quiet pine notice emitted when a live share link is created for the chat. */
export const ChatShared: Story = {
	args: {
		label: "share: chat shared",
		body: "Can chat",
		meta: ["single-use", "24h"],
		pine: true,
	},
};

/** Quiet pine notice emitted when a peer joins a shared chat. */
export const PeerJoined: Story = {
	args: {
		label: "share: peer joined",
		body: "Chrome on Mac",
		meta: ["can chat"],
		pine: true,
	},
};
