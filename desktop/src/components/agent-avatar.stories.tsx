import type { Meta, StoryObj } from "@storybook/react-vite";
import { AvatarBadge } from "@/components/ui/avatar";
import { AGENT_COLORS } from "../theme.ts";
import { AgentAvatar as Avatar } from "./agent-avatar.tsx";

// An agent's initial: the stock avatar without a color of its own, drawn in its color with one.
const meta = { title: "Components/AgentAvatar", component: Avatar } satisfies Meta<typeof Avatar>;
export default meta;
type Story = StoryObj<typeof meta>;

/** An agent without a color: the stock avatar, as every agent had before. */
export const AgentAvatar: Story = { args: { agent: { id: "main" } } };

/** The main agent: pine's mark in place of its initial. */
export const AgentAvatarMain: Story = { args: { agent: { id: "main", main: true }, size: "lg" } };

/** An agent in coral. */
export const AgentAvatarColored: Story = { args: { agent: { id: "scout", color: "#e0805a" }, size: "lg" } };

/** Every preset at the side bar's size, beside an agent without one. */
export const AgentAvatarPresets: Story = {
	args: { agent: { id: "main" }, size: "sm" },
	render: (args) => (
		<div className="flex items-center gap-2">
			<Avatar {...args} />
			{AGENT_COLORS.map((c) => (
				<Avatar key={c.hex} agent={{ id: c.name, color: c.hex }} size={args.size} />
			))}
		</div>
	),
};

/** Inline icon size (`xs`, 16px), with its matching skeleton. */
export const AgentAvatarInline: Story = {
	args: { agent: { id: "scout", color: "#e0805a" }, size: "xs" },
	render: () => (
		<div className="flex items-center gap-2">
			<Avatar agent={{ id: "main", main: true }} size="xs" />
			<Avatar agent={{ id: "scout", color: "#e0805a" }} size="xs" />
			<Avatar skeleton size="xs" />
		</div>
	),
};

/** Initials in place of the first letter: one emoji, two letters, two emoji, at every size and on the main agent. */
export const AgentAvatarInitials: Story = {
	args: { agent: { id: "scout", initials: "🦊" }, size: "lg" },
	render: () => (
		<div className="flex flex-col gap-2">
			{(["xs", "sm", "default", "lg"] as const).map((size) => (
				<div key={size} className="flex items-center gap-2">
					<Avatar agent={{ id: "scout", color: "#e0805a", initials: "🦊" }} size={size} />
					<Avatar agent={{ id: "books", color: "#5a8de0", initials: "AB" }} size={size} />
					<Avatar agent={{ id: "coder", initials: "🧑‍💻🚀" }} size={size} />
					<Avatar agent={{ id: "main", main: true, initials: "7" }} size={size} />
				</div>
			))}
		</div>
	),
};

export const InitialsWithActivity: Story = {
	args: { agent: { id: "coder", initials: "🧑‍💻🚀" }, size: "sm" },
	render: (args) => <Avatar {...args} aria-label="coder"><AvatarBadge /></Avatar>,
};

/** While it loads: its own shape, from stock Skeleton blocks. */
export const AgentAvatarSkeleton: Story = { args: { skeleton: true } as never };

/** Bloub's finishes, and shapes of pine's, of its animals and of Bloub's, on the main agent's color and one with its own. */
export const AgentAvatarMaterials: Story = {
	args: { agent: { id: "scout" }, size: "lg" },
	render: () => (
		<div className="flex flex-col gap-2">
			{["flat", "plush", "sticker", "matrix"].map((material) => (
				<div key={material} className="flex items-center gap-2">
					{["pine", "acorn", "cabin", "cat", "bunny", "hedgehog", "cloud", "ghost"].map((shape) => (
						<Avatar key={shape} agent={{ id: shape, color: "#e0805a", shape, material }} size="lg" />
					))}
					<Avatar agent={{ id: "main", main: true, material }} size="lg" />
				</div>
			))}
		</div>
	),
};
