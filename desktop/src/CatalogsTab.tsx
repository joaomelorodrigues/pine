// Settings > Agents > Catalogs: browse and install Pine agents and third-party Agent Plugins
// from Git repositories or local folders exposing a read-only `marketplace.json` manifest.
import {
	CheckIcon,
	ChevronLeftIcon,
	DownloadIcon,
	FolderIcon,
	PackageIcon,
	PlusIcon,
	RotateCwIcon,
	SearchIcon,
	ShieldIcon,
	Trash2Icon,
	TriangleAlertIcon,
	XIcon,
} from "lucide-react";
import { Fragment, useEffect, useId, useMemo, useRef, useState } from "react";
import { AgentAvatar } from "@/components/agent-avatar";
import { ConfirmDialog } from "@/components/confirm-dialog";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Empty, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from "@/components/ui/empty";
import { Field, FieldContent, FieldDescription, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { InputGroup, InputGroupAddon, InputGroupButton, InputGroupInput } from "@/components/ui/input-group";
import { ItemDescription, ItemGroup, ItemSeparator } from "@/components/ui/item";
import { Select, SelectContent, SelectGroup, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Skeleton } from "@/components/ui/skeleton";
import { Spinner } from "@/components/ui/spinner";
import { Switch } from "@/components/ui/switch";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import {
	type AgentImportAutomations,
	api,
	type CatalogInstallMode,
	type CatalogInstallResult,
	type CatalogPluginEntry,
	type CatalogView,
} from "./api.ts";
import { store, useModel } from "./model.ts";
import { Failed, FLUSH_LIST, LIST, Section, SettingsItem, SettingsRows, Wrapped } from "./settings-parts.tsx";
import { ago, errText, plural, tilde } from "./text.ts";
import { changed, LISTS } from "./things.ts";
import { useLoad } from "./use-load.ts";

type KindFilter = "all" | "agent" | "plugin";

interface SelectedInstall {
	catalog: CatalogView;
	entry: CatalogPluginEntry;
}

interface CompletedInstall {
	mode: CatalogInstallMode;
	agentId: string;
	plugin: string;
	catalog: string;
	missingEnv: string[];
}

export interface CatalogsTabProps {
	onOpenAgent: (id: string) => void;
	/** Optional pre-loaded catalog state shared with the parent tab header badge. */
	catalogsState?: { data?: CatalogView[]; loading: boolean; error?: string; reload: () => void };
}

function shortSha(commit?: string): string | undefined {
	const s = commit?.trim();
	return s ? s.slice(0, 7) : undefined;
}

function displaySource(source: string): string {
	const trimmed = source.trim();
	const gh = /^https?:\/\/github\.com\/([^/]+\/[^/]+?)(?:\.git)?\/?$/i.exec(trimmed);
	if (gh) return gh[1];
	const http = /^https?:\/\/(.+?)(?:\.git)?\/?$/i.exec(trimmed);
	if (http) return http[1];
	return tilde(trimmed);
}

function formatAutomationsSummary(a?: AgentImportAutomations): string {
	if (!a) return "None";
	const parts = [
		a.sources.length ? `sources: ${a.sources.join(", ")}` : "",
		a.routes.length ? `routes: ${a.routes.join(", ")}` : "",
		a.schedules.length ? `schedules: ${a.schedules.join(", ")}` : "",
	].filter(Boolean);
	return parts.length ? parts.join(" · ") : "None";
}

function formatEntryMeta(catalog: CatalogView, entry: CatalogPluginEntry): string {
	const parts: string[] = [];
	if (entry.skills.length === 1) parts.push(`skill ${entry.skills[0]}`);
	else if (entry.skills.length > 1) parts.push(plural(entry.skills.length, "skill"));
	if (entry.mcpServers.length === 1) parts.push(`MCP ${entry.mcpServers[0]}`);
	else if (entry.mcpServers.length > 1) parts.push(`${entry.mcpServers.length} MCP servers`);
	if (entry.requiredEnv.length > 0) parts.push(`${plural(entry.requiredEnv.length, ".env var")}`);
	parts.push(`source ${catalog.id}`);
	return parts.join(" · ");
}

function formatProvenance(catalogId: string, commit?: string): string {
	const sha = shortSha(commit);
	return sha ? `${catalogId} @ ${sha}` : catalogId;
}

/** Count valid browseable entries across all enabled catalogs (for the Catalogs tab badge). */
export function countCatalogEntries(catalogs?: CatalogView[]): number | undefined {
	if (!catalogs) return undefined;
	return catalogs.reduce((sum, c) => sum + (c.enabled ? c.entries.filter((e) => !e.error).length : 0), 0);
}

/** Browse, manage, and install Pine agents and third-party plugins from configured catalogs. */
export function CatalogsTab({ onOpenAgent, catalogsState }: CatalogsTabProps) {
	const s = useModel(store);
	const ownLoad = useLoad(
		() => (catalogsState ? Promise.resolve(catalogsState.data ?? []) : api.catalogs().then((r) => r.catalogs)),
		[LISTS.v, Boolean(catalogsState)],
	);
	const catalogs = catalogsState ? catalogsState.data : ownLoad.data;
	const loading = catalogsState ? catalogsState.loading : ownLoad.loading;
	const loadError = catalogsState ? catalogsState.error : ownLoad.error;
	const reload = catalogsState ? catalogsState.reload : ownLoad.reload;

	const [adding, setAdding] = useState(false);
	const [addSource, setAddSource] = useState("");
	const [addId, setAddId] = useState("");
	const [addName, setAddName] = useState("");
	const [addBusy, setAddBusy] = useState(false);

	const [refreshingId, setRefreshingId] = useState<string>();
	const [togglingId, setTogglingId] = useState<string>();
	const [removing, setRemoving] = useState<CatalogView>();
	const [removeBusy, setRemoveBusy] = useState(false);

	const [query, setQuery] = useState("");
	const [kindFilter, setKindFilter] = useState<KindFilter>("all");

	const [installing, setInstalling] = useState<SelectedInstall>();
	const [completed, setCompleted] = useState<CompletedInstall>();

	const addField = useId();

	const closeAdd = () => {
		setAdding(false);
		setAddSource("");
		setAddId("");
		setAddName("");
	};

	const pickCatalogFolder = async () => {
		const dir = await store.chooseFolder("Choose a catalog folder");
		if (dir) setAddSource(dir);
	};

	const handleAdd = async () => {
		const src = addSource.trim();
		if (!src) return;
		setAddBusy(true);
		try {
			const res = await store.attempt(() =>
				api.addCatalog({
					source: src,
					...(addId.trim() ? { id: addId.trim() } : {}),
					...(addName.trim() ? { name: addName.trim() } : {}),
					refresh: true,
				}),
			);
			if (!res) return;
			const cat = res.catalog;
			if (cat.error) {
				store.flash(`Added ${cat.name}, but refresh failed: ${cat.error}`, "warn", 10000);
			} else {
				const valid = cat.entries.filter((e) => !e.error).length;
				store.flash(`Added ${cat.name} (${plural(valid, "entry", "entries")}).`, "good");
			}
			closeAdd();
			changed();
			reload();
		} finally {
			setAddBusy(false);
		}
	};

	const handleRefresh = async (catalog: CatalogView) => {
		setRefreshingId(catalog.id);
		try {
			const res = await store.attempt(() => api.refreshCatalog(catalog.id));
			if (!res) return;
			const valid = res.catalog.entries.filter((e) => !e.error).length;
			store.flash(`Refreshed ${res.catalog.name} (${plural(valid, "entry", "entries")}).`, "good");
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
			store.flash(`Removed catalog ${catalog.name}.`, "good");
			setRemoving(undefined);
			changed();
			reload();
		} finally {
			setRemoveBusy(false);
		}
	};

	const enabledCatalogs = useMemo(() => (catalogs ?? []).filter((c) => c.enabled), [catalogs]);

	const allEnabledEntries = useMemo(() => {
		const out: Array<{ catalog: CatalogView; entry: CatalogPluginEntry }> = [];
		for (const catalog of enabledCatalogs) {
			for (const entry of catalog.entries) {
				out.push({ catalog, entry });
			}
		}
		return out;
	}, [enabledCatalogs]);

	const filteredEntries = useMemo(() => {
		const needle = query.trim().toLowerCase();
		return allEnabledEntries.filter(({ catalog, entry }) => {
			if (kindFilter !== "all" && entry.kind !== kindFilter) return false;
			if (!needle) return true;
			const haystack = [
				entry.name,
				entry.description ?? "",
				catalog.id,
				catalog.name,
				...(entry.skills ?? []),
				...(entry.mcpServers ?? []),
				...(entry.tags ?? []),
			]
				.join(" ")
				.toLowerCase();
			return haystack.includes(needle);
		});
	}, [allEnabledEntries, kindFilter, query]);

	if (installing) {
		return (
			<CatalogInstallPanel
				catalog={installing.catalog}
				entry={installing.entry}
				agents={s.agents}
				onBack={() => setInstalling(undefined)}
				onInstalled={(done) => {
					setInstalling(undefined);
					setCompleted(done);
					changed();
					reload();
				}}
			/>
		);
	}

	const firstEnabledUnfetched = enabledCatalogs.find((c) => !c.refreshedAt) ?? enabledCatalogs[0];

	return (
		<>
			{completed ? (
				<Alert data-find="catalog-install-success">
					<CheckIcon />
					<AlertTitle>
						{completed.mode === "attach"
							? `Attached ${completed.plugin} to ${completed.agentId}`
							: `Installed agent ${completed.agentId}`}
					</AlertTitle>
					<AlertDescription className="flex flex-wrap items-center justify-between gap-2">
						<span>
							{completed.missingEnv.length > 0
								? `Still missing .env variables: ${completed.missingEnv.join(", ")}.`
								: completed.mode === "attach"
									? `Skills and MCP servers from ${completed.catalog} are now active on ${completed.agentId}.`
									: `Created from ${completed.catalog} and ready to use.`}
						</span>
						<span className="flex items-center gap-1.5">
							<Button variant="outline" size="xs" data-action="catalog-open-agent" onClick={() => onOpenAgent(completed.agentId)}>
								Open {completed.agentId}
							</Button>
							<Button variant="ghost" size="icon-xs" aria-label="Dismiss" onClick={() => setCompleted(undefined)}>
								<XIcon />
							</Button>
						</span>
					</AlertDescription>
				</Alert>
			) : null}

			{adding ? (
				<Section
					title="Add catalog source"
					about="Add a Git repository URL or local folder containing a marketplace.json manifest."
					actions={
						<Button variant="ghost" size="sm" disabled={addBusy} onClick={closeAdd}>
							Cancel
						</Button>
					}
					data-find="catalog-add-source"
				>
					<SettingsRows>
						<Field orientation="responsive" data-disabled={addBusy || undefined}>
							<FieldContent className="min-w-0">
								<FieldLabel htmlFor={`${addField}-source`}>Git URL or local folder</FieldLabel>
								<FieldDescription>
									Repository (<span className="font-mono">https://…</span>, <span className="font-mono">git:…</span>) or local directory path.
								</FieldDescription>
							</FieldContent>
							<div className="w-full shrink-0 @md/field-group:w-80">
								{store.remote ? (
									<Input
										id={`${addField}-source`}
										className="font-mono"
										disabled={addBusy}
										value={addSource}
										placeholder="https://github.com/owner/agent-plugins.git"
										onChange={(e) => setAddSource(e.target.value)}
										onKeyDown={(e) => e.key === "Enter" && addSource.trim() && !addBusy && void handleAdd()}
									/>
								) : (
									<InputGroup>
										<InputGroupInput
											id={`${addField}-source`}
											className="font-mono"
											disabled={addBusy}
											value={addSource}
											placeholder="https://github.com/owner/agent-plugins.git"
											onChange={(e) => setAddSource(e.target.value)}
											onKeyDown={(e) => e.key === "Enter" && addSource.trim() && !addBusy && void handleAdd()}
										/>
										<InputGroupAddon align="inline-end">
											<InputGroupButton disabled={addBusy} onClick={() => void pickCatalogFolder()}>
												<FolderIcon data-icon="inline-start" />
												Browse
											</InputGroupButton>
										</InputGroupAddon>
									</InputGroup>
								)}
							</div>
						</Field>

						<Field orientation="responsive" data-disabled={addBusy || undefined}>
							<FieldContent className="min-w-0">
								<FieldLabel htmlFor={`${addField}-id`}>Source ID</FieldLabel>
								<FieldDescription>Optional — derived automatically from the repository or folder name.</FieldDescription>
							</FieldContent>
							<div className="w-full shrink-0 @md/field-group:w-56">
								<Input
									id={`${addField}-id`}
									className="font-mono"
									disabled={addBusy}
									value={addId}
									placeholder="team-catalog"
									onChange={(e) => setAddId(e.target.value.toLowerCase())}
									onKeyDown={(e) => e.key === "Enter" && addSource.trim() && !addBusy && void handleAdd()}
								/>
							</div>
						</Field>

						<Field orientation="responsive" data-disabled={addBusy || undefined}>
							<FieldContent className="min-w-0">
								<FieldLabel htmlFor={`${addField}-name`}>Display name</FieldLabel>
								<FieldDescription>Optional — label shown in the catalog sources list.</FieldDescription>
							</FieldContent>
							<div className="w-full shrink-0 @md/field-group:w-56">
								<Input
									id={`${addField}-name`}
									disabled={addBusy}
									value={addName}
									placeholder="Team Agent Plugins"
									onChange={(e) => setAddName(e.target.value)}
									onKeyDown={(e) => e.key === "Enter" && addSource.trim() && !addBusy && void handleAdd()}
								/>
							</div>
						</Field>

						<div className="flex flex-wrap items-center justify-between gap-2">
							<span className="text-xs text-muted-foreground">Read-only marketplace.json scan — no code is executed.</span>
							<Button data-action="catalog-add-submit" disabled={addBusy || !addSource.trim()} onClick={() => void handleAdd()}>
								{addBusy ? <Spinner data-icon="inline-start" /> : <PlusIcon data-icon="inline-start" />}
								{addBusy ? "Adding…" : "Add & refresh"}
							</Button>
						</div>
					</SettingsRows>
				</Section>
			) : null}

			<Section
				title="Catalog sources"
				about="Git repositories and local folders read in read-only mode via marketplace.json."
				actions={
					!adding ? (
						<Button variant="outline" size="sm" data-action="catalog-add-open" onClick={() => setAdding(true)}>
							<PlusIcon data-icon="inline-start" />
							Add source
						</Button>
					) : undefined
				}
				flush
				data-find="agent-catalogs"
			>
				{loadError && !catalogs ? (
					<div className="flex flex-col items-start gap-2 p-3.5">
						<Failed error={loadError} />
						<Button variant="outline" size="sm" onClick={reload}>
							<RotateCwIcon data-icon="inline-start" />
							Retry
						</Button>
					</div>
				) : loading && !catalogs ? (
					<div className="flex flex-col gap-3 p-3.5">
						<Skeleton className="h-10 w-full" />
						<Skeleton className="h-10 w-full" />
					</div>
				) : !catalogs || catalogs.length === 0 ? (
					<Empty>
						<EmptyHeader>
							<EmptyMedia variant="icon">
								<PackageIcon />
							</EmptyMedia>
							<EmptyTitle>No catalog sources configured</EmptyTitle>
							<EmptyDescription>Add a Git URL or local folder containing a marketplace.json manifest to browse agents and plugins.</EmptyDescription>
						</EmptyHeader>
					</Empty>
				) : (
					<ItemGroup className={FLUSH_LIST}>
						{catalogs.map((c, idx) => {
							const validCount = c.entries.filter((e) => !e.error).length;
							const sha = shortSha(c.commit);
							const isRefreshing = refreshingId === c.id;
							const isRowBusy = isRefreshing || togglingId === c.id || (removeBusy && removing?.id === c.id);
							const refreshedMs = c.refreshedAt ? Date.parse(c.refreshedAt) : Number.NaN;
							const meta = [
								displaySource(c.source),
								c.refreshedAt ? plural(validCount, "entry", "entries") : "not fetched yet",
								Number.isFinite(refreshedMs) ? `updated ${ago(refreshedMs)}` : "",
							]
								.filter(Boolean)
								.join(" · ");
							return (
								<Fragment key={c.id}>
									{idx > 0 ? <ItemSeparator className="my-0" /> : null}
									<SettingsItem
										title={
											<>
												<span>{c.name}</span>
												<Badge variant={c.builtin ? "secondary" : "outline"}>{c.builtin ? "Official" : "Third-party"}</Badge>
												{sha ? (
													<Badge variant="outline" className="font-mono text-xs">
														{sha}
													</Badge>
												) : null}
												{!c.enabled ? <Badge variant="outline">Disabled</Badge> : null}
											</>
										}
										description={
											<>
												<span className="font-mono text-xs">{meta}</span>
												{c.error ? <span className="mt-1 block text-xs text-destructive">{c.error}</span> : null}
											</>
										}
										actions={
											<div className="flex shrink-0 items-center gap-1.5">
												<Switch
													aria-label={`Enable ${c.name}`}
													checked={c.enabled}
													disabled={isRowBusy}
													onCheckedChange={(on) => void handleToggleEnabled(c, on)}
												/>
												<Button
													variant="outline"
													size="icon-sm"
													aria-label={`Refresh ${c.name}`}
													title="Refresh catalog"
													disabled={isRowBusy}
													onClick={() => void handleRefresh(c)}
												>
													{isRefreshing ? <Spinner /> : <RotateCwIcon />}
												</Button>
												<Button
													variant="ghost"
													size="icon-sm"
													aria-label={`Remove ${c.name}`}
													title="Remove catalog"
													disabled={isRowBusy}
													onClick={() => setRemoving(c)}
												>
													<Trash2Icon />
												</Button>
											</div>
										}
									/>
								</Fragment>
							);
						})}
					</ItemGroup>
				)}
			</Section>

			<Section
				title="Browse"
				about="Complete Pine agents and third-party plugins ready to preview before installing."
				flush
				data-find="catalog-browse"
			>
				<div className="flex flex-wrap items-center gap-2 border-b px-3.5 py-2.5">
					<InputGroup className="min-w-44 flex-1">
						<InputGroupAddon align="inline-start">
							<SearchIcon />
						</InputGroupAddon>
						<InputGroupInput
							aria-label="Search catalogs"
							placeholder="Search agents and plugins…"
							value={query}
							onChange={(e) => setQuery(e.target.value)}
						/>
						{query ? (
							<InputGroupAddon align="inline-end">
								<InputGroupButton aria-label="Clear search" onClick={() => setQuery("")}>
									<XIcon />
								</InputGroupButton>
							</InputGroupAddon>
						) : null}
					</InputGroup>
					<ToggleGroup
						variant="outline"
						size="sm"
						spacing={0}
						className="w-fit shrink-0"
						value={[kindFilter]}
						onValueChange={(next) => {
							const picked = next[0];
							if (picked === "all" || picked === "agent" || picked === "plugin") setKindFilter(picked);
						}}
					>
						<ToggleGroupItem value="all">All</ToggleGroupItem>
						<ToggleGroupItem value="agent">Pine agents</ToggleGroupItem>
						<ToggleGroupItem value="plugin">Plugins</ToggleGroupItem>
					</ToggleGroup>
				</div>

				{loading && !catalogs ? (
					<div className="flex flex-col gap-3 p-3.5">
						<Skeleton className="h-14 w-full" />
						<Skeleton className="h-14 w-full" />
					</div>
				) : allEnabledEntries.length === 0 ? (
					<Empty>
						<EmptyHeader>
							<EmptyMedia variant="icon">
								<PackageIcon />
							</EmptyMedia>
							<EmptyTitle>{enabledCatalogs.length === 0 ? "No enabled catalog sources" : "No catalog entries fetched yet"}</EmptyTitle>
							<EmptyDescription>
								{enabledCatalogs.length === 0
									? "Enable a catalog source above or add a new one to browse agents and plugins."
									: "Refresh a catalog source above to read its marketplace.json manifest and browse available entries."}
							</EmptyDescription>
						</EmptyHeader>
						{firstEnabledUnfetched ? (
							<Button
								variant="outline"
								size="sm"
								disabled={refreshingId === firstEnabledUnfetched.id}
								onClick={() => void handleRefresh(firstEnabledUnfetched)}
							>
								{refreshingId === firstEnabledUnfetched.id ? <Spinner data-icon="inline-start" /> : <RotateCwIcon data-icon="inline-start" />}
								Refresh {firstEnabledUnfetched.name}
							</Button>
						) : null}
					</Empty>
				) : filteredEntries.length === 0 ? (
					<Empty>
						<EmptyHeader>
							<EmptyTitle>No matching entries</EmptyTitle>
							<EmptyDescription>Try a different search query or switch the filter back to All.</EmptyDescription>
						</EmptyHeader>
						<Button
							variant="outline"
							size="sm"
							onClick={() => {
								setQuery("");
								setKindFilter("all");
							}}
						>
							Clear filters
						</Button>
					</Empty>
				) : (
					<ItemGroup className={FLUSH_LIST}>
						{filteredEntries.map(({ catalog, entry }, idx) => (
							<Fragment key={`${catalog.id}:${entry.name}`}>
								{idx > 0 ? <ItemSeparator className="my-0" /> : null}
								<SettingsItem
									title={
										<>
											<span className="font-mono">{entry.name}</span>
											<Badge variant={entry.kind === "agent" ? "secondary" : "outline"}>
												{entry.kind === "agent" ? "Pine agent" : "Plugin"}
											</Badge>
											{entry.version ? (
												<Badge variant="secondary" className="font-mono">
													{`v${entry.version}`}
												</Badge>
											) : null}
											{entry.error ? <Badge variant="destructive">Invalid</Badge> : null}
										</>
									}
									description={entry.error ? entry.error : entry.description || "No description provided."}
									actions={
										<Button
											variant="outline"
											size="sm"
											disabled={Boolean(entry.error)}
											data-action="catalog-install-open"
											onClick={() => {
												setCompleted(undefined);
												setInstalling({ catalog, entry });
											}}
										>
											Install…
										</Button>
									}
								>
									<ItemDescription className="truncate">
										<span className="font-mono text-xs">{formatEntryMeta(catalog, entry)}</span>
									</ItemDescription>
								</SettingsItem>
							</Fragment>
						))}
					</ItemGroup>
				)}
			</Section>

			<ConfirmDialog
				open={Boolean(removing)}
				onOpenChange={(open) => {
					if (!open) setRemoving(undefined);
				}}
				title={removing ? `Remove ${removing.name}?` : "Remove catalog?"}
				description="This removes the catalog source and its local cache. Agents and plugins you already installed are not affected."
				confirmLabel="Remove"
				confirmAction="catalog-remove-confirm"
				onConfirm={removing ? () => handleRemove(removing) : undefined}
			/>
		</>
	);
}

function CatalogInstallPanel({
	catalog,
	entry,
	agents,
	onBack,
	onInstalled,
}: {
	catalog: CatalogView;
	entry: CatalogPluginEntry;
	agents: Array<{ id: string; main?: boolean; color?: string; initials?: string }>;
	onBack: () => void;
	onInstalled: (done: CompletedInstall) => void;
}) {
	const isPlugin = entry.kind === "plugin";
	const defaultAgentId = agents.find((a) => a.main)?.id ?? agents[0]?.id ?? "";

	const [mode, setMode] = useState<CatalogInstallMode>(isPlugin && defaultAgentId ? "attach" : "agent");
	const [targetAgentId, setTargetAgentId] = useState<string>(defaultAgentId);
	const [newAgentId, setNewAgentId] = useState<string>("");
	const [debouncedNewId, setDebouncedNewId] = useState<string>("");

	const [preview, setPreview] = useState<CatalogInstallResult>();
	const [previewLoading, setPreviewLoading] = useState<boolean>(true);
	const [previewError, setPreviewError] = useState<string>();
	const [envValues, setEnvValues] = useState<Record<string, string>>({});
	const [busy, setBusy] = useState<boolean>(false);

	const field = useId();
	const seqRef = useRef(0);

	// Debounce custom target agent ID changes so typing doesn't fire a dry-run on every keystroke.
	useEffect(() => {
		const trimmed = newAgentId.trim();
		if (trimmed === debouncedNewId) return;
		const timer = window.setTimeout(() => setDebouncedNewId(trimmed), 250);
		return () => window.clearTimeout(timer);
	}, [newAgentId, debouncedNewId]);

	// Keep targetAgentId aligned if agents list loads after mount.
	useEffect(() => {
		if (!targetAgentId && defaultAgentId) setTargetAgentId(defaultAgentId);
	}, [targetAgentId, defaultAgentId]);

	// Run dry-run automatically on open and whenever mode, targetAgentId, or debouncedNewId changes.
	useEffect(() => {
		const seq = ++seqRef.current;
		setPreviewLoading(true);
		setPreviewError(undefined);
		setEnvValues({});

		const body = {
			plugin: entry.name,
			mode,
			dryRun: true,
			...(mode === "agent" && debouncedNewId ? { id: debouncedNewId } : {}),
			...(mode === "attach" && targetAgentId ? { agentId: targetAgentId } : {}),
		};

		api
			.installCatalogPlugin(catalog.id, body)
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
	}, [catalog.id, entry.name, mode, targetAgentId, debouncedNewId]);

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
					mode,
					dryRun: false,
					...(mode === "agent" && newAgentId.trim() ? { id: newAgentId.trim() } : {}),
					...(mode === "attach" && targetAgentId ? { agentId: targetAgentId } : {}),
					...(Object.keys(env).length ? { env } : {}),
				}),
			);
			if (!done) return;
			store.agents = await store.askAgents().catch(() => store.agents);
			void store.refreshConversations();

			const targetId = done.mode === "attach" ? done.result.agentId : done.result.id;
			const missing = done.result.missingEnv;
			if (missing.length > 0) {
				store.flash(
					`${done.mode === "attach" ? `Attached ${entry.name} to ${targetId}` : `Installed ${targetId}`}. Add missing .env variables: ${missing.join(", ")}.`,
					"warn",
					10000,
				);
			} else {
				store.flash(
					done.mode === "attach" ? `Attached ${entry.name} to ${targetId}.` : `Installed agent ${targetId}.`,
					"good",
				);
			}
			onInstalled({
				mode: done.mode,
				agentId: targetId,
				plugin: entry.name,
				catalog: catalog.id,
				missingEnv: missing,
			});
		} finally {
			setBusy(false);
		}
	};

	const provenanceLabel = formatProvenance(catalog.id, preview?.provenance.commit ?? entry.commit ?? catalog.commit);
	const requiredEnv = preview?.result.requiredEnv ?? entry.requiredEnv;
	const missingEnv = preview?.result.missingEnv ?? [];
	const missingSet = new Set(missingEnv);
	const skills = preview?.result.skills ?? entry.skills;
	const mcpServers = preview?.result.mcpServers ?? entry.mcpServers;
	const previewVersion = preview?.result.version ?? entry.version;
	const previewDescription = preview?.result.description ?? entry.description;

	const resolvedAgentId =
		preview?.mode === "agent"
			? preview.result.id
			: newAgentId.trim() || entry.name;
	const resolvedAttachAgent =
		preview?.mode === "attach"
			? preview.result.agentId
			: targetAgentId || defaultAgentId || "main";

	const ctaLabel =
		mode === "attach"
			? busy
				? "Attaching…"
				: `Attach to ${resolvedAttachAgent}`
			: isPlugin
				? busy
					? "Creating…"
					: `Create ${resolvedAgentId}`
				: busy
					? "Installing…"
					: `Install ${resolvedAgentId}`;

	const agentChoices = agents.map((a) => ({
		value: a.id,
		label: a.main ? `${a.id} (main)` : a.id,
	}));

	return (
		<>
			<div className="flex flex-wrap items-center justify-between gap-2">
				<Button variant="ghost" size="sm" className="-ml-2" disabled={busy} data-action="catalog-install-back" onClick={onBack}>
					<ChevronLeftIcon data-icon="inline-start" />
					Back to catalogs
				</Button>
				<span className="font-mono text-xs text-muted-foreground">{provenanceLabel}</span>
			</div>

			<Section title={isPlugin ? "Plugin preview" : "Agent preview"} flush data-find="catalog-install-preview">
				<ItemGroup className={FLUSH_LIST}>
					<SettingsItem
						title={
							<>
								<span className="font-mono">{entry.name}</span>
								<Badge variant={isPlugin ? "outline" : "secondary"}>{isPlugin ? "Plugin" : "Pine agent"}</Badge>
								{previewVersion ? (
									<Badge variant="secondary" className="font-mono">
										{`v${previewVersion}`}
									</Badge>
								) : null}
							</>
						}
						description={previewDescription || "No description provided."}
					/>

					{previewLoading && !preview ? (
						<>
							<ItemSeparator className="my-0" />
							<div className="flex items-center gap-2 px-3.5 py-3 text-xs text-muted-foreground">
								<Spinner />
								Running dry-run preview…
							</div>
						</>
					) : (
						<>
							<ItemSeparator className="my-0" />
							<SettingsItem title="Skills" description={skills.length ? skills.join(", ") : "None"} />
							<ItemSeparator className="my-0" />
							<SettingsItem title="MCP servers" description={mcpServers.length ? mcpServers.join(", ") : "None"} />
							{mode === "agent" && preview?.mode === "agent" ? (
								<>
									<ItemSeparator className="my-0" />
									<SettingsItem
										title="Automations (disabled on import)"
										description={formatAutomationsSummary(preview.result.automations ?? preview.result.disabledItems)}
									/>
								</>
							) : null}
							{mode === "attach" && preview?.mode === "attach" ? (
								<>
									<ItemSeparator className="my-0" />
									<SettingsItem
										title="Collisions"
										description={`Checked against ${preview.result.agentId} — no conflicting skills or MCP servers.`}
										actions={<Badge variant="secondary">OK</Badge>}
									/>
								</>
							) : null}
							{requiredEnv.length > 0 ? (
								<>
									<ItemSeparator className="my-0" />
									<SettingsItem
										title={`Required environment variables (${requiredEnv.length})`}
										description={
											<span className="flex flex-wrap gap-1.5 pt-0.5">
												{requiredEnv.map((envName) => (
													<Badge key={envName} variant={missingSet.has(envName) ? "destructive" : "secondary"}>
														<span className="font-mono">{envName}</span>
														{missingSet.has(envName) ? " (missing)" : ""}
													</Badge>
												))}
											</span>
										}
									/>
								</>
							) : null}
						</>
					)}
				</ItemGroup>
			</Section>

			{previewError ? (
				<Alert variant="destructive" data-find="catalog-install-error">
					<TriangleAlertIcon />
					<AlertTitle>Cannot install with current settings</AlertTitle>
					<AlertDescription>{previewError}</AlertDescription>
				</Alert>
			) : null}

			<Section title={isPlugin ? "Install mode & secrets" : "Install & .env secrets"}>
				<SettingsRows>
					{isPlugin ? (
						<Field orientation="responsive" data-disabled={busy || undefined}>
							<FieldContent className="min-w-0">
								<FieldLabel>Destination</FieldLabel>
								<FieldDescription>By default, third-party plugins attach to an existing agent.</FieldDescription>
							</FieldContent>
							<ToggleGroup
								variant="outline"
								size="sm"
								spacing={0}
								className="w-fit shrink-0"
								value={[mode]}
								onValueChange={(next) => {
									const picked = next[0];
									if (picked === "attach" || picked === "agent") setMode(picked);
								}}
							>
								<ToggleGroupItem value="attach" disabled={busy || agents.length === 0}>
									Attach to existing agent
								</ToggleGroupItem>
								<ToggleGroupItem value="agent" disabled={busy}>
									Create new agent
								</ToggleGroupItem>
							</ToggleGroup>
						</Field>
					) : null}

					{mode === "attach" ? (
						<Field orientation="responsive" data-disabled={busy || undefined}>
							<FieldContent className="min-w-0">
								<FieldLabel htmlFor={`${field}-target-agent`}>Target agent</FieldLabel>
								<FieldDescription>
									Receives {skills.length ? plural(skills.length, "skill") : "the plugin"}
									{mcpServers.length ? ` and ${mcpServers.length} MCP server${mcpServers.length === 1 ? "" : "s"}` : ""} without overwriting existing ones.
								</FieldDescription>
							</FieldContent>
							<div className="w-full shrink-0 @md/field-group:w-60">
								<Select
									items={agentChoices}
									value={targetAgentId || null}
									onValueChange={(v) => {
										if (v) setTargetAgentId(v);
									}}
								>
									<SelectTrigger id={`${field}-target-agent`} aria-label="Target agent" className="w-full" disabled={busy || agents.length === 0}>
										<SelectValue className="min-w-0" placeholder="Choose an agent">
											{(v) => {
												const picked = agents.find((a) => a.id === v);
												if (!picked) return <span>Choose an agent</span>;
												return (
													<span className="flex min-w-0 items-center gap-1.5">
														<AgentAvatar agent={picked} size="xs" />
														<span className="truncate font-mono text-xs">{picked.id}</span>
														{picked.main ? <Badge variant="secondary" className="h-4 px-1 text-[10px]">main</Badge> : null}
													</span>
												);
											}}
										</SelectValue>
									</SelectTrigger>
									<SelectContent className={LIST}>
										<SelectGroup>
											{agents.map((a) => (
												<SelectItem key={a.id} value={a.id} data-value={a.id}>
													<span className="flex items-center gap-1.5">
														<AgentAvatar agent={a} size="xs" />
														<Wrapped>
															<span className="font-mono text-xs">{a.id}</span>
															{a.main ? " (main)" : ""}
														</Wrapped>
													</span>
												</SelectItem>
											))}
										</SelectGroup>
									</SelectContent>
								</Select>
							</div>
						</Field>
					) : (
						<Field orientation="responsive" data-disabled={busy || undefined}>
							<FieldContent className="min-w-0">
								<FieldLabel htmlFor={`${field}-agent-id`}>Target agent ID</FieldLabel>
								<FieldDescription>
									Optional — installs to <span className="font-mono">{`~/.pine/agents/${newAgentId.trim() || entry.name}`}</span>.
								</FieldDescription>
							</FieldContent>
							<div className="w-full shrink-0 @md/field-group:w-60">
								<Input
									id={`${field}-agent-id`}
									className="font-mono"
									disabled={busy}
									value={newAgentId}
									placeholder={entry.name}
									onChange={(e) => setNewAgentId(e.target.value.toLowerCase())}
									onKeyDown={(e) => e.key === "Enter" && !busy && !previewLoading && preview && !previewError && void handleConfirm()}
								/>
							</div>
						</Field>
					)}

					{missingEnv.map((envName) => (
						<Field key={envName} orientation="responsive" data-disabled={busy || undefined}>
							<FieldContent className="min-w-0">
								<FieldLabel htmlFor={`${field}-env-${envName}`} className="font-mono">
									{envName}
								</FieldLabel>
								<FieldDescription>Optional — saved to Pine's .env on install, or leave blank to configure later.</FieldDescription>
							</FieldContent>
							<div className="w-full shrink-0 @md/field-group:w-72">
								<Input
									id={`${field}-env-${envName}`}
									type="password"
									autoComplete="off"
									spellCheck={false}
									disabled={busy}
									placeholder="Optional — leave blank for later"
									value={envValues[envName] ?? ""}
									onChange={(e) => setEnvValues((prev) => ({ ...prev, [envName]: e.target.value }))}
									onKeyDown={(e) => e.key === "Enter" && !busy && !previewLoading && preview && !previewError && void handleConfirm()}
								/>
							</div>
						</Field>
					))}
				</SettingsRows>
			</Section>

			<Alert>
				<ShieldIcon />
				<AlertDescription>
					{mode === "attach" ? (
						<>
							Provenance (<span className="font-mono">{provenanceLabel}</span>) is recorded on{" "}
							<span className="font-mono">{resolvedAttachAgent}</span> in <span className="font-mono">attached-plugins.json</span>. Paths stay confined inside the bundle and no scripts are executed.
						</>
					) : (
						<>
							Provenance (<span className="font-mono">{provenanceLabel}</span>) is saved in{" "}
							<span className="font-mono">origin.json</span> with an <span className="font-mono">origin-base/</span> snapshot for future updates. All automations start disabled.
						</>
					)}
				</AlertDescription>
			</Alert>

			<div className="flex flex-wrap items-center justify-end gap-2">
				<Button variant="outline" disabled={busy} onClick={onBack}>
					Cancel
				</Button>
				<Button
					data-action="catalog-install-confirm"
					disabled={busy || previewLoading || !preview || Boolean(previewError)}
					onClick={() => void handleConfirm()}
				>
					{busy ? <Spinner data-icon="inline-start" /> : <DownloadIcon data-icon="inline-start" />}
					{ctaLabel}
				</Button>
			</div>
		</>
	);
}
