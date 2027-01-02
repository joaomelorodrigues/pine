import { useState } from "react";
import type { Meta, StoryObj } from "@storybook/react-vite";
import { Tree, TreeItem } from "@ui-sdk/react/tree";
import { Badge } from "@/components/ui/badge";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { ArtifactsPanel, formatArtifactBytes } from "./ArtifactsView.tsx";
import { ChangeRow, ChangesGitDetail, DirRow, type FileSource, FileView, Running, SUB } from "./CodePanel.tsx";
import type { Conversation, ConversationArtifactMeta, GitBrief } from "./api.ts";
import { LISTBOX, TREE_ITEM } from "./lists.tsx";
import { store, Tab } from "./model.ts";

// The rows of the code panel: a changed file in Changes and Last turn, and a row of the file tree.
const meta = {
	title: "CodePanel",
	parameters: { layout: "padded" },
} satisfies Meta;
export default meta;
type Story = StoryObj<typeof meta>;

export const ChangeRowDefault: Story = {
	render: () => (
		<Tree aria-label="Changed files" className="outline-none">
			<TreeItem value="src/model.ts" label="src/model.ts" className={TREE_ITEM}><ChangeRow flat c={{ path: "src/model.ts", status: "M", added: 12, removed: 3 }} /></TreeItem>
			<TreeItem value="README.md" label="README.md" className={TREE_ITEM}><ChangeRow flat c={{ path: "README.md", status: "?", added: 40, removed: 0 }} /></TreeItem>
		</Tree>
	),
};

/** While the list loads: rows of its shape, from stock Skeleton blocks. */
export const ChangeRowSkeleton: Story = { render: () => <div className="flex flex-col">{[0, 1, 2].map((i) => <ChangeRow key={i} skeleton />)}</div> };

export const DirRowDefault: Story = {
	render: () => (
		<Tree aria-label="Files" className="outline-none">
			<TreeItem value="src" label="src" branch className={TREE_ITEM}><DirRow name="src" dir size={0} depth={0} open /></TreeItem>
			<TreeItem value="src/main.ts" label="main.ts" className={TREE_ITEM}><DirRow name="main.ts" dir={false} size={2048} depth={1} git={{ tone: "text-changed", letter: "M" }} /></TreeItem>
		</Tree>
	),
};

/** While a folder is read: rows of its shape, at its depth. */
export const DirRowSkeleton: Story = { render: () => <div className="flex flex-col">{[0, 1, 2].map((i) => <DirRow key={i} depth={1} skeleton />)}</div> };

/** A 240px preview with a long path. Pick the filename to read the full path. */
export const NarrowEditor: Story = {
	render: () => {
		let text = "# Morning counts by station\n\nNorth Quay had 38 passengers. River Road had 15.";
		const source: FileSource = {
			edits: new Map(), tick: 0, fill: true,
			read: async () => ({ text, size: text.length, binary: false, truncated: false }),
			write: async (_, next) => { text = next; },
			media: () => "", saved: () => {},
		};
		return (
			<div className="flex h-96 w-60 max-w-full flex-col text-sm">
				<FileView file="agents/scout/workspace/northbound-boardings-and-alightings-by-station.md" source={source} at="story" />
			</div>
		);
	},
};

const STACK_REPO = "/home/me/code/pine";
const STACK_CONVS: Conversation[] = [
	{ session: "wt-1", tasks: 2, last: Date.now() - 3600_000, pinned: false, open: false, folder: STACK_REPO, repo: true, worktree: { branch: "pine/sidebar-chips", base: "next", path: `${STACK_REPO}/.pine/worktrees/wt-1`, repo: STACK_REPO } },
	{ session: "wt-2", tasks: 3, last: Date.now() - 1200_000, pinned: false, open: false, folder: STACK_REPO, repo: true, worktree: { branch: "pine/github-pr-ci", base: "pine/sidebar-chips", path: `${STACK_REPO}/.pine/worktrees/wt-2`, repo: STACK_REPO } },
	{ session: "wt-3", tasks: 1, last: Date.now() - 300_000, pinned: false, open: false, folder: STACK_REPO, repo: true, worktree: { branch: "pine/multi-repo", base: "pine/github-pr-ci", path: `${STACK_REPO}/.pine/worktrees/wt-3`, repo: STACK_REPO } },
];
const STACK_GIT: [string, GitBrief][] = [
	["dev:wt-1", { branch: "pine/sidebar-chips", base: "next", ahead: 1, behind: 0, dirty: 0, added: 184, removed: 42, pr: { number: 185, state: "merged", url: "https://github.com/pmndre/pine/pull/185", title: "Unify sidebar git chips & total worktree diffs", base: "next", ci: "pass" }, stack: { index: 1, size: 3, root: "next", parent: "next" } }],
	["dev:wt-2", { branch: "pine/github-pr-ci", base: "pine/sidebar-chips", ahead: 2, behind: 0, dirty: 1, added: 312, removed: 28, pr: { number: 186, state: "open", url: "https://github.com/pmndre/pine/pull/186", title: "Show GitHub PR/CI status and branch stacks", base: "pine/sidebar-chips", ci: "pass" }, stack: { index: 2, size: 3, root: "next", parent: "pine/sidebar-chips" } }],
	["dev:wt-3", { branch: "pine/multi-repo", base: "pine/github-pr-ci", ahead: 1, behind: 0, dirty: 2, added: 64, removed: 9, pr: { number: 187, state: "draft", url: "https://github.com/pmndre/pine/pull/187", title: "Secondary multi-repo workspace tracking", base: "pine/github-pr-ci", ci: "pending" }, stack: { index: 3, size: 3, root: "next", parent: "pine/github-pr-ci" } }],
];

/** PR & CI summary card with collapsible branch stack shown at the top of CodePanel > Changes. */
export const ChangesPrAndStack: Story = {
	beforeEach: () => {
		const { conversations, gitWorktrees } = store;
		store.conversations = new Map([["dev", STACK_CONVS]]);
		store.gitWorktrees = new Map(STACK_GIT);
		return () => void Object.assign(store, { conversations, gitWorktrees });
	},
	render: () => (
		<div className="w-[340px] max-w-full rounded-lg border border-line bg-surface">
			<ChangesGitDetail git={STACK_GIT[1][1]} repo={STACK_REPO} />
			<Tree aria-label="Changed files" className="outline-none">
				<TreeItem value="src/github.ts" label="src/github.ts" className={TREE_ITEM}><ChangeRow flat c={{ path: "src/github.ts", status: "?", added: 298, removed: 0 }} /></TreeItem>
				<TreeItem value="desktop/src/sidebar/git.tsx" label="desktop/src/sidebar/git.tsx" className={TREE_ITEM}><ChangeRow flat c={{ path: "desktop/src/sidebar/git.tsx", status: "M", added: 86, removed: 18 }} /></TreeItem>
				<TreeItem value="desktop/src/CodePanel.tsx" label="desktop/src/CodePanel.tsx" className={TREE_ITEM}><ChangeRow flat c={{ path: "desktop/src/CodePanel.tsx", status: "M", added: 154, removed: 10 }} /></TreeItem>
			</Tree>
		</div>
	),
};

/** All four pull request states (`open`, `merged`, `closed`, `draft`) with GitHub-aligned tones. */
export const ChangesPrStates: Story = {
	render: () => (
		<div className="flex w-[340px] max-w-full flex-col rounded-lg border border-line bg-surface">
			<ChangesGitDetail git={{ branch: "pine/open", base: "next", ahead: 1, behind: 0, dirty: 0, pr: { number: 219, state: "open", url: "https://github.com/pmndre/pine/pull/219", title: "Open pull request", base: "next", ci: "pass" } }} />
			<ChangesGitDetail git={{ branch: "pine/merged", base: "next", ahead: 0, behind: 0, dirty: 0, merged: true, pr: { number: 218, state: "merged", url: "https://github.com/pmndre/pine/pull/218", title: "Merged pull request", base: "next", ci: "pass" } }} />
			<ChangesGitDetail git={{ branch: "pine/closed", base: "next", ahead: 1, behind: 0, dirty: 0, pr: { number: 217, state: "closed", url: "https://github.com/pmndre/pine/pull/217", title: "Closed without merging", base: "next", ci: "fail" } }} />
			<ChangesGitDetail git={{ branch: "pine/draft", base: "next", ahead: 2, behind: 0, dirty: 1, pr: { number: 220, state: "draft", url: "https://github.com/pmndre/pine/pull/220", title: "Work in progress draft", base: "next", ci: "pending" } }} />
		</div>
	),
};

/** Builds a minimal valid two-page PDF in memory for Storybook previews. */
function samplePdfBytes(): Uint8Array {
	const enc = new TextEncoder();
	const stream1 = "BT /F1 20 Tf 56 720 Td (Konvivenz 2026) Tj /F1 12 Tf 0 -30 Td (Inline PDF preview in Pine with selectable text, zoom and rotation.) Tj 0 -22 Td (Page 1 of 2.) Tj ET";
	const stream2 = "BT /F1 18 Tf 56 720 Td (Second Page) Tj /F1 12 Tf 0 -28 Td (Scroll smoothly across pages or jump directly using the toolbar.) Tj 0 -22 Td (Page 2 of 2.) Tj ET";
	const objs = [
		"1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n",
		"2 0 obj\n<< /Type /Pages /Kids [3 0 R 4 0 R] /Count 2 >>\nendobj\n",
		"3 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 7 0 R >> >> /Contents 5 0 R >>\nendobj\n",
		"4 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 7 0 R >> >> /Contents 6 0 R >>\nendobj\n",
		`5 0 obj\n<< /Length ${stream1.length} >>\nstream\n${stream1}\nendstream\nendobj\n`,
		`6 0 obj\n<< /Length ${stream2.length} >>\nstream\n${stream2}\nendstream\nendobj\n`,
		"7 0 obj\n<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>\nendobj\n",
	];
	let body = "%PDF-1.4\n";
	const offsets: number[] = [0];
	for (const obj of objs) {
		offsets.push(body.length);
		body += obj;
	}
	const xrefAt = body.length;
	body += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n`;
	for (let i = 1; i <= objs.length; i++) body += `${String(offsets[i]).padStart(10, "0")} 00000 n \n`;
	body += `trailer\n<< /Size ${objs.length + 1} /Root 1 0 R >>\nstartxref\n${xrefAt}\n%%EOF\n`;
	return enc.encode(body);
}

/** Inline pan & zoom image viewer inside FileView (Code panel, Home > Files, Trash). */
export const ImagePreview: Story = {
	render: () => {
		const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="1600" height="1000" viewBox="0 0 1600 1000">
			<defs>
				<pattern id="grid" width="80" height="80" patternUnits="userSpaceOnUse">
					<path d="M 80 0 L 0 0 0 80" fill="none" stroke="#2c3347" stroke-width="1"/>
				</pattern>
			</defs>
			<rect width="1600" height="1000" fill="#171b26"/>
			<rect width="1600" height="1000" fill="url(#grid)"/>
			<rect x="120" y="110" width="640" height="360" rx="20" fill="#23293a" stroke="#5de4c7" stroke-width="3"/>
			<text x="160" y="190" fill="#e6edf3" font-family="ui-sans-serif, system-ui, sans-serif" font-size="38" font-weight="600">Pine Architecture Blueprint</text>
			<text x="160" y="245" fill="#9fb0c8" font-family="ui-monospace, monospace" font-size="22">1600 × 1000 · Pan &amp; zoom verification fixture</text>
			<circle cx="1160" cy="490" r="240" fill="#23293a" stroke="#89ddff" stroke-width="3"/>
			<circle cx="1160" cy="490" r="140" fill="#1d2433" stroke="#5de4c7" stroke-width="2" stroke-dasharray="10 8"/>
			<text x="1160" y="502" text-anchor="middle" fill="#5de4c7" font-family="ui-monospace, monospace" font-size="28">ZOOM TARGET</text>
			<rect x="120" y="560" width="640" height="300" rx="20" fill="#23293a" stroke="#c792ea" stroke-width="3"/>
			<text x="160" y="640" fill="#c792ea" font-family="ui-monospace, monospace" font-size="24">DETAIL CHECK · 400%</text>
			<text x="160" y="695" fill="#9fb0c8" font-family="ui-monospace, monospace" font-size="18">Top-left, center, and bottom-right markers stay</text>
			<text x="160" y="730" fill="#9fb0c8" font-family="ui-monospace, monospace" font-size="18">crisp and reachable at every zoom stop.</text>
		</svg>`;
		const dataUrl = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
		const source: FileSource = {
			edits: new Map(),
			tick: 0,
			fill: true,
			read: async () => ({ size: 184_320, binary: true, truncated: false }),
			write: async () => {},
			media: () => dataUrl,
			saved: () => {},
		};
		return (
			<div className="flex h-[560px] w-full max-w-2xl flex-col overflow-hidden rounded-lg border border-line bg-background text-sm">
				<FileView file="assets/diagrams/pine-architecture.png" source={source} at="story" />
			</div>
		);
	},
};

/** Inline PDF viewer inside FileView (Code panel, Home > Files, Trash). */
export const PdfPreview: Story = {
	render: () => {
		const bytes = samplePdfBytes();
		const source: FileSource = {
			edits: new Map(),
			tick: 0,
			fill: true,
			read: async () => ({ size: bytes.byteLength, binary: true, truncated: false }),
			readBytes: async () => bytes,
			write: async () => {},
			media: () => "",
			saved: () => {},
		};
		return (
			<div className="flex h-[560px] w-full max-w-2xl flex-col overflow-hidden rounded-lg border border-line bg-background text-sm">
				<FileView file="2-4 February 2026/konvivenz-de.pdf" source={source} at="story" />
			</div>
		);
	},
};

const SAMPLE_SHARED_FILES: ConversationArtifactMeta[] = [
	{
		id: "art_local_folder_01",
		name: "Studio_Rushs_4K",
		mediaType: "inode/directory",
		bytes: 5_916_317_696,
		fromAgent: "foo",
		localPath: "/Users/me/Documents/Media/Studio_Rushs_4K",
		kind: "folder",
		storage: "local",
		fileCount: 8,
		entries: [
			{ name: "rush-01-intro-4k.mp4", bytes: 882_900_992, mediaType: "video/mp4" },
			{ name: "rush-02-atelier.mp4", bytes: 643_825_664, mediaType: "video/mp4" },
		],
	},
	{
		id: "art_preview_01",
		name: "pine-artifact-demo.png",
		mediaType: "image/png",
		bytes: 6351,
		sha256: "a6c44616c983451781792990eb68647b14b3d87f2c738758add918d465d66500",
		fromAgent: "dev",
	},
	{
		id: "art_summary_02",
		name: "release-notes.md",
		mediaType: "text/markdown; charset=utf-8",
		bytes: 2420,
		sha256: "4a3e4615986e945139a95357c411a6206cb39aa6ecda2007088383fb766806f6",
		fromAgent: "dev",
		fromPeer: "studio",
	},
	{
		id: "art_local_missing_03",
		name: "archive-temp-raw.zip",
		mediaType: "application/zip",
		bytes: 1_331_439_861,
		fromAgent: "foo",
		localPath: "/Users/me/Downloads/archive-temp-raw.zip",
		kind: "file",
		storage: "local",
		missing: true,
	},
];

const SAMPLE_PNG_DATA_URL =
	"data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAgAAAAICAYAAADED76LAAAAPElEQVQoU2NkYGD4z0AEYGRgYGBgZGBkYGBg+M/AwMDAwMjAwMDAwMjAyMDAwMDAwMjAyMDAwMDAgAMAAKk4BAU6r05xAAAAAElFTkSuQmCC";

/** Files tab split into Workspace and Shared data. */
export const FilesWorkspaceAndShared: Story = {
	render: () => {
		const [view, setView] = useState<"files" | "artifacts">("artifacts");
		const totalBytes = SAMPLE_SHARED_FILES.reduce((sum, a) => sum + a.bytes, 0);
		return (
			<div className="flex h-[480px] w-[360px] max-w-full flex-col overflow-hidden rounded-lg border border-line bg-background text-sm">
				<div className={SUB}>
					<ToggleGroup aria-label="Files view" variant="outline" size="sm" className="flex-wrap" value={[view]} onValueChange={(v) => v[0] && setView(v[0] as "files" | "artifacts")}>
						<ToggleGroupItem value="files" data-files-view="workspace">Workspace</ToggleGroupItem>
						<ToggleGroupItem value="artifacts" data-files-view="shared">
							Shared data
							<Badge variant="secondary">{SAMPLE_SHARED_FILES.length}</Badge>
						</ToggleGroupItem>
					</ToggleGroup>
					{view === "artifacts" ? (
						<span className="ms-auto text-xs text-muted-foreground tabular-nums">{formatArtifactBytes(totalBytes)}</span>
					) : null}
				</div>
				{view === "artifacts" ? (
					<ArtifactsPanel
						artifacts={SAMPLE_SHARED_FILES}
						resolveUrl={(id, inline, entry) =>
							inline && id === "art_preview_01" ? SAMPLE_PNG_DATA_URL : `#${id}${entry ? `/${entry}` : ""}`
						}
						onReveal={() => {}}
						showHeader={false}
					/>
				) : (
					<Tree aria-label="Files" className="outline-none">
						<TreeItem value="src" label="src" branch className={TREE_ITEM}><DirRow name="src" dir size={0} depth={0} open /></TreeItem>
						<TreeItem value="src/main.ts" label="main.ts" className={TREE_ITEM}><DirRow name="main.ts" dir={false} size={2048} depth={1} /></TreeItem>
					</Tree>
				)}
			</div>
		);
	},
};

/** Running programs tab: wrapped command with log output and single-line dev server with port link. */
export const RunningPrograms: Story = {
	render: () => {
		const tab = new Tab("chat", "dev", "main");
		tab.programsRead = true;
		tab.programs = [
			{
				id: 1,
				command: "sleep 10 && gh pr checks 947 --watch --interval 15",
				processes: 2,
				ports: [],
				seconds: 81,
				background: true,
				output: "/Users/dev/.pine/sandbox/dev/tmp/background/mydgq3ru0.log",
			},
			{
				id: 2,
				command: "npm run dev",
				processes: 3,
				ports: [5173],
				seconds: 245,
			},
		];
		return (
			<div className="flex h-[420px] w-[420px] max-w-full flex-col overflow-hidden rounded-lg border border-line bg-background text-sm">
				<Running tab={tab} />
			</div>
		);
	},
};
