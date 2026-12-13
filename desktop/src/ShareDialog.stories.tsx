import type { Meta, StoryObj } from "@storybook/react-vite";
import { fn } from "storybook/test";
import type { AgentInfo } from "./api.ts";
import { ShareDialog, type ShareConversationOption } from "./ShareDialog.tsx";

const AGENTS: AgentInfo[] = [
	{ id: "main", main: true, workspace: "/Users/owner/.pine/agents/main/workspace", description: "General assistant", model: "claude-sonnet", mode: "auto", thinking: "medium", delegates: [] },
	{ id: "dev", main: false, workspace: "/Users/owner/.pine/agents/dev/workspace", description: "Coding agent", model: "claude-sonnet", mode: "auto", thinking: "medium", delegates: [], color: "#3b82f6" },
	{ id: "finance", main: false, workspace: "/Users/owner/.pine/agents/finance/workspace", description: "Personal finances", model: "claude-sonnet", mode: "safe", thinking: "low", delegates: [], color: "#10b981" },
];

const CONVERSATIONS: ShareConversationOption[] = [
	{ agent: "dev", session: "mobile-share", title: "Mobile share sheet", folder: "/Users/owner/code/pine", last: 1_700_000_300_000, current: true },
	{ agent: "main", session: "main", title: "Daily notes", last: 1_700_000_200_000 },
	{ agent: "finance", session: "pea-2026", title: "PEA rebalancing", last: 1_700_000_100_000 },
];

const meta: Meta<typeof ShareDialog> = {
	title: "Mobile/ShareDialog",
	component: ShareDialog,
	args: {
		agents: AGENTS,
		conversations: CONVERSATIONS,
		activeAgent: "dev",
		onPick: fn(),
		onCancel: fn(),
	},
};
export default meta;

export const TextAndLink: StoryObj<typeof ShareDialog> = {
	args: {
		share: {
			id: "share-1",
			text: "US men try to drive across America for free by fueling their car with deep fryer oil https://share.google/example",
		},
	},
};

const SAMPLE_PREVIEW =
	"data:image/svg+xml;utf8," +
	encodeURIComponent(
		'<svg xmlns="http://www.w3.org/2000/svg" width="64" height="64"><rect width="64" height="64" fill="#1e293b"/><circle cx="24" cy="24" r="8" fill="#38bdf8"/><path d="M8 54 L26 34 L40 46 L50 38 L58 54 Z" fill="#10b981"/></svg>',
	);

export const Screenshot: StoryObj<typeof ShareDialog> = {
	args: {
		previewUrl: SAMPLE_PREVIEW,
		share: {
			id: "share-2",
			files: [{ id: "f0", name: "Screenshot_20261211-151547.png", mime: "image/png", size: 842_120 }],
		},
	},
};

export const LongFilename: StoryObj<typeof ShareDialog> = {
	args: {
		previewUrl: SAMPLE_PREVIEW,
		share: { id: "long", files: [{ id: "f0", name: `${"summer_station_data".repeat(6)}.png`, mime: "image/png", size: 1600 }] },
	},
};

export const MultipleFilesBusy: StoryObj<typeof ShareDialog> = {
	args: {
		busy: true,
		share: {
			id: "share-3",
			text: "Receipts from this week",
			files: [
				{ id: "f0", name: "receipt-1.jpg", mime: "image/jpeg", size: 1_240_000 },
				{ id: "f1", name: "receipt-2.jpg", mime: "image/jpeg", size: 980_000 },
				{ id: "f2", name: "invoice.pdf", mime: "application/pdf", size: 320_000 },
			],
		},
	},
};
