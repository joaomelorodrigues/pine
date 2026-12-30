import type { Meta, StoryObj } from "@storybook/react-vite";
import { ArrowUpRightIcon, ChevronDownIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { dedentDiffHunks } from "@/lib/diff-lines";
import { DiffBlock } from "./diff-block.tsx";

const sample = [
	"diff --git a/src/util.ts b/src/util.ts",
	"index f1718749..92e4f246 100644",
	"--- a/src/util.ts",
	"+++ b/src/util.ts",
	"@@ -4,7 +4,12 @@ import fs from \"node:fs\";",
	" import os from \"node:os\";",
	" import path from \"node:path\";",
	" ",
	"-export const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));",
	"+export const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, Math.max(0, ms)));",
	"+",
	"+/** Clamp a number to the inclusive `[min, max]` range. */",
	"+export function clamp(value: number, min: number, max: number): number {",
	"+\treturn Math.min(max, Math.max(min, value));",
	"+}",
	" ",
	" export function expandHome(p: string): string {",
	"\\ No newline at end of file",
].join("\n");

// Unified diff block shared by the Changes panel (floating copy button) and markdown answers (header with title).
const meta = {
	title: "Components/DiffBlock",
	component: DiffBlock,
	args: { text: sample },
	parameters: { layout: "padded" },
} satisfies Meta<typeof DiffBlock>;
export default meta;
type Story = StoryObj<typeof meta>;

/** As drawn in the Changes panel: floating copy button on hover/focus, no header. */
export const ChangesPanel: Story = {};

/** As drawn in a chat markdown ```diff block: header with language and copy button. */
export const MarkdownDiff: Story = { args: { language: "diff" } };

/** As drawn in a chat markdown block with a file title: ```diff title="src/util.ts". */
export const WithFileTitle: Story = { args: { language: "diff", file: "src/util.ts" } };

const compactSample = dedentDiffHunks(
	[
		'-\t\t\tout.push({ agent: tab.agent, session: tab.session, who: item.t === "user" ? "you" : tab.agent });',
		'+\t\t\tout.push({ agent: tab.agent, session: tab.session, who: item.t === "user" ? "owner" : tab.agent });',
		"@@ ... @@",
		'-export type Picker = { title: string; loading?: boolean; items: Array<{ value: string; label: string; about?: string; tone?: Tone; /** Not shown: more it is found by in the search (`narrow`). */ words?: string }>; current?: string; done: (value: string | undefined) => void; placeholder?: string; free?: boolean };',
		'+export type Picker = { title: string; loading?: boolean; items: Array<{ value: string; label: string; about?: string; tone?: Tone; /** Model ref (`provider/model`) to render its brand icon in the row. */ model?: string; words?: string }>; current?: string; done: (value: string | undefined) => void; placeholder?: string; free?: boolean };',
		"@@ ... @@",
		'-\t\t\tconst elapsed = useElapsed(standing === "working" ? s.workingSince(agent, c.session) : undefined);',
		"+\t\t\tconst elapsed = useElapsed(",
		'+\t\t\t\tstanding === "working"',
		"+\t\t\t\t\t? s.workingSince(agent, c.session)",
		'+\t\t\t\t\t: standing === "background"',
		"@@ ... @@",
		'-\t\t\tconst url = buildEndpoint(base, "/v1/items", { limit: 20, offset: 0, page: 1, meta: true });',
		'+\t\t\tconst url = buildEndpoint(base, "/v2/items", { limit: 20, offset: 0, page: 1, meta: false });',
		"@@ ... @@",
		'-\t\t\t\t\t\t{ value: "fireworks/accounts/my-company/routers/deepseek-v4-instruct-turbo", label: "fireworks/accounts/my-company/routers/deepseek-v4-instruct-turbo" },',
		'+\t\t\t\t\t\t{ value: "mock/m", label: "mock/m", model: "mock/m" },',
	].join("\n"),
);

/** As drawn inline under a live `edit` tool call inside `Work`: dedented, single-line ellipsis, no copy button. */
export const CompactToolPreview: Story = {
	decorators: [(Story) => <div className="w-full max-w-xl"><Story /></div>],
	args: {
		text: compactSample,
		size: "sm",
		hideActions: true,
		truncateLines: true,
		footer: (
			<>
				<Button variant="ghost" size="xs" className="text-muted-foreground">
					<ChevronDownIcon data-icon="inline-start" />
					+9 more lines
				</Button>
				<Button variant="ghost" size="xs" className="ms-auto text-muted-foreground">
					Open in Code
					<ArrowUpRightIcon data-icon="inline-end" />
				</Button>
			</>
		),
	},
};
