import type { Meta, StoryObj } from "@storybook/react-vite";
import { fn } from "storybook/test";
import { PageMenu } from "./page-menu.tsx";

const meta = { title: "Components/PageMenu", component: PageMenu } satisfies Meta<typeof PageMenu>;
export default meta;
type Story = StoryObj<typeof meta>;

export const Conversation: Story = {
	args: {
		at: { x: 48, y: 48 },
		onDone: fn(),
		items: [
			{ id: "open", label: "Open" },
			{ id: "branch", label: "Branch" },
			{ id: "rename", label: "Rename…" },
			{
				id: "zone",
				label: "Move to Zone",
				items: [
					{ id: "z:work", label: "Work" },
					{ id: "z:personal", label: "Personal" },
					{ id: "z:sep-builtin", label: "", separator: true },
					{ id: "z:pin", label: "Pinned", warn: true },
					{ id: "z:archive", label: "Archive", positive: true },
					{ id: "z:sep", label: "", separator: true },
					{ id: "z:new", label: "New Zone…" },
				],
			},
			{ id: "sep", label: "", separator: true },
			{ id: "pin", label: "Pin", warn: true },
			{ id: "archive", label: "Archive", positive: true },
			{ id: "remove", label: "Remove…", danger: true },
		],
	},
};

const folder = "station_accessibility_annual_platform_capacity_study_comparison_sheet_export";

export const LongNames: Story = {
	args: {
		at: { x: 48, y: 48 },
		onDone: fn(),
		items: [
			{ id: "copy", label: `Copy path to ${folder}`, keys: "⌥⌘C" },
			{ id: "zone", label: "Move to Zone", items: [{ id: "z:work", label: "Work", checked: false }, { id: "z:archive", label: folder, checked: true }] },
		],
	},
};

export const Choices: Story = {
	args: {
		at: { x: 48, y: 48 },
		onDone: fn(),
		items: [
			{ id: "new", label: "New conversation with scout" },
			{ id: "folder", label: "Open a Folder…" },
			{ id: "sep0", label: "", separator: true },
			{ id: "recent", label: "Sort by Last Used", checked: true },
			{ id: "name", label: "Sort by Name", checked: false },
			{ id: "sep", label: "", separator: true },
			{ id: "remove", label: "Remove scout…", enabled: false },
		],
	},
};
