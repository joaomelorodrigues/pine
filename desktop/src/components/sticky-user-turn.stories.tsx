import type { Meta, StoryObj } from "@storybook/react-vite";
import { ChatScrollArea, ChatScrollButton, ChatScrollContent, ChatScrollItem, ChatScrollProvider, ChatScrollViewport } from "@/components/chat-scroll";
import { Bubble, BubbleContent } from "@/components/ui/bubble";
import { Message, MessageContent, MessageFooter } from "@/components/ui/message";
import { onColor } from "../theme.ts";
import { QuoteChip } from "./quote-chip";
import { StickyUserTurn } from "./sticky-user-turn";

const SVG_SHOT =
	"data:image/svg+xml;utf8," +
	encodeURIComponent(
		'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 120 80"><rect width="120" height="80" fill="#10131a"/><rect x="8" y="8" width="104" height="12" rx="3" fill="#1c212e"/><rect x="8" y="26" width="60" height="44" rx="4" fill="#171c26" stroke="#2c3344"/><circle cx="62" cy="56" r="12" fill="none" stroke="#d0679d" stroke-width="2.5"/></svg>',
	);

const NOOP = () => {};

function Frame({ width = "760px", height = "92px", children }: { width?: string; height?: string; children: React.ReactNode }) {
	return (
		<div className="@container relative max-w-[calc(100vw-2rem)] overflow-visible rounded-xl border bg-background" style={{ width, height }}>
			{children}
		</div>
	);
}

const meta: Meta<typeof StickyUserTurn> = {
	title: "Components/StickyUserTurn",
	component: StickyUserTurn,
	parameters: { layout: "centered" },
};

export default meta;
type Story = StoryObj<typeof StickyUserTurn>;

export const ShortText: Story = {
	render: () => (
		<Frame>
			<StickyUserTurn alwaysVisible text="Add a keyboard shortcut to toggle the Design pane." onJump={NOOP} />
		</Frame>
	),
};

export const LongMultiline: Story = {
	render: () => (
		<Frame>
			<StickyUserTurn
				alwaysVisible
				text={"Check https://drafts.csswg.org/scroll-animations-1/ first, then:\n1. Add a dedicated stuck view with zero layout shift\n2. Avoid duplicating Turn 1 under ConvHead\n3. Expand smoothly in place on hover"}
				onJump={NOOP}
			/>
		</Frame>
	),
};

export const AttachmentsAndStatus: Story = {
	render: () => (
		<Frame>
			<StickyUserTurn
				alwaysVisible
				status="queued"
				text="Compare the two screenshots against our design tokens and fix spacing."
				images={[{ url: SVG_SHOT, name: "CleanShot 10.32.png" }]}
				files={["desktop/src/Conversation.tsx"]}
				references={[{ agent: "dev", session: "design-tokens", title: "Design tokens audit" }]}
				quotes={[{ text: "Every UI is only a client.", reply: "Keep all mutations in owner.ts." }]}
				onJump={NOOP}
			/>
		</Frame>
	),
};

/** On an agent's own color, light, dark or in between: what is in the bubble keeps to that color. */
export const OnAgentColors: Story = {
	render: () => (
		<div className="flex flex-col gap-3">
			{["#ffffff", "#141414", "#5a9be0", "#d6b44a", "#e5484d"].map((color) => {
				const style = { "--primary": color, "--primary-foreground": onColor(color) } as React.CSSProperties;
				return (
					<div key={color} className="flex flex-col gap-2">
						<Frame>
							<StickyUserTurn
								alwaysVisible
								style={style}
								status="read"
								text="The watch app does not need everything the phone has."
								files={["notes.md"]}
								references={[{ agent: "dev", session: "design-tokens", title: "Design tokens audit" }]}
								quotes={[{ text: "Every UI is only a client." }]}
								onJump={NOOP}
							/>
						</Frame>
						<Bubble align="end" style={style}>
							<BubbleContent className="on-primary rounded-2xl px-3.5">
								<QuoteChip text="Does it work on iOS too?" reply="Yes, but later." />
							</BubbleContent>
						</Bubble>
					</div>
				);
			})}
		</div>
	),
};

export const ExpandedInPlace: Story = {
	render: () => (
		<Frame height="220px">
			<StickyUserTurn
				alwaysVisible
				defaultExpanded
				text={"Line 1: keep the docked pill 1 line tall at rest.\nLine 2: expand smoothly in place on hover via GPU clip-path.\nLine 3: click jumps back to the full OwnerTurn."}
				onJump={NOOP}
			/>
		</Frame>
	),
};

export const LiveScrollAnimation: Story = {
	render: () => {
		const prompt =
			"Check https://drafts.csswg.org/scroll-animations-1/ first, then:\n1. Add a sticky last owner message with zero layout shift\n2. Dock/undock via IntersectionObserver + GPU opacity/translate3d\n3. Expand smoothly in place on hover via GPU clip-path";
		return (
			<div className="@container relative h-[460px] w-[720px] max-w-[calc(100vw-2rem)] overflow-hidden rounded-xl border bg-background">
				<ChatScrollProvider>
					<ChatScrollArea>
						<StickyUserTurn text={prompt} onJump={NOOP} />
						<ChatScrollViewport>
							<ChatScrollContent className="mx-auto w-full max-w-3xl px-7 pt-6 pb-8 [&_[data-slot=bubble-content]]:text-read [&_[data-slot=message]]:text-read">
								<ChatScrollItem messageId="1">
									<Message align="end">
										<MessageContent>
											<Bubble align="end" variant="muted">
												<BubbleContent className="whitespace-pre-wrap">Earlier turn in the conversation.</BubbleContent>
											</Bubble>
										</MessageContent>
									</Message>
								</ChatScrollItem>
								<ChatScrollItem messageId="2">
									<Message align="start">
										<MessageContent>
											<p className="text-read leading-relaxed">Earlier agent answer above the last user turn.</p>
										</MessageContent>
									</Message>
								</ChatScrollItem>
								<ChatScrollItem messageId="3" data-last-user-anchor="">
									<Message align="end">
										<MessageContent>
											<Bubble align="end" variant="muted">
												<BubbleContent className="whitespace-pre-wrap">{prompt}</BubbleContent>
											</Bubble>
											<MessageFooter>just now</MessageFooter>
										</MessageContent>
									</Message>
								</ChatScrollItem>
								{Array.from({ length: 14 }, (_, i) => (
									<ChatScrollItem key={i} messageId={`a-${i}`}>
										<Message align="start">
											<MessageContent>
												<p className="text-read leading-relaxed">
													Agent response paragraph {i + 1}: scrolling past the last owner bubble smoothly docks it at the top via IntersectionObserver and GPU opacity/translate3d, then expands in place on hover.
												</p>
											</MessageContent>
										</Message>
									</ChatScrollItem>
								))}
							</ChatScrollContent>
						</ChatScrollViewport>
						<ChatScrollButton />
					</ChatScrollArea>
				</ChatScrollProvider>
			</div>
		);
	},
};
