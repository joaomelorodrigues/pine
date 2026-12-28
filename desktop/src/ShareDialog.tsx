// Destination picker for content shared into Pine from another app on mobile (Android ACTION_SEND /
// iOS Share Extension). Shows a compact preview of what arrived (text, link, local image thumbnail,
// or files — never fetching remote URLs) and lets the owner route it to the current conversation,
// a new conversation with any agent, or an existing conversation. Takes all data as props so
// stories need no bridge.
import { FileTextIcon, Link2Icon } from "lucide-react";
import { useMemo, useRef, useState } from "react";
import { useMediaQuery } from "usehooks-ts";
import { lookOf } from "@/components/agent-face";
import { AgentAvatar } from "@/components/agent-avatar";
import { fileIconOf } from "@/components/file-icon";
import { Badge } from "@/components/ui/badge";
import { Command, CommandEmpty, CommandGroup, CommandInput, CommandItem, CommandList, CommandSeparator } from "@/components/ui/command";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Item, ItemContent, ItemDescription, ItemMedia, ItemTitle } from "@/components/ui/item";
import { Separator } from "@/components/ui/separator";
import { Spinner } from "@/components/ui/spinner";
import type { AgentInfo } from "./api.ts";
import { orderShareAgents, type IncomingShare, type SharedFile } from "./bridge.ts";
import { useNamedLine } from "./lists.tsx";
import { baseName, size } from "./text.ts";
import { agentName } from "./agent-names.ts";

export interface ShareConversationOption {
	agent: string;
	session: string;
	title: string;
	folder?: string;
	last: number;
	current?: boolean;
}

export interface ShareDialogProps {
	share: IncomingShare;
	agents: AgentInfo[];
	conversations: ShareConversationOption[];
	activeAgent?: string;
	/** Local `blob:` URL preview for the first shared image (never fetched from the network). */
	previewUrl?: string;
	busy?: boolean;
	onPick: (dest: { agent: string; session?: string }) => void;
	onCancel: () => void;
}

function matches(query: string, ...fields: (string | undefined)[]): boolean {
	const needle = query.trim().toLowerCase();
	if (!needle) return true;
	const haystack = fields.filter(Boolean).join(" ").toLowerCase();
	return needle.split(/\s+/).every((word) => haystack.includes(word));
}

/** Extracts the first `http(s)` URL and its host from shared text, without touching the network. */
function firstLink(text: string): { url: string; host: string; rest: string } | undefined {
	const match = text.match(/https?:\/\/[^\s<>()]+/i);
	if (!match) return undefined;
	const url = match[0].replace(/[.,;:!?)]+$/, "");
	try {
		const host = new URL(url).hostname.replace(/^www\./i, "");
		const rest = text.replace(match[0], "").replace(/\s+/g, " ").trim();
		return { url, host, rest };
	} catch {
		return undefined;
	}
}

function previewMeta(text: string | undefined, files: SharedFile[]) {
	const firstImage = files.find((f) => f.mime.startsWith("image/"));
	const firstFile = firstImage ?? files[0];
	const link = text ? firstLink(text) : undefined;
	if (firstFile) {
		const title = files.length === 1 ? firstFile.name : `${files.length} files`;
		const detail = text ?? (files.length === 1 && firstFile.size > 0 ? size(firstFile.size) : undefined);
		return { kind: firstImage ? ("image" as const) : ("file" as const), firstFile, title, description: detail };
	}
	if (link) {
		return {
			kind: "link" as const,
			firstFile: undefined,
			title: link.rest || link.host,
			description: link.rest ? link.url : link.url.replace(/^https?:\/\//i, ""),
		};
	}
	return { kind: "text" as const, firstFile: undefined, title: undefined, description: text };
}

function agentAvatarOf(id: string, agents: Map<string, AgentInfo>) {
	const info = agents.get(id);
	return info ? { id: info.id, color: info.color, initials: info.initials, ...lookOf(info), main: info.id === "main" } : { id, main: id === "main" };
}

export function ShareDialog({ share, agents, conversations, activeAgent, previewUrl, busy, onPick, onCancel }: ShareDialogProps) {
	const [query, setQuery] = useState("");
	// On touch screens, keep initial focus on the popup so the soft keyboard does not cover the list.
	const touch = useMediaQuery("(pointer: coarse)");
	const popup = useRef<HTMLDivElement>(null);

	const agentMap = useMemo(() => new Map(agents.map((a) => [a.id, a])), [agents]);
	const orderedAgents = useMemo(() => orderShareAgents(agents, activeAgent), [agents, activeAgent]);

	const current = useMemo(() => conversations.find((c) => c.current), [conversations]);
	const showCurrent = current && matches(query, current.title, current.agent, current.folder);

	const shownAgents = useMemo(() => orderedAgents.filter((a) => matches(query, a.id, a.description, "new conversation")), [orderedAgents, query]);

	const shownConversations = useMemo(
		() =>
			conversations
				.filter((c) => !c.current && matches(query, c.title, c.agent, c.folder))
				.sort((a, b) => b.last - a.last)
				.slice(0, 40),
		[conversations, query],
	);

	const firstValue = showCurrent ? `current:${current.agent}:${current.session}` : shownAgents[0] ? `new:${shownAgents[0].id}` : undefined;
	const line = useNamedLine(query, firstValue);

	const files = share.files ?? [];
	const skipped = share.skipped ?? [];
	const text = share.text?.trim();
	const preview = useMemo(() => previewMeta(text, files), [text, files]);
	const FileIcon = preview.firstFile ? fileIconOf(preview.firstFile.name) : undefined;

	return (
		<Dialog open onOpenChange={(open) => open || busy || onCancel()}>
			<DialogContent ref={popup} initialFocus={touch ? popup : true} showCloseButton={!busy} className="flex max-h-[calc(100dvh-2rem)] flex-col gap-0 overflow-hidden p-0 sm:max-w-lg" data-slot="share-dialog">
				<DialogHeader className="shrink-0 p-4">
					<DialogTitle className="flex items-center gap-2">
						{busy ? <Spinner /> : null}
						Share to Pine
					</DialogTitle>
					<DialogDescription>Pick a conversation or agent.</DialogDescription>
					{text || files.length > 0 || skipped.length > 0 ? (
						<Item variant="muted" size="sm" data-slot="share-preview" className="max-h-[min(15rem,32dvh)] flex-nowrap overflow-y-auto">
							{preview.kind === "image" && previewUrl ? (
								<ItemMedia variant="image">
									<img src={previewUrl} alt={preview.firstFile?.name ?? "Shared image"} />
								</ItemMedia>
							) : (
								<ItemMedia variant="icon">
									{preview.kind === "link" ? <Link2Icon /> : FileIcon ? <FileIcon /> : <FileTextIcon />}
								</ItemMedia>
							)}
							<ItemContent className="min-w-0 self-start wrap-anywhere">
								{preview.title ? <ItemTitle className="line-clamp-none max-w-full">{preview.title}</ItemTitle> : null}
								{preview.description ? <ItemDescription>{preview.description}</ItemDescription> : null}
								{files.length > 1 ? (
									<div className="flex flex-wrap gap-1.5">
										{files.slice(0, 4).map((f) => {
											const Icon = fileIconOf(f.name);
											return (
												<Badge key={f.id} variant="secondary" className="max-w-full">
													<Icon data-icon="inline-start" />
													<span className="max-w-32 truncate">{f.name}</span>
													{f.size > 0 ? <span className="text-muted-foreground">{size(f.size)}</span> : null}
												</Badge>
											);
										})}
										{files.length > 4 ? <Badge variant="outline">+{files.length - 4} more</Badge> : null}
									</div>
								) : null}
								{skipped.length > 0 ? <ItemDescription className="line-clamp-none">{skipped.join(" ")}</ItemDescription> : null}
							</ItemContent>
						</Item>
					) : null}
				</DialogHeader>
				<Separator />
				<Command {...line} className="h-auto min-h-0" shouldFilter={false} loop>
					<CommandInput placeholder="Search agents or conversations…" value={query} onValueChange={setQuery} disabled={busy} />
					<CommandList className="scroll-fade">
						{showCurrent ? (
							<CommandGroup heading="Current conversation">
								<CommandItem value={`current:${current.agent}:${current.session}`} data-checked={true} disabled={busy} onSelect={() => onPick({ agent: current.agent, session: current.session })}>
									<AgentAvatar agent={agentAvatarOf(current.agent, agentMap)} size="xs" />
									<span className="max-w-3/5 flex-none truncate">{current.title}</span>
									<span className="min-w-0 truncate text-xs text-muted-foreground">{current.agent}</span>
								</CommandItem>
							</CommandGroup>
						) : null}
						{showCurrent && shownAgents.length > 0 ? <CommandSeparator /> : null}
						{shownAgents.length > 0 ? (
							<CommandGroup heading="New conversation">
								{shownAgents.map((a) => (
									<CommandItem key={a.id} value={`new:${a.id}`} disabled={busy} onSelect={() => onPick({ agent: a.id })}>
										<AgentAvatar agent={agentAvatarOf(a.id, agentMap)} size="xs" />
										<span className="max-w-3/5 flex-none truncate">{agentName(a.id)}</span>
										<span className="min-w-0 truncate text-xs text-muted-foreground">New conversation</span>
									</CommandItem>
								))}
							</CommandGroup>
						) : null}
						{shownAgents.length > 0 && shownConversations.length > 0 ? <CommandSeparator /> : null}
						{shownConversations.length > 0 ? (
							<CommandGroup heading="Existing conversations">
								{shownConversations.map((c) => (
									<CommandItem key={`${c.agent}:${c.session}`} value={`conv:${c.agent}:${c.session}`} disabled={busy} onSelect={() => onPick({ agent: c.agent, session: c.session })}>
										<AgentAvatar agent={agentAvatarOf(c.agent, agentMap)} size="xs" />
										<span className="max-w-3/5 flex-none truncate">{c.title}</span>
										<span className="min-w-0 truncate text-xs text-muted-foreground">{c.folder ? `${agentName(c.agent)} · ${baseName(c.folder)}` : agentName(c.agent)}</span>
									</CommandItem>
								))}
							</CommandGroup>
						) : null}
						<CommandEmpty>No matching agent or conversation.</CommandEmpty>
					</CommandList>
				</Command>
			</DialogContent>
		</Dialog>
	);
}
