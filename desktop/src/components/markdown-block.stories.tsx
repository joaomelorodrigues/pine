import type { Meta, StoryObj } from "@storybook/react-vite";
import { Markdown } from "@/markdown";
import { MarkdownBlock } from "./markdown-block.tsx";

const changelog = [
	"## v0.14.0 — 2026-12-09",
	"",
	"### Highlights",
	"",
	"| Feature | PR |",
	"|---|---|",
	"| **Top bar agent picker & search popover** | [#269](https://github.com/pmndrs/pine/pull/269) |",
	"| **Inline chat questionnaires** | [#268](https://github.com/pmndrs/pine/pull/268) |",
	"| **Scoped sidebar search** | [#263](https://github.com/pmndrs/pine/pull/263) |",
	"| **Single-row responsive composer** | [#262](https://github.com/pmndrs/pine/pull/262) |",
	"",
	"- [x] Stock `CodeBlock` frame with zero edits to `components/ui/`",
	"- [ ] Optional Files tab preview in `CodePanel`",
].join("\n");

const longDocument = [
	"# Architecture Overview",
	"",
	"Pine shares a single renderer across desktop, web, and mobile clients built on stock shadcn primitives.",
	"",
	...Array.from({ length: 14 }, (_, i) => `## Section ${i + 1}\n\nParagraph detailing subsystem ${i + 1} with \`inlineCode()\` and **key invariants** kept consistent across views.`),
	"[Source](https://example.org/architecture)",
].join("\n\n");

const nestedFence = [
	"### Nested markdown example",
	"",
	"An inner fenced markdown block stays in plain source mode (depth guard):",
	"",
	"````markdown",
	"# Inner heading",
	"No recursive preview toggle here.",
	"````",
].join("\n");

const meta = {
	title: "Components/MarkdownBlock",
	component: MarkdownBlock,
	args: {
		code: changelog,
		language: "markdown",
		renderPreview: () => <Markdown text={changelog} />,
	},
	parameters: { layout: "padded" },
} satisfies Meta<typeof MarkdownBlock>;
export default meta;
type Story = StoryObj<typeof meta>;

/** Default source view with the Eye toggle ready to switch to rendered preview. */
export const DefaultSource: Story = {};

/** Rendered preview inside the framed `CodeBlock` with Source toggle and raw Copy. */
export const PreviewOpen: Story = {
	args: { defaultPreview: true },
};

/** Fenced markdown with a file title (` ```markdown title="CHANGELOG.md" `). */
export const WithFileTitle: Story = {
	args: { file: "CHANGELOG.md", defaultPreview: true },
};

/** While streaming (`incomplete`), the block stays in source view with the preview toggle hidden. */
export const Streaming: Story = {
	args: { incomplete: true },
};

/** Tall preview caps inline height and reveals stock `CodeBlockFooter` ("Show more"). */
export const LongDocument: Story = {
	args: {
		code: longDocument,
		file: "ARCHITECTURE.md",
		defaultPreview: true,
		renderPreview: () => <Markdown text={longDocument} />,
	},
};

/** Nested markdown fences render cleanly inside preview without recursive preview toggles. */
export const NestedFence: Story = {
	args: {
		code: nestedFence,
		defaultPreview: true,
		renderPreview: () => <Markdown text={nestedFence} />,
	},
};
