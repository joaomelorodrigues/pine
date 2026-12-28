// Settings > Agents > Import / Browse & Shared with you:
// Unified zero-modal drill-down for importing complete agents (Git URL, .zip, local folder,
// Git/local catalogs, and live ARD registries) plus P2P agents shared by paired peers and rooms.
import {
	DownloadIcon,
	FileArchiveIcon,
	FolderIcon,
	GlobeIcon,
	InfoIcon,
	PackageIcon,
	PlusIcon,
	RotateCwIcon,
	SearchIcon,
	SendIcon,
	ShieldIcon,
	Trash2Icon,
	XIcon,
} from "lucide-react";
import { Fragment, useEffect, useId, useMemo, useRef, useState } from "react";
import { cn } from "cn";
import { ConfirmDialog } from "@/components/confirm-dialog";
import { a2aCardToProfileFields, ParticipantAvatar, ParticipantHovercard, type ParticipantProfile } from "@/components/participant-hovercard";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Empty, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from "@/components/ui/empty";
import { Field, FieldContent, FieldDescription, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { InputGroup, InputGroupAddon, InputGroupButton, InputGroupInput } from "@/components/ui/input-group";
import { ItemDescription, ItemGroup, ItemSeparator } from "@/components/ui/item";
import { Skeleton } from "@/components/ui/skeleton";
import { Spinner } from "@/components/ui/spinner";
import { Switch } from "@/components/ui/switch";
import { Textarea } from "@/components/ui/textarea";
import { formatBytesCompact } from "../../src/a2a-sanitize.ts";
import { A2ATaskCardView } from "./A2ACards.tsx";
import {
	type A2ATask,
	type AgentImportAutomations,
	type AgentImportResult,
	api,
	type CatalogInstallResult,
	type CatalogPluginEntry,
	type CatalogView,
	type P2PCatalogEntry,
	type P2PCatalogSnapshot,
	type P2PCloneResult,
} from "./api.ts";
import { store, useModel } from "./model.ts";
import { Disclosure, Failed, FLUSH_LIST, Page, Section, SettingsItem, SettingsRows } from "./settings-parts.tsx";
import { ago, errText, plural, tilde } from "./text.ts";
import { changed, LISTS } from "./things.ts";
import { useLoad } from "./use-load.ts";

interface SelectedCatalogInstall {
	catalog: CatalogView;
	entry: CatalogPluginEntry;
}

interface DirectImportDraft {
	source?: string;
	zip?: { name: string; base64: string };
	preview: AgentImportResult;
}

export interface CatalogsTabProps {
	onOpenAgent: (id: string) => void;
	/** Optional pre-loaded catalog state shared with the parent page. */
	catalogsState?: { data?: CatalogView[]; loading: boolean; error?: string; reload: () => void };
	/** Expand the Sources disclosure on initial render (e.g. from Settings search). */
	defaultOpenSources?: boolean;
	/** Back navigation when rendered as a full drill-down page. */
	onBack?: () => void;
}

export interface SharedAgentsSectionProps {
	onAsk: (entry: P2PCatalogEntry) => void;
	onClone: (entry: P2PCatalogEntry) => void;
	/** Optional pre-loaded P2P snapshot (for Storybook or tests). */
	initialP2P?: P2PCatalogSnapshot;
}

/** True when a catalog entry is a complete, installable agent bundle (not a standalone skill/MCP/reference). */
export function isCompleteAgentEntry(entry: CatalogPluginEntry): boolean {
	return !entry.error && entry.kind === "agent" && entry.installable !== false;
}

/** Total complete installable agents across enabled catalogs. */
export function countCatalogEntries(catalogs?: CatalogView[]): number | undefined {
	if (!catalogs) return undefined;
	return catalogs
		.filter((c) => c.enabled)
		.reduce((sum, c) => sum + c.entries.filter(isCompleteAgentEntry).length, 0);
}

function looksLikeRegistryUrl(raw: string): boolean {
	const s = raw.trim().toLowerCase();
	if (!/^https?:\/\//.test(s)) return false;
	return s.includes("/.well-known/ai-catalog") || s.endsWith("ai-catalog.json") || s.endsWith("ai-registry.json");
}

function looksLikeDirectSource(raw: string): boolean {
	const s = raw.trim();
	if (!s || /\s/.test(s)) return false;
	return (
		s.startsWith("https://") ||
		s.startsWith("http://") ||
		s.startsWith("git:") ||
		s.startsWith("git@") ||
		s.startsWith("ssh://") ||
		s.startsWith("file://") ||
		s.startsWith("/") ||
		s.startsWith("~/") ||
		s.startsWith("./") ||
		s.startsWith("../") ||
		s.endsWith(".git") ||
		s.endsWith(".zip")
	);
}

function displaySource(source: string): string {
	const trimmed = source.trim();
	if (trimmed.startsWith("https://github.com/")) {
		return trimmed.slice("https://github.com/".length).replace(/\.git$/, "");
	}
	return tilde(trimmed);
}

function formatAutomationsSummary(a?: AgentImportAutomations): string {
	if (!a) return "None";
	const parts: string[] = [];
	if (a.sources.length) parts.push(plural(a.sources.length, "source"));
	if (a.routes.length) parts.push(plural(a.routes.length, "route"));
	if (a.schedules.length) parts.push(plural(a.schedules.length, "schedule"));
	return parts.length ? parts.join(", ") : "None";
}

function countSkippedInCatalog(catalog: CatalogView): number {
	return catalog.entries.filter((e) => !e.error && !isCompleteAgentEntry(e)).length;
}

// ---- Shared with you (P2P agents directly under Settings > Agents) ----------------------------------

export function SharedAgentsSection({ onAsk, onClone, initialP2P }: SharedAgentsSectionProps) {
	const s = useModel(store);
	const p2pLoad = useLoad(
		() => (initialP2P ? Promise.resolve(initialP2P) : api.p2pCatalogs()),
		[LISTS.v, s.peerAgents.length, s.remoteShares.length, Boolean(initialP2P)],
	);
	const [p2pOverride, setP2POverride] = useState<P2PCatalogSnapshot>();
	const [refreshing, setRefreshing] = useState(false);
	const p2p = p2pOverride ?? p2pLoad.data;

	const sources = p2p?.sources ?? [];
	const entries = p2p?.entries ?? [];

	// Completely hidden when no paired peers or shared rooms exist (zero P2P noise by default).
	if (!p2pLoad.error && !p2pLoad.loading && sources.length === 0 && entries.length === 0) {
		return null;
	}
	if (p2pLoad.loading && !p2p) return null;

	const handleRefresh = async () => {
		setRefreshing(true);
		try {
			const res = await store.attempt(() => api.refreshP2PCatalogs());
			if (!res) return;
			setP2POverride(res);
			store.flash(`Refreshed shared agents (${plural(res.entries.length, "agent")}).`, "good");
		} finally {
			setRefreshing(false);
		}
	};

	return (
		<Section
			title="Shared with you"
			about="Agents made available by your paired devices and live shared rooms."
			actions={
				<Button
					variant="outline"
					size="sm"
					disabled={refreshing}
					data-action="catalog-p2p-refresh"
					onClick={() => void handleRefresh()}
				>
					{refreshing ? <Spinner data-icon="inline-start" /> : <RotateCwIcon data-icon="inline-start" />}
					Refresh
				</Button>
			}
			flush
			data-find="catalog-p2p"
		>
			{p2pLoad.error && !p2p ? (
				<div className="p-3.5">
					<Failed error={p2pLoad.error} />
				</div>
			) : entries.length === 0 ? (
				<div className="flex flex-wrap items-center justify-between gap-2 px-3.5 py-3 text-xs text-muted-foreground">
					<span>No remote agents shared by your online peers yet.</span>
					<Button variant="link" size="sm" className="h-auto p-0 text-xs" onClick={() => s.openSettings("pair")}>
						Manage in Pair
					</Button>
				</div>
			) : (
				<ItemGroup className={FLUSH_LIST}>
					{entries.map((entry, idx) => {
						const cardFields = a2aCardToProfileFields(entry.card);
						const profile: ParticipantProfile = {
							id: `${entry.sourceKind}:${entry.sourceId}:${entry.agentId}`,
							name: entry.agentId,
							handle: entry.agentId,
							avatar: { id: entry.agentId },
							online: entry.online,
							roleLabel: entry.sourceKind === "peer" ? entry.sourceName : `Room · ${entry.sourceName}`,
							...cardFields,
						};
						return (
							<Fragment key={`${entry.sourceKind}:${entry.sourceId}:${entry.agentId}`}>
								{idx > 0 ? <ItemSeparator className="my-0" /> : null}
								<SettingsItem
									variant="default"
									media={
										<ParticipantHovercard profile={profile} side="right">
											<button
												type="button"
												className="rounded-full outline-none focus-visible:ring-2 focus-visible:ring-ring"
												aria-label={`Inspect ${entry.agentId}`}
											>
												<ParticipantAvatar
													avatar={{ id: entry.agentId }}
													name={entry.agentId}
													size="default"
													online={entry.online}
													showStatus
												/>
											</button>
										</ParticipantHovercard>
									}
									title={
										<>
											<ParticipantHovercard profile={profile} side="right">
												<button
													type="button"
													className="font-mono text-left hover:underline focus-visible:underline focus-visible:outline-none"
												>
													{entry.agentId}
												</button>
											</ParticipantHovercard>
											<Badge variant="outline" className="text-[11px] font-normal">
												{entry.sourceKind === "peer" ? entry.sourceName : `Room · ${entry.sourceName}`}
											</Badge>
											{!entry.online ? (
												<Badge variant="secondary" className="text-[11px] font-normal">
													Offline
												</Badge>
											) : null}
										</>
									}
									description={entry.card.description || "Shared remote agent."}
									actions={
										<div className="flex items-center gap-1.5">
											<Button
												variant="outline"
												size="sm"
												disabled={!entry.online}
												data-action="catalog-p2p-invoke"
												onClick={() => onAsk(entry)}
											>
												<SendIcon data-icon="inline-start" />
												Ask
											</Button>
											{entry.exportable ? (
												<Button
													variant="outline"
													size="sm"
													disabled={!entry.online}
													data-action="catalog-p2p-clone"
													onClick={() => onClone(entry)}
												>
													<DownloadIcon data-icon="inline-start" />
													Clone
												</Button>
											) : null}
										</div>
									}
								/>
							</Fragment>
						);
					})}
				</ItemGroup>
			)}
		</Section>
	);
}

// ---- P2P Ask & Clone zero-modal drill-down pages ----------------------------------------------------

export function P2PInvokePage({ entry, onBack }: { entry: P2PCatalogEntry; onBack: () => void }) {
	const [prompt, setPrompt] = useState("");
	const [busy, setBusy] = useState(false);
	const [tasks, setTasks] = useState<A2ATask[]>([]);
	const field = useId();

	const handleSend = async () => {
		const clean = prompt.trim();
		if (!clean || busy) return;
		setBusy(true);
		try {
			const res = await store.attempt(() =>
				api.invokeP2PCatalogAgent({
					sourceKind: entry.sourceKind,
					sourceId: entry.sourceId,
					agentId: entry.agentId,
					prompt: clean,
				}),
			);
			if (res?.task) {
				setTasks((prev) => [res.task, ...prev]);
				setPrompt("");
			}
		} finally {
			setBusy(false);
		}
	};

	return (
		<Page
			back={{ label: "Agents", onClick: onBack }}
			title={entry.agentId}
			lead={entry.card.description || `Shared from ${entry.sourceName}.`}
		>
			<Section
				title={`Ask ${entry.agentId}`}
				about="Runs in an isolated session on the host without sharing your keys."
				data-find="catalog-p2p-invoke-panel"
			>
				<SettingsRows>
					<Field data-disabled={busy || undefined}>
						<FieldLabel htmlFor={`${field}-prompt`}>Message</FieldLabel>
						<Textarea
							id={`${field}-prompt`}
							rows={3}
							disabled={busy}
							placeholder={`Ask ${entry.agentId} to help with a task…`}
							value={prompt}
							onChange={(e) => setPrompt(e.target.value)}
							onKeyDown={(e) => {
								if ((e.metaKey || e.ctrlKey) && e.key === "Enter" && prompt.trim() && !busy) {
									e.preventDefault();
									void handleSend();
								}
							}}
						/>
						<FieldDescription>Press Cmd/Ctrl + Enter to send.</FieldDescription>
					</Field>
				</SettingsRows>
				<div className="mt-3 flex justify-end">
					<Button
						disabled={busy || !prompt.trim() || !entry.online}
						data-action="catalog-p2p-invoke-send"
						onClick={() => void handleSend()}
					>
						{busy ? <Spinner data-icon="inline-start" /> : <SendIcon data-icon="inline-start" />}
						Send
					</Button>
				</div>
			</Section>

			{tasks.length > 0 ? (
				<Section title="Replies">
					<div className="flex flex-col gap-2.5">
						{tasks.map((task) => (
							<A2ATaskCardView key={task.id} task={task} agentName={entry.agentId} />
						))}
					</div>
				</Section>
			) : null}
		</Page>
	);
}

export function P2PClonePage({
	entry,
	onBack,
	onCloned,
}: {
	entry: P2PCatalogEntry;
	onBack: () => void;
	onCloned: (agentId: string) => void;
}) {
	const [newAgentId, setNewAgentId] = useState("");
	const [debouncedId, setDebouncedId] = useState("");
	const [preview, setPreview] = useState<P2PCloneResult>();
	const [previewLoading, setPreviewLoading] = useState(true);
	const [previewError, setPreviewError] = useState<string>();
	const [envValues, setEnvValues] = useState<Record<string, string>>({});
	const [busy, setBusy] = useState(false);
	const reqSeq = useRef(0);
	const field = useId();

	useEffect(() => {
		const timer = window.setTimeout(() => setDebouncedId(newAgentId.trim()), 250);
		return () => window.clearTimeout(timer);
	}, [newAgentId]);

	useEffect(() => {
		const seq = ++reqSeq.current;
		setPreviewLoading(true);
		setPreviewError(undefined);
		void api
			.cloneP2PCatalogAgent({
				sourceKind: entry.sourceKind,
				sourceId: entry.sourceId,
				agentId: entry.agentId,
				...(debouncedId ? { id: debouncedId } : {}),
				dryRun: true,
			})
			.then(
				(res) => {
					if (reqSeq.current !== seq) return;
					setPreview(res);
					setPreviewLoading(false);
				},
				(err) => {
					if (reqSeq.current !== seq) return;
					setPreview(undefined);
					setPreviewError(errText(err));
					setPreviewLoading(false);
				},
			);
	}, [entry.sourceKind, entry.sourceId, entry.agentId, debouncedId]);

	const handleConfirm = async () => {
		if (!preview || previewError) return;
		setBusy(true);
		try {
			const cleanEnv: Record<string, string> = {};
			for (const [k, v] of Object.entries(envValues)) {
				if (v.trim()) cleanEnv[k] = v.trim();
			}
			const res = await store.attempt(() =>
				api.cloneP2PCatalogAgent({
					sourceKind: entry.sourceKind,
					sourceId: entry.sourceId,
					agentId: entry.agentId,
					...(newAgentId.trim() ? { id: newAgentId.trim() } : {}),
					dryRun: false,
					...(Object.keys(cleanEnv).length ? { env: cleanEnv } : {}),
				}),
			);
			if (!res) return;
			store.agents = await store.askAgents().catch(() => store.agents);
			void store.refreshConversations();
			const missing = res.missingEnv ?? [];
			if (missing.length > 0) {
				store.flash(`Cloned ${res.id}. Add missing .env variables: ${missing.join(", ")}.`, "warn", 10000);
			} else {
				store.flash(`Cloned ${res.id}.`, "good");
			}
			changed();
			onCloned(res.id);
		} finally {
			setBusy(false);
		}
	};

	const requiredEnv = preview?.requiredEnv ?? [];
	const missingSet = new Set(preview?.missingEnv ?? []);

	return (
		<Page
			back={{ label: "Agents", onClick: onBack }}
			title={`Clone ${entry.agentId}`}
			lead={`Make a local copy from ${entry.sourceName}. Private keys, memory, and conversations are excluded.`}
		>
			<Section title="Local copy" data-find="catalog-p2p-clone-panel">
				<SettingsRows>
					<Field orientation="responsive" data-disabled={busy || undefined}>
						<FieldContent className="min-w-0">
							<FieldLabel htmlFor={`${field}-id`}>Agent name</FieldLabel>
							<FieldDescription>Leave empty to keep {entry.agentId}.</FieldDescription>
						</FieldContent>
						<Input
							id={`${field}-id`}
							className="w-full font-mono @md/field-group:w-64"
							disabled={busy}
							placeholder={entry.agentId}
							value={newAgentId}
							onChange={(e) => setNewAgentId(e.target.value)}
						/>
					</Field>

					{previewLoading ? (
						<div className="py-2">
							<Skeleton className="h-16 w-full" />
						</div>
					) : previewError ? (
						<Failed error={previewError} />
					) : preview ? (
						<>
							<Field orientation="responsive">
								<FieldContent className="min-w-0">
									<FieldLabel>Included</FieldLabel>
								</FieldContent>
								<span className="text-xs text-muted-foreground">
									{[
										"Instructions",
										preview.skills.length ? plural(preview.skills.length, "skill") : null,
										preview.mcpServers.length ? plural(preview.mcpServers.length, "MCP server") : null,
										preview.bytes ? formatBytesCompact(preview.bytes) : null,
									]
										.filter(Boolean)
										.join(" · ")}
								</span>
							</Field>
							{requiredEnv.map((key) => (
								<Field key={key} orientation="responsive" data-disabled={busy || undefined}>
									<FieldContent className="min-w-0">
										<FieldLabel htmlFor={`${field}-env-${key}`} className="font-mono">
											{key}
										</FieldLabel>
										<FieldDescription>
											{missingSet.has(key) ? "Optional now — stored only on your machine." : "Already configured in your .env."}
										</FieldDescription>
									</FieldContent>
									<Input
										id={`${field}-env-${key}`}
										type="password"
										autoComplete="off"
										className="w-full font-mono @md/field-group:w-64"
										disabled={busy}
										placeholder={missingSet.has(key) ? "Paste key (optional)" : "Keep existing"}
										value={envValues[key] ?? ""}
										onChange={(e) => setEnvValues((prev) => ({ ...prev, [key]: e.target.value }))}
									/>
								</Field>
							))}
						</>
					) : null}
				</SettingsRows>

				<div className="mt-3 flex justify-end gap-2">
					<Button variant="ghost" disabled={busy} onClick={onBack}>
						Cancel
					</Button>
					<Button
						disabled={busy || previewLoading || Boolean(previewError) || !preview}
						data-action="catalog-p2p-clone-confirm"
						onClick={() => void handleConfirm()}
					>
						{busy ? <Spinner data-icon="inline-start" /> : <DownloadIcon data-icon="inline-start" />}
						{busy ? "Cloning…" : `Clone ${preview?.id || entry.agentId}`}
					</Button>
				</div>
			</Section>

			<Alert>
				<ShieldIcon />
				<AlertDescription>
					Paths stay confined inside the bundle, and imported automations start disabled.
				</AlertDescription>
			</Alert>
		</Page>
	);
}

// ---- Unified Import / Browse sub-page (zero modals) -------------------------------------------------

function CatalogInstallView({
	catalog,
	entry,
	inPage = false,
	onBack,
	onInstalled,
}: {
	catalog: CatalogView;
	entry: CatalogPluginEntry;
	inPage?: boolean;
	onBack: () => void;
	onInstalled: (agentId: string) => void;
}) {
	const [newAgentId, setNewAgentId] = useState("");
	const [debouncedNewId, setDebouncedNewId] = useState("");
	const [preview, setPreview] = useState<CatalogInstallResult>();
	const [previewLoading, setPreviewLoading] = useState(true);
	const [previewError, setPreviewError] = useState<string>();
	const [envValues, setEnvValues] = useState<Record<string, string>>({});
	const [busy, setBusy] = useState(false);

	const field = useId();
	const seqRef = useRef(0);

	useEffect(() => {
		const trimmed = newAgentId.trim();
		if (trimmed === debouncedNewId) return;
		const timer = window.setTimeout(() => setDebouncedNewId(trimmed), 250);
		return () => window.clearTimeout(timer);
	}, [newAgentId, debouncedNewId]);

	useEffect(() => {
		const seq = ++seqRef.current;
		setPreviewLoading(true);
		setPreviewError(undefined);
		setEnvValues({});

		api
			.installCatalogPlugin(catalog.id, {
				plugin: entry.name,
				mode: "agent",
				dryRun: true,
				...(debouncedNewId ? { id: debouncedNewId } : {}),
			})
			.then(
				(res) => {
					if (seq !== seqRef.current) return;
					setPreview(res);
					setPreviewError(undefined);
					setPreviewLoading(false);
				},
				(err) => {
					if (seq !== seqRef.current) return;
					setPreview(undefined);
					setPreviewError(errText(err));
					setPreviewLoading(false);
				},
			);
	}, [catalog.id, entry.name, debouncedNewId]);

	const handleConfirm = async () => {
		if (!preview || previewError) return;
		const env = Object.fromEntries(
			Object.entries(envValues)
				.map(([k, v]) => [k, v.trim()])
				.filter(([, v]) => v),
		);
		setEnvValues({});
		setBusy(true);
		try {
			const done = await store.attempt(() =>
				api.installCatalogPlugin(catalog.id, {
					plugin: entry.name,
					mode: "agent",
					dryRun: false,
					...(newAgentId.trim() ? { id: newAgentId.trim() } : {}),
					...(Object.keys(env).length ? { env } : {}),
				}),
			);
			if (!done) return;
			store.agents = await store.askAgents().catch(() => store.agents);
			void store.refreshConversations();

			const targetId = done.mode === "attach" ? done.result.agentId : done.result.id;
			const missing = done.result.missingEnv;
			if (missing.length > 0) {
				store.flash(`Installed ${targetId}. Add missing .env variables: ${missing.join(", ")}.`, "warn", 10000);
			} else {
				store.flash(`Installed agent ${targetId}.`, "good");
			}
			changed();
			onInstalled(targetId);
		} finally {
			setBusy(false);
		}
	};

	const requiredEnv = preview?.result.requiredEnv ?? entry.requiredEnv;
	const missingSet = new Set(preview?.result.missingEnv ?? []);
	const skills = preview?.result.skills ?? entry.skills;
	const mcpServers = preview?.result.mcpServers ?? entry.mcpServers;
	const automations = preview?.mode === "agent" ? preview.result.automations ?? preview.result.disabledItems : undefined;
	const targetName = preview?.mode === "agent" ? preview.result.id : newAgentId.trim() || entry.name;

	return (
		<div className="flex flex-col gap-4.5" data-find="catalog-install-preview">
			<Section
				title={
					inPage ? (
						"Configuration"
					) : (
						<span className="flex flex-wrap items-center gap-2">
							<span>{entry.name}</span>
							{entry.version ? (
								<Badge variant="secondary" className="font-mono text-xs font-normal">
									{`v${entry.version}`}
								</Badge>
							) : null}
						</span>
					)
				}
				about={inPage ? undefined : entry.description || `From ${catalog.name}.`}
			>
				<SettingsRows>
					<Field orientation="responsive">
						<FieldContent className="min-w-0">
							<FieldLabel>Source</FieldLabel>
						</FieldContent>
						<span className="text-xs text-muted-foreground">{catalog.name}</span>
					</Field>

					<Field orientation="responsive" data-disabled={busy || undefined}>
						<FieldContent className="min-w-0">
							<FieldLabel htmlFor={`${field}-id`}>Agent name</FieldLabel>
							<FieldDescription>Optional custom name for this agent in Pine.</FieldDescription>
						</FieldContent>
						<Input
							id={`${field}-id`}
							className="w-full font-mono @md/field-group:w-64"
							disabled={busy}
							placeholder={entry.name}
							value={newAgentId}
							onChange={(e) => setNewAgentId(e.target.value)}
						/>
					</Field>

					{previewLoading ? (
						<div className="py-2">
							<Skeleton className="h-16 w-full" />
						</div>
					) : previewError ? (
						<Failed error={previewError} />
					) : (
						<>
							<Field orientation="responsive">
								<FieldContent className="min-w-0">
									<FieldLabel>Included</FieldLabel>
								</FieldContent>
								<span className="text-xs text-muted-foreground">
									{[
										"Instructions",
										skills.length ? plural(skills.length, "skill") : null,
										mcpServers.length ? plural(mcpServers.length, "MCP server") : null,
										automations && (automations.sources.length || automations.routes.length || automations.schedules.length)
											? `Automations (${formatAutomationsSummary(automations)}, start disabled)`
											: null,
									]
										.filter(Boolean)
										.join(" · ")}
								</span>
							</Field>

							{requiredEnv.map((key) => (
								<Field key={key} orientation="responsive" data-disabled={busy || undefined}>
									<FieldContent className="min-w-0">
										<FieldLabel htmlFor={`${field}-env-${key}`} className="font-mono">
											{key}
										</FieldLabel>
										<FieldDescription>
											{missingSet.has(key) ? "Optional now — stored only on your machine." : "Already configured in your .env."}
										</FieldDescription>
									</FieldContent>
									<Input
										id={`${field}-env-${key}`}
										type="password"
										autoComplete="off"
										className="w-full font-mono @md/field-group:w-64"
										disabled={busy}
										placeholder={missingSet.has(key) ? "Paste key (optional)" : "Keep existing"}
										value={envValues[key] ?? ""}
										onChange={(e) => setEnvValues((prev) => ({ ...prev, [key]: e.target.value }))}
									/>
								</Field>
							))}
						</>
					)}
				</SettingsRows>

				<div className="mt-3 flex justify-end gap-2">
					<Button variant="ghost" disabled={busy} onClick={onBack}>
						Back
					</Button>
					<Button
						disabled={busy || previewLoading || Boolean(previewError) || !preview}
						data-action="catalog-install-confirm"
						onClick={() => void handleConfirm()}
					>
						{busy ? <Spinner data-icon="inline-start" /> : <DownloadIcon data-icon="inline-start" />}
						{busy ? "Installing…" : `Install ${targetName}`}
					</Button>
				</div>
			</Section>

			<Alert>
				<ShieldIcon />
				<AlertDescription>
					Paths stay confined inside the bundle, and imported automations start disabled.
				</AlertDescription>
			</Alert>
		</div>
	);
}

function DirectImportPreviewView({
	draft,
	inPage = false,
	onBack,
	onImported,
}: {
	draft: DirectImportDraft;
	inPage?: boolean;
	onBack: () => void;
	onImported: (agentId: string) => void;
}) {
	const [id, setId] = useState("");
	const [preview, setPreview] = useState<AgentImportResult>(draft.preview);
	const [envValues, setEnvValues] = useState<Record<string, string>>({});
	const [busy, setBusy] = useState(false);
	const field = useId();
	const seqRef = useRef(0);

	useEffect(() => {
		const trimmed = id.trim();
		if (!trimmed) {
			setPreview(draft.preview);
			return;
		}
		const seq = ++seqRef.current;
		const timer = window.setTimeout(() => {
			const payload = draft.zip
				? { zipBase64: draft.zip.base64, filename: draft.zip.name, id: trimmed, dryRun: true }
				: { source: draft.source, id: trimmed, dryRun: true };
			void api.importAgent(payload).then((res) => {
				if (seq === seqRef.current) setPreview(res);
			});
		}, 250);
		return () => window.clearTimeout(timer);
	}, [draft, id]);

	const doImport = async () => {
		const env = Object.fromEntries(
			Object.entries(envValues)
				.map(([k, v]) => [k, v.trim()])
				.filter(([, v]) => v),
		);
		setEnvValues({});
		setBusy(true);
		try {
			const payload = draft.zip
				? { zipBase64: draft.zip.base64, filename: draft.zip.name, ...(id.trim() ? { id: id.trim() } : {}), dryRun: false, ...(Object.keys(env).length ? { env } : {}) }
				: { source: draft.source, ...(id.trim() ? { id: id.trim() } : {}), dryRun: false, ...(Object.keys(env).length ? { env } : {}) };
			const done = await store.attempt(() => api.importAgent(payload));
			if (!done) return;
			store.agents = await store.askAgents().catch(() => store.agents);
			void store.refreshConversations();
			if (done.missingEnv.length > 0) {
				store.flash(`Imported ${done.id}. Add missing .env variables: ${done.missingEnv.join(", ")}.`, "warn", 10000);
			} else {
				store.flash(`Imported agent ${done.id}.`, "good");
			}
			onImported(done.id);
		} finally {
			setBusy(false);
		}
	};

	const missingSet = new Set(preview.missingEnv ?? []);
	const automations = preview.automations ?? preview.disabledItems;
	const hasAutomations = Boolean(automations && (automations.sources.length || automations.routes.length || automations.schedules.length));

	return (
		<div className="flex flex-col gap-4.5" data-find="agent-import-preview">
			<Section
				title={
					inPage ? (
						"Configuration"
					) : (
						<span className="flex flex-wrap items-center gap-2">
							<span>{preview.id}</span>
							{preview.version ? (
								<Badge variant="secondary" className="font-mono text-xs font-normal">
									{`v${preview.version}`}
								</Badge>
							) : null}
						</span>
					)
				}
				about={inPage ? undefined : preview.description || (draft.zip ? draft.zip.name : displaySource(draft.source ?? ""))}
			>
				<SettingsRows>
					<Field orientation="responsive" data-disabled={busy || undefined}>
						<FieldContent className="min-w-0">
							<FieldLabel htmlFor={`${field}-id`}>Agent name</FieldLabel>
							<FieldDescription>Optional custom name for this agent in Pine.</FieldDescription>
						</FieldContent>
						<Input
							id={`${field}-id`}
							className="w-full font-mono @md/field-group:w-64"
							disabled={busy}
							placeholder={preview.id}
							value={id}
							onChange={(e) => setId(e.target.value)}
						/>
					</Field>

					<Field orientation="responsive">
						<FieldContent className="min-w-0">
							<FieldLabel>Included</FieldLabel>
						</FieldContent>
						<span className="text-xs text-muted-foreground">
							{[
								"Instructions",
								preview.skills.length ? plural(preview.skills.length, "skill") : null,
								preview.mcpServers.length ? plural(preview.mcpServers.length, "MCP server") : null,
								hasAutomations ? `Automations (${formatAutomationsSummary(automations)}, start disabled)` : null,
							]
								.filter(Boolean)
								.join(" · ")}
						</span>
					</Field>

					{preview.requiredEnv.map((key) => (
						<Field key={key} orientation="responsive" data-disabled={busy || undefined}>
							<FieldContent className="min-w-0">
								<FieldLabel htmlFor={`${field}-env-${key}`} className="font-mono">
									{key}
								</FieldLabel>
								<FieldDescription>
									{missingSet.has(key) ? "Optional now — stored only on your machine." : "Already configured in your .env."}
								</FieldDescription>
							</FieldContent>
							<Input
								id={`${field}-env-${key}`}
								type="password"
								autoComplete="off"
								className="w-full font-mono @md/field-group:w-64"
								disabled={busy}
								placeholder={missingSet.has(key) ? "Paste key (optional)" : "Keep existing"}
								value={envValues[key] ?? ""}
								onChange={(e) => setEnvValues((prev) => ({ ...prev, [key]: e.target.value }))}
							/>
						</Field>
					))}
				</SettingsRows>

				<div className="mt-3 flex justify-end gap-2">
					<Button variant="ghost" disabled={busy} onClick={onBack}>
						Back
					</Button>
					<Button data-action="import-confirm" disabled={busy} onClick={() => void doImport()}>
						{busy ? <Spinner data-icon="inline-start" /> : <DownloadIcon data-icon="inline-start" />}
						{busy ? "Importing…" : `Import ${preview.id}`}
					</Button>
				</div>
			</Section>

			<Alert>
				<ShieldIcon />
				<AlertDescription>
					Paths stay confined inside the bundle, and imported automations start disabled.
				</AlertDescription>
			</Alert>
		</div>
	);
}

export function ImportBrowseAgentsContent({
	onOpenAgent,
	catalogsState,
	defaultOpenSources = false,
	onBack,
}: CatalogsTabProps) {
	const ownLoad = useLoad(
		() => (catalogsState ? Promise.resolve(catalogsState.data ?? []) : api.catalogs().then((r) => r.catalogs)),
		[LISTS.v, Boolean(catalogsState)],
	);
	const catalogs = catalogsState ? catalogsState.data : ownLoad.data;
	const loading = catalogsState ? catalogsState.loading : ownLoad.loading;
	const loadError = catalogsState ? catalogsState.error : ownLoad.error;
	const reload = catalogsState ? catalogsState.reload : ownLoad.reload;

	const [query, setQuery] = useState("");
	const [busy, setBusy] = useState(false);
	const [visibleLimit, setVisibleLimit] = useState(50);

	const [liveArdResults, setLiveArdResults] = useState<Array<{ catalog: CatalogView; entry: CatalogPluginEntry }>>([]);
	const [liveArdSearching, setLiveArdSearching] = useState(false);
	const liveSearchSeqRef = useRef(0);

	const [selectedInstall, setSelectedInstall] = useState<SelectedCatalogInstall>();
	const [directDraft, setDirectDraft] = useState<DirectImportDraft>();

	// Sources disclosure state
	const [addSource, setAddSource] = useState("");
	const [addBusy, setAddBusy] = useState(false);
	const [refreshingId, setRefreshingId] = useState<string>();
	const [togglingId, setTogglingId] = useState<string>();
	const [removing, setRemoving] = useState<CatalogView>();
	const [removeBusy, setRemoveBusy] = useState(false);

	const zipInputRef = useRef<HTMLInputElement>(null);
	const field = useId();

	const enabledCatalogs = useMemo(() => (catalogs ?? []).filter((c) => c.enabled), [catalogs]);
	const registryCatalogs = useMemo(
		() => enabledCatalogs.filter((c) => (c.registryUrls?.length ?? 0) > 0),
		[enabledCatalogs],
	);

	useEffect(() => {
		setVisibleLimit(50);
	}, [query]);

	const trimmedQuery = query.trim();
	const isRegistryInput = looksLikeRegistryUrl(trimmedQuery);
	const isDirectInput = !isRegistryInput && looksLikeDirectSource(trimmedQuery);

	// Live ARD v1.0 registry search when typing keywords (never when pasting a direct URL/path).
	useEffect(() => {
		if (trimmedQuery.length < 2 || isDirectInput || isRegistryInput || registryCatalogs.length === 0) {
			setLiveArdResults([]);
			setLiveArdSearching(false);
			return;
		}
		const seq = ++liveSearchSeqRef.current;
		const timer = window.setTimeout(() => {
			setLiveArdSearching(true);
			Promise.allSettled(
				registryCatalogs.map((cat) =>
					api.searchCatalog(cat.id, { query: trimmedQuery, pageSize: 25 }).then((res) => ({
						catalog: cat,
						entries: res.entries,
					})),
				),
			)
				.then((settled) => {
					if (seq !== liveSearchSeqRef.current) return;
					const out: Array<{ catalog: CatalogView; entry: CatalogPluginEntry }> = [];
					for (const item of settled) {
						if (item.status !== "fulfilled") continue;
						for (const entry of item.value.entries) {
							out.push({ catalog: item.value.catalog, entry });
						}
					}
					setLiveArdResults(out);
					setLiveArdSearching(false);
				})
				.catch(() => {
					if (seq === liveSearchSeqRef.current) setLiveArdSearching(false);
				});
		}, 350);
		return () => window.clearTimeout(timer);
	}, [trimmedQuery, isDirectInput, isRegistryInput, registryCatalogs]);

	// Only complete installable agents are shown in Agents; partial skills/MCP are counted quietly.
	const { completeEntries, skippedPartialCount } = useMemo(() => {
		const needle = isDirectInput || isRegistryInput ? "" : trimmedQuery.toLowerCase();
		const localComplete: Array<{ catalog: CatalogView; entry: CatalogPluginEntry }> = [];
		let skipped = 0;

		for (const catalog of enabledCatalogs) {
			for (const entry of catalog.entries) {
				if (entry.error) continue;
				const matches =
					!needle ||
					[entry.name, entry.description ?? "", catalog.name, ...(entry.tags ?? [])]
						.join(" ")
						.toLowerCase()
						.includes(needle);
				if (!matches) continue;
				if (isCompleteAgentEntry(entry)) {
					localComplete.push({ catalog, entry });
				} else {
					skipped += 1;
				}
			}
		}

		if (needle && liveArdResults.length > 0) {
			const seen = new Set(localComplete.map(({ catalog, entry }) => `${catalog.id}:${entry.identifier ?? entry.name}`));
			for (const hit of liveArdResults) {
				if (hit.entry.error) continue;
				if (!isCompleteAgentEntry(hit.entry)) {
					skipped += 1;
					continue;
				}
				const key = `${hit.catalog.id}:${hit.entry.identifier ?? hit.entry.name}`;
				if (seen.has(key)) continue;
				seen.add(key);
				localComplete.push(hit);
			}
		}

		return { completeEntries: localComplete, skippedPartialCount: skipped };
	}, [enabledCatalogs, isDirectInput, isRegistryInput, liveArdResults, trimmedQuery]);

	const inspectDirectSource = async (src: string) => {
		const clean = src.trim();
		if (!clean || busy) return;
		setBusy(true);
		try {
			const res = await store.attempt(() => api.importAgent({ source: clean, dryRun: true }));
			if (!res) return;
			setDirectDraft({ source: clean, preview: res });
		} finally {
			setBusy(false);
		}
	};

	const pickFolder = async () => {
		const dir = await store.chooseFolder("Choose an agent folder");
		if (!dir) return;
		setQuery(dir);
		await inspectDirectSource(dir);
	};

	const onPickZip = async (ev: React.ChangeEvent<HTMLInputElement>) => {
		const file = ev.target.files?.[0];
		if (!file) return;
		if (file.size > 50 * 1024 * 1024) {
			store.flash("Archive exceeds 50 MiB limit.", "warn");
			ev.target.value = "";
			return;
		}
		const buf = await file.arrayBuffer();
		const bytes = new Uint8Array(buf);
		let bin = "";
		for (let i = 0; i < bytes.length; i += 0x8000) {
			bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
		}
		const zip = { name: file.name, base64: btoa(bin) };
		ev.target.value = "";
		setBusy(true);
		try {
			const res = await store.attempt(() =>
				api.importAgent({ zipBase64: zip.base64, filename: zip.name, dryRun: true }),
			);
			if (!res) return;
			setDirectDraft({ zip, preview: res });
		} finally {
			setBusy(false);
		}
	};

	const handleAddSource = async (rawSource?: string) => {
		const src = (rawSource ?? addSource).trim();
		if (!src) return;
		setAddBusy(true);
		try {
			const res = await store.attempt(() => api.addCatalog({ source: src, refresh: true }));
			if (!res) return;
			const cat = res.catalog;
			if (cat.error) {
				store.flash(`Added ${cat.name}, but refresh failed: ${cat.error}`, "warn", 10000);
			} else {
				const agentsCount = cat.entries.filter(isCompleteAgentEntry).length;
				const skipped = countSkippedInCatalog(cat);
				const summary =
					agentsCount === 0 && skipped > 0
						? `0 complete agents · ${plural(skipped, "skill or tool", "skills or tools")} skipped`
						: plural(agentsCount, "agent");
				store.flash(`Added ${cat.name} (${summary}).`, "good");
			}
			if (rawSource) setQuery("");
			else setAddSource("");
			changed();
			reload();
		} finally {
			setAddBusy(false);
		}
	};

	const pickCatalogFolder = async () => {
		const dir = await store.chooseFolder("Choose a catalog folder");
		if (dir) setAddSource(dir);
	};

	const handleRefresh = async (catalog: CatalogView) => {
		setRefreshingId(catalog.id);
		try {
			const res = await store.attempt(() => api.refreshCatalog(catalog.id));
			if (!res) return;
			const agentsCount = res.catalog.entries.filter(isCompleteAgentEntry).length;
			store.flash(`Refreshed ${res.catalog.name} (${plural(agentsCount, "agent")}).`, "good");
			changed();
			reload();
		} finally {
			setRefreshingId(undefined);
		}
	};

	const handleToggleEnabled = async (catalog: CatalogView, enabled: boolean) => {
		setTogglingId(catalog.id);
		try {
			const res = await store.attempt(() => api.setCatalogEnabled(catalog.id, enabled));
			if (!res) return;
			changed();
			reload();
		} finally {
			setTogglingId(undefined);
		}
	};

	const handleRemove = async (catalog: CatalogView) => {
		setRemoveBusy(true);
		try {
			const res = await store.attempt(() => api.removeCatalog(catalog.id));
			if (!res) return;
			store.flash(`Removed ${catalog.name}.`, "good");
			setRemoving(undefined);
			changed();
			reload();
		} finally {
			setRemoveBusy(false);
		}
	};

	if (directDraft) {
		const view = (
			<DirectImportPreviewView
				draft={directDraft}
				inPage={Boolean(onBack)}
				onBack={() => setDirectDraft(undefined)}
				onImported={(id) => {
					setDirectDraft(undefined);
					setQuery("");
					onOpenAgent(id);
				}}
			/>
		);
		if (!onBack) return view;
		return (
			<Page
				back={{ label: "Import or browse", onClick: () => setDirectDraft(undefined) }}
				title={
					<span className="flex flex-wrap items-center gap-2">
						<span>{`Import ${directDraft.preview.id}`}</span>
						{directDraft.preview.version ? (
							<Badge variant="secondary" className="font-mono text-xs font-normal">
								{`v${directDraft.preview.version}`}
							</Badge>
						) : null}
					</span>
				}
				lead={directDraft.preview.description || "Review included capabilities and required keys before importing."}
			>
				{view}
			</Page>
		);
	}

	if (selectedInstall) {
		const view = (
			<CatalogInstallView
				catalog={selectedInstall.catalog}
				entry={selectedInstall.entry}
				inPage={Boolean(onBack)}
				onBack={() => setSelectedInstall(undefined)}
				onInstalled={(id) => {
					setSelectedInstall(undefined);
					reload();
					onOpenAgent(id);
				}}
			/>
		);
		if (!onBack) return view;
		return (
			<Page
				back={{ label: "Import or browse", onClick: () => setSelectedInstall(undefined) }}
				title={
					<span className="flex flex-wrap items-center gap-2">
						<span>{`Install ${selectedInstall.entry.name}`}</span>
						{selectedInstall.entry.version ? (
							<Badge variant="secondary" className="font-mono text-xs font-normal">
								{`v${selectedInstall.entry.version}`}
							</Badge>
						) : null}
					</span>
				}
				lead={selectedInstall.entry.description || `From ${selectedInstall.catalog.name}.`}
			>
				{view}
			</Page>
		);
	}

	const totalCatalogs = catalogs?.length ?? 0;
	const shownEntries = completeEntries.slice(0, visibleLimit);

	const body = (
		<div className="flex flex-col gap-4.5">
			<input
				ref={zipInputRef}
				type="file"
				accept=".zip,application/zip"
				className="hidden"
				data-action="import-zip-input"
				onChange={(e) => void onPickZip(e)}
			/>

			<div className="flex flex-wrap items-center gap-2" data-find="agent-import-browse">
				<InputGroup className="min-w-0 flex-1">
					<InputGroupAddon align="inline-start">
						{busy || liveArdSearching ? <Spinner className="size-4" /> : <SearchIcon className="size-4 text-muted-foreground" />}
					</InputGroupAddon>
					<InputGroupInput
						id={`${field}-search`}
						aria-label="Search agents or paste a source"
						disabled={busy || addBusy}
						value={query}
						placeholder="Search agents, paste a Git URL, or enter a local path…"
						onChange={(e) => setQuery(e.target.value)}
						onKeyDown={(e) => {
							if (e.key !== "Enter") return;
							if (isRegistryInput) {
								e.preventDefault();
								void handleAddSource(trimmedQuery);
							} else if (isDirectInput) {
								e.preventDefault();
								void inspectDirectSource(trimmedQuery);
							}
						}}
					/>
					{query ? (
						<InputGroupAddon align="inline-end">
							<InputGroupButton aria-label="Clear" onClick={() => setQuery("")}>
								<XIcon />
							</InputGroupButton>
						</InputGroupAddon>
					) : null}
				</InputGroup>

				{isRegistryInput ? (
					<Button disabled={addBusy} onClick={() => void handleAddSource(trimmedQuery)}>
						{addBusy ? <Spinner data-icon="inline-start" /> : <PlusIcon data-icon="inline-start" />}
						Add source
					</Button>
				) : isDirectInput ? (
					<Button disabled={busy} data-action="import-preview" onClick={() => void inspectDirectSource(trimmedQuery)}>
						{busy ? <Spinner data-icon="inline-start" /> : <DownloadIcon data-icon="inline-start" />}
						Preview
					</Button>
				) : null}

				<Button
					type="button"
					variant="outline"
					disabled={busy}
					data-action="import-pick-zip"
					onClick={() => zipInputRef.current?.click()}
				>
					<FileArchiveIcon data-icon="inline-start" />
					.zip
				</Button>
				{!store.remote ? (
					<Button
						type="button"
						variant="outline"
						disabled={busy}
						data-action="import-pick-folder"
						onClick={() => void pickFolder()}
					>
						<FolderIcon data-icon="inline-start" />
						Folder
					</Button>
				) : null}
			</div>

			<Section
				title={
					trimmedQuery && !isDirectInput && !isRegistryInput
						? `Results (${completeEntries.length})`
						: "Available agents"
				}
				flush
				data-find="agent-catalogs"
			>
				{loadError && !catalogs ? (
					<div className="p-3.5">
						<Failed error={loadError} />
					</div>
				) : loading && !catalogs ? (
					<div className="flex flex-col gap-2.5 p-3.5">
						<Skeleton className="h-14 w-full" />
						<Skeleton className="h-14 w-full" />
					</div>
				) : shownEntries.length === 0 ? (
					<Empty>
						<EmptyHeader>
							<EmptyMedia variant="icon">
								<PackageIcon />
							</EmptyMedia>
							<EmptyTitle>
								{totalCatalogs === 0
									? "No catalog sources yet"
									: trimmedQuery && !isDirectInput && !isRegistryInput
										? "No matching agents"
										: "No complete agents available"}
							</EmptyTitle>
							<EmptyDescription>
								{totalCatalogs === 0
									? "Paste a Git URL, pick a .zip or folder above, or add a catalog source below."
									: skippedPartialCount > 0
										? `${plural(skippedPartialCount, "skill or tool", "skills or tools")} skipped — only complete agents install here.`
										: "Try a different search term or add another source below."}
							</EmptyDescription>
						</EmptyHeader>
					</Empty>
				) : (
					<>
						<ItemGroup className={FLUSH_LIST}>
							{shownEntries.map(({ catalog, entry }, idx) => (
								<Fragment key={`${catalog.id}:${entry.identifier ?? entry.name}`}>
									{idx > 0 ? <ItemSeparator className="my-0" /> : null}
									<SettingsItem
										variant="default"
										title={
											<>
												<span className="font-mono">{entry.name}</span>
												{entry.version ? (
													<Badge variant="secondary" className="font-mono text-[11px] font-normal">
														{`v${entry.version}`}
													</Badge>
												) : null}
											</>
										}
										description={entry.description || "Complete Pine agent."}
										actions={
											<Button
												variant="outline"
												size="sm"
												data-action="catalog-install"
												onClick={() => setSelectedInstall({ catalog, entry })}
											>
												<DownloadIcon data-icon="inline-start" />
												Install…
											</Button>
										}
									>
										<ItemDescription className="text-xs text-muted-foreground">{catalog.name}</ItemDescription>
									</SettingsItem>
								</Fragment>
							))}
						</ItemGroup>
						{completeEntries.length > shownEntries.length ? (
							<div className="flex justify-center border-t p-2.5">
								<Button variant="ghost" size="sm" onClick={() => setVisibleLimit((n) => n + 50)}>
									{`Show more (${completeEntries.length - shownEntries.length} remaining)`}
								</Button>
							</div>
						) : null}
					</>
				)}
			</Section>

			{skippedPartialCount > 0 && shownEntries.length > 0 ? (
				<p className="flex items-center gap-1.5 px-1 text-xs text-muted-foreground">
					<InfoIcon className="size-3.5 shrink-0" />
					<span>{`${plural(skippedPartialCount, "skill or tool", "skills or tools")} skipped — only complete agents install here.`}</span>
				</p>
			) : null}

			<Disclosure
				title="Sources"
				about="Git repositories, local folders, or online registries searched above."
				badge={totalCatalogs > 0 ? <Badge variant="secondary" className="tabular-nums">{totalCatalogs}</Badge> : undefined}
				defaultOpen={defaultOpenSources}
				data-find="agent-sources"
			>
				<div className="flex flex-col gap-3">
					{(catalogs ?? []).length > 0 ? (
						<ItemGroup className={cn(FLUSH_LIST, "-mx-3.5 -mt-3 border-b")}>
							{(catalogs ?? []).map((cat, idx) => {
								const agentsCount = cat.entries.filter(isCompleteAgentEntry).length;
								const skipped = countSkippedInCatalog(cat);
								const isRefreshing = refreshingId === cat.id;
								const isToggling = togglingId === cat.id;
								const refreshedTs = cat.refreshedAt ? Date.parse(cat.refreshedAt) : Number.NaN;
								const summary = cat.error
									? cat.error
									: agentsCount === 0 && skipped > 0
										? `0 complete agents · ${plural(skipped, "skill or tool", "skills or tools")} skipped`
										: [
												plural(agentsCount, "agent"),
												skipped > 0 ? `${plural(skipped, "skill or tool", "skills or tools")} skipped` : null,
												(cat.registryUrls?.length ?? 0) > 0 ? "online search" : null,
												!Number.isNaN(refreshedTs) ? `updated ${ago(refreshedTs)}` : null,
											]
												.filter(Boolean)
												.join(" · ");
								return (
									<Fragment key={cat.id}>
										{idx > 0 ? <ItemSeparator className="my-0" /> : null}
										<SettingsItem
											variant="default"
											media={<GlobeIcon className="size-4 text-muted-foreground" />}
											title={cat.name}
											description={
												<span className={cat.error ? "text-destructive" : undefined}>
													{summary}
												</span>
											}
											actions={
												<div className="flex items-center gap-1.5">
													<Button
														variant="ghost"
														size="icon-sm"
														aria-label={`Refresh ${cat.name}`}
														disabled={isRefreshing || !cat.enabled}
														onClick={() => void handleRefresh(cat)}
													>
														{isRefreshing ? <Spinner className="size-3.5" /> : <RotateCwIcon className="size-3.5" />}
													</Button>
													<Switch
														aria-label={`Enable ${cat.name}`}
														checked={cat.enabled}
														disabled={isToggling}
														onCheckedChange={(on) => void handleToggleEnabled(cat, on)}
													/>
													<Button
														variant="ghost"
														size="icon-sm"
														aria-label={`Remove ${cat.name}`}
														disabled={removeBusy}
														onClick={() => setRemoving(cat)}
													>
														<Trash2Icon className="size-3.5 text-muted-foreground" />
													</Button>
												</div>
											}
										>
											<ItemDescription className="truncate font-mono text-xs">{displaySource(cat.source)}</ItemDescription>
										</SettingsItem>
									</Fragment>
								);
							})}
						</ItemGroup>
					) : null}

					<Field data-find="catalog-add-source" data-disabled={addBusy || undefined}>
						<FieldLabel htmlFor={`${field}-add-source`}>Add source</FieldLabel>
						<div className="flex flex-wrap items-center gap-2">
							<Input
								id={`${field}-add-source`}
								className="min-w-0 flex-1 font-mono"
								disabled={addBusy}
								value={addSource}
								placeholder="https://registry.example/.well-known/ai-catalog.json or Git URL"
								onChange={(e) => setAddSource(e.target.value)}
								onKeyDown={(e) => {
									if (e.key === "Enter" && addSource.trim() && !addBusy) {
										e.preventDefault();
										void handleAddSource();
									}
								}}
							/>
							{!store.remote ? (
								<Button variant="outline" disabled={addBusy} onClick={() => void pickCatalogFolder()}>
									<FolderIcon data-icon="inline-start" />
									Folder
								</Button>
							) : null}
							<Button disabled={addBusy || !addSource.trim()} onClick={() => void handleAddSource()}>
								{addBusy ? <Spinner data-icon="inline-start" /> : <PlusIcon data-icon="inline-start" />}
								Add
							</Button>
						</div>
						<FieldDescription>
							Git repository, local folder, or online registry URL — format is detected automatically.
						</FieldDescription>
					</Field>
				</div>
			</Disclosure>

			<ConfirmDialog
				open={Boolean(removing)}
				onOpenChange={(open) => {
					if (!open && !removeBusy) setRemoving(undefined);
				}}
				title={removing ? `Remove ${removing.name}?` : "Remove source?"}
				description="Agents already installed from this source stay untouched."
				confirmLabel={removeBusy ? "Removing…" : "Remove"}
				onConfirm={() => {
					if (removing) void handleRemove(removing);
				}}
			/>
		</div>
	);

	if (!onBack) return body;
	return (
		<Page
			back={{ label: "Agents", onClick: onBack }}
			title="Import or browse"
			lead="Install a complete agent from a Git link, .zip archive, local folder, or catalog source."
		>
			{body}
		</Page>
	);
}

export function ImportBrowseAgentsPage(props: CatalogsTabProps & { onBack: () => void }) {
	return <ImportBrowseAgentsContent {...props} />;
}

/** Standalone wrapper kept for Storybook and direct mounts. */
export function CatalogsTab(props: CatalogsTabProps) {
	return <ImportBrowseAgentsContent {...props} />;
}
