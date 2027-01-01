import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, waitFor } from "storybook/test";
import { LightboxGalleryProvider } from "@/components/image-lightbox";
import { MessageScrollArea, MessageScrollContent, MessageScrollViewport } from "@/components/message-scroll-area";
import { MessageScrollerButton, MessageScrollerItem, MessageScrollerProvider } from "@/components/ui/message-scroller";
import type { Approval, TranscriptEntry } from "./api.ts";
import { Composer } from "./Composer.tsx";
import { ConversationSkeleton as ConversationSkeletonView, OwnerActions, OwnerTurn, resolveQuestionAnswers, Row, StatusLine, TaskFooter, Welcome } from "./Conversation.tsx";
import { type Item, store, Tab } from "./model.ts";
import { resolveSilentEventGroups } from "./silent-event-groups.ts";
import { transcriptItems } from "./work-runs.ts";

// A conversation as the app draws it: each item is a Row, the way the transcript lists them.
// The items are made by hand, as the model would make them from what the daemon says.
type Made = Item extends infer I ? (I extends Item ? Omit<I, "id" | "v"> : never) : never;

function Items({ items, running, turns, folded }: { items: Made[]; /** Tasks at work in the conversation. */ running?: number[]; /** The conversation's turns, the latest last. */ turns?: number[]; /** The turn whose questions' card the owner folded away. */ folded?: number }) {
	const tab = new Tab("chat", "main", "main");
	for (const id of running ?? []) tab.running.add(id);
	for (const id of turns ?? []) (tab.roots.add(id), tab.ownerTurns.add(id));
	tab.folded = folded;
	for (const item of items) tab.add(item as never);
	const openQTask = store.openQuestions(tab)?.task;
	const { answers: qAnswers, absorbedInto } = resolveQuestionAnswers(tab.items, tab, openQTask);
	const silentEvents = resolveSilentEventGroups(tab.items, tab.running);
	const lastAnswerId = tab.items.findLast((it) => it.t === "answer" && !it.live)?.id;
	return (
		<div className="flex h-160 w-full max-w-160 flex-col">
			<MessageScrollerProvider defaultScrollPosition="start">
				<LightboxGalleryProvider>
				<MessageScrollArea>
					<MessageScrollViewport>
						<MessageScrollContent className="gap-3.5">
							{tab.items.map((item, i) => {
								if (absorbedInto.has(i) || silentEvents.absorbedInto.has(i)) return null;
								const match = item.t === "questions" ? qAnswers.get(item.id) : undefined;
								const silentGroup = item.t === "event" ? silentEvents.groups.get(item.id) : undefined;
								return (
									<MessageScrollerItem key={item.id} messageId={String(item.id)}>
										<Row item={item} v={item.v} tab={tab} lastAnswer={item.t === "answer" && !item.live && item.id === lastAnswerId} openQuestions={item.t === "questions" && item.task === openQTask} answer={match?.answer} answerV={match?.answer.v} absorbed={match?.absorbed} silentGroup={silentGroup} silentGroupSig={silentGroup?.sig} />
									</MessageScrollerItem>
								);
							})}
						</MessageScrollContent>
					</MessageScrollViewport>
					<MessageScrollerButton />
				</MessageScrollArea>
				</LightboxGalleryProvider>
			</MessageScrollerProvider>
		</div>
	);
}

const now = Date.now();
const conversation: Made[] = [
	{ t: "user", text: "What do the notes say?", files: ["notes.md"], task: 1, at: now },
	{
		t: "work",
		done: true,
		open: true,
		startedAt: now,
		ms: 4200,
		parts: [
			{ p: "thought", text: "The owner wants the notes. I read the file first.", done: true, ms: 1200, startedAt: now },
			{ p: "tool", key: "1", tool: "read", subject: "notes.md", status: "ok", ms: 40, depth: 0 },
			{ p: "words", text: "Let me look at `notes.md` first and check **open items**." },
			{ p: "tool", key: "2", tool: "bash", subject: "grep -n TODO notes.md", status: "fail", ms: 90, depth: 0, preview: "grep: notes.md: No such file or directory" },
			{ p: "child", task: 12, agent: "scout", kind: "subagent", label: "look it up", status: "done", how: "answered (1.4s, 3 tool calls)", tools: 3, depth: 1 },
		],
	},
	{ t: "steps", task: 1, items: [{ text: "Read the notes", status: "done" }, { text: "Sum them up", status: "in_progress" }, { text: "Say what is missing", status: "pending" }] },
	{ t: "answer", task: 1, agent: "main", live: false, at: now, stats: { input: 2400, cached: 18_600, output: 1420, turns: 2, tools: ["read", "bash"], ms: 4200, timing: { readTokens: 2400, readMs: 920, writeTokens: 1420, writeMs: 6200 } }, text: "The notes say **first line**.\n\n```ts\nconst a = 1;\n```\n\n[the docs](https://example.com/docs)" },
];

const approval: Approval = { id: "a1", agent: "main", task: 1, tool: "bash", summary: "echo hello", why: "You listed bash under approve: it asks in every mode.", expires: 0, remember: "bash" };
// A sign-in's choice: the one request that is picked from a list. An agent's question is no request (components/question-card).
const choice: Approval = { id: "q1", agent: "main", task: 1, tool: "sign_in", summary: "How do you want to sign in?", why: "", expires: 0, choices: ["With a subscription", "With an API key"] };
const asks: Made[] = [
	{ t: "approval", req: approval, state: "open" },
	{ t: "approval", req: { ...approval, id: "a2" }, state: "allowed", by: "you" },
	{ t: "approval", req: { ...choice, id: "q2" }, state: "allowed", by: "you", answer: "With an API key" },
	{ t: "approval", req: { ...approval, id: "a3", summary: "rm -rf build" }, state: "denied", by: "you" },
	{ t: "approval", req: { ...approval, id: "a4" }, state: "gone" },
	// Opened, a long command starts at its first line, and ends with how it was to run.
	{ t: "approval", req: { ...approval, id: "a5", details: { headline: "Run shell command", code: Array.from({ length: 30 }, (_, i) => `echo "step ${i + 1}"`).join("\n"), facts: [{ label: "Mode", value: "Background process" }, { label: "Timeout", value: "60s" }] } }, state: "allowed", by: "you" },
];

const meta = { component: Items, parameters: { layout: "padded" } } satisfies Meta<typeof Items>;
export default meta;
type Story = StoryObj<typeof meta>;

export const Conversation: Story = { args: { items: conversation } };

/** Progress stays readable between folded groups of calls, including after the turn finishes. */
export const ProgressUpdates: Story = {
	args: {
		items: [
			{ t: "user", text: "Fix the export so it respects the date filter.", task: 1, at: now },
			{
				t: "work", done: true, startedAt: now, ms: 27400,
				parts: [
					{ p: "tool", key: "1", tool: "read", subject: "export.ts", status: "ok", depth: 0 },
					{ p: "tool", key: "2", tool: "read", subject: "filters.ts", status: "ok", depth: 0 },
					{ p: "words", text: "The table filters rows by date, but the CSV uses every row. I’ll make both use the same filter." },
					{ p: "tool", key: "3", tool: "edit", subject: "export.ts", status: "ok", depth: 0 },
					{ p: "tool", key: "4", tool: "bash", subject: "npm test -- export", status: "ok", depth: 0 },
					{ p: "words", text: "The CSV now matches the **12 rows** in the table. I’ll check what happens when the date range is empty." },
					{ p: "tool", key: "5", tool: "edit", subject: "export.test.ts", status: "ok", depth: 0 },
					{ p: "tool", key: "6", tool: "bash", subject: "npm test", status: "ok", depth: 0 },
				],
			},
			{ t: "answer", task: 1, agent: "main", live: false, at: now, text: "Fixed the export. Both tests passed, including the empty date range." },
		],
	},
};

/** Long commands share a row with their duration. Open the failed call to read its output. */
export const ToolCalls: Story = {
	args: {
		items: [{
			t: "work", done: true, open: true, startedAt: now, ms: 13200,
			parts: [
				{ p: "thought", text: "Check which files changed before running the desktop build.", done: true, ms: 7300, speed: "↑ 48 t/s", startedAt: now },
				{ p: "tool", key: "1", tool: "bash", subject: "git diff --check; git diff --stat origin/next -- desktop/src/Conversation.tsx desktop/src/Conversation.stories.tsx desktop/DESIGN.md", status: "ok", ms: 136, depth: 0 },
				{ p: "tool", key: "2", tool: "read", subject: "desktop/build/logs/preview/desktop-web-mobile/compilation/renderer/last-build.log", status: "fail", ms: 27, depth: 1, preview: "The working directory has no build log yet." },
				{ p: "child", task: 12, agent: "scout", kind: "subagent", label: "Compare the desktop, web and mobile build logs and report which package failed to compile.", status: "done", how: "answered (1.4s, 3 tool calls)", tools: 3, depth: 1 },
			],
		}],
	},
};

/** What the agent asks: an open approval, which only its card above the composer shows, then an approval and a sign-in's choice as they were answered. */
export const Ask: Story = { args: { items: asks } };

/** The questions a turn asked, in the conversation: one line each while their card is open above the composer, in full while folded (or card off in Settings), and one line again once answered (followed by the owner's message). */
const asked: Made[] = [
	{ t: "user", text: "Set up the project.", task: 1 },
	{ t: "questions", task: 1, agent: "main", asked: [{ question: "Which database?", header: "Database", options: [{ label: "the old one", description: "Nothing to move" }, { label: "the new one", description: "Faster, after a migration" }] }, { question: "What should it be called?" }] },
	{ t: "answer", task: 1, agent: "main", live: false, text: "Two things first, above." },
];
export const QuestionsOpen: Story = { args: { items: asked, turns: [1] } };
export const QuestionsFolded: Story = { args: { items: asked, turns: [1], folded: 1 } };
export const QuestionsAnswered: Story = { args: { items: [...asked, { t: "user", text: "Which database? the new one", task: 2 }], turns: [1, 2] } };
export const QuestionsAnsweredFused: Story = {
	args: {
		items: [
			{ t: "user", text: "Set up the cache.", task: 1 },
			{
				t: "questions",
				task: 1,
				agent: "main",
				asked: [
					{ question: "Which cache strategy?", header: "Cache", options: [{ label: "Redis (TTL 5 min)", description: "Shared across workers" }, { label: "In-memory LRU", description: "Zero dependencies" }, { label: "Direct SQL", description: "Always fresh" }] },
					{ question: "Invalidation triggers?", header: "Invalidation", multiSelect: true, options: [{ label: "Product tags" }, { label: "User session" }, { label: "Hourly cron" }] },
					{ question: "Custom key prefix?", options: [{ label: "prod:" }, { label: "app:" }] },
				],
			},
			{ t: "user", text: "Q1: Redis (TTL 5 min)\nQ2: Product tags, User session", task: 2, at: now },
			{ t: "answer", task: 2, agent: "main", live: false, text: "Configured Redis with product-tag and user-session invalidation." },
		],
		turns: [1, 2],
	},
};

/** A turn at work: its last lines under the head, the call that runs and the thought that goes on. */
const working: Made[] = [
	{ t: "user", text: "Clean up the build folder." },
	{
		t: "work",
		done: false,
		open: false,
		startedAt: now,
		parts: [
			{ p: "tool", key: "1", tool: "ls", subject: "build", status: "ok", ms: 12, depth: 0 },
			{ p: "thought", text: "The folder holds old bundles. I remove them and keep the config.", done: false, startedAt: now },
			{ p: "tool", key: "2", tool: "bash", subject: "rm -rf build/assets", status: "run", depth: 0 },
			{ p: "child", task: 14, agent: "scout", kind: "delegate", label: "check the links", status: "run", startedAt: now, tools: 4, depth: 1 },
		],
	},
	// Messages given to the work while it runs: one it read, one it has not read yet.
	{ t: "user", text: "keep the config folder", steer: { task: 8, into: 7, read: now } },
	{ t: "user", text: "how far along are you?", steer: { task: 9, into: 7 } },
	// One queued for after the work (⌥↩): it stays below the work until its turn starts.
	{ t: "user", text: "then update the changelog", task: 10, at: now, waits: 10 },
];
export const Working: Story = { args: { items: working, running: [7] } };

/** A long thought that goes on: its box at its full height, at the end of the text, faded above. */
const reasons = [
	"The owner asks for every feature that makes pine look like a coding agent.",
	"I start with modes: safe and manual work in the sandbox, auto and bypass without one, plan only reads.",
	"Approvals come next: once, always for this conversation, or no, from the app, Telegram or the command line.",
	"Worktrees: a conversation can move into one, and its work is merged from the panel.",
	"The code pane shows the changes of the folder, its files and what each tool returned.",
	"Undo takes back the owner's last message and puts the folder back as it was.",
	"Sub-agents run beside the conversation, each in a tab of its own.",
];
const thinking: Made[] = [
	{ t: "user", text: "List every feature that makes pine similar to a coding agent." },
	{
		t: "work",
		done: false,
		open: false,
		startedAt: now,
		parts: [
			{ p: "tool", key: "1", tool: "manual", subject: "modes", status: "ok", ms: 336, depth: 0 },
			{ p: "thought", text: [...reasons, ...reasons, ...reasons].map((r) => `- ${r}`).join("\n"), done: false, startedAt: now },
		],
	},
];
export const Thinking: Story = { args: { items: thinking } };

/** What pine says between turns: notes in each tone, an event, the goal, a swarm, a divider. */
const notes: Made[] = [
	{ t: "divider", text: "yesterday" },
	{ t: "note", tone: "muted", text: "The model changed to mock/m." },
	{ t: "note", tone: "warn", text: "The answer was cut: the model ran out of room." },
	{ t: "note", tone: "bad", text: "The model server did not answer.", action: { label: "Settings", run: () => {} } },
	{ t: "note", tone: "muted", kind: "undo", text: "Went back to here", action: { label: "Redo", aria: "Redo “fix the header”", run: () => {} }, more: ["Taken back: “fix the header”, and 1 later message with it", "2 files restored in ~/site (2 changed back): header.tsx, styles.css", "Not undone: changes outside this folder, files git ignores or over 2 MB, anything sent out."], lines: [{ text: "Left unchanged, too large to track: hero.mp4", tone: "warn" }] },
	{ t: "note", tone: "muted", kind: "undo", text: "Withdrawn before the agent started on it", more: ["Withdrawn: “fix the header”", "Nothing had been done yet. Your message is back in the message box."] },
	{ t: "compact", task: 90, status: "running", text: "Shortening the conversation: the earlier part becomes a summary…" },
	{ t: "compact", task: 91, status: "done", text: "The earlier part of this conversation is now a summary: about 645925 tokens before, about 61993 after.", tokensBefore: 645925, tokensAfter: 61993, hasSummary: true, summary: "## Goal\nExpose the compaction summary inline so it is no longer a black box.\n\n## Progress\n- Persisted `meta.compaction` on compact tasks\n- Rendered an expandable `TraceCollapsible` row in the conversation\n\n<read-files>\nsrc/agents.ts\ndesktop/src/Conversation.tsx\n</read-files>\n\n<modified-files>\nsrc/agents.ts\n</modified-files>" },
	{ t: "event", label: "folder · changed", body: "~/notes/today.md was written" },
	{ t: "event", label: "snatch_alerts: source/snatch_alerts@snatch/message", body: JSON.stringify({ value: { flows: [{ id: "flow-65a7b619", proc: "figma_agent", target: "desktop.figma.com:443", ip: "52.222.136.38", proto: "tcp", count: 3, expiresInSec: 21, sig: "com.figma.agent", parent: "launchd", path: "/Users/dev/Library/Application Support/Figma/FigmaAgent.app/Contents/MacOS/figma_agent" }] } }, null, 2), steered: true, at: now - 120_000 },
	{ t: "event", label: "terminal: ended", body: "Command: gh secret set TOKEN\nHow it went: it finished without an error after 2 s (exit code 0).\nThe last lines:\n| ✓ Set Actions secret TOKEN", pine: true },
	{ t: "goal", goal: { agent: "main", session: "main", objective: "Every link in the notes works", status: "met", note: "met after 2 rounds", round: 2, until: 5, reason: "All twelve links answer." } },
	{ t: "swarm", swarm: { agent: "main", session: "main", objective: "Write a test file for each module in src/", status: "active", note: "3 tasks are not done: round 2 of 8 starts", round: 2, until: 8 }, full: true },
	{ t: "swarm", swarm: { agent: "main", session: "main", objective: "Write a test file for each module in src/", status: "done", note: "done after 2 rounds: 16 tasks, and the answer was checked", round: 2, until: 8 } },
];
export const Notes: Story = { args: { items: notes } };

/** A memory update in the transcript: closed until the owner opens the diff. */
const memory: Made[] = [
	{ t: "user", text: "Remember that personal projects use pnpm.", at: now - 60_000 },
	{
		t: "memory",
		task: 12,
		agent: "main",
		update: {
			diff: "- Default package manager: npm\n+ Personal projects package manager: always pnpm\n+ Git: never run git push without explicit confirmation",
			added: 2,
			removed: 1,
			before: "## Preferences\n- Default package manager: npm\n",
			after: "## Preferences\n- Personal projects package manager: always pnpm\n- Git: never run git push without explicit confirmation\n",
			snippetBefore: "- Default package manager: npm",
			snippetAfter: "- Personal projects package manager: always pnpm\n- Git: never run git push without explicit confirmation",
			anchorBefore: "## Preferences",
			state: "applied",
			at: now,
		},
	},
	{ t: "answer", task: 12, agent: "main", text: "Noted in MEMORY.md.", live: false },
];
export const Memory: Story = { args: { items: memory, turns: [12] } };

/** Compaction in a conversation: running, done (expandable inline summary), and nothing-to-shorten. */
const compaction: Made[] = [
	{ t: "user", text: "Can we make the compaction summary visible instead of a black box?", at: now - 300_000 },
	{ t: "answer", task: 89, agent: "dev", text: "Yes — `live.session.compact()` already returns the full Markdown summary. I'll persist it on the compaction task and render it inline.", live: false },
	{
		t: "compact",
		task: 91,
		status: "done",
		text: "The earlier part of this conversation is now a summary: about 645925 tokens before, about 61993 after.",
		tokensBefore: 645925,
		tokensAfter: 61993,
		hasSummary: true,
		summary: [
			"## Goal",
			"Expose the conversation compaction summary inline so `/compact` is no longer a black box.",
			"",
			"## Accomplished",
			"- Persisted `meta.compaction` (`summary`, `tokensBefore`, `tokensAfter`) on compact tasks and emitted it on `done`",
			"- Added `/tasks/:id/transcript` fallback reading `type: \"compaction\"` entries from the session JSONL for older compactions",
			"- Replaced the duplicated note + assistant answer with one expandable `TraceCollapsible` row (`CompactionRow`)",
			"",
			"## Next Steps",
			"- Run full test suite and open PR with before/after screenshots",
			"",
			"<read-files>",
			"src/agents.ts",
			"desktop/src/model.ts",
			"desktop/src/Conversation.tsx",
			"</read-files>",
			"",
			"<modified-files>",
			"src/agents.ts",
			"src/types.ts",
			"desktop/src/Conversation.tsx",
			"</modified-files>",
		].join("\n"),
	},
	{ t: "compact", task: 92, status: "running", text: "Shortening the conversation: the earlier part becomes a summary…" },
	{ t: "compact", task: 93, status: "done", text: "Nothing to shorten yet: this conversation is still small." },
];
export const Compaction: Story = { args: { items: compaction } };

/** Ephemeral `/btw` side questions: settled, streaming, and error states alongside an active goal. */
const sideQuestion: Made[] = [
	{ t: "goal", goal: { agent: "main", session: "main", objective: "Run the full test suite and fix all regressions", status: "active", round: 3, until: 20, note: "not met yet: round 3 of 20 starts" }, full: true },
	{ t: "btw", btwId: "btw-1", question: "What is it waiting on right now?", text: "It is running `npm test` in round 3 (started 42s ago). Rounds 1–2 fixed the two parser failures in `src/btw.ts`.", live: false, at: now },
	{ t: "btw", btwId: "btw-2", question: "Which files has it touched so far?", text: "", live: true, at: now },
	{ t: "btw", btwId: "btw-3", question: "Check remote prod logs", text: "", live: false, error: "Cancelled.", at: now },
];
export const SideQuestion: Story = { args: { items: sideQuestion } };

// A picture of 480 by 320, drawn here: the page loads nothing from the web.
const PICTURE = `data:image/svg+xml,${encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" width="480" height="320"><rect width="480" height="320" fill="#5de4c7"/><circle cx="240" cy="160" r="90" fill="#1b1e28"/></svg>')}`;

/** A picture in the conversation: a click opens it larger over the page. */
const picture: Made[] = [{ t: "media", kind: "image", name: "okapi.svg", url: PICTURE }];
export const Picture: Story = { args: { items: picture } };

/** Pictures and files sent by the owner stay on the owner's side as stock Attachments above the bubble (single or grouped), while agent media stays on the agent's side. */
const ownerPicture: Made[] = [
	{ t: "user", text: "What does this screenshot show?", images: [{ name: "CleanShot 2026-12-05 at 4.02.46 PM@2x.png", url: PICTURE }], steer: { task: 2, into: 1, read: now }, at: now },
	{ t: "answer", task: 1, agent: "main", live: false, text: "It shows a mint rectangle with a dark circle in the center." },
	{ t: "user", text: "", files: ["notes.md"], images: [{ name: "diagram.png", url: PICTURE }], task: 3, at: now },
	{
		t: "user",
		text: "Compare both drafts with the spec and CSV.",
		images: [
			{ name: "desktop-draft.png", url: PICTURE },
			{ name: "mobile-draft.png", url: PICTURE },
		],
		files: ["spec.md", "metrics.csv"],
		task: 4,
		at: now,
	},
	{ t: "media", kind: "image", name: "from read", url: PICTURE },
];
export const OwnerPicture: Story = { args: { items: ownerPicture } };

/** The same picture, clicked: larger over the page. No docs page: it would open over the other stories. */
export const PictureLarger: Story = {
	args: { items: picture },
	tags: ["!autodocs"],
	play: async ({ canvas, userEvent }) => await userEvent.click(canvas.getByRole("button", { name: "Enlarge okapi.svg" })),
};

const quoted: Made[] = [
	{ t: "answer", task: 1, agent: "main", live: false, text: "The build passed on the second run. The first failed because the cache held an old copy of the lockfile.\n\nClearing the cache before the install keeps it from happening again." },
	{
		t: "user",
		text: "Can you do that in the workflow?",
		task: 2,
		quotes: [
			{ text: "The first failed because the cache held an old copy of the lockfile.", source: { task: 1, part: "answer" } },
			{ text: "Clearing the cache", source: { task: 1, part: "answer" } },
		],
	},
	{ t: "user", text: "", task: 3, quotes: [{ text: "The build passed on the second run.", source: { task: 1, part: "answer" } }] },
	{ t: "user", text: "> Typed as a quote by hand, without the Quote button: it stays text.", task: 4 },
	{
		t: "user",
		text: "And check the other workflows too.",
		task: 5,
		quotes: [
			{ text: "The first failed because the cache held an old copy of the lockfile.", source: { task: 1, part: "answer" }, reply: "Which cache: npm's or the runner's?" },
			{ text: "Clearing the cache before the install keeps it from happening again.", source: { task: 1, part: "answer" }, reply: "Do that, but only on main.\nThe pull requests can keep theirs." },
			{ text: "The build passed on the second run.", source: { task: 1, part: "answer" } },
		],
	},
];

/** Quotes sent with a message stay badges at the top of its bubble: a click goes back to where they were taken from. */
export const Quoted: Story = { args: { items: quoted } };

export const SentReferences: Story = {
	args: {
		items: [{
			t: "user", task: 1, at: now, text: "Compare the platform counts.",
			references: ["Northbound service on weekdays", "Southbound service on weekdays", "Archived platform readings"].map((title, i) => ({ agent: "main", session: `archive-${i}`, title })),
			quotes: [{ text: "The gate counter missed the 08:10 train.", reply: "Check the date." }],
		}],
	},
};

/** A conversation that has not loaded yet: its shape, from stock Skeleton blocks. */
export const ConversationSkeleton: Story = { args: { items: [] }, render: () => <ConversationSkeletonView /> };

/** A message of the owner's with what can be done with it: shown while the pointer or the focus is on it, and always on a touch screen. */
export const OwnerMessageActions: Story = { args: { items: [] }, render: () => <OwnerTurn text="Rename the config file and update the imports" actions={<OwnerActions at={now} text="Rename the config file and update the imports" last onRewind={() => {}} onBranch={() => {}} />} /> };

/** An answer of the agent's with what can be done with it: copy, quote, reply, and when it arrived. */
export const AnswerMessageActions: Story = {
	args: { items: [{ t: "answer", task: 1, agent: "main", live: false, at: now, text: "The build passed on the second run. The first failed because the cache held an old copy of the lockfile." }] },
};

/** The owner's turn while it loads. */
export const OwnerTurnSkeleton: Story = { args: { items: [] }, render: () => <OwnerTurn skeleton /> };

/** Where a conversation begins, while the agent is not known yet. */
export const WelcomeSkeleton: Story = { args: { items: [] }, render: () => <Welcome skeleton /> };

const COMPOSER_WIDTHS = [240, 280, 320, 384, 448, 512, 576, 672, 766] as const;

function ComposerAtWidths() {
	store.platform = "darwin";
	store.agents = [{ id: "dev", description: "Coding", model: "anthropic/claude-sonnet-4-5", mode: "auto", thinking: "medium", main: false, workspace: "/tmp/dev", delegates: [] }];
	store.taints = new Map([["dev:story-responsive", "web_fetch"]]);
	const tab = new Tab("chat", "dev", "story-responsive");
	tab.folder = "/Users/dev/dev/_test/pine/.pine/worktrees/smxcb3ed3";
	tab.repo = true;
	tab.worktree = { branch: "pine/smxcb3ed3", base: "next", path: tab.folder, repo: "/Users/dev/dev/_test/pine" };
	tab.running.add(1);
	return (
		<div className="flex flex-col gap-6">
			{COMPOSER_WIDTHS.map((w) => (
				<div key={w} data-width={w} style={{ width: w }} className="flex flex-col gap-1">
					<span className="font-mono text-xs text-muted-foreground">{w}px</span>
					<Composer tab={tab} />
				</div>
			))}
		</div>
	);
}

/**
 * The composer toolbar and footer bar across widths (from sub-minimum 240px up to full max-w-3xl 766px)
 * with every control shown (tainted + Trust thread + mic + stop + folder + worktree + model + mode):
 * controls stay on one row inside their bounds, never overlap, and visible labels never collapse into 1-letter slivers.
 */
export const ComposerResponsive: Story = {
	args: { items: [] },
	render: () => <ComposerAtWidths />,
	play: async () => {
		for (const w of COMPOSER_WIDTHS) {
			const group = await waitFor(() => document.querySelector<HTMLElement>(`[data-width="${w}"] [data-slot="input-group"]`)!);
			const box = group.getBoundingClientRect();
			const controls = [...group.querySelectorAll<HTMLElement>('[data-slot="input-group-addon"][data-align="block-end"] button, [data-slot="input-group-addon"][data-align="block-end"] [data-mark="tainted"] > span')];
			await expect(controls.length).toBeGreaterThanOrEqual(6);
			for (let i = 0; i < controls.length; i++) {
				const r = controls[i].getBoundingClientRect();
				await expect(r.left).toBeGreaterThanOrEqual(box.left - 0.5);
				await expect(r.right).toBeLessThanOrEqual(box.right + 0.5);
				await expect(r.bottom).toBeLessThanOrEqual(box.bottom + 0.5);
				if (i > 0) await expect(r.left).toBeGreaterThanOrEqual(controls[i - 1].getBoundingClientRect().right - 0.5);
			}
			const footer = await waitFor(() => document.querySelector<HTMLElement>(`[data-width="${w}"] [data-slot="composer-footer-bar"]`)!);
			const fbox = footer.getBoundingClientRect();
			const fcontrols = [...footer.querySelectorAll<HTMLElement>("button")];
			await expect(fcontrols.length).toBe(4);
			for (let i = 0; i < fcontrols.length; i++) {
				const r = fcontrols[i].getBoundingClientRect();
				await expect(r.left).toBeGreaterThanOrEqual(fbox.left - 0.5);
				await expect(r.right).toBeLessThanOrEqual(fbox.right + 0.5);
				await expect(r.top).toBeGreaterThanOrEqual(fbox.top - 0.5);
				await expect(r.bottom).toBeLessThanOrEqual(fbox.bottom + 0.5);
				if (i > 0) await expect(r.left).toBeGreaterThanOrEqual(fcontrols[i - 1].getBoundingClientRect().right - 0.5);
			}
			// Whenever a footer text label is visible, it keeps meaningful width (never a 1-letter sliver).
			for (const ctl of ["folder", "checkout", "model", "mode"] as const) {
				const label = footer.querySelector<HTMLElement>(`[data-control="${ctl}"] span`);
				if (label && getComputedStyle(label).display !== "none") {
					await expect(label.getBoundingClientRect().width).toBeGreaterThanOrEqual(24);
				}
			}
		}
	},
};

const STATUS_WIDTHS = [240, 320, 360, 480, 640] as const;

function StatusLineAtWidths() {
	const workingTab = new Tab("chat", "dev", "story-status-working");
	workingTab.running.add(1);
	workingTab.startedAt = Date.now() - (21 * 60 + 53) * 1000;
	workingTab.toolCalls = 36;
	workingTab.children.set(2, { agent: "dev", kind: "subagent", label: "reel 1", running: true, speed: { read: 2400, write: 105 }, calls: new Set() });
	workingTab.children.set(3, { agent: "dev", kind: "subagent", label: "reel 2", running: true, speed: { read: 2100, write: 98 }, calls: new Set() });
	workingTab.speed = { read: 4200 };

	const queuedTab = new Tab("chat", "dev", "story-status-queued");
	queuedTab.queued.set(4, {
		task: 4,
		agent: "dev",
		session: "story-status-queued",
		kind: "turn",
		position: 2,
		waiting: 3,
		active: 2,
		max: 2,
		model: "anthropic/claude-sonnet-4-5",
		since: Date.now() - 12_000,
	});

	return (
		<div className="flex flex-col gap-6">
			{STATUS_WIDTHS.map((w) => (
				<div key={w} data-status-width={w} style={{ width: w }} className="flex flex-col gap-1">
					<span className="font-mono text-xs text-muted-foreground">{w}px</span>
					<StatusLine tab={workingTab} />
					<StatusLine tab={queuedTab} />
				</div>
			))}
		</div>
	);
}

/**
 * The status line above the composer across widths: long status text truncates on a single line
 * with an ellipsis and keeps its full text in `title`, while any action button stays intact.
 */
export const StatusLineResponsive: Story = {
	args: { items: [] },
	render: () => <StatusLineAtWidths />,
	play: async () => {
		for (const w of STATUS_WIDTHS) {
			const wrap = await waitFor(() => document.querySelector<HTMLElement>(`[data-status-width="${w}"]`)!);
			const lines = [...wrap.querySelectorAll<HTMLElement>('[data-line="status"]')];
			await expect(lines.length).toBe(2);
			for (const line of lines) {
				const lbox = line.getBoundingClientRect();
				const content = line.querySelector<HTMLElement>('[data-slot="marker-content"]')!;
				const style = getComputedStyle(content);
				await expect(style.whiteSpace).toBe("nowrap");
				await expect(style.textOverflow).toBe("ellipsis");
				await expect(style.overflowX).toBe("hidden");
				await expect(style.fontSize).toBe("12px");
				await expect(content.title).toBe(content.textContent);
				await expect(content.getBoundingClientRect().height).toBeLessThanOrEqual(18);
				await expect(lbox.height).toBeLessThanOrEqual(26);
				const action = line.querySelector<HTMLElement>("button");
				if (action) {
					const abox = action.getBoundingClientRect();
					await expect(abox.right).toBeLessThanOrEqual(lbox.right + 0.5);
					await expect(content.getBoundingClientRect().right).toBeLessThanOrEqual(abox.left + 0.5);
				}
			}
			// Working row (no action) and queued row (with size="xs" button) share the same single-row height.
			await expect(Math.abs(lines[0].getBoundingClientRect().height - lines[1].getBoundingClientRect().height)).toBeLessThanOrEqual(1);
			if (w <= 320) {
				const workingContent = lines[0].querySelector<HTMLElement>('[data-slot="marker-content"]')!;
				await expect(workingContent.scrollWidth).toBeGreaterThan(workingContent.clientWidth);
			}
		}
	},
};

const TASK_FOOTER_WIDTHS = [768, 520, 408, 328] as const;

function TaskFooterAtWidths() {
	const runningTab = new Tab("task", "cad", "_t4521");
	runningTab.task = 4521;
	runningTab.model = "anthropic/claude-opus-4-6";
	runningTab.reasoning = "high";
	runningTab.running.add(4521);
	runningTab.thinking = true;
	runningTab.startedAt = Date.now() - 77_000;
	runningTab.toolCalls = 3;
	runningTab.tokens = { input: 31_700, output: 1_800, cached: 112_300, reasoning: 900 };
	runningTab.speed = { read: 56, write: 75 };

	const doneTab = new Tab("task", "cad", "_t4522");
	doneTab.task = 4522;
	doneTab.model = "openrouter/anthropic/claude-sonnet-4-5-20250929-extended";
	doneTab.reasoning = "medium";

	return (
		<div className="flex flex-col gap-6">
			{TASK_FOOTER_WIDTHS.map((w) => (
				<div key={w} className="max-w-full overflow-x-auto">
					<div data-task-footer-width={w} style={{ width: w }} className="flex flex-col gap-3">
						<span className="font-mono text-xs text-muted-foreground">{w}px</span>
						<TaskFooter tab={runningTab} />
						<TaskFooter tab={doneTab} />
					</div>
				</div>
			))}
		</div>
	);
}

/** Read-only task tab footer across widths: shows model and reasoning both while running (beside Stop) and once finished. */
export const TaskFooterResponsive: Story = {
	args: { items: [] },
	render: () => <TaskFooterAtWidths />,
	play: async () => {
		for (const w of TASK_FOOTER_WIDTHS) {
			const wrap = await waitFor(() => document.querySelector<HTMLElement>(`[data-task-footer-width="${w}"]`)!);
			const footers = [...wrap.querySelectorAll<HTMLElement>('[data-slot="task-footer"]')];
			await expect(footers.length).toBe(2);
			for (const footer of footers) {
				const fbox = footer.getBoundingClientRect();
				const fact = footer.querySelector<HTMLElement>('[data-slot="task-model"]')!;
				await expect(fact).toBeTruthy();
				const mbox = fact.getBoundingClientRect();
				await expect(mbox.right).toBeLessThanOrEqual(fbox.right + 0.5);
				await expect(fact.textContent).toContain(fact.dataset.reasoning!);
			}
		}
	},
};

const watchBase = Date.parse("2026-12-21T15:45:02+01:00");
const watchPrompt = 'Check if pine-social conversation "smxxdpb8m" has finished its mm-render and report the final MP4.';
const ciPrompt = "Check GitHub CI status on PR #653 and report if green or failed.";

/**
 * Consecutive identical silent (`NO_REPLY`) event runs fold into one Trace row (`6 runs · schedule: ...`),
 * break out naturally when a later tick produces an answer, and keep a trailing running tick attached live.
 */
export const SilentEventRuns: Story = {
	args: {
		running: [204],
		items: [
			{ t: "user", text: "Keep watching smxxdpb8m and tell me when the render is ready.", task: 100, at: watchBase - 60_000 },
			...[0, 1, 2, 3, 4, 5].flatMap<Made>((n) => [
				{ t: "event", task: 101 + n, label: "schedule: watch-smxxdpb8m", body: watchPrompt, at: watchBase + n * 5 * 60_000 },
				{
					t: "work",
					done: true,
					startedAt: watchBase + n * 5 * 60_000,
					ms: 9 + n,
					parts: [{ p: "tool", key: `w${n}`, tool: "read_conversation", subject: "pine-social", status: "ok", ms: 8 + (n % 4), depth: 0 }],
				},
			]),
			{ t: "event", task: 107, label: "schedule: watch-smxxdpb8m", body: watchPrompt, at: watchBase + 30 * 60_000 },
			{
				t: "work",
				done: true,
				startedAt: watchBase + 30 * 60_000,
				ms: 19,
				parts: [
					{ p: "tool", key: "w6", tool: "read_conversation", subject: "pine-social", status: "ok", ms: 11, depth: 0 },
					{ p: "tool", key: "w7", tool: "remove_schedule", subject: "watch-smxxdpb8m", status: "ok", ms: 6, depth: 0 },
				],
			},
			{ t: "answer", task: 107, agent: "pine-social", live: false, at: watchBase + 30 * 60_000 + 1200, text: "Render finished (`reel-pr-652.mp4`, 14 s). Removed `watch-smxxdpb8m`." },
			...[0, 1, 2].flatMap<Made>((n) => [
				{ t: "event", task: 201 + n, label: "schedule: watch-ci-pr-653", body: ciPrompt, at: watchBase + (33 + n * 5) * 60_000 },
				{
					t: "work",
					done: true,
					startedAt: watchBase + (33 + n * 5) * 60_000,
					ms: 390,
					parts: [{ p: "tool", key: `c${n}`, tool: "bash", subject: "gh pr checks 653 --json name,state", status: "ok", ms: 380 + n * 10, depth: 0 }],
				},
			]),
			{ t: "event", task: 204, label: "schedule: watch-ci-pr-653", body: ciPrompt, at: watchBase + 48 * 60_000 },
			{
				t: "work",
				done: false,
				startedAt: watchBase + 48 * 60_000,
				parts: [{ p: "tool", key: "c3", tool: "bash", subject: "gh pr checks 653 --json name,state", status: "run", depth: 0 }],
			},
		],
	},
};

const subagentEntries: TranscriptEntry[] = [
	{ kind: "user", text: "Check chat-titles tests, run tsc and unit tests, and report results." },
	{ kind: "thinking", text: "Let me inspect git status, read TESTS.md, and locate all TitleSuggestion references." },
	{ kind: "tool", tool: "bash", subject: "git status && git fetch origin next", ok: true, ms: 811, result: "On branch refactor/auto-titles\nnothing to commit, working tree clean" },
	{ kind: "tool", tool: "grep", subject: "TitleSuggestion", ok: true, ms: 1100, result: "desktop/src/TitleSuggestionToast.tsx:14" },
	{ kind: "tool", tool: "read", subject: "TESTS.md", ok: true, ms: 4, result: "# Tests\nDefault to zero new tests." },
	{ kind: "thinking", text: "Now run the typecheck and unit suite." },
	{ kind: "tool", tool: "bash", subject: "cd desktop && npm run check && npm run test:unit", ok: true, ms: 3420, result: "ok 184/184" },
	{ kind: "text", text: "All checks are green (184/184 unit tests passed)." },
];

/** Sub-agent / ephemeral task transcripts group thoughts and tool calls into the same Work rail as normal chats, collapsed when finished. */
export const TaskTranscript: Story = {
	args: {
		items: [
			{ t: "note", tone: "muted", text: "sub-agent of dev · task #912 · done" },
			...transcriptItems(subagentEntries, { taskId: 912, agent: "dev", live: false, startedAt: now - 12_000, finishedAt: now, ms: 12_000 }),
			{ t: "divider", text: "done · 12.0 s" },
		],
	},
	play: async ({ canvasElement }) => {
		const work = await waitFor(() => canvasElement.querySelector<HTMLElement>('[data-item="work"]')!);
		await expect(work.getAttribute("data-tools")).toBe("4");
		await expect(work.getAttribute("data-open")).toBeNull();
		const trigger = work.querySelector<HTMLButtonElement>('[data-slot="trace-collapsible-trigger"]')!;
		trigger.click();
		await waitFor(() => expect(work.getAttribute("data-open")).toBe("true"));
		await expect(work.querySelectorAll('[data-part="tool"]')).toHaveLength(4);
		await expect(work.querySelectorAll('[data-part="thought"]')).toHaveLength(2);
	},
};

/** Running sub-agent task transcript shows the live grouped Work rail before finishing. */
export const TaskTranscriptRunning: Story = {
	args: {
		running: [913],
		items: [
			{ t: "note", tone: "muted", text: "sub-agent of dev · task #913 · running" },
			...transcriptItems(subagentEntries.slice(0, -1), { taskId: 913, agent: "dev", live: true, startedAt: now - 8_000 }),
		],
	},
	play: async ({ canvasElement }) => {
		const work = await waitFor(() => canvasElement.querySelector<HTMLElement>('[data-item="work"]')!);
		await expect(work.getAttribute("data-tools")).toBe("4");
		await expect(work.textContent).toContain("4 tool calls so far");
		await expect(work.querySelectorAll('[data-part="tool"]')).toHaveLength(4);
	},
};
