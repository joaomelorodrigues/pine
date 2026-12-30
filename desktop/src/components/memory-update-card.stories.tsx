import type { Meta, StoryObj } from "@storybook/react-vite";
import { fn } from "storybook/test";
import type { MemoryUpdate } from "../api.ts";
import { MemoryUpdateCard } from "./memory-update-card.tsx";

const sample: MemoryUpdate = {
	diff: [
		"- Default package manager: npm",
		"+ Personal projects package manager: always pnpm",
		"+ Git: never run git push without explicit confirmation",
	].join("\n"),
	added: 2,
	removed: 1,
	before: "## Preferences\n- Default package manager: npm\n",
	after: "## Preferences\n- Personal projects package manager: always pnpm\n- Git: never run git push without explicit confirmation\n",
	snippetBefore: "- Default package manager: npm",
	snippetAfter: "- Personal projects package manager: always pnpm\n- Git: never run git push without explicit confirmation",
	anchorBefore: "## Preferences",
	state: "applied",
	at: Date.now(),
};

const meta = {
	title: "Components/MemoryUpdateCard",
	component: MemoryUpdateCard,
	parameters: { layout: "padded" },
	decorators: [(Story) => <div className="w-full max-w-2xl"><Story /></div>],
	args: {
		update: sample,
		onEdit: fn(async () => undefined),
		onRevert: fn(async () => undefined),
		onRestore: fn(async () => undefined),
		onOpenFull: fn(),
	},
} satisfies Meta<typeof MemoryUpdateCard>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Default: Story = {};

export const Open: Story = {
	args: { defaultOpen: true },
};

export const Editing: Story = {
	args: { defaultEditing: true },
};

export const Edited: Story = {
	args: { update: { ...sample, state: "edited" } },
};

export const Reverted: Story = {
	args: { update: { ...sample, state: "reverted" } },
};

export const InstructionsFile: Story = {
	args: {
		update: {
			...sample,
			file: "AGENTS.md",
			scope: "workspace",
			diff: [
				"- Always ask before running migrations locally.",
				"+ Run local migrations automatically in dev worktrees; ask only for production.",
			].join("\n"),
			added: 1,
			removed: 1,
		},
	},
};

export const SharedUserProfile: Story = {
	args: {
		update: {
			...sample,
			file: "USER.md",
			scope: "shared",
			diff: "+ **Timezone:** Europe/Berlin",
			added: 1,
			removed: 0,
		},
	},
};
