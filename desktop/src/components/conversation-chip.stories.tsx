import type { Meta, StoryObj } from "@storybook/react-vite";
import { fn } from "storybook/test";
import { ConversationChip } from "./conversation-chip.tsx";

const meta = { title: "Components/ConversationChip", component: ConversationChip } satisfies Meta<typeof ConversationChip>;
export default meta;
type Story = StoryObj<typeof meta>;

const ref = { agent: "dev", session: "4f2a91", title: "Stripe checkout", last: Date.now() - 2 * 86_400_000 };

const samplePreview = {
	totalMessages: 1,
	last: ref.last,
	messages: [{ id: "a1", role: "assistant" as const, text: "Done: checkout session created server-side, webhook verifies signature, tests pass." }],
};

/** In the composer: clicking the chip opens it, `@` inserts its callout into the prompt, and X removes it. */
export const InComposer: Story = {
	args: {
		reference: ref,
		preview: samplePreview,
		calloutToken: '@"Stripe checkout"',
		onCallout: fn(),
		onOpen: fn(),
		onRemove: fn(),
	},
};

export const Narrow: Story = {
	args: { reference: { ...ref, title: "northboundStationSurvey".repeat(4) }, onOpen: fn(), onRemove: fn() },
	decorators: [(Story) => <div className="w-56"><Story /></div>],
};

/** In a sent message: no remove button, hover preview card. */
export const Sent: Story = {
	args: {
		reference: ref,
		preview: samplePreview,
		onOpen: fn(),
	},
};

/** Without a timestamp: shows agent id alone. */
export const Minimal: Story = {
	args: {
		reference: { agent: "finance", session: "main", title: "Q4 tax planning" },
		onOpen: fn(),
		onRemove: fn(),
	},
};

/** Full unified ConversationPreview inside ConversationChip hover card. */
export const FullPreview: Story = {
	args: {
		reference: ref,
		preview: {
			totalMessages: 8,
			last: ref.last,
			messages: [
				{ id: "u1", role: "owner", text: "Wire up Stripe Checkout with webhook signature verification." },
				{ id: "a1", role: "assistant", text: "Done: checkout session created server-side, webhook verifies signature, tests pass." },
			],
		},
		metadata: { branch: "pine/stripe-checkout", pr: { number: 42, state: "open", ci: "pass" }, messageCount: 8 },
		onOpen: fn(),
	},
};
