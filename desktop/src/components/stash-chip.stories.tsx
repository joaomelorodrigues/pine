import type { Meta, StoryObj } from "@storybook/react-vite";
import { StashChip } from "./stash-chip";

const meta = { component: StashChip, args: { onRestore: () => {}, onRemove: () => {} } } satisfies Meta<typeof StashChip>;
export default meta;
type Story = StoryObj<typeof meta>;

export const Text: Story = { args: { stash: { id: 1, at: Date.now() - 3 * 3_600_000, draft: "Draft the reply to Northwind", attachments: [], quotes: [], references: [] } } };

export const LongDraft: Story = {
	args: {
		swaps: true,
		stash: { id: 3, at: Date.now(), draft: Array.from({ length: 20 }, (_, i) => `${i + 1}. Northwind-${"202603".repeat(8)}`).join("\n"), attachments: [], quotes: [], references: [] },
	},
};

export const WithQuotesAndFiles: Story = {
	args: {
		swaps: true,
		stash: { id: 2, at: Date.now() - 4 * 60_000, draft: "Rename the invoice folders by month, then archive the ones from last year", attachments: [{ name: "screenshot.png", size: 84_200, data: "" }], quotes: [{ id: 3, tab: "main:main", source: { task: 1, part: "answer" }, text: "Folders are named by client today." }], references: [] },
	},
};
