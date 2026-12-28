import type { Meta, StoryObj } from "@storybook/react-vite";
import type { PeerSummary } from "./api.ts";
import { PairDialog, PeerDetailView } from "./Peers.tsx";

// Settings > Pair > a computer: what it is called, and the address that stays.

const peer: PeerSummary = {
	name: "studio", label: "Estúdio da Ana", peerId: "q1w2e3r4t5y6", shortId: "q1w2e3r4", trust: "owner", agents: ["*"], approval: "auto", rateLimit: 0, usage: 0, files: true,
	transport: "webrtc", online: true, remoteAgents: [], addedAt: 0,
};

const meta = { title: "Peer", parameters: { layout: "padded" } } satisfies Meta;
export default meta;

export const Detail: StoryObj = { render: () => <PeerDetailView peer={peer} onBack={() => {}} onChanged={() => {}} onRemoved={() => {}} /> };
export const Pairing: StoryObj = { tags: ["!autodocs"], render: () => <PairDialog open onOpenChange={() => {}} initialTab="invite" onAddSsh={async () => {}} onPaired={() => {}} /> };
