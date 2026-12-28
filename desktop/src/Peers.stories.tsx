import type { Meta, StoryObj } from "@storybook/react-vite";
import { useState } from "react";
import type { PeerSummary, Provider } from "./api.ts";
import { PairDialog, PeerDetailView, PeerModels } from "./Peers.tsx";
import { Page } from "./settings-parts.tsx";

// Settings > Pair > a computer: which of this computer's models the other one may use.

const peer: PeerSummary = {
	name: "studio", label: "Estúdio da Ana", access: "full", peerId: "q1w2e3r4t5y6", shortId: "q1w2e3r4", trust: "owner", agents: ["*"], approval: "auto", rateLimit: 0, usage: 0, files: true,
	models: [], modelRate: 0, modelUsage: 0, borrowed: [], transport: "webrtc", online: true, remoteAgents: [], addedAt: 0,
};
const providers: Provider[] = [
	{ id: "anthropic", name: "Anthropic", signedIn: true, via: "oauth", models: 12, oauth: true },
	{ id: "openai-codex", name: "OpenAI Codex", signedIn: true, via: "oauth", models: 6, oauth: true },
	{ id: "lmstudio", name: "lmstudio", signedIn: true, via: "api_key", models: 1, oauth: false },
];

function Models({ start, loaded = providers }: { start?: Partial<PeerSummary>; loaded?: Provider[] | null }) {
	const [now, setNow] = useState<PeerSummary>({ ...peer, ...start });
	return (
		<Page title={now.label} lead="Online · Direct P2P">
			<PeerModels peer={now} providers={loaded ?? undefined} onChange={(patch) => setNow((p) => ({ ...p, ...patch }))} />
		</Page>
	);
}

// The page asks the daemon for the providers signed in to.
window.pine.call = async (_method, url) => (url === "/models/providers" ? { ok: true, status: 200, data: providers } : { ok: false, status: 404, data: { error: `no stand-in for ${url}` } });

const meta = { title: "Peer models", component: Models, parameters: { layout: "padded" } } satisfies Meta<typeof Models>;
export default meta;
type Story = StoryObj<typeof meta>;

/** Nothing is shared until the owner turns a provider on. */
export const Off: Story = {};
/** One provider shared, some models of another, and models of the other computer to use here. */
export const Shared: Story = { args: { start: { models: ["anthropic/*", "openai-codex/gpt-5"], modelRate: 100, modelUsage: 37, borrowed: ["google/gemini-pro", "xai/grok"] } } };
export const NoSignIn: Story = { args: { loaded: [] } };
export const Loading: Story = { args: { loaded: null } };

/** The whole page of a computer that may only use models. */
export const ModelsOnly: Story = { render: () => <PeerDetailView peer={{ ...peer, access: "models", models: ["anthropic/*"] }} onBack={() => {}} onChanged={() => {}} onRemoved={() => {}} /> };
/** Pairing: what the other computer may do here is chosen before the link is made. */
export const Pairing: Story = { tags: ["!autodocs"], render: () => <PairDialog open onOpenChange={() => {}} initialTab="invite" onAddSsh={async () => {}} onPaired={() => {}} /> };
