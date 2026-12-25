import type { Meta, StoryObj } from "@storybook/react-vite";
import { DiffView, useFileDiff } from "./diff-view.tsx";

const meta = { title: "DiffView", parameters: { layout: "padded" } } satisfies Meta;
export default meta;
type Story = StoryObj<typeof meta>;

const lines = ["export function price(cents: number) {", ...Array.from({ length: 12 }, (_, i) => `\t// step ${i + 1}`), "\tconst total = cents / 100;", "\tconst label = format(total);", "\treturn label;", "}"];
const diff = `@@ -12,5 +12,6 @@\n \t// step 11\n \t// step 12\n-\tconst total = cents;\n+\tconst total = cents / 100;\n+\tconst label = format(total);\n \treturn label;\n }\n`;

function Shown({ split, content }: { split?: boolean; content?: string }) {
	const read = useFileDiff("price.ts", diff, content);
	return read ? <DiffView diff={read} split={split} /> : null;
}

/** Line numbers, the language's colors, the changed words set off, and the unchanged lines behind a row that shows them. */
export const Unified: Story = { render: () => <Shown content={lines.join("\n")} /> };
export const SideBySide: Story = { render: () => <Shown split content={lines.join("\n")} /> };
/** The file is not at hand (deleted, too large): the unchanged lines are counted and cannot be shown. */
export const WithoutTheFile: Story = { render: () => <Shown /> };
