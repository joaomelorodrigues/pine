import type { Meta, StoryObj } from "@storybook/react-vite";
import { useState } from "react";
import { shareRoleCanChat, type ShareRole } from "../../src/live-links.ts";
import type { RemoteShareSummary } from "./api.ts";
import type { GuestShareSnapshot } from "./bridge.ts";
import { LiveShareComposer } from "./LiveShareComposer.tsx";
import { store, Tab } from "./model.ts";

function Box({
	draft = "",
	role = "chat",
	online = true,
	connecting = false,
	revoked = false,
	ownerRoom = true,
	editingNameInitial = false,
}: {
	draft?: string;
	role?: ShareRole;
	online?: boolean;
	connecting?: boolean;
	revoked?: boolean;
	ownerRoom?: boolean;
	editingNameInitial?: boolean;
}) {
	const [editingName, setEditingName] = useState(editingNameInitial);
	const shareId = `story-${role}-${online ? "on" : "off"}-${revoked ? "rev" : "ok"}`;
	const tab = new Tab("live-share", "mm", shareId);
	tab.liveShareId = shareId;
	tab.draft = draft;

	store.agents = [
		{ id: "main", main: true, description: "Primary assistant", color: "#5de4c7", initials: "MA", workspace: "/tmp/main", model: "claude", mode: "auto", thinking: "medium", delegates: [] },
		{ id: "dev", main: false, description: "Coding agent", color: "#38bdf8", initials: "DE", workspace: "/tmp/dev", model: "claude", mode: "auto", thinking: "medium", delegates: [] },
	];

	const snapshot: GuestShareSnapshot = {
		shareId,
		role,
		title: "Room board rollout",
		hostName: "mm",
		agent: { id: "dev", color: "#38bdf8", initials: "DE" },
		session: "a2a-room-board",
		running: false,
		turns: [],
		agents: [
			{
				id: "dev",
				handle: "dev:mm",
				qualifiedHandle: "dev:mm",
				owner: "host",
				ownerName: "mm",
				online,
				color: "#38bdf8",
				initials: "DE",
			},
		],
	};

	const share: RemoteShareSummary = {
		id: shareId,
		role,
		grantId: "guest-grant-1",
		hostPeerId: "peer-mm",
		hostName: "mm",
		remoteAgent: "dev",
		remoteSession: "a2a-room-board",
		title: "Room board rollout",
		agentMeta: { id: "dev", color: "#38bdf8", initials: "DE" },
		broughtAgents: ["main"],
		addedAt: Date.now() - 3600_000,
		lastSeenAt: Date.now(),
		online,
		revoked,
		ownerRoom,
		snapshot,
	};

	return (
		<div className="flex min-h-[240px] w-full flex-col justify-end">
			<LiveShareComposer
				tab={tab}
				share={share}
				snapshot={snapshot}
				hostName="mm"
				agentInfo={{ id: "dev", color: "#38bdf8", initials: "DE" }}
				canChat={shareRoleCanChat(role) && !revoked}
				online={online && !revoked}
				connecting={connecting}
				displayName="Antoine"
				editingName={editingName}
				onEditingNameChange={setEditingName}
			/>
		</div>
	);
}

const meta = { component: Box, parameters: { layout: "padded" } } satisfies Meta<typeof Box>;
export default meta;
type Story = StoryObj<typeof meta>;

export const OnlineEmpty: Story = { args: {} };

export const OnlineDraft: Story = {
	args: { draft: "Hey @dev:mm can you check @board#12?" },
};

export const EditingDisplayName: Story = {
	args: { editingNameInitial: true },
};

export const Offline: Story = {
	args: { online: false },
};

export const ViewerReadOnly: Story = {
	args: { role: "viewer" },
};

export const Revoked: Story = {
	args: { revoked: true, online: false },
};
