import type { Meta, StoryObj } from "@storybook/react-vite";
import type { CanvasDoc, CanvasSessionState } from "../../src/canvas.ts";
import { CanvasSurface, type CanvasTransport } from "./Canvas.tsx";

const actor = { id: "host", name: "Owner", kind: "host" as const };

const DOCS: Record<string, CanvasDoc> = {
	snatch: {
		id: "snatch",
		title: "Snatch — Firewall & Encrypted DNS Guardian",
		version: 12,
		rev: 4,
		updatedAt: 1_767_114_000_000,
		updatedBy: actor,
		errorCount: 0,
		html: "<!doctype html><html><body style=\"margin:0;padding:16px;font-family:system-ui;color:#cbd5e1;background:transparent\"><h3 style=\"margin:0\">Snatch</h3><p style=\"opacity:.7\">Allowed flows: 727.0K · Blocked: 228</p></body></html>",
		state: {},
		errors: [],
		versions: [{ version: 12, at: 1_767_114_000_000, by: "host" }],
	},
	unbroken: {
		id: "unbroken",
		title: "firewall_guardian_live_telemetry_and_dns_rule_inspector_workspace_v2",
		version: 3,
		rev: 1,
		updatedAt: 1_767_113_000_000,
		updatedBy: actor,
		errorCount: 0,
		html: "<!doctype html><html><body style=\"margin:0;padding:16px;font-family:system-ui;color:#cbd5e1;background:transparent\"><h3 style=\"margin:0\">Unbroken title</h3></body></html>",
		state: {},
		errors: [],
		versions: [{ version: 3, at: 1_767_113_000_000, by: "host" }],
	},
	notes: {
		id: "notes",
		title: "Scratchpad",
		version: 1,
		rev: 0,
		updatedAt: 1_767_112_000_000,
		updatedBy: actor,
		errorCount: 0,
		html: "<!doctype html><html><body style=\"margin:0;padding:16px;font-family:system-ui;color:#cbd5e1;background:transparent\"><h3 style=\"margin:0\">Scratchpad</h3></body></html>",
		state: {},
		errors: [],
		versions: [{ version: 1, at: 1_767_112_000_000, by: "host" }],
	},
};

const STATE: CanvasSessionState = {
	open: true,
	activeId: "snatch",
	items: Object.values(DOCS).map(({ html: _h, state: _s, errors: _e, versions: _v, ...item }) => item),
};

const makeTransport = (): CanvasTransport => ({
	mode: "owner",
	readOnly: false,
	me: { id: "host", name: "Owner", color: "#5de4c7", kind: "host", role: "owner" },
	list: async () => ({ state: STATE, cursors: [] }),
	getDoc: async (id) => ({ doc: DOCS[id] ?? DOCS.snatch, cursors: [] }),
	write: async () => ({ doc: DOCS.snatch }),
	deleteCanvas: async () => ({ state: STATE }),
	setOpen: async () => ({ state: STATE }),
	sendCursor: () => {},
});

const meta = {
	title: "Canvas",
	component: CanvasSurface,
	parameters: { layout: "fullscreen" },
} satisfies Meta<typeof CanvasSurface>;
export default meta;

type Story = StoryObj<typeof meta>;

export const LongTitles: Story = {
	decorators: [
		(Story) => (
			<div className="flex h-120 max-w-130 flex-col border-r">
				<Story />
			</div>
		),
	],
	args: {
		transport: makeTransport(),
		externalState: STATE,
		onToggleFullscreen: () => {},
	},
};

export const Narrow: Story = {
	decorators: [
		(Story) => (
			<div className="flex h-120 w-90 max-w-full flex-col border-r">
				<Story />
			</div>
		),
	],
	args: {
		transport: makeTransport(),
		externalState: STATE,
		onToggleFullscreen: () => {},
	},
};
