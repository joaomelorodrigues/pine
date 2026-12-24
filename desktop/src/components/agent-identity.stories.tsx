import type { Meta, StoryObj } from "@storybook/react-vite";
import { useState } from "react";
import { fn } from "storybook/test";
import { Button } from "@/components/ui/button";
import { AgentAvatar } from "./agent-avatar.tsx";
import { AgentAvatarPicker, AgentNameInput } from "./agent-identity.tsx";

// An agent's avatar and name, changed where they are shown: the color and initials on its avatar, the name in place.
const meta = { title: "Components/AgentIdentity", component: AgentAvatarPicker } satisfies Meta<typeof AgentAvatarPicker>;
export default meta;
type Story = StoryObj<typeof meta>;

const avatarButton = (id: string) => <Button variant="ghost" size="icon" className="rounded-full" aria-label={`Avatar of ${id}`} />;

/** The avatar of an agent in coral, open: None, the presets drawn as its avatar would be, Other, and its initials. */
export const ColorPicker: Story = {
	args: { agent: { id: "scout", color: "#e0805a" }, onChange: fn(), onInitials: fn(), onShape: fn(), trigger: avatarButton("scout"), open: true },
	render: (args) => {
		const [color, setColor] = useState(args.agent.color);
		const [initials, setInitials] = useState(args.agent.initials);
		return (
			<AgentAvatarPicker {...args} agent={{ ...args.agent, color, initials }} onChange={(c) => (setColor(c === "none" ? undefined : c), args.onChange(c))} onInitials={(i) => (setInitials(i === "none" ? undefined : i), args.onInitials(i))}>
				<AgentAvatar agent={{ id: args.agent.id, color, initials }} />
			</AgentAvatarPicker>
		);
	},
};

/** An agent with an emoji for its avatar: the presets show it, and None beside the field takes it away. */
export const InitialsPicker: Story = {
	args: { agent: { id: "scout", color: "#e0805a", initials: "🦊" }, onChange: fn(), onInitials: fn(), onShape: fn(), trigger: avatarButton("scout"), open: true },
	render: (args) => (
		<AgentAvatarPicker {...args}>
			<AgentAvatar agent={args.agent} />
		</AgentAvatarPicker>
	),
};

export const LongAgentName: Story = {
	args: { ...InitialsPicker.args, agent: { id: "northboundplatformmeasurements", color: "#e0805a", initials: "🧑‍💻🚀" }, trigger: avatarButton("northboundplatformmeasurements") },
	render: InitialsPicker.render,
};

/** An agent without a color of its own: None is chosen, and Other shows a neutral grey. */
export const ColorPickerNone: Story = {
	args: { agent: { id: "main" }, onChange: fn(), onInitials: fn(), onShape: fn(), trigger: avatarButton("main"), open: true },
	render: (args) => (
		<AgentAvatarPicker {...args}>
			<AgentAvatar agent={args.agent} />
		</AgentAvatarPicker>
	),
};

/** The name made editable, as a click on it on the agent's page or Rename in the side bar does. */
export const NameInput: Story = {
	args: { agent: { id: "scout" }, onChange: fn(), onInitials: fn(), onShape: fn(), trigger: avatarButton("scout") },
	render: () => <AgentNameInput id="scout" agents={[{ id: "scout" }]} className="max-w-60" onDone={fn()} />,
};

/** A name that cannot be an agent's id ("-" first) is marked, and leaving the field sends nothing. */
export const NameInputInvalid: Story = {
	args: { agent: { id: "scout" }, onChange: fn(), onInitials: fn(), onShape: fn(), trigger: avatarButton("scout") },
	render: () => <AgentNameInput id="<scout>" agents={[]} className="max-w-60" onDone={fn()} />,
};
