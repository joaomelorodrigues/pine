// Unified Participants side-panel tab (CodePanel > Participants, right of Agent).
// Renders everyone in the conversation indifferently (humans + agents) for both
// host-side shared chats and guest-side LiveShare rooms, with the same ParticipantHovercard.
import { AtSignIcon, CheckIcon, DownloadIcon, PencilIcon, UsersIcon, XIcon } from "lucide-react";
import { useEffect, useState } from "react";
import {
	a2aCardToProfileFields,
	type ParticipantProfile,
	ParticipantsList,
} from "@/components/participant-hovercard";
import { ParticipantsBody } from "@/components/share-popover";
import { Button } from "@/components/ui/button";
import { Empty, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from "@/components/ui/empty";
import { Input } from "@/components/ui/input";
import { ScrollContent } from "@/components/scroll-content";
import { ScrollArea } from "@/components/ui/scroll-area";
import { a2aCardIsExportable } from "../../../src/a2a-sanitize.ts";
import { shareRoleCanChat } from "../../../src/live-links.ts";
import { type A2AAgentCard, api, type RemoteShareSummary, type RoomAgentInfo } from "../api.ts";
import type { GuestShareSnapshot } from "../bridge.ts";
import { store, type Tab, useModel } from "../model.ts";

export interface BuildLiveShareParticipantsOptions {
	share: RemoteShareSummary;
	snapshot?: GuestShareSnapshot;
	displayName: string;
	canChat: boolean;
	online: boolean;
	a2aCards: A2AAgentCard[];
	workingAgents: Array<{ grantId?: string; agent: string }>;
	onEditName: () => void;
	onMention: (handle: string) => void;
	onClone: () => void;
}

/** Single source of truth for building unified LiveShare participant profiles (humans + agents). */
export function buildLiveShareParticipants(opts: BuildLiveShareParticipantsOptions) {
	const { share, snapshot, displayName, canChat, online, a2aCards, workingAgents, onEditName, onMention, onClone } = opts;
	const hostName = snapshot?.hostName || share.hostName || "Host";
	const turns = snapshot?.turns ?? [];
	const roomAgents: RoomAgentInfo[] = snapshot?.agents ?? [];
	const agentInfo = snapshot?.agent ?? {
		id: share.remoteAgent,
		color: share.agentMeta?.color,
		initials: share.agentMeta?.initials,
		description: share.agentMeta?.description,
	};

	const a2aCardByAgent = new Map<string, A2AAgentCard>();
	for (const card of a2aCards) a2aCardByAgent.set(card.name, card);

	const hostProfile: ParticipantProfile = {
		id: `host:${hostName}`,
		name: hostName,
		avatar: { id: hostName, neutral: true },
		online,
		roleLabel: "Host",
		hostLabel: hostName,
	};

	const myRole = snapshot?.role ?? share.role;
	const myProfile: ParticipantProfile = {
		id: `guest:${share.grantId ?? "me"}`,
		name: displayName,
		avatar: { id: displayName, neutral: true },
		online: !share.revoked,
		roleLabel: myRole === "collaborator" ? "You · Collaborator" : canChat ? "You · Can chat" : "You · View only",
		actions: canChat
			? [
					{
						label: "Edit name",
						icon: <PencilIcon data-icon="inline-start" />,
						variant: "outline",
						onClick: onEditName,
					},
				]
			: undefined,
	};

	const otherHumans = new Map<string, ParticipantProfile>();
	for (const t of turns) {
		if (t.kind === "guest" && t.participant) {
			const gid = t.participant.grantId;
			if (gid && gid === share.grantId) continue;
			const key = `guest:${gid || t.participant.name}`;
			if (!otherHumans.has(key)) {
				otherHumans.set(key, {
					id: key,
					name: t.participant.name,
					avatar: { id: t.participant.name, neutral: true },
					online,
					roleLabel: "Guest",
				});
			}
		}
	}

	const workingKeys = new Set(workingAgents.map((w) => `${w.grantId ?? "host"}:${w.agent}`));
	const agentProfileMap = new Map<string, ParticipantProfile>();
	const agentProfiles: ParticipantProfile[] = roomAgents.map((a) => {
		const isHostAgent = a.owner === "host";
		const isMyAgent = a.owner === "guest" && a.grantId === share.grantId;
		const localInfo = isMyAgent ? store.agent(a.id) : undefined;
		const card = isHostAgent ? a2aCardByAgent.get(a.id) : undefined;
		const cardFields = a2aCardToProfileFields(card);
		const exportable = card ? a2aCardIsExportable(card) : false;
		const isWorking = workingKeys.has(`${isHostAgent ? "host" : (a.grantId ?? "guest")}:${a.id}`);
		const meta: string[] = [...(cardFields.meta ?? [])];
		if (!isMyAgent && !meta.includes("Sandboxed")) meta.push("Sandboxed");

		const actions: ParticipantProfile["actions"] = [];
		if (canChat && a.online && online) {
			actions.push({
				label: `@${a.handle}`,
				icon: <AtSignIcon data-icon="inline-start" />,
				variant: "secondary",
				onClick: () => onMention(a.handle),
			});
		}
		if (exportable && online) {
			actions.push({
				label: "Clone",
				icon: <DownloadIcon data-icon="inline-start" />,
				variant: "outline",
				onClick: onClone,
			});
		}

		const profile: ParticipantProfile = {
			id: `agent:${isHostAgent ? "host" : (a.grantId ?? "guest")}:${a.id}`,
			name: a.id,
			handle: a.handle,
			avatar: {
				id: a.id,
				color: a.color ?? localInfo?.color,
				initials: a.initials ?? localInfo?.initials,
				main: isMyAgent && Boolean(localInfo?.main),
			},
			online: a.online && online,
			working: isWorking,
			roleLabel: isHostAgent
				? `${hostName}'s agent`
				: isMyAgent
					? "Your agent"
					: `${a.ownerName || "Guest"}'s agent`,
			hostLabel: isHostAgent ? hostName : a.ownerName,
			description: cardFields.description ?? a.description ?? (a.id === agentInfo.id ? agentInfo.description : localInfo?.description),
			version: cardFields.version,
			skills: cardFields.skills,
			meta: meta.length > 0 ? meta : undefined,
			actions: actions.length > 0 ? actions : undefined,
		};
		agentProfileMap.set(`${a.owner}:${a.grantId ?? ""}:${a.id}`, profile);
		if (!agentProfileMap.has(`by-id:${a.id}`)) agentProfileMap.set(`by-id:${a.id}`, profile);
		return profile;
	});

	if (agentProfiles.length === 0) {
		const primaryCard = a2aCardByAgent.get(agentInfo.id);
		const cardFields = a2aCardToProfileFields(primaryCard);
		const fallback: ParticipantProfile = {
			id: `agent:host:${agentInfo.id}`,
			name: agentInfo.id,
			handle: agentInfo.id,
			avatar: { id: agentInfo.id, color: agentInfo.color, initials: agentInfo.initials },
			online,
			roleLabel: `${hostName}'s agent`,
			hostLabel: hostName,
			description: cardFields.description ?? agentInfo.description,
			version: cardFields.version,
			skills: cardFields.skills,
			meta: cardFields.meta,
		};
		agentProfiles.push(fallback);
		agentProfileMap.set(`host::${agentInfo.id}`, fallback);
		agentProfileMap.set(`by-id:${agentInfo.id}`, fallback);
	}

	const participants: ParticipantProfile[] = [
		hostProfile,
		myProfile,
		...otherHumans.values(),
		...agentProfiles,
	];

	return { participants, hostProfile, myProfile, otherHumans, agentProfileMap, a2aCardByAgent };
}

/** Total participant count shown on the CodePanel > Participants tab badge. */
export function participantsCountForTab(tab: Tab): number {
	const s = store;
	if (tab.kind === "live-share") {
		const shareId = tab.liveShareId ?? tab.session;
		const share = s.remoteShareOf(shareId);
		const snap = s.liveShareSnapshots.get(shareId) ?? share?.snapshot;
		if (!share) return 0;
		const seenHumans = new Set<string>();
		seenHumans.add(`host:${snap?.hostName || share.hostName || "Host"}`);
		seenHumans.add(`guest:${share.grantId ?? "me"}`);
		for (const t of snap?.turns ?? []) {
			if (t.kind === "guest" && t.participant) {
				const gid = t.participant.grantId;
				if (gid && gid === share.grantId) continue;
				seenHumans.add(`guest:${gid || t.participant.name}`);
			}
		}
		const roomAgents = snap?.agents ?? [];
		const agentCount = roomAgents.length > 0 ? roomAgents.length : 1;
		return seenHumans.size + agentCount;
	}
	if (tab.kind === "chat") {
		const share = tab.isDraft ? undefined : s.shareOf(tab.agent, tab.session);
		if (!share) return 0;
		const grants = share.grants ?? [];
		const roomAgents = share.roomAgents ?? [];
		const extraHostAgents = roomAgents.filter((a) => a.owner === "host" && a.id !== tab.agent);
		const guestAgents = roomAgents.filter((a) => a.owner === "guest");
		// Host ("You") + primary host agent + extra host agents + guests + guest agents
		return 2 + extraHostAgents.length + grants.length + guestAgents.length;
	}
	return 0;
}

/** True when the conversation has an active share or is itself a guest LiveShare room. */
export function hasParticipantsForTab(tab: Tab): boolean {
	if (tab.kind === "live-share") return true;
	if (tab.kind !== "chat" || tab.isDraft) return false;
	const share = store.shareOf(tab.agent, tab.session);
	return Boolean(share && (share.grants.length > 0 || share.invites.length > 0));
}

function LiveShareParticipantsView({ tab }: { tab: Tab }) {
	const s = useModel(store);
	useModel(tab);
	const shareId = tab.liveShareId ?? tab.session;
	const share = s.remoteShareOf(shareId);
	const snapshot = s.liveShareSnapshots.get(shareId) ?? share?.snapshot;
	const [a2aCards, setA2ACards] = useState<A2AAgentCard[]>([]);
	const [editingName, setEditingName] = useState(false);
	const [nameDraft, setNameDraft] = useState(s.guestDisplayName);

	useEffect(() => {
		setNameDraft(s.guestDisplayName);
	}, [s.guestDisplayName]);

	useEffect(() => {
		if (!share || !share.online || share.revoked) {
			setA2ACards([]);
			return;
		}
		let cancelled = false;
		void api
			.remoteShareA2ACards(share.id)
			.then((res) => {
				if (cancelled) return;
				setA2ACards(Array.isArray(res?.cards) ? res.cards : []);
			})
			.catch(() => {
				if (!cancelled) setA2ACards([]);
			});
		return () => {
			cancelled = true;
		};
	}, [share?.id, share?.online, share?.revoked]);

	if (!share) {
		return (
			<Empty>
				<EmptyHeader>
					<EmptyMedia variant="icon">
						<UsersIcon />
					</EmptyMedia>
					<EmptyTitle>No shared conversation</EmptyTitle>
					<EmptyDescription>Open a shared conversation to see its participants.</EmptyDescription>
				</EmptyHeader>
			</Empty>
		);
	}

	const online = share.online && !share.revoked;
	const canChat = shareRoleCanChat(snapshot?.role ?? share.role) && !share.revoked;
	const displayName = s.guestDisplayName || "Guest";
	const workingAgents = snapshot?.workingAgents ?? [];

	const { participants } = buildLiveShareParticipants({
		share,
		snapshot,
		displayName,
		canChat,
		online,
		a2aCards,
		workingAgents,
		onEditName: () => setEditingName(true),
		onMention: (handle) => {
			window.dispatchEvent(
				new CustomEvent("pine:room-mention", { detail: { shareId: share.id, handle } }),
			);
		},
		onClone: () => store.openSettings("agents"),
	});

	const saveName = () => {
		const trimmed = nameDraft.trim();
		if (trimmed) store.setGuestDisplayName(trimmed);
		setEditingName(false);
	};

	return (
		<ScrollArea className="flex min-h-0 min-w-0 flex-1 flex-col *:data-[slot=scroll-area-viewport]:scroll-fade">
			<ScrollContent className="flex flex-col gap-2 p-3" data-slot="code-participants-panel">
				{editingName ? (
					<div className="flex items-center gap-1.5 rounded-lg border border-border/60 bg-muted/40 p-2">
						<Input
							value={nameDraft}
							onChange={(e) => setNameDraft(e.target.value)}
							onKeyDown={(e) => {
								if (e.key === "Enter") saveName();
								if (e.key === "Escape") {
									setNameDraft(displayName);
									setEditingName(false);
								}
							}}
							placeholder="Your display name"
							maxLength={40}
							className="h-7 flex-1 text-xs"
							autoFocus
						/>
						<Button size="icon-xs" variant="secondary" aria-label="Save name" onClick={saveName}>
							<CheckIcon />
						</Button>
						<Button
							size="icon-xs"
							variant="ghost"
							aria-label="Cancel"
							onClick={() => {
								setNameDraft(displayName);
								setEditingName(false);
							}}
						>
							<XIcon />
						</Button>
					</div>
				) : null}
				<ParticipantsList participants={participants} hoverSide="left" />
			</ScrollContent>
		</ScrollArea>
	);
}

/** Side-panel Participants view rendered inside CodePanel (right of Agent). */
export function ParticipantsPanel({ tab }: { tab: Tab }) {
	const s = useModel(store);
	useModel(tab);

	if (tab.kind === "live-share") {
		return <LiveShareParticipantsView tab={tab} />;
	}

	const share = tab.isDraft ? undefined : s.shareOf(tab.agent, tab.session);
	const hasShare = Boolean(share && (share.grants.length > 0 || share.invites.length > 0));
	if (!hasShare) {
		return (
			<Empty>
				<EmptyHeader>
					<EmptyMedia variant="icon">
						<UsersIcon />
					</EmptyMedia>
					<EmptyTitle>Not shared yet</EmptyTitle>
					<EmptyDescription>
						Only you and {tab.agent} are in this conversation. Share it from the composer to invite people and agents.
					</EmptyDescription>
				</EmptyHeader>
			</Empty>
		);
	}

	return (
		<ScrollArea className="flex min-h-0 min-w-0 flex-1 flex-col *:data-[slot=scroll-area-viewport]:scroll-fade">
			<ScrollContent className="flex flex-col" data-slot="code-participants-panel">
				<ParticipantsBody
					agent={tab.agent}
					session={tab.session}
					share={share}
					inPanel
					onClose={() => store.close("code")}
				/>
			</ScrollContent>
		</ScrollArea>
	);
}
