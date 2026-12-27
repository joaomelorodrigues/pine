import type { Meta, StoryObj } from "@storybook/react-vite";
import type { ConversationPreviewData, PreviewAttentionItem, PreviewMetadata } from "../conversation-preview.ts";
import { ConversationPreview } from "./conversation-preview";

const meta: Meta<typeof ConversationPreview> = {
	title: "Components/ConversationPreview",
	component: ConversationPreview,
	parameters: { layout: "centered" },
	decorators: [
		(Story) => (
			<div className="w-[min(356px,calc(100vw-2rem))] overflow-hidden rounded-lg border border-border bg-popover shadow-lg">
				<Story />
			</div>
		),
	],
};

export default meta;
type Story = StoryObj<typeof ConversationPreview>;

const NOW = Date.now();

const LONG_DATA: ConversationPreviewData = {
	totalMessages: 14,
	last: NOW - 120_000,
	messages: [
		{ id: "u1", role: "owner", text: "Can we refactor the OAuth refresh token flow so concurrent requests share a single refresh?", attachments: [{ kind: "file", label: "oauth-refresh.ts" }], at: NOW - 7_200_000 },
		{ id: "a1", role: "assistant", text: "I'll inspect `oauth-refresh.ts` and wire a **single-flight promise** guard across callers.", at: NOW - 7_140_000 },
		{ id: "u2", role: "owner", text: "Let's also check retry behavior when the refresh token is revoked." },
		{ id: "a2", role: "assistant", text: "Added explicit revocation handling and cleared the cached session on `401 invalid_grant`." },
		{ id: "u3", role: "owner", text: "Looks solid — did the full test suite pass?" },
		{ id: "a3", role: "assistant", text: "All 42 auth tests pass, including concurrent 401 replay and network timeout coverage." },
		{ id: "u4", role: "owner", text: "Great, push it to the PR branch and check CI.", at: NOW - 180_000 },
		{ id: "a4", role: "assistant", text: "Pushed to `feat/oauth-singleflight` and opened **PR #1421** — CI is green.", at: NOW - 120_000 },
	],
};

const PR_METADATA: PreviewMetadata = {
	branch: "feat/oauth-singleflight",
	base: "main",
	added: 214,
	removed: 68,
	dirty: 1,
	pr: { number: 1421, state: "open", ci: "pass", title: "Share single-flight OAuth refresh across callers" },
	model: "claude-sonnet-4-6",
	messageCount: 14,
};

const MULTI_ATTENTION: PreviewAttentionItem[] = [
	{ id: "approval:1", kind: "approval", title: "Approval required", body: "Run `git push --force-with-lease origin feat/oauth-singleflight`" },
	{ id: "question:0", kind: "question", title: "Pending question · Token TTL", body: "Keep the 30-day sliding refresh TTL or tighten to 14 days?" },
	{ id: "running:1", kind: "running", title: "bash: npm test -- auth.test.ts", started: NOW - 43_000 },
];

export const Default: Story = {
	args: { data: LONG_DATA, metadata: PR_METADATA },
};

export const ShortWindow: Story = {
	args: {
		data: LONG_DATA,
		metadata: { ...PR_METADATA, base: "release/2026/integrations", model: "next-generation-extended-thinking-model-2026-11-q4" },
		className: "[--available-height:255px]",
	},
};

export const AttentionStack: Story = {
	args: { data: LONG_DATA, attention: MULTI_ATTENTION, metadata: PR_METADATA },
};

export const LoadingAndEmpty: Story = {
	render: () => (
		<div className="flex flex-col divide-y divide-border">
			<ConversationPreview data={{ loading: true, messages: [], totalMessages: 0 }} metadata={{ branch: "main", model: "claude-sonnet-4-6" }} />
			<ConversationPreview data={{ messages: [], totalMessages: 0 }} metadata={{ contextLabel: "pine", messageCount: 0 }} />
		</div>
	),
};

export const InlineChipHeader: Story = {
	args: {
		header: { title: "OAuth refresh single-flight", meta: "dev · auth · Last message 2 min ago" },
		data: LONG_DATA,
		metadata: { branch: "feat/oauth-singleflight", added: 214, removed: 68, messageCount: 14 },
	},
};

export const WithDraft: Story = {
	args: {
		data: LONG_DATA,
		draft: {
			text: "Wait — check if refresh retries on 401 when two tabs hit the endpoint at once, and compare against the auth log I pasted.",
			attachments: 1,
		},
		metadata: PR_METADATA,
	},
};

export const WithSteps: Story = {
	args: {
		data: {
			...LONG_DATA,
			runningStep: "bash: npm test -- auth.test.ts",
			steps: [
				{ text: "Inspect oauth-refresh.ts and map callers", status: "done" },
				{ text: "Wire single-flight refresh guard", status: "done" },
				{ text: "Handle 401 invalid_grant revocation", status: "done" },
				{ text: "Run auth regression suite and verify CI", status: "in_progress" },
				{ text: "Clean up scratch files", status: "pending" },
			],
		},
		metadata: PR_METADATA,
	},
};
