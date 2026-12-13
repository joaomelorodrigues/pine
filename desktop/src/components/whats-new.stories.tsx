import type { Meta, StoryObj } from "@storybook/react-vite";
import { useState } from "react";
import type { ReleaseSummary } from "@/api";
import { WhatsNewView } from "./whats-new.tsx";

const thumb = (label: string, accent: string) =>
	`data:image/svg+xml;utf8,${encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 640 360"><rect width="640" height="360" fill="#171922"/><rect x="28" y="28" width="584" height="304" rx="14" fill="#1e212c" stroke="#2b2e3c" stroke-width="2"/><rect x="52" y="54" width="120" height="10" rx="5" fill="${accent}" opacity="0.85"/><text x="52" y="294" fill="#d4e0ec" font-family="system-ui,sans-serif" font-size="22" font-weight="600">${label}</text></svg>`)}`;

const SAMPLE: ReleaseSummary = {
	version: "0.87.0",
	tag: "v0.87.0",
	name: "v0.87.0",
	publishedAt: new Date().toISOString(),
	url: "https://github.com/pmndre/pine/releases/tag/v0.87.0",
	totalChanges: 35,
	highlights: [
		{ prNumber: 346, title: "Unified conversation preview hovercards", description: "One hovercard across tabs and sidebar rows with last message, agent, and diff.", imageUrl: "https://gist.githubusercontent.com/ex/346/raw/preview.gif", prUrl: "https://github.com/pmndre/pine/pull/346" },
		{ prNumber: 334, title: "Inline & multi-skill /skill: autocomplete", description: "Ghost suggestions and multi-skill expansion in the composer.", imageUrl: "https://gist.githubusercontent.com/ex/334/raw/preview.gif", prUrl: "https://github.com/pmndre/pine/pull/334" },
		{ prNumber: 338, title: "Structured permission dialogs", description: "Facts card and collapsible technical details.", imageUrl: "https://gist.githubusercontent.com/ex/338/raw/preview.gif", prUrl: "https://github.com/pmndre/pine/pull/338" },
		{ prNumber: 323, title: "Double-click to rename", description: "Inline conversation editing in the sidebar.", imageUrl: "https://gist.githubusercontent.com/ex/323/raw/preview.gif", prUrl: "https://github.com/pmndre/pine/pull/323" },
		{ prNumber: 343, title: "Dimmed ephemeral sessions", description: "Ephemeral chip and origin tooltip on hover.", imageUrl: "https://gist.githubusercontent.com/ex/343/raw/preview.gif", prUrl: "https://github.com/pmndre/pine/pull/343" },
		{ prNumber: 330, title: "Pause event subscriptions", description: "Suspend and resume an agent source.", imageUrl: "https://gist.githubusercontent.com/ex/330/raw/preview.gif", prUrl: "https://github.com/pmndre/pine/pull/330" },
		{ prNumber: 332, title: "Copy, quote & reply actions", description: "Quick actions under assistant messages.", imageUrl: "https://gist.githubusercontent.com/ex/332/raw/preview.gif", prUrl: "https://github.com/pmndre/pine/pull/332" },
	],
	changes: [
		{ kind: "feat", text: "Unified conversation preview hovercards across tabs and sidebar rows", prNumber: 346, prUrl: "https://github.com/pmndre/pine/pull/346" },
		{ kind: "fix", text: "Persist always-here approvals across restarts", prNumber: 325, prUrl: "https://github.com/pmndre/pine/pull/325" },
		{ kind: "fix", text: "Keep sidebar pulse, timer, and step list live while background commands run", prNumber: 328, prUrl: "https://github.com/pmndre/pine/pull/328" },
	],
};

const resolveMock = (url: string) => thumb(`PR #${/\/(\d+)\//.exec(url)?.[1] ?? "reel"}`, url.includes("338") || url.includes("332") ? "#d0679d" : url.includes("334") || url.includes("343") ? "#add7ff" : "#5de4c7");

const meta = {
	component: WhatsNewView,
	parameters: { layout: "fullscreen" },
	decorators: [(Story) => <div className="@container/notab mx-auto w-full max-w-5xl bg-background text-sm"><div className="flex justify-center px-4 py-6 @lg/notab:px-8"><Story /></div></div>],
	args: { release: SAMPLE, resolveImage: resolveMock, onDismiss: () => {}, onRestore: () => {}, onOpenUrl: () => {} },
} satisfies Meta<typeof WhatsNewView>;
export default meta;

type Story = StoryObj<typeof meta>;

const HISTORY: ReleaseSummary[] = [
	{
		...SAMPLE,
		version: "0.88.1",
		tag: "v0.88.1",
		name: "v0.88.1",
		publishedAt: new Date().toISOString(),
		url: "https://github.com/pmndre/pine/releases/tag/v0.88.1",
		highlights: [],
		changes: [{ kind: "fix", text: "Fix installing coding agents failing with fetch failed in the Pine app", prNumber: 359, prUrl: "https://github.com/pmndre/pine/pull/359" }],
		totalChanges: 1,
	},
	{
		...SAMPLE,
		version: "0.88.0",
		tag: "v0.88.0",
		name: "v0.88.0",
		publishedAt: new Date(Date.now() - 86_400_000).toISOString(),
		url: "https://github.com/pmndre/pine/releases/tag/v0.88.0",
		highlights: SAMPLE.highlights.slice(0, 1),
		totalChanges: 10,
	},
	{
		...SAMPLE,
		publishedAt: new Date(Date.now() - 2 * 86_400_000).toISOString(),
	},
	{
		...SAMPLE,
		version: "0.86.0",
		tag: "v0.86.0",
		name: "v0.86.0",
		publishedAt: new Date(Date.now() - 3 * 86_400_000).toISOString(),
		url: "https://github.com/pmndre/pine/releases/tag/v0.86.0",
		highlights: SAMPLE.highlights.slice(0, 3),
		totalChanges: 32,
	},
];

const resolveAsync = async (url: string) => ({ src: resolveMock(url), isVideo: false });

export const BentoFull: Story = {};
/** The release picker and changelog links use the same neutral ink as other controls. */
export const VersionSwitcher: Story = {
	render: (args) => {
		const [tag, setTag] = useState(HISTORY[0].tag);
		const [dismissed, setDismissed] = useState(false);
		const active = HISTORY.find((r) => r.tag === tag) ?? HISTORY[0];
		return <WhatsNewView {...args} resolveImage={resolveAsync} release={active} releases={HISTORY} onSelectTag={setTag} dismissed={dismissed} onDismiss={() => setDismissed(true)} onRestore={() => setDismissed(false)} />;
	},
};
export const SingleHighlight: Story = { args: { release: { ...SAMPLE, highlights: SAMPLE.highlights.slice(0, 1), totalChanges: 4 } } };
export const ThreeHighlights: Story = { args: { release: { ...SAMPLE, highlights: SAMPLE.highlights.slice(0, 3), totalChanges: 9 } } };
export const PatchRelease: Story = { args: { release: { ...SAMPLE, version: "0.87.1", tag: "v0.87.1", highlights: [], totalChanges: 3 } } };
export const Loading: Story = { args: { release: null, loading: true } };
export const Dismissed: Story = { args: { dismissed: true } };
