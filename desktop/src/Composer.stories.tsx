import type { Meta, StoryObj } from "@storybook/react-vite";
import { Composer } from "./Composer.tsx";
import { store, Tab } from "./model.ts";

const samplePreview = (label: string, accent: string) =>
	`data:image/svg+xml;charset=utf-8,${encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" width="800" height="500" viewBox="0 0 800 500"><rect width="800" height="500" fill="#171922"/><rect x="32" y="80" width="736" height="388" rx="12" fill="#232633" stroke="${accent}" stroke-width="3"/><text x="40" y="54" fill="${accent}" font-family="ui-sans-serif,system-ui" font-size="24" font-weight="600">${label}</text></svg>`)}`;

// The message box as a conversation shows it, without a daemon: what the agent runs on reads
// "model" and "auto" here, as for an agent the app does not know yet.
function Box({ draft = "", busy = false, files = false, images = false, quotes = false, references = false, designs = false, questions = false, replying = false, outside = false, paused = false, swarm = false, stashed = false, skillHints = false, history = [], suggestedReply }: { draft?: string; busy?: boolean; files?: boolean; images?: boolean; quotes?: boolean; references?: boolean; designs?: boolean; questions?: boolean; replying?: boolean; outside?: boolean; paused?: boolean; swarm?: boolean; stashed?: boolean; skillHints?: boolean; history?: string[]; suggestedReply?: string }) {
	const tab = new Tab("chat", "main", "main");
	tab.draft = draft;
	if (busy) tab.running.add(1);
	if (suggestedReply) tab.suggestedReply = suggestedReply;
	if (history.length) tab.inputs.push(...history);
	if (skillHints) {
		store.skills = [
			{ name: "deploy", description: "Deploy a service", scope: "global", dir: "/skills/deploy", managed: true, argumentHint: "[--dry-run] [--env=staging|prod] [--base <branch>] <target>" },
			{ name: "teach", description: "Teach a topic", scope: "global", dir: "/skills/teach", managed: true, fromExtension: "mattpocock-skills", argumentHint: "What would you like to learn about?" },
		];
		store.skillsLoaded = true;
	}
	if (paused) tab.goal = { agent: "main", session: "main", objective: "File every invoice of March", status: "paused", round: 3, until: 10, note: "paused by you after round 3" };
	if (swarm) tab.swarm = { agent: "main", session: "main", objective: "Write a test file for each module in src/", status: "limit", round: 8, until: 8, note: "stopped after 8 rounds, which is the limit (limits.swarmRounds), with work left. /swarm resume gives it 8 more" };
	if (files) tab.attachments.push({ name: "invoice-2026-03.pdf", size: 182_400, data: "" }, { name: "notes.md", size: 2_100, data: "" });
	if (images)
		tab.attachments.push(
			{ name: "CleanShot 2026-12-14 at 11.48.58 AM@2x.png", size: 195_584, data: "", preview: samplePreview("Screenshot 1", "#5de4c7") },
			{ name: "mobile-layout.png", size: 142_300, data: "", preview: samplePreview("Screenshot 2", "#38bdf8") },
		);
	if (quotes)
		tab.quotes.push(
			{ id: 1, tab: tab.key, source: { task: 1, part: "answer" }, text: "The March invoices are all filed except the one from Northwind, which still waits for a purchase order number." },
			{ id: 2, tab: tab.key, source: { task: 2, part: "answer" }, text: "Total: 4 812.50 EUR\n\nDue on 15 April.", reply: "Pay it this week" },
		);
	if (quotes && replying) {
		tab.quotes[0].reply = "Ask Northwind for the number today.\nCopy accounts in.";
		tab.replying = 1;
	}
	if (references)
		tab.references.push(
			{ agent: "dev", session: "image-only-message", title: "image-only-message" },
			{ agent: "dev", session: "stripe-checkout", title: "Stripe checkout" },
		);
	if (designs) {
		tab.design = {
			open: true,
			workspace: "brand-v2",
			scope: "session",
			files: ["hero.html"],
			selection: { file: "hero.html", tag: "button", classes: ["cta"], selector: "button.cta", lines: { start: 12, end: 20 } },
			pins: [{ id: "pin-1", file: "hero.html", tag: "h1", selector: "h1.hero-title", note: "Tighten tracking", x: 120, y: 80, at: Date.now() }],
			updatedAt: Date.now(),
		};
		tab.designRefs.push({ kind: "frame", workspace: "brand-v2", scope: "session", file: "pricing.html", label: "Pricing Page", frameKind: "html" });
	}
	if (questions) {
		tab.roots.add(42);
		tab.add({
			t: "questions",
			task: 42,
			agent: "main",
			asked: [
				{ header: "Database", question: "Which database should we target?", options: [{ label: "Postgres" }, { label: "SQLite" }] },
				{ header: "Auth", question: "Keep magic links?", options: [{ label: "Yes" }, { label: "No" }] },
			],
		});
		tab.questionDraft = { task: 42, picked: [[1], []], typed: [undefined, undefined], item: 1, nonce: 1 };
	}
	if (stashed)
		tab.stashes.push(
			{ id: 1, at: Date.now() - 4 * 60_000, draft: "Rename the invoice folders by month, then archive the ones from last year", attachments: [{ name: "screenshot.png", size: 84_200, data: "" }], quotes: [{ id: 3, tab: tab.key, source: { task: 1, part: "answer" }, text: "Folders are named by client today." }], references: [] },
			{ id: 2, at: Date.now() - 3 * 3_600_000, draft: "Draft the reply to Northwind", attachments: [], quotes: [], references: [] },
		);
	if (outside) store.taints.set("main:main", "a web page");
	else store.taints.delete("main:main");
	return (
		<div className="relative flex w-full max-w-160 flex-col gap-1">
			<Composer tab={tab} />
		</div>
	);
}

const meta = { component: Box, parameters: { layout: "padded" } } satisfies Meta<typeof Box>;
export default meta;
type Story = StoryObj<typeof meta>;

export const Empty: Story = { args: {} };

/** A message being written, with files attached, in a conversation that has read outside content. */
export const Written: Story = {
	args: { draft: "Sum up the invoice and say what is missing from @notes.md", files: true, outside: true },
	decorators: [(Story) => <div className="flex min-h-[calc(100dvh-2rem)] flex-col justify-end"><Story /></div>],
};

/** A folder and a file that were dropped on it: named in the text, with their paths above it. */
export const Paths: Story = { args: { draft: 'Look at @"/Users/me/Documents/Brand assets 2026/" and edit @"/Users/me/Projects/website/src/pages/a-rather-long-folder-name/index.tsx" to match.\nLeave the rest.', files: true } };

/** Agent working with a drafted message: hold ⌥ to preview Queue, hold ⌘ (or Ctrl) to preview /btw, or hover Send. */
export const BusyDraft: Story = {
	args: { busy: true, draft: "Check the failing snapshot in Composer.tsx" },
	decorators: [(Story) => <div className="flex min-h-[calc(100dvh-2rem)] flex-col justify-end"><Story /></div>],
};

/** Explicit `/btw` draft shifts the Send button to the violet side-question state automatically. */
export const BtwDraft: Story = {
	args: { busy: true, draft: "/btw Which file resolves the theme colors?" },
	decorators: [(Story) => <div className="flex min-h-[calc(100dvh-2rem)] flex-col justify-end"><Story /></div>],
};

/** Parts of the conversation quoted from its selection toolbar, as badges above the input beside a file. */
export const Quoted: Story = { args: { draft: "Why is that one still open?", quotes: true, files: true } };

/** Referenced conversations above the input, like attachments. */
export const Referenced: Story = { args: { draft: "Reuse the approach of both for the drag preview, but keep it simpler", references: true } };

export const Stashed: Story = { args: { draft: "First check why the build fails", stashed: true } };

export const MixedAttachments: Story = { args: { files: true, images: true, quotes: true, references: true, stashed: true } };

/** Every composer chip kind together: question answer, design selection/pin/artboard, quote, conversation reference, image, and file. */
export const AllChips: Story = { args: { draft: "Check", questions: true, designs: true, quotes: true, references: true, images: true, files: true } };

/** Image chips in the composer: clicking a thumbnail opens the lightbox slideshow (saving annotations replaces the attachment in place); clicking the text inserts its @mention. */
export const ImageAttachments: Story = { args: { draft: "Check the spacing on these two screens", images: true, files: true } };

export const Replying: Story = { args: { draft: "And file the rest.", quotes: true, replying: true } };

/** A goal that waits: its banner (an Alert) above the input, with Resume and Clear. */
export const GoalPaused: Story = { args: { paused: true } };

/** A swarm that stopped with work left: its banner above the input, with Resume and Clear. */
export const SwarmStopped: Story = { args: { swarm: true } };

/** A skill invocation with remaining CLI options shown inline in shadow text after a space. */
export const SkillGhostHint: Story = { args: { draft: "/skill:deploy --dry-run ", skillHints: true } };

/** Mid-flag completion on a skill: Tab or Right Arrow accepts the shadow suffix. */
export const SkillGhostOption: Story = { args: { draft: "/skill:deploy --dry-run --env=p", skillHints: true } };

/** History-based inline ghost completion (zsh-autosuggestions style) on a previous skill call. */
export const SkillGhostHistory: Story = { args: { draft: "/skill:mattpocock-skills:teach R", skillHints: true, history: ["/skill:mattpocock-skills:teach Rust lifetimes"] } };
export const PromptGhostHistory: Story = { args: { draft: "run the", history: ["Run the test suite and fix any failing specs"] } };

/** Pre-drafted follow-up reply suggested from the latest turn, shown inline on an empty composer. */
export const ReplyGhostPlaceholder: Story = { args: { suggestedReply: "Yes, commit these changes and push the branch" } };

export const LongReplyGhost: Story = {
	args: { suggestedReply: "Compare each day in the survey with the corresponding platform counts and highlight missing station names before publishing the final summary." },
};

/** Partial prefix match continuing a turn-suggested reply. */
export const ReplyGhostPrefix: Story = { args: { draft: "Yes, com", suggestedReply: "Yes, commit these changes and push the branch" } };
