import type { Meta, StoryObj } from "@storybook/react-vite";
import { useState } from "react";
import type { ReleaseSummary, ReleaseTimeline } from "@/api";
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

const SAMPLE_TIMELINE: ReleaseTimeline = {
	v: 1,
	headSha: "3ff664c",
	from: "2026-11-11",
	to: "2026-12-29",
	totals: {
		commits: 1267,
		contributors: 15,
		releases: 153,
		adrs: 16,
		added: 639773,
		deleted: 194494,
		days: 49,
	},
	series: [
		{ id: "paul-henschel", name: "Paul Henschel", commits: 821, added: 379987, deleted: 152075, share: 64.8, focus: "Local OS, Security, CUA, Swarms, Live Share" },
		{ id: "antoine-bernier", name: "Antoine Bernier", commits: 370, added: 246544, deleted: 40958, share: 29.2, focus: "WebRTC Pairing, Mobile/Web, Share, Voice, A2A/ARD" },
		{ id: "community", name: "Community", commits: 76, added: 13242, deleted: 1461, share: 6.0, contributors: 13, focus: "Tests, local ACP, targeted fixes" },
	],
	ages: [
		{ id: "I", label: "Foundation", from: "2026-11-11", to: "2026-11-17" },
		{ id: "II", label: "Surfaces & Pairing", from: "2026-11-18", to: "2026-11-25" },
		{ id: "III", label: "Security & ACP", from: "2026-11-26", to: "2026-12-13" },
		{ id: "IV", label: "P2P, Voice & A2A", from: "2026-12-14" },
	],
	points: [
		{ date: "2026-11-11", shares: [100, 0, 0], commits: 72, velocity: 72.0 },
		{ date: "2026-11-15", shares: [96.2, 0, 3.8], commits: 28, velocity: 38.4 },
		{ date: "2026-11-19", shares: [81.5, 14.8, 3.7], commits: 26, velocity: 27.0 },
		{ date: "2026-11-23", shares: [69.0, 26.5, 4.5], commits: 31, velocity: 30.2 },
		{ date: "2026-11-27", shares: [74.4, 21.1, 4.5], commits: 24, velocity: 26.6 },
		{ date: "2026-12-01", shares: [78.1, 16.4, 5.5], commits: 35, velocity: 31.4 },
		{ date: "2026-12-05", shares: [82.9, 8.9, 8.2], commits: 30, velocity: 29.2 },
		{ date: "2026-12-09", shares: [71.3, 21.2, 7.5], commits: 29, velocity: 28.0 },
		{ date: "2026-12-13", shares: [61.8, 32.1, 6.1], commits: 33, velocity: 32.4 },
		{ date: "2026-12-17", shares: [53.2, 40.8, 6.0], commits: 27, velocity: 26.8 },
		{ date: "2026-12-21", shares: [57.6, 35.9, 6.5], commits: 22, velocity: 24.0 },
		{ date: "2026-12-25", shares: [48.1, 41.9, 10.0], commits: 19, velocity: 20.2 },
		{ date: "2026-12-29", shares: [42.5, 43.7, 13.8], commits: 11, velocity: 17.4 },
	],
	milestones: [
		{ date: "2026-11-20", label: "Pairing #47", pr: 47, author: "Antoine Bernier" },
		{ date: "2026-11-22", label: "Swarm", author: "Paul Henschel" },
		{ date: "2026-12-03", label: "ACP #176", pr: 176, author: "Paul Henschel" },
		{ date: "2026-12-12", label: "Origin Trust", pr: 393, author: "Paul Henschel" },
		{ date: "2026-12-15", label: "Peers & Share", pr: 509, author: "Antoine Bernier", featured: true },
		{ date: "2026-12-21", label: "Live Share", pr: 616, author: "Paul Henschel" },
		{ date: "2026-12-27", label: "A2A & ARD", pr: 780, author: "Antoine Bernier" },
	],
	releases: [
		{ tag: "v0.86.0", date: "2026-12-18" },
		{ tag: "v0.87.0", date: "2026-12-23" },
		{ tag: "v0.88.0", date: "2026-12-27" },
		{ tag: "v0.88.1", date: "2026-12-29" },
	],
	modules: [
		{ name: "Desktop UX/UI", added: 220905, shares: [58, 41, 1] },
		{ name: "Tests & Docs", added: 176054, shares: [72, 25, 3] },
		{ name: "Daemon & Orchestration", added: 79468, shares: [80, 16, 4] },
		{ name: "Skills, CI & Reels", added: 55315, shares: [49, 51, 0] },
		{ name: "Mobile & Web", added: 53265, shares: [8, 92, 0] },
		{ name: "Security, Browser & CUA", added: 27646, shares: [88, 9, 3] },
	],
};

const resolveAsync = async (url: string) => ({ src: resolveMock(url), isVideo: false });

export const BentoFull: Story = {};
/** The release picker and changelog links use the same neutral ink as other controls. */
export const VersionSwitcher: Story = {
	render: (args) => {
		const [tag, setTag] = useState(HISTORY[0].tag);
		const [dismissed, setDismissed] = useState(false);
		const active = HISTORY.find((r) => r.tag === tag) ?? HISTORY[0];
		return <WhatsNewView {...args} resolveImage={resolveAsync} release={active} releases={HISTORY} timeline={SAMPLE_TIMELINE} onSelectTag={setTag} dismissed={dismissed} onDismiss={() => setDismissed(true)} onRestore={() => setDismissed(false)} />;
	},
};
export const Timeline: Story = {
	render: (args) => {
		const [tag, setTag] = useState(HISTORY[0].tag);
		const [dismissed, setDismissed] = useState(false);
		const active = HISTORY.find((r) => r.tag === tag) ?? HISTORY[0];
		return <WhatsNewView {...args} resolveImage={resolveAsync} release={active} releases={HISTORY} timeline={SAMPLE_TIMELINE} defaultView="timeline" onSelectTag={setTag} dismissed={dismissed} onDismiss={() => setDismissed(true)} onRestore={() => setDismissed(false)} />;
	},
};
export const SingleHighlight: Story = { args: { release: { ...SAMPLE, highlights: SAMPLE.highlights.slice(0, 1), totalChanges: 4 } } };
export const ThreeHighlights: Story = { args: { release: { ...SAMPLE, highlights: SAMPLE.highlights.slice(0, 3), totalChanges: 9 } } };
export const PatchRelease: Story = { args: { release: { ...SAMPLE, version: "0.87.1", tag: "v0.87.1", highlights: [], totalChanges: 3 } } };
export const Loading: Story = { args: { release: null, loading: true } };
export const Dismissed: Story = { args: { dismissed: true } };
