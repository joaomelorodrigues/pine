// Settings: everything about pine that is otherwise a command in a shell or a sentence to the
// main agent. Each page asks the daemon what there is and tells it what to change; the daemon
// checks every change as it checks the main agent's, and nothing here writes a file itself.
import { AudioLinesIcon, KeyRoundIcon, BlocksIcon, DownloadIcon, EllipsisIcon, EyeOffIcon, BookIcon, BotIcon, Link2Icon, LaptopIcon, ServerIcon, CheckIcon, ChevronDownIcon, ChevronRightIcon, ClockIcon, CpuIcon, ExternalLinkIcon, FileArchiveIcon, FolderIcon, GitBranchIcon, GitMergeIcon, HardDriveIcon, InfoIcon, MessageSquareIcon, PlugIcon, PlusIcon, RotateCwIcon, SearchIcon, ShieldIcon, SlidersHorizontalIcon, Trash2Icon, TriangleAlertIcon, Undo2Icon, UploadIcon, UsersIcon, Volume2Icon, XIcon, ZapIcon, TerminalSquareIcon } from "lucide-react";
import type { LucideIcon } from "lucide-react";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardDescription, CardFooter, CardHeader, CardTitle } from "@/components/ui/card";
import { Checkbox } from "@/components/ui/checkbox";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import { DropdownMenu, DropdownMenuContent, DropdownMenuGroup, DropdownMenuItem, DropdownMenuLabel, DropdownMenuSeparator, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Button } from "@/components/ui/button";
import { Field, FieldContent, FieldDescription, FieldError, FieldGroup, FieldLabel, FieldLegend, FieldSeparator, FieldSet, FieldTitle } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { InputGroup, InputGroupAddon, InputGroupButton, InputGroupInput } from "@/components/ui/input-group";
import { Item, ItemActions, ItemContent, ItemDescription, ItemGroup, ItemMedia, ItemSeparator, ItemTitle } from "@/components/ui/item";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Sidebar as SidebarRoot, SidebarContent, SidebarGroup, SidebarGroupContent, SidebarGroupLabel, SidebarHeader, SidebarMenu, SidebarMenuButton, SidebarMenuItem, SidebarProvider } from "@/components/ui/sidebar";
import { Pulse } from "@/components/pulse";
import { ModelIcon } from "@/components/model-icon";
import { Skeleton } from "@/components/ui/skeleton";
import { Slider } from "@/components/ui/slider";
import { Switch } from "@/components/ui/switch";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { Progress, ProgressLabel, ProgressValue } from "@/components/ui/progress";
import { Spinner } from "@/components/ui/spinner";
import { cn } from "cn";
import { Activity, type ComponentProps, Fragment, type ReactNode, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { type AcpAvailable, type AcpProgram, type AgentDetail, type AgentExportInventory, type AgentExportOptions, api, type BundleProvenance, type CatalogSyncStatus, type Decisions, type Extension, type ExtensionProposal, type LocalServer, type ModelServer, type P2PCatalogEntry, type PermissionRule, type Provider, type Route, type Schedule, type Setting, type Skill, type SourceInfo, type SourceType, type Storage as StorageReport, type WebSearch } from "./api.ts";
import { bridge, type PushStatus, type VoiceModelInfo, type VoiceModelsState, type WakeWordPhrase, type WakeWordState, type WindowMaterial } from "./bridge.ts";
import { MAX_OPACITY, materialsFor, MIN_OPACITY } from "../electron/window-appearance.ts";
import { useInterval } from "usehooks-ts";
import { AgentFiles, changedFiles, FilesSkeleton, FileTabs, UnsavedBar, usePendingEdits } from "./AgentFiles.tsx";
import { Editor } from "./Editor.tsx";
import { resultKeys } from "./lists.tsx";
import { DISK, Model, store, type UpdatePhase, useModel, useSignal } from "./model.ts";
import { readAloud, supportsSpeech } from "./read-aloud.ts";
import { SignInRun } from "./sign-in.ts";
import { AcpPrograms, limitText, progressText, progressValue } from "./acp-programs.ts";

/** What a part follows while what it follows is not there yet. */
const IDLE = new Model();
import { ago, commaList, errText, MODES, newApp, plural, REASONING, sameList, SCROLLS, short, SUBAGENT_WAITS, tilde } from "./text.ts";
import { matchesAllWords } from "./search.ts";
import type { DialogRootActions } from "@base-ui/react/dialog";
import { Dialog, DialogClose, DialogDescription, DialogFooter, DialogHeader, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import { CodeBlock, CodeBlockActions, CodeBlockContent, CodeBlockCopyButton, CodeBlockHeader, CodeBlockTitle } from "@/components/ui/code-block";
import { Printed } from "@/components/printed";
import { ScrollContent } from "@/components/scroll-content";
import { ScrollArea } from "@/components/ui/scroll-area";
import { Select, SelectContent, SelectGroup, SelectItem, SelectLabel, SelectSeparator, SelectTrigger, SelectValue } from "@/components/ui/select";
import { ConfirmButton, ConfirmDialog } from "@/components/confirm-dialog";
import { HoverTooltip } from "@/components/hover-tooltip";
import { TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { Empty, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from "@/components/ui/empty";
import { useLoad } from "./use-load.ts";
import { APP_DOWNLOAD, computerWord, isLocalHome, isPaired, isTestServiceHost, localHomeOf, meetingLine, type NearbyFound, reachedThrough, relayLine } from "./machines.ts";
import { Textarea } from "@/components/ui/textarea";
import { type Look, type ThemeEntry } from "./theme.ts";
import { AgentAvatar } from "@/components/agent-avatar";
import { ModelNotice } from "@/components/model-notice";
import { AgentAvatarPicker, AgentNameInput } from "@/components/agent-identity";
import { toast } from "@/components/ui/toast";
import { PairPage } from "./PairPage.tsx";
import { VaultPage } from "./Vault.tsx";
import { peerAliasFromHost } from "./Peers.tsx";
import { ACTION_GRID, Control, CONTROL, DialogFields, Disclosure, Failed, FLUSH_LIST, LIST, Page, PageTabPanel, PageTabs, PICKER, Section, SECTION_ACTION, SELECT_ACTION_GRID, SettingsDialog as DialogContent, SettingsItem, SettingsRows, Wrapped } from "./settings-parts.tsx";
export { SettingsItem } from "./settings-parts.tsx";
import { BRAND_NAME, type BrandShow, logoFrom, MAX_BRAND_NAME } from "./brand.ts";
import { BrandLogo } from "@/components/brand";
import { BackgroundPicker } from "@/components/chat-background";
import { subscriber } from "./entries.ts";
import { changed, DECIDE_ANSWERS, goTo, LISTS, OPENED, openThing, routeKept, routeOf, routeSaid, span, wakes } from "./things.ts";
import { agentTabOf, entries, type Entry, GENERAL_DEFAULT_KEYS, LABELS, type Lists, NAV_GROUPS, search, settingTitle, TIMEOUT_KEYS } from "./settings-index.ts";
import { AgentWork } from "./AgentWork.tsx";
import { providerAbout, providerName, providerWords, SUBSCRIPTIONS } from "./providers.ts";
import { CLEANUP_FIELDS, type CleanupKey, foldersChange, foldersText, numberChange, protectChange, sizeText, TIDY, tidySummary } from "./cleanup-fields.ts";
import { TrashSection } from "./TrashSection.tsx";
import { NearbyComputers, PairLinkField } from "./Pairing.tsx";
import { agentName } from "./agent-names.ts";
import { agentIdFrom, agentNameTaken, isAgentName, MAX_AGENT_NAME, tidyAgentName } from "../../src/agent-name.ts";
import { CatalogsTab, countCatalogEntries, ImportBrowseAgentsContent } from "./CatalogsTab.tsx";
export { CatalogsTab } from "./CatalogsTab.tsx";

const SECTION_ICONS: Record<string, LucideIcon> = {
	general: SlidersHorizontalIcon,
	models: CpuIcon,
	agents: UsersIcon,
	mcp: PlugIcon,
	vault: KeyRoundIcon,
	skills: BookIcon,
	extensions: BlocksIcon,
	events: ZapIcon,
	safety: ShieldIcon,
	storage: HardDriveIcon,
	pair: Link2Icon,
};

const SECTIONS: Array<{ id: string; label: string; icon: LucideIcon }> = NAV_GROUPS.flatMap((g) => g.sections).map((id) => ({ id, label: LABELS[id], icon: SECTION_ICONS[id] }));

/**
 * Whether Browser access controls are offered inside Settings > Pair: only by the desktop app's
 * bridge, which has its calls, and only while the app uses this computer's pine. Browser access is
 * this computer's door: the web client, the mobile apps and another machine's pine have none to show.
 */
export const offersAccess = (s: { local: boolean; remote?: string; service?: { host?: string } }) => s.local && !s.remote && !s.service?.host && typeof bridge.access === "function";

/** The sections in the navigation. Agents is not one: each agent's settings open from the agent. */
const OFFERED = SECTIONS.filter((x) => x.id !== "agents");

/** Remember each page's selected tab between visits, including jumps from search. */
class SectionTabs extends Model {
	tabs: Record<string, string> = {};
	get(key: string, fallback: string): string {
		return this.tabs[key] ?? fallback;
	}
	set(key: string, tab: string): void {
		if (this.tabs[key] === tab) return;
		this.tabs[key] = tab;
		this.touch();
	}
}
const SECTION_TABS = new SectionTabs();
const SHARED_TAB = { id: "shared", label: "Shared instructions" };
const GENERAL_TABS = [
	{ id: "appearance", label: "Appearance" },
	{ id: "defaults", label: "Agent defaults" },
	{ id: "app", label: "App & pine" },
	SHARED_TAB,
];
/** Without an Agents page, the instructions all agents share are here. */
const MODEL_TABS = [
	{ id: "providers", label: "Providers" },
	{ id: "acp", label: "Coding agents (ACP)" },
	{ id: "decisions", label: "Decision models" },
];

/** Sub-tab state synced with SECTION_TABS and automatically switched whenever Settings search targets a tab on this page. */
function useSettingsTab(key: string, initial: string, valid: readonly string[], force?: string): [string, (next: string) => void] {
	const s = useModel(store);
	useModel(SECTION_TABS);
	const wanted = force && valid.includes(force) ? force : s.settingsFind?.tab && valid.includes(s.settingsFind.tab) ? s.settingsFind.tab : undefined;
	useEffect(() => {
		if (wanted) SECTION_TABS.set(key, wanted);
	}, [key, wanted, s.settingsFind]);
	const raw = wanted ?? SECTION_TABS.get(key, initial);
	const tab = valid.includes(raw) ? raw : initial;
	return [tab, (next: string) => SECTION_TABS.set(key, next)];
}

/** True when Settings search is looking for an element matching any of the given substrings. */
function matchesFind(find: string | undefined, needles: readonly string[]): boolean {
	return Boolean(find && needles.some((n) => find.includes(n)));
}

// Every page is made of stock Item, Field, Badge and Alert, written out where they are used. Some
// carry a class the desktop tests look for (set-group, item, name, ctl, form, log, tag, notice,
// good, warn, mono): it carries no style. An Item's description is shown whole and broken anywhere
// (`line-clamp-none wrap-anywhere`, which SettingsItem sets on each line, its title wrapping its badges): stock cuts it after two lines, and here it is what explains
// the thing (a path, an address, a list of models). A Badge's variant follows its tone: default
// for a state that is good (connected, signed in), outline for warn, destructive for bad, secondary for
// none. A choice is not a state: a mode is secondary, and only bypass, where nothing asks, is destructive.

/** Parse a setting's text into its concise lead line and optional value-by-value breakdown ("safe: …"). */
function parseAbout(text: string): { first: string; values: Array<[string, string]>; extra: string } {
	const [first, ...rest] = text.split("\n");
	const matched = rest.map((line) => /^([^:]{1,24}): (.+)$/.exec(line)).filter((m): m is RegExpExecArray => m !== null);
	if (matched.length === rest.length && matched.length > 0) return { first, values: matched.map((m) => [m[1], m[2]]), extra: "" };
	return { first, values: [], extra: rest.join("\n") };
}

/** Keep help beside the label so opening it never toggles the setting. */
function AboutPopover({ text, label }: { text?: string; label: string }) {
	if (!text) return null;
	const { first, values, extra } = parseAbout(text);
	return (
		<Popover>
			<PopoverTrigger render={<Button type="button" variant="ghost" size="icon-xs" aria-label={`About ${label}`} className="text-muted-foreground hover:text-foreground" />}>
				<InfoIcon />
			</PopoverTrigger>
			<PopoverContent align="start" aria-label={label} className="max-h-(--available-height) w-80 max-w-(--available-width) overflow-y-auto wrap-anywhere">
				<p>{first}</p>
				{extra ? <p className="whitespace-pre-line text-muted-foreground">{extra}</p> : null}
				{values.length ? (
					<dl className="grid grid-cols-[fit-content(40%)_1fr] gap-x-3 gap-y-1.5 text-xs">
						{values.map(([k, v]) => (
							<Fragment key={k}>
								<dt className="font-medium">{k}</dt>
								<dd className="text-muted-foreground">{v}</dd>
							</Fragment>
						))}
					</dl>
				) : null}
			</PopoverContent>
		</Popover>
	);
}

/** Who something can be for, as the items of a Select: all agents ("") or one. */
const whom = (agents: Array<{ id: string }>) => [{ value: "", label: "all agents" }, ...agents.map((a) => ({ value: a.id, label: agentName(a.id) }))];


// ---- what belongs to whom ---------------------------------------------------------------------------------
//
// What the lists of Settings show belongs to all agents, to one agent, or to one conversation of an agent.
// Each thing is listed, opened and changed where it belongs: what is for all agents on the pages Skills,
// MCP servers and Events, an agent's own (and its conversations') on its page under Agents. A page for all
// agents ends with the agents that have their own, each a way to its page.


/** "For" in a form that adds something on a page for all agents: all agents, or one, whose page then lists it. */
function ForField({ id, items, value, onChange }: { id: string; items: Array<{ value: string; label: string }>; value: string; onChange: (v: string) => void }) {
	return (
		<Field>
			<FieldLabel htmlFor={id}>For</FieldLabel>
			<Choose id={id} items={items} value={value} onChange={onChange} />
			<FieldDescription>{value ? `Only ${value} can use it. You'll find it on ${value}'s page.` : "Every agent can use it."}</FieldDescription>
		</Field>
	);
}

/** The conversation a thing of an agent's is only for, as a badge; nothing when it is for the whole agent. */
function OnlyIn({ session }: { session?: string }) {
	return session && session !== "main" ? <Badge variant="secondary">only in “{session}”</Badge> : null;
}

/** Remove, on a row or in a dialog's footer: asks first. */
function RemoveButton({ what, onRemove, size = "sm", className }: { what: string; onRemove: () => unknown; size?: "sm" | "default"; className?: string }) {
	return <ConfirmButton label="Remove" size={size} className={className} action="remove" title={`Remove ${what}?`} confirmLabel="Remove" onConfirm={onRemove} />;
}

/** On a page for all agents: the agents that have their own of what the page lists, each a way to its page. */
function AgentsOwn({ own, find, about }: { own: Array<[string, string, string?]>; find: string; about: string }) {
	if (!own.length) return null;
	return (
		<Section title="Agents’ own" data-find={`own-${find}`} about={about} flush>
			<ItemGroup className={FLUSH_LIST}>
				{own.map(([agent, what, part], i) => (
					<Fragment key={agent}>
						{i > 0 ? <ItemSeparator className="my-0" /> : null}
						<SettingsItem
							variant="default"
							render={<button type="button" />}
							onClick={() => goTo({ section: "agents", agent, tab: agentTabOf(part ?? find), find: `[data-find="agent-${part ?? find}"]` })}
							media={<AgentAvatar agent={store.agent(agent) ?? { id: agent }} size="sm" />}
							title={agentName(agent)}
							description={what}
							actions={<ChevronRightIcon className="size-4 text-muted-foreground" />}
						/>
					</Fragment>
				))}
			</ItemGroup>
		</Section>
	);
}

/** Each agent with the names of what it has of its own, in the order of the side bar. */
const ownBy = <T,>(list: T[] | undefined, agentOf: (x: T) => string | undefined, name: (x: T) => string): Array<[string, string]> =>
	store.agents.map((a) => [a.id, (list ?? []).filter((x) => agentOf(x) === a.id).map(name)] as const).filter(([, names]) => names.length).map(([id, names]) => [id, names.join(", ")]);

// The fields of a form: two to a row where the settings are wide enough, one to a row where they are not
// (a phone, or a wide panel beside), measured on the settings themselves, not on the window.
const FORM_GRID = "grid grid-cols-1 @lg/settings:grid-cols-2";

/**
 * One out of a few, as a stock Select that says the choice in words: every select of Settings' forms and rows.
 * In a form it is as wide as its field. In a row of settings (`row`) it has the row's control width and its
 * list opens below it. Either way the list is as wide as its longest option, and one that does not fit wraps.
 * With a `placeholder`, an empty value is nothing chosen yet.
 */
function Choose<T extends string>({ id, label, items, value, onChange, row, placeholder, disabled, required }: { id: string; label?: string; items: Array<{ value: T; label: string; icon?: ReactNode }>; value: T | ""; onChange: (value: T) => void; row?: boolean; placeholder?: string; disabled?: boolean; required?: boolean }) {
	// Only what the list offers is handed on: the select itself may say "nothing".
	const pick = (v: string | null) => {
		const next = (v ?? "") as T;
		if (items.some((o) => o.value === next)) onChange(next);
	};
	return (
		<Select items={items as Array<{ value: string; label: string }>} value={(placeholder !== undefined && !value ? null : value) as string | null} onValueChange={pick}>
			<SelectTrigger id={id} aria-label={label} size={row ? "sm" : "default"} className={row ? PICKER : "w-full"} disabled={disabled} aria-required={required || undefined}>
				<SelectValue className="min-w-0" placeholder={placeholder}>
					{(v) => {
						const hit = items.find((o) => o.value === v);
						return (
							<span className="inline-flex min-w-0 items-center gap-1.5">
								{hit?.icon}
								<span className="truncate">{hit?.label ?? placeholder}</span>
							</span>
						);
					}}
				</SelectValue>
			</SelectTrigger>
			<SelectContent className={LIST} {...(row ? { alignItemWithTrigger: false, align: "end" as const } : {})}>
				<SelectGroup>
					{items.map((o) => (
						<SelectItem key={o.value} value={o.value} data-value={o.value}>
							{o.icon ? <span className="mt-[3px] inline-flex shrink-0 self-start">{o.icon}</span> : null}
							<Wrapped>{o.label}</Wrapped>
						</SelectItem>
					))}
				</SelectGroup>
			</SelectContent>
		</Select>
	);
}

/** The models a form offers: the default first (named where it is known), then each; one the thing is set to that is no longer offered stays in the list. */
const modelChoices = (models: string[] | undefined, fallback?: string, current?: string) => [
	{ value: "", label: fallback ? `The default (${fallback})` : "The default model", icon: fallback ? <ModelIcon model={fallback} className="size-3.5" /> : undefined },
	...(current && !(models ?? []).includes(current) ? [{ value: current, label: `${current} (unavailable)`, icon: <ModelIcon model={current} className="size-3.5 opacity-60" /> }] : []),
	...(models ?? []).map((m) => ({ value: m, label: m, icon: <ModelIcon model={m} className="size-3.5" /> })),
];

// ---- general ----------------------------------------------------------------------------------------

/** A select whose options are still loading: its place, pending, rather than a partial list. */
function SelectPending({ id }: { id?: string }) {
	return <Skeleton id={id} data-pending="" className={cn(CONTROL, "h-7")} />;
}

/** A field of Settings whose value comes late: its title and line as bars, holding its place. */
function FieldSkeleton(props: ComponentProps<"div">) {
	return (
		<Field orientation="responsive" {...props}>
			<FieldContent className="min-w-0 gap-2">
				<Skeleton className="h-4 w-36" />
				<Skeleton className="h-3.5 w-3/4" />
			</FieldContent>
			<Skeleton className="h-8 w-24" />
		</Field>
	);
}

/**
 * Nothing to list: compact empty state inside a card (or a quiet single line on an agent's page).
 */
function NoneYet({ agent, icon: Icon, title, children }: { agent?: string; icon: LucideIcon; title: string; children: ReactNode }) {
	if (agent) return <div className="px-4 py-3"><FieldDescription>None yet.</FieldDescription></div>;
	return <Empty className="border-0 px-4 py-8"><EmptyHeader><EmptyMedia variant="icon"><Icon /></EmptyMedia><EmptyTitle>{title}</EmptyTitle><EmptyDescription>{children}</EmptyDescription></EmptyHeader></Empty>;
}

/**
 * A list of Settings in each of its states, separated by clean hairlines inside its Section card:
 * its rows, `empty` when it has none, why it failed, or flush skeleton rows while it first loads.
 */
function Listed<T>({ load, list, empty, bars = 3, children }: { load: { error?: string }; list: T[] | undefined; empty: ReactNode; bars?: number; children: (x: T) => ReactNode }) {
	if (list && !list.length) return <>{empty}</>;
	if (!list) {
		if (load.error) return <div className="p-4"><Failed error={load.error} /></div>;
		return (
			<ItemGroup className={FLUSH_LIST}>
				{Array.from({ length: bars }, (_, i) => (
					<Fragment key={i}>
						{i > 0 ? <ItemSeparator className="my-0" /> : null}
						<SettingsItem skeleton variant="default" />
					</Fragment>
				))}
			</ItemGroup>
		);
	}
	return (
		<ItemGroup className={FLUSH_LIST}>
			{list.map((item, i) => (
				<Fragment key={i}>
					{i > 0 ? <ItemSeparator className="my-0" /> : null}
					{children(item)}
				</Fragment>
			))}
		</ItemGroup>
	);
}

/** A Settings list on its first load: a few flush skeleton rows in place of its items. */
function SettingsItemsSkeleton({ count = 3 }: { count?: number }) {
	return (
		<ItemGroup className={FLUSH_LIST}>
			{Array.from({ length: count }, (_, i) => (
				<Fragment key={i}>
					{i > 0 ? <ItemSeparator className="my-0" /> : null}
					<SettingsItem skeleton variant="default" />
				</Fragment>
			))}
		</ItemGroup>
	);
}

/** A group of Settings cards while they load: stock Card shape matching Section. */
function SettingsGroupSkeleton({ rows = 3 }: { rows?: number }) {
	return (
		<Card data-slot="settings-group-skeleton" className="min-w-0">
			<CardHeader className="border-b">
				<Skeleton className="h-5 w-40" />
				<Skeleton className="h-4 w-2/3" />
			</CardHeader>
			<CardContent>
				<SettingsRows>
					{Array.from({ length: rows }, (_, i) => <FieldSkeleton key={i} />)}
				</SettingsRows>
			</CardContent>
		</Card>
	);
}

function SettingRow({ s, models, reload, hint }: { s: Setting; models?: string[]; reload: () => void; hint?: string }) {
	const [draft, setDraft] = useState<string>();
	const id = useId();
	const name = settingTitle(s);
	const set = async (value: unknown) => {
		const done = await store.attempt(() => api.setSetting(s.key, value));
		if (!done) return;
		setDraft(undefined);
		store.flash(done.live ? `${name}: ${done.now}.` : `${name} is saved. It takes effect when pine restarts.`, "good", 3000);
		reload();
		void store.refreshTaints();
		await store.refreshAgents();
	};
	const k = s.kind;
	const saved = (s as Setting & { saved?: string }).saved;
	const unset = /^not set/.test(s.now) || s.now === "none";
	let control: ReactNode;
	if (k === "boolean") control = <Switch id={id} checked={s.now === "true"} onCheckedChange={(on) => void set(on)} />;
	else if (k === "model" && !models) control = <SelectPending id={id} />;
	else if (k === "model" || (typeof k === "object" && "one" in k)) {
		const items =
			k === "model"
				? [
						{ value: "", label: unset ? s.now.replace(/^not set \((.+)\)$/, "$1") : "pine's default" },
						...(!unset && !models!.includes(s.now) ? [{ value: s.now, label: `${s.now} (unavailable)`, icon: <ModelIcon model={s.now} className="size-3.5 opacity-60" /> }] : []),
						...models!.map((m) => ({ value: m, label: m, icon: <ModelIcon model={m} className="size-3.5" /> })),
					]
				: [...(k.one.includes(s.now) ? [] : [{ value: "", label: s.now }]), ...k.one.map((v) => ({ value: v, label: s.labels?.[v] ?? (s.key === "ui.toolCalls" ? v.charAt(0).toUpperCase() + v.slice(1) : v) }))];
		const value = k === "model" ? (unset ? "" : s.now) : k.one.includes(s.now) ? s.now : "";
		control = (
			<Choose row id={id} items={items} value={value} onChange={(v) => void set(v || "default")} />
		);
	} else {
		const hint = typeof k === "object" ? `A whole number from ${k.from} to ${k.to}. Press Enter to save.` : "A duration such as 90s or 5m. Press Enter to save.";
		// Saved on Enter or when the field is left: no button that comes and goes beside it.
		const commit = () => (draft === undefined || draft.trim() === s.now ? setDraft(undefined) : void set(draft.trim()));
		control = (
			<HoverTooltip>
				<TooltipTrigger render={<Input id={id} className={CONTROL} value={draft ?? s.now} onChange={(e) => setDraft(e.target.value)} onBlur={commit} onKeyDown={(e) => (e.key === "Enter" ? commit() : e.key === "Escape" ? setDraft(undefined) : undefined)} />} />
				<TooltipContent>{hint}</TooltipContent>
			</HoverTooltip>
		);
	}
	return (
		<Field orientation={k === "boolean" ? "horizontal" : "responsive"} data-setting-key={s.key}>
			<FieldContent className="min-w-0 flex-row flex-wrap items-center gap-x-1 wrap-anywhere">
				<FieldLabel htmlFor={id}>
					{name !== s.key ? (
						<HoverTooltip>
							<TooltipTrigger render={<span>{name}</span>} />
							<TooltipContent>In pine.json: <code>{s.key}</code></TooltipContent>
						</HoverTooltip>
					) : <code>{s.key}</code>}
				</FieldLabel>
				{hint ? <span className="text-[13px] text-muted-foreground @md/field-group:pl-2">{hint}</span> : <AboutPopover label={name} text={s.about} />}
				{!s.live || saved ? <Badge variant={saved ? "default" : "secondary"} className="h-auto max-w-full whitespace-normal">{saved ? `After restart: ${saved}` : "After restart"}</Badge> : null}
			</FieldContent>
			<Control>{control}</Control>
		</Field>
	);
}

function General() {
	const s = useModel(store);
	const [tab, setTab] = useSettingsTab("general", s.settingsSection === "app" ? "app" : s.settingsSection === "instructions" ? "shared" : "appearance", GENERAL_TABS.map((t) => t.id));
	useModel(LISTS);
	const overview = useLoad(() => api.overview(), [LISTS.v]);
	const settings = useLoad(() => api.settings());
	const models = useLoad(() => api.models(), [LISTS.v]);
	const setPref = async (change: Record<string, unknown>) => {
		s.prefs = await bridge.prefs(change);
		s.touch();
	};
	const service = s.service.status === "ready" ? s.service : undefined;
	const update = s.updatePhase;
	const [command, setCommand] = useState<{ state: "none" | "here" | "other" | "unavailable"; why?: string; managed?: boolean; text: string } | null>();
	const local = s.local;
	useEffect(() => void (local && bridge.command().then(setCommand, () => setCommand(null))), [local]);
	useEffect(() => void store.refreshThemes(), []);
	const field = useId();
	const notes = overview.data ? [...overview.data.warnings, ...overview.data.modelNotes] : [];
	const toolCalls = settings.data?.find((x) => x.key === "ui.toolCalls");
	const messageTimes = settings.data?.find((x) => x.key === "ui.messageTimes");
	const phoneAlerts = settings.data?.find((x) => x.key === "ui.phoneAlerts");
	const chatTitles = settings.data?.find((x) => x.key === "defaults.chatTitles");
	const titleModel = settings.data?.find((x) => x.key === "defaults.titleModel");
	const replySuggestions = settings.data?.find((x) => x.key === "defaults.replySuggestions");
	const quickDefaults = settings.data ? GENERAL_DEFAULT_KEYS.map((k) => settings.data!.find((x) => x.key === k)).filter((x): x is Setting => Boolean(x)) : undefined;
	const modelList = models.data ?? (models.error ? [] : undefined);
	const systemOpen = matchesFind(s.settingsFind?.find, ["command", "home"]);

	const notices = (
		<>
			{service?.olderThan ? (
				<Alert data-notice="older-pine">
					<TriangleAlertIcon />
					<AlertDescription>{`This computer is running Pine ${service.version}, which is older than the version built into this app (${service.olderThan}). Because this app didn't start it, it won't stop it automatically. Update it with "pine update" and restart it, or stop it so this app can start Pine ${service.olderThan} for you.`}</AlertDescription>
				</Alert>
			) : null}
			{notes.length ? (
				<div className="flex flex-col gap-2">
					{notes.map((w, i) => (
						<Alert key={i}>
							<TriangleAlertIcon />
							<AlertDescription className="wrap-anywhere">{w}</AlertDescription>
						</Alert>
					))}
				</div>
			) : null}
			{!overview.data && !overview.error ? <div data-slot="settings-overview-skeleton"><SettingsItem skeleton /></div> : null}
			{overview.error ? <Failed error={overview.error} /> : null}
		</>
	);

	const appearance = (
		<PageTabPanel value="appearance">
			<BrandSection />
			<Section title="Window and sidebar">
				<SettingsRows>
					<ThemePicker />
					{s.windowAppearance && materialsFor(s.platform).length ? <WindowBackdropField /> : null}
					{s.windowAppearance && materialsFor(s.platform).length ? <WindowOpacityField /> : null}
					<Field orientation="horizontal" data-find="hover-previews">
						<FieldContent>
							<FieldLabel htmlFor={`${field}-hover-previews`}>Preview conversations on hover</FieldLabel>
						</FieldContent>
						<Switch id={`${field}-hover-previews`} checked={s.hoverPreviews} onCheckedChange={(hoverPreviews) => void setPref({ hoverPreviews })} />
					</Field>
				</SettingsRows>
			</Section>

			<Section title="Conversations">
				<SettingsRows>
					{messageTimes ? <SettingRow s={messageTimes} reload={settings.reload} /> : null}
					{toolCalls ? <SettingRow s={toolCalls} reload={settings.reload} /> : null}
					{replySuggestions ? <SettingRow s={replySuggestions} reload={settings.reload} hint="Press Tab to accept a suggestion." /> : null}
					{chatTitles ? <SettingRow s={chatTitles} reload={settings.reload} /> : null}
					{titleModel && chatTitles?.now === "true" ? <SettingRow s={titleModel} models={modelList} reload={settings.reload} /> : null}
					<Field orientation="responsive" data-find="open-links">
						<FieldContent className="min-w-0 flex-row items-center gap-1.5">
							<FieldLabel htmlFor={`${field}-open-links`}>Open links in</FieldLabel>
							<AboutPopover
								label="Open links in"
								text={
									s.platform === "android" || s.platform === "ios"
										? "Where tapped web links in conversations open by default. Local addresses still open in your browser unless you pick Pine's browser from the link menu."
										: `Where clicked web links in conversations open by default. Hold ${s.platform === "darwin" ? "⌘ or ⌥" : "Ctrl or Alt"} while clicking to use the other browser. Local addresses still open in your browser unless you pick Pine's browser from the link menu.`
								}
							/>
						</FieldContent>
						<Control>
							<Choose
								id={`${field}-open-links`}
								row
								value={s.openLinks}
								items={[
									{ value: "pine", label: "Pine's browser" },
									{ value: "browser", label: "Your browser" },
								]}
								onChange={(openLinks) => void setPref({ openLinks })}
							/>
						</Control>
					</Field>
					{supportsSpeech(s.platform) ? (
						<Field orientation="responsive" data-find="voice-language">
							<FieldContent>
								<FieldLabel htmlFor={`${field}-voice-language`}>Speech language</FieldLabel>
								<FieldDescription>
									{s.platform === "android"
										? "Auto switches between installed on-device languages (Android 14+). Pick a language to lock dictation and read aloud."
										: "Auto follows the system language. Pick a language for dictation and read aloud."}
								</FieldDescription>
							</FieldContent>
							<Control>
								<Choose
									id={`${field}-voice-language`}
									row
									value={s.prefs.voiceLanguage ?? ""}
									items={[
										{ value: "", label: "Auto" },
										{ value: "fr-FR", label: "Français (fr-FR)" },
										{ value: "en-US", label: "English (en-US)" },
										{ value: "en-GB", label: "English (en-GB)" },
										{ value: "es-ES", label: "Español (es-ES)" },
										{ value: "de-DE", label: "Deutsch (de-DE)" },
										{ value: "it-IT", label: "Italiano (it-IT)" },
										{ value: "pt-BR", label: "Português (pt-BR)" },
										{ value: "nl-NL", label: "Nederlands (nl-NL)" },
										{ value: "ja-JP", label: "日本語 (ja-JP)" },
										{ value: "zh-CN", label: "中文 (zh-CN)" },
									]}
									onChange={(val) => {
										s.voiceLanguage = undefined;
										void setPref({ voiceLanguage: val || undefined });
									}}
								/>
							</Control>
						</Field>
					) : null}
					{supportsSpeech(s.platform) && bridge.voiceModelsStatus ? (
						<VoiceModelsField field={field} voiceLanguage={s.prefs.voiceLanguage} />
					) : null}
					{supportsSpeech(s.platform) && bridge.wakeWordStatus ? (
						<WakeWordField field={field} />
					) : null}
					{bridge.pushStatus ? (
						<MobilePushFields field={field} connected={s.connected} onSyncNotify={(notify) => void setPref({ notify })} />
					) : (
						<Field orientation="horizontal" data-find="notifications">
							<FieldContent>
								<FieldLabel htmlFor={`${field}-notify`}>Desktop notifications</FieldLabel>
							</FieldContent>
							<Switch id={`${field}-notify`} checked={s.prefs.notify} onCheckedChange={(notify) => void setPref({ notify })} />
						</Field>
					)}
					{phoneAlerts ? <SettingRow s={phoneAlerts} reload={settings.reload} /> : null}
				</SettingsRows>
			</Section>

			<Section title="Worktrees">
				<SettingsRows>
					<Field orientation="horizontal" data-find="worktree-by-default">
						<FieldContent>
							<FieldLabel htmlFor={`${field}-worktree-by-default`}>Start new repository chats in a worktree</FieldLabel>
						</FieldContent>
						<Switch id={`${field}-worktree-by-default`} checked={s.prefs.worktreeByDefault !== false} onCheckedChange={(worktreeByDefault) => void setPref({ worktreeByDefault })} />
					</Field>
				</SettingsRows>
			</Section>

			{settings.error ? <Failed error={settings.error} /> : null}
		</PageTabPanel>
	);

	const defaults = (
		<PageTabPanel value="defaults">
			{settings.data ? (
				quickDefaults && quickDefaults.length > 0 ? (
					<Section
						title="Agent defaults"
						about="You can override these settings for each agent."
						actions={<Button variant="ghost" size="sm" onClick={() => s.setSettingsPlace("safety", undefined)}>Safety & limits<ChevronRightIcon data-icon="inline-end" /></Button>}
					>
						<SettingsRows>
							{quickDefaults.map((x) => <SettingRow key={x.key} s={x} models={modelList} reload={settings.reload} />)}
						</SettingsRows>
					</Section>
				) : null
			) : settings.error ? (
				<Failed error={settings.error} />
			) : (
				<SettingsGroupSkeleton rows={3} />
			)}
		</PageTabPanel>
	);

	const app = (
		<PageTabPanel value="app">
			<Section title="Service and updates">
				<SettingsRows>
					<Field orientation="responsive" data-find="pine">
						<FieldContent className="min-w-0">
							<FieldTitle>
								{service ? `pine ${service.version ?? ""}` : "pine"}
								<Badge variant={s.connected ? "default" : "secondary"} className="h-4">{s.connected ? "connected" : "not connected"}</Badge>
							</FieldTitle>
							{overview.data ? <FieldDescription>{`Main agent: ${overview.data.main} · ${overview.data.sandbox ? "sandbox ready" : "no sandbox on this computer"}`}</FieldDescription> : !overview.error ? <Skeleton data-slot="settings-overview-skeleton" className="h-3.5 w-48" /> : null}
							<FieldDescription>{service?.host && !isLocalHome(service.host) ? `Connected to ${service.host} over SSH.` : service ? (service.started ? `Started by this app (${service.mode}).` : isLocalHome(service.host) ? "Already running on this computer." : "Already running when you opened the app.") : "Not running."}</FieldDescription>
						</FieldContent>
						{(service?.started && local) || (overview.data && !s.remote) ? (
							<Control>
								{overview.data && !s.remote ? <Button variant="outline" onClick={() => void bridge.reveal(overview.data!.log)}><ExternalLinkIcon data-icon="inline-start" />Show log</Button> : null}
								{service?.started && local ? <Button variant="outline" onClick={() => void s.attempt(() => bridge.restart())}><RotateCwIcon data-icon="inline-start" />Restart</Button> : null}
							</Control>
						) : null}
					</Field>
					{local ? (
						<Field orientation="horizontal" data-find="keep-running">
							<FieldContent className="min-w-0 flex-row items-center gap-1.5">
								<FieldLabel htmlFor={`${field}-keep-running`}>Keep Pine running after the app quits</FieldLabel>
								<AboutPopover label="Keep Pine running after the app quits" text={s.platform === "linux" || s.platform === "win32" ? "Schedules, sources, and Telegram keep working after you quit. Closing the last window leaves Pine in the system tray. With this off, closing the last window stops Pine." : "Schedules, sources, and Telegram keep working after you quit. With this off, quitting the app stops Pine."} />
							</FieldContent>
							<Switch id={`${field}-keep-running`} checked={s.prefs.keepRunning} onCheckedChange={(keepRunning) => void setPref({ keepRunning })} />
						</Field>
					) : null}
					{s.updates ? (
						<Field orientation="responsive" data-setting="updates" data-update={update?.phase ?? "none"} data-version={update?.version}>
							<FieldContent>
								<FieldTitle>
									Pine {s.versions.app}
									{update ? <Badge className="h-4">{update.version} is available</Badge> : s.update?.status === "latest" ? <Badge className="h-4">latest</Badge> : null}
								</FieldTitle>
								{update ? <FieldDescription>{UPDATE_TEXT[update.phase](update)}</FieldDescription> : !s.selfUpdate ? <FieldDescription>Checks GitHub for new versions and gives you a link to download them.</FieldDescription> : null}
							</FieldContent>
							<Control>
								{update?.phase === "waiting" ? <Button variant="outline" data-action="cancel-wait" onClick={() => s.cancelUpdateWait()}><XIcon data-icon="inline-start" />Cancel the wait</Button> : null}
								{update?.phase === "ready" ? <Button data-action="restart" onClick={() => void s.restartToUpdate()}><RotateCwIcon data-icon="inline-start" />Restart to update</Button> : null}
								{update?.phase === "link" ? <Button variant="outline" data-action="release-page" onClick={() => void bridge.open(update.url)}><ExternalLinkIcon data-icon="inline-start" />Release page</Button> : null}
								<Button variant="outline" data-action="check" disabled={s.updateLooking} onClick={() => void s.lookForUpdate(true)}><RotateCwIcon data-icon="inline-start" />Check now</Button>
							</Control>
						</Field>
					) : null}
					{s.updates ? (
						<Field orientation="horizontal" data-find="updates-at-start">
							<FieldContent className="min-w-0 flex-row items-center gap-1.5">
								<FieldLabel htmlFor={`${field}-updates`}>Check for updates at start</FieldLabel>
								<AboutPopover label="Check for updates at start" text="Pine checks GitHub once at startup without sending personal information." />
							</FieldContent>
							<Switch id={`${field}-updates`} checked={s.prefs.updates} onCheckedChange={(updates) => void setPref({ updates })} />
						</Field>
					) : null}
					{s.updates && s.selfUpdate ? (
						<Field orientation="horizontal" data-find="auto-update">
							<FieldContent className="min-w-0 flex-row items-center gap-1.5">
								<FieldLabel htmlFor={`${field}-auto-update`}>Update automatically</FieldLabel>
								<AboutPopover label="Update automatically" text="Pine downloads updates in the background and installs them when you restart or quit." />
							</FieldContent>
							<Switch id={`${field}-auto-update`} checked={s.prefs.autoUpdate !== false} onCheckedChange={(autoUpdate) => void setPref({ autoUpdate })} />
						</Field>
					) : null}
				</SettingsRows>
			</Section>

			{local ? (
				<Disclosure title="System & CLI" about="Terminal command and home folder" openWhen={systemOpen}>
					<SettingsRows>
						{command === undefined ? <FieldSkeleton data-find="command" /> : null}
						{command && (command.state !== "unavailable" || command.why) ? (
							<Field orientation="responsive" data-find="command">
								<FieldContent>
									<FieldTitle>
										pine terminal command
										{command.state === "here" ? <Badge className="h-4">set up</Badge> : null}
									</FieldTitle>
									<FieldDescription>{command.text}</FieldDescription>
								</FieldContent>
								{(command.state === "none" || command.state === "here") && !command.managed ? (
									<Control>
										{command.state === "none" ? <Button data-create="" onClick={() => void bridge.command("install").then(setCommand)}>Set up</Button> : <Button variant="destructive" onClick={() => void bridge.command("remove").then(setCommand)}>Remove</Button>}
									</Control>
								) : null}
							</Field>
						) : null}
						<Field orientation="responsive" data-find="home">
							<FieldContent className="min-w-0">
								<FieldTitle>Home folder</FieldTitle>
								<FieldDescription>
									<span className="block font-mono wrap-anywhere">{tilde((service?.host && !isLocalHome(service.host) ? undefined : service?.home) ?? s.prefs.home ?? "~/.pine")}</span>
									{isLocalHome(service?.host) ? `This window is using another local home folder. Switch back to this ${computerWord(s.platform)} to change your default home folder.` : "Pine stores your agents, chats, and settings here."}
								</FieldDescription>
							</FieldContent>
							{isLocalHome(service?.host) ? null : (
								<Control>
									{s.prefs.home ? <Button variant="outline" onClick={() => void setPref({ home: "" })}>Use ~/.pine</Button> : null}
									<Button variant="outline" onClick={() => void bridge.pickFolder("Choose a pine home folder").then((dir: string | undefined) => (dir ? setPref({ home: dir }) : undefined))}><FolderIcon data-icon="inline-start" />Choose…</Button>
								</Control>
							)}
						</Field>
					</SettingsRows>
				</Disclosure>
			) : null}

			<p className="text-xs text-muted-foreground">Pine {s.versions.app}{s.local ? ` · Electron ${s.versions.electron}` : ""}</p>
		</PageTabPanel>
	);

	return (
		<Page title="General" navigation={{ tabs: GENERAL_TABS, value: tab, onChange: setTab }}>
			{notices}
			{appearance}
			{defaults}
			{app}
			<PageTabPanel value="shared"><SharedInstructions /></PageTabPanel>
		</Page>
	);
}

/** Saved persistent permission rules (global and per-agent), evaluated in order with last match winning. */
function SavedPermissionsSection() {
	const perms = useLoad(() => api.permissions());
	const [scope, setScope] = useState("global");
	const [effect, setEffect] = useState<PermissionRule["effect"]>("allow");
	const [action, setAction] = useState("bash");
	const [target, setTarget] = useState("");
	const [busy, setBusy] = useState(false);
	const [error, setError] = useState<string>();

	const data = perms.data;
	const agentIds = data ? Object.keys(data.agents) : [];
	const rows: Array<{ scope: string; index: number; rule: PermissionRule }> = data
		? [
				...data.global.map((rule, index) => ({ scope: "global", index, rule })),
				...agentIds.flatMap((id) => (data.agents[id] ?? []).map((rule, index) => ({ scope: id, index, rule }))),
			]
		: [];

	const add = async () => {
		const a = action.trim();
		const t = target.trim();
		if (!a || !t || busy) return;
		setBusy(true);
		setError(undefined);
		try {
			await api.updatePermissions({ scope, add: { action: a, target: t, effect } });
			setTarget("");
			perms.reload();
		} catch (e) {
			setError(errText(e));
		} finally {
			setBusy(false);
		}
	};

	const remove = async (ruleScope: string, index: number) => {
		if (busy) return;
		setBusy(true);
		setError(undefined);
		try {
			await api.updatePermissions({ scope: ruleScope, remove: index });
			perms.reload();
		} catch (e) {
			setError(errText(e));
		} finally {
			setBusy(false);
		}
	};

	const effectVariant = (eff: PermissionRule["effect"]) => (eff === "deny" ? "destructive" : eff === "ask" ? "outline" : "secondary");

	return (
		<Section title="Saved permissions" data-find="safety-permissions" about="Persistent allow, ask, and deny rules evaluated in order (global first, then agent; last match wins).">
			{data ? (
				<div className="flex flex-col gap-3">
					{rows.length ? (
						<ItemGroup>
							{rows.map((row) => (
								<Item key={`${row.scope}:${row.index}:${row.rule.action}:${row.rule.target}`} size="sm" className="flex-nowrap">
									<ItemContent className="min-w-0">
										<ItemTitle className="line-clamp-none flex max-w-full flex-wrap font-mono text-xs wrap-anywhere">
											<Badge variant={effectVariant(row.rule.effect)}>{row.rule.effect}</Badge>
											<Badge variant="outline">{row.scope === "global" ? "all agents" : row.scope}</Badge>
											<span>{row.rule.action}</span>
											<span className="min-w-0 text-muted-foreground">{row.rule.target}</span>
										</ItemTitle>
									</ItemContent>
									<ItemActions>
										<Button size="icon-xs" variant="ghost" aria-label={`Remove ${row.rule.action} ${row.rule.target}`} disabled={busy} onClick={() => void remove(row.scope, row.index)}>
											<Trash2Icon className="size-3.5" />
										</Button>
									</ItemActions>
								</Item>
							))}
						</ItemGroup>
					) : (
						<Empty className="py-5">
							<EmptyHeader>
								<EmptyTitle>No saved permission rules</EmptyTitle>
								<EmptyDescription>Choose “Always allow” on any approval prompt, or add a rule below.</EmptyDescription>
							</EmptyHeader>
						</Empty>
					)}
					<div className="flex flex-wrap items-center gap-2">
						<Select value={scope} onValueChange={(v) => v && setScope(v)}>
							<SelectTrigger className="w-32" aria-label="Rule scope"><SelectValue /></SelectTrigger>
							<SelectContent>
								<SelectItem value="global">All agents</SelectItem>
								{agentIds.map((id) => <SelectItem key={id} value={id}>{agentName(id)}</SelectItem>)}
							</SelectContent>
						</Select>
						<Select value={effect} onValueChange={(v) => v && setEffect(v as PermissionRule["effect"])}>
							<SelectTrigger className="w-24" aria-label="Rule effect"><SelectValue /></SelectTrigger>
							<SelectContent>
								<SelectItem value="allow">allow</SelectItem>
								<SelectItem value="ask">ask</SelectItem>
								<SelectItem value="deny">deny</SelectItem>
							</SelectContent>
						</Select>
						<Input className="w-32 font-mono" placeholder="action (bash, send, ...)" aria-label="Rule action" value={action} onChange={(e) => setAction(e.target.value)} />
						<Input className="min-w-44 flex-1 font-mono" placeholder="target (e.g. git push *, Slack, *)" aria-label="Rule target" value={target} onChange={(e) => setTarget(e.target.value)} onKeyDown={(e) => e.key === "Enter" && void add()} />
						<Button size="sm" variant="outline" disabled={busy || !action.trim() || !target.trim()} onClick={() => void add()}>
							<PlusIcon className="size-3.5" /> Add
						</Button>
					</div>
					{error ? <p className="text-xs text-destructive">{error}</p> : null}
				</div>
			) : perms.error ? (
				<Failed error={perms.error} />
			) : (
				<SettingsGroupSkeleton rows={2} />
			)}
		</Section>
	);
}

/** Safety & Limits: approval gates, saved permissions, timeouts, concurrency limits, and specialist defaults. */
function SafetyPage() {
	useModel(LISTS);
	const settings = useLoad(() => api.settings());
	const models = useLoad(() => api.models(), [LISTS.v]);
	const modelList = models.data ?? (models.error ? [] : undefined);
	const all = settings.data ?? [];
	const security = all.filter((x) => x.key.startsWith("security."));
	const limits = all.filter((x) => x.key.startsWith("limits.") || (TIMEOUT_KEYS as readonly string[]).includes(x.key));
	const moreDefaults = all.filter(
		(x) =>
			x.key.startsWith("defaults.") &&
			!(GENERAL_DEFAULT_KEYS as readonly string[]).includes(x.key) &&
			!(TIMEOUT_KEYS as readonly string[]).includes(x.key) &&
			x.key !== "defaults.search" &&
			x.key !== "defaults.browser" &&
			x.key !== "defaults.closeBrowserTabs" &&
			x.key !== "defaults.standardSkills" &&
			x.key !== "defaults.replySuggestions" &&
			x.key !== "defaults.chatTitles" &&
			x.key !== "defaults.titleModel",
	);

	return (
		<Page title="Safety & Limits">
			{settings.data ? (
				<>
					{security.length ? (
						<Section title="Security & approvals" data-find="safety-security">
							<SettingsRows>
								{security.map((x) => <SettingRow key={x.key} s={x} models={modelList} reload={settings.reload} />)}
							</SettingsRows>
						</Section>
					) : null}
					<SavedPermissionsSection />
					{limits.length ? (
						<Section title="Limits & timeouts" data-find="safety-limits">
							<SettingsRows>
								{limits.map((x) => <SettingRow key={x.key} s={x} models={modelList} reload={settings.reload} />)}
							</SettingsRows>
						</Section>
					) : null}
					{moreDefaults.length ? (
						<Section title="More agent defaults" data-find="safety-defaults">
							<SettingsRows>
								{moreDefaults.map((x) => <SettingRow key={x.key} s={x} models={modelList} reload={settings.reload} />)}
							</SettingsRows>
						</Section>
					) : null}
				</>
			) : settings.error ? (
				<Failed error={settings.error} />
			) : (
				<>
					<SettingsGroupSkeleton rows={4} />
					<SettingsGroupSkeleton rows={4} />
				</>
			)}
		</Page>
	);
}

// ---- agents -----------------------------------------------------------------------------------------

/**
 * Several out of a list, as stock Checkboxes in two columns where there is room: each with its name and,
 * where there is one, a few words on it.
 */
function CheckList({ label, items, onToggle }: { label: string; items: Array<{ value: string; label: ReactNode; about?: string; checked: boolean; disabled?: boolean }>; onToggle: (value: string, on: boolean) => void }) {
	const id = useId();
	return (
		<FieldGroup role="group" aria-label={label} className="grid grid-cols-1 gap-3 @sm/field-group:grid-cols-2">
			{items.map((x) => (
				<Field key={x.value} orientation="horizontal" data-disabled={x.disabled || undefined}>
					<Checkbox id={`${id}-${x.value}`} checked={x.checked} disabled={x.disabled} onCheckedChange={(on) => onToggle(x.value, on === true)} />
					<FieldContent>
						<FieldLabel htmlFor={`${id}-${x.value}`} className="font-normal">{x.label}</FieldLabel>
						{x.about ? <FieldDescription>{x.about}</FieldDescription> : null}
					</FieldContent>
				</Field>
			))}
		</FieldGroup>
	);
}

/** What each built-in tool does, in a few words for the agent's page. */
const TOOL_ABOUT: Record<string, string> = {
	read: "Read files",
	bash: "Run terminal commands",
	edit: "Change part of a file",
	write: "Create or overwrite whole files",
	grep: "Search text inside files",
	find: "Find files by name",
	ls: "List what's in a folder",
};

/**
 * An agent's avatar and name at the top of its page, each the place where it is changed: the avatar
 * opens its color and initials, the name turns into a field for what it is called. Both are saved at once, apart from
 * the page's other changes.
 */
function AgentHeading({ id, color, initials, shape, material, expression }: { id: string; color?: string; initials?: string; shape?: string; material?: string; expression?: string }) {
	const [editing, setEditing] = useState(false);
	return (
		<span className="flex items-center gap-2">
			<AgentAvatarPicker agent={{ id, color, initials, shape, material, expression, main: store.agent(id)?.main }} onSave={(change) => void store.avatarAgent(id, change)} trigger={<Button variant="ghost" size="icon" className="rounded-lg" data-action="agent-color" aria-label={`Avatar of ${agentName(id)}`} title="Change the agent's avatar" />}>
				<AgentAvatar agent={{ id, color, initials, shape, material, expression, main: store.agent(id)?.main }} alive />
			</AgentAvatarPicker>
			{editing ? (
				<AgentNameInput id={id} agents={store.agents} className="max-w-60" onDone={(name) => (setEditing(false), name !== undefined && void store.nameAgent(id, name))} />
			) : (
				<Button variant="ghost" className="-mx-1 h-auto px-1" title="Rename it" onClick={() => setEditing(true)}>
					<span className="text-xl font-semibold tracking-tight">{agentName(id)}</span>
				</Button>
			)}
		</span>
	);
}

const AGENT_TABS = [
	{ id: "overview", label: "Overview" },
	{ id: "instructions", label: "Instructions" },
	{ id: "permissions", label: "Permissions" },
	{ id: "capabilities", label: "Capabilities" },
	{ id: "automations", label: "Automations" },
	{ id: "work", label: "Work" },
	{ id: "cleanup", label: "Cleanup" },
];

const agentLead = (a: Pick<AgentDetail, "main" | "description" | "workspace">) =>
	a.main ? "Your main agent. It manages Pine for you and can hand tasks off to any other agent." : a.description || `Works in ${tilde(a.workspace)}.`;

const instructionsAbout = "The instruction and memory files this agent reads to know what its job is and how to help you.";

/** Keep the current tab and the space for its contents while the detail request is in flight. */
function AgentPageSkeleton({ tab, setTab }: { tab: string; setTab: (tab: string) => void }) {
	return (
		<PageTabs tabs={AGENT_TABS} value={tab} onChange={setTab}>
			<PageTabPanel value={tab} data-slot="agent-page-skeleton">
				{tab === "instructions" ? (
					<Section title="Instructions" about={instructionsAbout}><FilesSkeleton /></Section>
				) : tab === "capabilities" || tab === "automations" || tab === "work" ? (
					<Section flush><SettingsItemsSkeleton /></Section>
				) : tab === "overview" ? (
					<Section title="Model & behavior"><SettingsRows>{Array.from({ length: 5 }, (_, i) => <FieldSkeleton key={i} />)}</SettingsRows></Section>
				) : <SettingsGroupSkeleton />}
			</PageTabPanel>
		</PageTabs>
	);
}

/** A new error can bring up the sticky bar over the field that caused it. */
function CleanupInput({ id, error, ...props }: ComponentProps<typeof Input> & { id: string; error?: string }) {
	const input = useRef<HTMLInputElement>(null);
	useLayoutEffect(() => {
		if (error && input.current === document.activeElement) input.current?.scrollIntoView({ block: "nearest" });
	}, [error]);
	return (
		<>
			<Input {...props} ref={input} id={id} className="scroll-mt-16 scroll-mb-44" aria-invalid={error ? true : undefined} aria-describedby={error ? `${id}-error` : undefined} />
			{error ? <FieldError id={`${id}-error`}>{error}</FieldError> : null}
		</>
	);
}

const displayOriginSource = (source: string): string => {
	const trimmed = source.trim();
	if (trimmed.startsWith("https://github.com/")) return trimmed.slice("https://github.com/".length).replace(/\.git$/, "");
	return tilde(trimmed);
};

const shortCommit = (commit?: string): string | undefined => (commit ? commit.slice(0, 7) : undefined);

/** Discreet provenance & chat-sync row shown only for agents installed from a catalog (`origin.json`). */
function AgentOriginRow({ id, origin }: { id: string; origin: BundleProvenance }) {
	const statusLoad = useLoad(() => api.agentCatalogStatus(id), [id]);
	const [override, setOverride] = useState<CatalogSyncStatus>();
	const [checking, setChecking] = useState(false);
	useEffect(() => {
		setOverride(undefined);
	}, [id]);
	const status = override ?? statusLoad.data;
	const checkUpdates = async () => {
		setChecking(true);
		try {
			const fresh = await store.attempt(() => api.agentCatalogStatus(id, { refresh: true }));
			if (fresh) setOverride(fresh);
		} finally {
			setChecking(false);
		}
	};
	const launchSync = (mode: "pull" | "push") => {
		void store.openDraft({ agent: id, folder: "", draft: `/skill:catalog-sync ${mode}` });
	};
	const baseRev = shortCommit(origin.commit);
	const upRev = shortCommit(status?.upstreamCommit);
	const rev = baseRev && upRev && baseRev !== upRev ? `${baseRev} → ${upRev}` : baseRev;
	const version =
		origin.version && status?.upstreamVersion && status.upstreamVersion !== origin.version
			? `v${origin.version} → v${status.upstreamVersion}`
			: origin.version
				? `v${origin.version}`
				: undefined;
	const summary = [
		displayOriginSource(origin.source),
		origin.plugin !== id ? origin.plugin : undefined,
		version,
		rev,
		status?.hasUpstreamChanges && status.hasLocalChanges ? "local changes" : undefined,
	]
		.filter(Boolean)
		.join(" · ");
	const error = status?.upstreamError ?? statusLoad.error;
	const badge = checking ? (
		<Badge variant="secondary">Checking…</Badge>
	) : statusLoad.loading && !status ? (
		<Skeleton className="h-5 w-16 rounded-full" />
	) : error ? (
		<Badge variant="outline">Check failed</Badge>
	) : status?.hasUpstreamChanges ? (
		<Badge variant="default">Update available</Badge>
	) : status?.hasLocalChanges ? (
		<Badge variant="outline">Local changes</Badge>
	) : status?.upToDate ? (
		<Badge variant="secondary">Up to date</Badge>
	) : null;
	return (
		<Field orientation="responsive" data-find="agent-origin">
			<FieldContent className="min-w-0">
				<FieldTitle className="flex-wrap">
					Source
					{badge}
				</FieldTitle>
				<FieldDescription className="wrap-anywhere">
					<span className="font-mono">{summary}</span>
				</FieldDescription>
				{error ? <FieldDescription className="wrap-anywhere">{error}</FieldDescription> : null}
			</FieldContent>
			<Control>
				<DropdownMenu>
					<DropdownMenuTrigger render={<Button variant="outline" data-action="catalog-sync" disabled={checking} />}>
						<GitMergeIcon data-icon="inline-start" />
						Sync
						<ChevronDownIcon data-icon="inline-end" />
					</DropdownMenuTrigger>
					<DropdownMenuContent align="end">
						<DropdownMenuGroup>
							<DropdownMenuItem data-action="catalog-sync-pull" onClick={() => launchSync("pull")}>
								Pull updates in chat
							</DropdownMenuItem>
							<DropdownMenuItem data-action="catalog-sync-push" onClick={() => launchSync("push")}>
								Contribute upstream in chat
							</DropdownMenuItem>
						</DropdownMenuGroup>
						<DropdownMenuSeparator />
						<DropdownMenuGroup>
							<DropdownMenuItem data-action="catalog-sync-check" disabled={checking} onClick={() => void checkUpdates()}>
								Check for updates
							</DropdownMenuItem>
						</DropdownMenuGroup>
					</DropdownMenuContent>
				</DropdownMenu>
			</Control>
		</Field>
	);
}

function AgentPage({ id, back, onDirty }: { id: string; /** Back to the list of agents, where Settings has one. */ back?: () => void; /** Told whether the page has changes that are not saved. */ onDirty?: (dirty: boolean) => void }) {
	const s = useModel(store);
	useModel(DISK);
	useModel(LISTS);
	const [read, setRead] = useState(s.diskTick);
	const detail = useLoad(() => api.agentDetail(id), [id, read]);
	const models = useLoad(() => api.models(), [LISTS.v]);
	const d = detail.data;
	const [change, setChange, savedChanges, refreshing] = usePendingEdits<unknown>(d);
	const [texts, setTexts, savedFiles] = usePendingEdits<string>(d);
	// Keep the fields as typed, including a trailing comma or a half-written number.
	const [raw, setRaw, savedFields] = usePendingEdits<string>(d);
	const { listening, allowingTainted } = raw;
	// Read again when the agent may have written its files, unless the owner is editing them.
	const untouched = !Object.keys(change).length && !Object.keys(texts).length;
	useEffect(() => {
		if (untouched) setRead(s.diskTick);
	}, [s.diskTick, untouched]);
	const dirtyFiles = d ? changedFiles(d.files, texts) : [];
	const dirty = Object.keys(change).length > 0 || dirtyFiles.length > 0;
	useLayoutEffect(() => {
		onDirty?.(dirty);
		return () => onDirty?.(false);
	}, [dirty, onDirty]);
	const [writing, setWriting] = useState(false);
	const busy = writing || refreshing;
	const [clearingDesigns, setClearingDesigns] = useState(false);
	const field = useId();
	const [tab, setTab] = useSettingsTab(`agent:${id}`, "overview", AGENT_TABS.map((t) => t.id), s.settingsFind?.tab);
	const [exporting, setExporting] = useState(s.settingsFind?.tab === "export");
	useEffect(() => {
		if (s.settingsFind?.tab === "export") setExporting(true);
	}, [s.settingsFind]);
	if (!d) {
		const agent = s.agent(id);
		return (
			<Page
				back={back && { label: "Agents", onClick: back }}
				title={<span className="flex min-h-8 items-center gap-2">{agent ? <AgentAvatar agent={agent} /> : null}{agentName(id)}</span>}
				lead={agent && agentLead(agent)}
				actions={!detail.error && <Skeleton className="h-8 w-42" />}
			>
				{detail.error ? <Failed error={detail.error} /> : <AgentPageSkeleton tab={tab} setTab={setTab} />}
			</Page>
		);
	}
	const now = <K extends keyof AgentDetail>(key: K): AgentDetail[K] => (key in change ? (change[key as string] as AgentDetail[K]) : d[key]);
	const put = (key: string, value: unknown) => setChange({ ...change, [key]: value });
	const save = async () => {
		if (busy || !dirty || anyCleanBad) return;
		setWriting(true);
		const body = { ...change, ...Object.fromEntries(dirtyFiles.map((f) => [f.key, texts[f.key]])) };
		const done = await store.attempt(() => api.updateAgent(id, body));
		setWriting(false);
		if (!done) return;
		store.flash(`Updated ${agentName(id)}. The change applies from the next message on.${done.warnings.length ? ` Note: ${done.warnings.join("; ")}` : ""}`, done.warnings.length ? "warn" : "good", done.warnings.length ? 9000 : 3500);
		if ("standardSkills" in change) changed();
		savedChanges();
		savedFiles();
		savedFields();
		detail.reload();
		await store.refreshAgents();
	};
	const remove = async () => {
		const page = store.active;
		if (!(await store.removeAgent(id))) return;
		if (back) back();
		else if (store.agentSettingsOpen) store.closeAgentSettings();
		else if (page?.kind === "settings") store.closeTab(page);
	};
	const addFolder = async (kind: "read" | "write") => {
		const dir = await store.chooseFolder(kind === "write" ? `Choose a folder ${agentName(id)} may read and change` : `Choose a folder ${agentName(id)} may read`);
		if (dir) setChange((now) => ({ ...now, [kind]: [...((now[kind] as string[]) ?? []), dir] }));
	};
	const others = store.agents.filter((a) => a.id !== id).map((a) => a.id);
	const mode = now("mode");
	const forget = (change.forget as string[]) ?? [];
	const modelItems = modelChoices(models.data, d.defaultModel, d.model);
	const reasoningItems = REASONING.map((r) => ({ value: r, label: r }));
	const scroll = now("scroll") ?? "top";
	const scrollItems = SCROLLS.map((x) => ({ value: x.value, label: x.label }));
	const notify = now("notify") !== false;
	const setNotify = (on: boolean) => {
		const { notify: omit, ...rest } = change;
		setChange(on === (d.notify !== false) ? rest : { ...rest, notify: on });
	};
	const globalWait = SUBAGENT_WAITS.find((x) => x.value === (d.defaultSubagentWait ?? "agent"));
	const ownWait = change.subagentWait === "default" ? "" : ((change.subagentWait as string | undefined) ?? d.subagentWait ?? "");
	const waitItems = [{ value: "", label: `Default (${globalWait?.label})` }, ...SUBAGENT_WAITS.map((x) => ({ value: x.value, label: x.label }))];
	const setWait = (v: string) => {
		const { subagentWait: omit, ...rest } = change;
		setChange((v || undefined) === d.subagentWait ? rest : { ...rest, subagentWait: v || "default" });
	};
	const globalStandard = d.defaultStandardSkills === true;
	const ownStandard = change.standardSkills === "default" ? "" : typeof change.standardSkills === "boolean" ? (change.standardSkills ? "on" : "off") : d.standardSkills === undefined ? "" : d.standardSkills ? "on" : "off";
	const standardItems = [
		{ value: "", label: `Default (${globalStandard ? "On" : "Off"})` },
		{ value: "on", label: "On" },
		{ value: "off", label: "Off" },
	];
	const setStandard = (v: string) => {
		const { standardSkills: omit, ...rest } = change;
		const next = v === "on" ? true : v === "off" ? false : undefined;
		setChange(next === d.standardSkills ? rest : { ...rest, standardSkills: next ?? "default" });
	};
	const modeItems = MODES.map((m) => ({ value: m.value, label: m.label }));
	const modeAbout = MODES.find((m) => m.value === mode)?.about;
	const tools = now("tools");
	const delegates = now("delegates");
	const all = delegates.includes("*");
	const toggle = (list: string[], value: string, on: boolean) => (on ? [...list.filter((x) => x !== value), value] : list.filter((x) => x !== value));
	// The list as it was is no change: typed back to what it was, there is nothing to save.
	const listen = (text: string) => {
		setRaw({ ...raw, listening: text });
		const topics = commaList(text);
		const { listen: omit, ...rest } = change;
		setChange(sameList(topics, d.listen) ? rest : { ...rest, listen: topics });
	};
	const allowTainted = (text: string) => {
		setRaw({ ...raw, allowingTainted: text });
		const patterns = commaList(text);
		const { allowWhenTainted: omit, ...rest } = change;
		setChange(sameList(patterns, d.allowWhenTainted ?? []) ? rest : { ...rest, allowWhenTainted: patterns });
	};
	const defaultUnattended = d.defaultUnattendedApproval ?? "deny";
	const ownUnattended = change.unattendedApproval === "default" ? "" : ((change.unattendedApproval as string | undefined) ?? d.unattendedApproval ?? "");
	const unattendedItems = [
		{ value: "", label: `Use the global setting (${defaultUnattended === "deny" ? "Fail fast" : "Ask me"})` },
		{ value: "deny", label: "Fail fast (emit approval/blocked)" },
		{ value: "ask", label: "Ask me (wait for approval)" },
	];
	const setUnattended = (v: string) => {
		const { unattendedApproval: omit, ...rest } = change;
		setChange((v || undefined) === d.unattendedApproval ? rest : { ...rest, unattendedApproval: v || "default" });
	};
	// A cleanup field as it is typed: what it means goes into the change, and what means nothing new comes out of it.
	const ownCleanup = d.cleanup ?? { folders: {} };
	const clean = (key: CleanupKey | "folders" | "protect", text: string) => {
		setRaw({ ...raw, [key]: text });
		const { [key]: omit, ...kept } = (change.cleanup as Record<string, unknown>) ?? {};
		const read = key === "folders" ? foldersChange(text, ownCleanup.folders) : key === "protect" ? protectChange(text, ownCleanup.protect ?? []) : numberChange(key, text, ownCleanup[key]);
		const next = read.value === undefined ? kept : { ...kept, [key]: read.value };
		const { cleanup: gone, ...rest } = change;
		setChange(Object.keys(next).length ? { ...rest, cleanup: next } : rest);
	};
	const cleanText = (key: CleanupKey | "folders" | "protect") => raw[key] ?? (key === "folders" ? foldersText(ownCleanup.folders) : key === "protect" ? (ownCleanup.protect ?? []).join(", ") : ownCleanup[key] === undefined ? "" : String(ownCleanup[key]));
	const cleanBad = (key: CleanupKey | "folders" | "protect") => (key === "folders" ? foldersChange(cleanText(key), ownCleanup.folders) : key === "protect" ? protectChange(cleanText(key), ownCleanup.protect ?? []) : numberChange(key, cleanText(key), ownCleanup[key])).invalid === true;
	const firstBad = cleanBad("protect") ? "protect" : cleanBad("folders") ? "sweep" : CLEANUP_FIELDS.find((f) => cleanBad(f.key))?.key;
	const anyCleanBad = !!firstBad;
	const showError = () => {
		setTab("cleanup");
		requestAnimationFrame(() => {
			const input = document.getElementById(`${field}-${firstBad}`);
			input?.focus({ preventScroll: true });
			input?.scrollIntoView({ block: "center" });
		});
	};
	// How its workspace is tidied: its own way, or the one for all agents.
	const tidyAll = TIDY.find((x) => x.value === (d.defaultCleanup?.tidy ?? "auto"));
	const tidyChange = (change.cleanup as Record<string, unknown> | undefined)?.tidy as string | undefined;
	const ownTidy = tidyChange === "default" ? "" : (tidyChange ?? ownCleanup.tidy ?? "");
	const tidyItems = [{ value: "", label: `Default (${tidyAll?.label})` }, ...TIDY.map((x) => ({ value: x.value, label: x.label }))];
	const setTidy = (v: string) => {
		const { tidy: omit, ...kept } = (change.cleanup as Record<string, unknown>) ?? {};
		const next = (v || undefined) === ownCleanup.tidy ? kept : { ...kept, tidy: v || "default" };
		const { cleanup: gone, ...rest } = change;
		setChange(Object.keys(next).length ? { ...rest, cleanup: next } : rest);
	};
	// The folders it has, and those added since the last save: one list, each saying which it is.
	const folders = [
		...d.read.map((p) => ({ p, write: false, added: false })),
		...d.write.map((p) => ({ p, write: true, added: false })),
		...((change.read as string[]) ?? []).map((p) => ({ p, write: false, added: true })),
		...((change.write as string[]) ?? []).map((p) => ({ p, write: true, added: true })),
	];
	const leaveOut = (p: string, write: boolean) => put(write ? "write" : "read", ((change[write ? "write" : "read"] as string[]) ?? []).filter((x) => x !== p));
	const select = (fieldId: string, items: Array<{ value: string; label: string }>, value: string, onChange: (v: string) => void) => (
		<Control>
			<Choose row id={fieldId} items={items} value={value} onChange={onChange} />
		</Control>
	);
	const overviewDirty = "model" in change || "thinking" in change || "mode" in change || "scroll" in change || "notify" in change || "subagentWait" in change || "standardSkills" in change;
	const instructionsDirty = dirtyFiles.length > 0;
	const permissionsDirty = "network" in change || "tools" in change || "delegates" in change || "listen" in change || "allowWhenTainted" in change || "unattendedApproval" in change || "read" in change || "write" in change || "forget" in change;
	const dirtyTabs: Record<string, boolean> = { overview: overviewDirty, instructions: instructionsDirty, permissions: permissionsDirty, cleanup: "cleanup" in change || anyCleanBad };
	if (exporting) {
		return (
			<Page
				back={{ label: agentName(d.id), onClick: () => setExporting(false) }}
				title={`Export ${agentName(d.id)}`}
				lead="Share this agent as a portable archive or folder. Private keys, memory, and conversations are excluded by default."
			>
				<AgentExportTab agent={d} />
			</Page>
		);
	}
	return (
		<Page
			back={back && { label: "Agents", onClick: back }}
			title={<AgentHeading id={d.id} color={(store.agent(d.id) ?? d).color} initials={(store.agent(d.id) ?? d).initials} shape={(store.agent(d.id) ?? d).shape} material={(store.agent(d.id) ?? d).material} expression={(store.agent(d.id) ?? d).expression} />}
			lead={agentLead(d)}
			actions={
				<div className="flex flex-wrap items-center gap-2">
					<Button variant="outline" data-action="open-export" onClick={() => setExporting(true)}>
						<UploadIcon data-icon="inline-start" />
						Export
					</Button>
					<Button variant="outline" data-action="open-conversation" onClick={() => void store.openTab(id, "main")}>
						<MessageSquareIcon data-icon="inline-start" />
						Open conversation
					</Button>
				</div>
			}
		>
			<PageTabs
				value={tab}
				onChange={setTab}
				tabs={AGENT_TABS.map((t) => ({ ...t, dirty: dirtyTabs[t.id] }))}
			>
				<PageTabPanel value="overview">
					<Section title="Model & behavior">
						<SettingsRows>
							<Field orientation="responsive" data-find="agent-model">
								<FieldContent className="min-w-0">
									<FieldLabel htmlFor={`${field}-model`}>Model</FieldLabel>
								</FieldContent>
								{models.data || models.error ? select(`${field}-model`, modelItems, (change.model as string) ?? d.model ?? "", (v) => put("model", v || "default")) : <SelectPending id={`${field}-model`} />}
							</Field>
							<Field orientation="responsive" data-find="agent-reasoning">
								<FieldContent className="flex-row items-center gap-1">
									<FieldLabel htmlFor={`${field}-reasoning`}>Reasoning</FieldLabel>
									<AboutPopover label="Reasoning" text="Higher levels give the model more time to think. Answers can improve, but take longer." />
								</FieldContent>
								{select(`${field}-reasoning`, reasoningItems, now("thinking"), (v) => put("thinking", v))}
							</Field>
							<Field orientation="responsive" data-find="agent-mode">
								<FieldContent className="min-w-0">
									<FieldLabel htmlFor={`${field}-mode`}>Mode</FieldLabel>
									<FieldDescription>{modeAbout}</FieldDescription>
								</FieldContent>
								{select(`${field}-mode`, modeItems, mode, (m) => m && put("mode", m))}
							</Field>
							<Field orientation="responsive" data-find="agent-scroll">
								<FieldContent className="flex-row items-center gap-1">
									<FieldLabel htmlFor={`${field}-scroll`}>When you send a message</FieldLabel>
									<AboutPopover label="Message scrolling" text={SCROLLS.find((x) => x.value === scroll)?.about} />
								</FieldContent>
								{select(`${field}-scroll`, scrollItems, scroll, (v) => v && put("scroll", v))}
							</Field>
							{d.subagents === false ? null : (
								<Field orientation="responsive" data-find="agent-subagent-wait">
									<FieldContent className="flex-row items-center gap-1">
										<FieldLabel htmlFor={`${field}-subagent-wait`}>Wait for sub-agents</FieldLabel>
										<AboutPopover label="Wait for sub-agents" text={SUBAGENT_WAITS.find((x) => x.value === (ownWait || globalWait?.value))?.about} />
									</FieldContent>
									{select(`${field}-subagent-wait`, waitItems, ownWait, setWait)}
								</Field>
							)}
							<Field orientation="responsive" data-find="agent-standard-skills">
								<FieldContent className="flex-row items-center gap-1">
									<FieldLabel htmlFor={`${field}-standard-skills`}>Standard skills</FieldLabel>
									<AboutPopover label="Standard skills" text="Load read-only skills from ~/.agents/skills and from .agents/skills and .claude/skills in the open project." />
								</FieldContent>
								{select(`${field}-standard-skills`, standardItems, ownStandard, setStandard)}
							</Field>
							<Field orientation="horizontal" data-find="agent-notify">
								<FieldContent className="min-w-0">
									<div className="flex items-center gap-1">
										<FieldLabel htmlFor={`${field}-notify`}>Notifications</FieldLabel>
										<AboutPopover label="Notifications" text="When Pine is in the background, notify you if this agent finishes, stops, or needs your approval." />
									</div>
									{!s.prefs.notify ? <FieldDescription>{bridge.pushStatus ? "System notifications are off in General settings." : "Desktop notifications are off in General settings."}</FieldDescription> : null}
								</FieldContent>
								<Switch id={`${field}-notify`} checked={notify} onCheckedChange={setNotify} />
							</Field>
						</SettingsRows>
					</Section>
					<Section data-find="agent-background" title="Chat background">
						<BackgroundPicker agent={id} />
					</Section>
					<Section data-find="agent-conversations" title="Conversations & workspace">
						<SettingsRows>
							<div className="flex flex-col gap-2">
								<Field orientation="responsive">
									<FieldContent className="min-w-0">
										<FieldTitle>Conversations</FieldTitle>
										{d.holdings.conversations.length ? null : <FieldDescription>None yet.</FieldDescription>}
									</FieldContent>
								</Field>
								{d.holdings.conversations.length ? (
									<div className="flex flex-wrap gap-1.5">
										{d.holdings.conversations.map((c) => (
											<Button key={c} variant="outline" size="sm" onClick={() => void store.openTab(d.id, c)}><MessageSquareIcon data-icon="inline-start" />{c}</Button>
										))}
									</div>
								) : null}
							</div>
							<Field orientation="responsive">
								<FieldContent className="min-w-0">
									<FieldTitle>Workspace</FieldTitle>
									<FieldDescription className="wrap-anywhere"><span className="font-mono">{`${tilde(d.workspace)} · ${plural(d.holdings.files, "file")}`}</span></FieldDescription>
								</FieldContent>
								{store.remote ? null : (
									<Control>
										<Button variant="outline" onClick={() => void bridge.reveal(d.workspace)}><ExternalLinkIcon data-icon="inline-start" />Show</Button>
									</Control>
								)}
							</Field>
							{d.origin ? <AgentOriginRow id={d.id} origin={d.origin} /> : null}
							{d.designsDir ? (
								<Field orientation="responsive" data-find="agent-designs">
									<FieldContent className="min-w-0">
										<FieldTitle>Designs</FieldTitle>
										<FieldDescription className="wrap-anywhere"><span className="font-mono">{`${tilde(d.designsDir)} · ${plural(d.holdings.designs?.length ?? 0, "workspace")}`}</span></FieldDescription>
									</FieldContent>
									<Control>
										<div className="flex flex-wrap gap-1.5">
											{store.remote ? null : (
												<Button variant="outline" onClick={() => void bridge.reveal(d.designsDir!)}><ExternalLinkIcon data-icon="inline-start" />Show</Button>
											)}
											{d.holdings.designs?.length ? (
												<Button variant="destructive" data-action="clear-designs" onClick={() => setClearingDesigns(true)}><Trash2Icon data-icon="inline-start" />Clear…</Button>
											) : null}
										</div>
									</Control>
								</Field>
							) : null}
							<ConfirmDialog
								open={clearingDesigns}
								onOpenChange={setClearingDesigns}
								title={`Clear designs for ${d.id}?`}
								description={`Deletes all ${plural(d.holdings.designs?.length ?? 0, "design workspace")} (session and agent-scoped) for ${d.id}. You can't undo this.`}
								confirmLabel="Clear"
								onConfirm={async () => {
									const done = await store.attempt(() => api.clearStorage(d.id, "designs"));
									if (done) store.flash(`Cleared ${sizeText(done.freed)} of designs.`, "good", 3500);
									detail.reload();
								}}
							/>
						</SettingsRows>
					</Section>
					<Section data-find="agent-id">
						<Field orientation="responsive">
							<FieldContent className="min-w-0">
								<FieldTitle>Agent id</FieldTitle>
								<FieldDescription>The name of its folder, its addresses and its commands. To change only what it is called, click its name at the top.</FieldDescription>
							</FieldContent>
							<Control>
								<code className="truncate font-mono text-xs select-text">{d.id}</code>
								<Button variant="outline" data-action="agent-id" onClick={() => void store.pickAgentId(d.id)}>Change…</Button>
							</Control>
						</Field>
					</Section>
					{d.main ? null : (
						<Section data-find="agent-remove">
							<Field orientation="responsive">
								<FieldContent className="min-w-0">
									<FieldTitle>Remove this agent</FieldTitle>
									<FieldDescription>{`Deletes this agent and everything that belongs to it: its chats, skills, servers, sources, schedules, routes, folder, and private home.${d.holdings.outside ? " Its workspace sits outside Pine's home folder, so those files won't be touched." : ""}`}</FieldDescription>
								</FieldContent>
								<Control>
									<Button variant="destructive" onClick={() => void remove()}><Trash2Icon data-icon="inline-start" />Remove…</Button>
								</Control>
							</Field>
						</Section>
					)}
				</PageTabPanel>

				<PageTabPanel value="instructions">
					<Section title="Instructions" about={instructionsAbout} data-find="agent-instructions">
						<AgentFiles id={id} files={d.files} texts={texts} onText={(key, v) => setTexts((was) => ({ ...was, [key]: v }))} onSave={() => void save()} />
					</Section>
				</PageTabPanel>

				<PageTabPanel value="permissions">
					<Section title="Sandbox & access" about="What this agent can touch and run without asking you first.">
						<SettingsRows>
							<Field orientation="horizontal" data-find="agent-network">
								<FieldContent className="min-w-0">
									<FieldLabel htmlFor={`${field}-network`}>Network for shell commands</FieldLabel>
									<FieldDescription>In Safe and Manual modes, terminal commands run in a sandbox (a locked-down space) with no internet access. Turn this on to let commands reach the internet. Keep in mind a command could then send out anything the agent has read.</FieldDescription>
								</FieldContent>
								<Switch id={`${field}-network`} checked={now("network")} onCheckedChange={(on) => put("network", on)} />
							</Field>
							<FieldSet data-find="agent-tools">
								<FieldLegend variant="label">Built-in tools</FieldLegend>
								<FieldDescription>Pick which built-in tools this agent can use. If you turn off bash, edit, and write, it can only look at files and can't change anything.</FieldDescription>
								<CheckList label="Built-in tools" items={d.allTools.map((t) => ({ value: t, label: <span className="font-mono">{t}</span>, about: TOOL_ABOUT[t], checked: tools.includes(t) }))} onToggle={(t, on) => put("tools", toggle(tools, t, on))} />
							</FieldSet>
							<FieldSet data-find="agent-delegates">
								<FieldLegend variant="label">Can delegate to</FieldLegend>
								<FieldDescription>Other agents this one can hand tasks off to. Any handed-off task runs in whichever of the two agents has the stricter safety mode.</FieldDescription>
								{others.length ? (
									<CheckList
										label="Can delegate to"
										items={[
											{ value: "*", label: d.main ? "All other agents" : "All agents except the main one", checked: all },
											// "*" is every agent but the main one: the main agent stays a choice of its own.
											...others.map((o) => {
												const covered = all && !store.agent(o)?.main;
												return { value: o, label: agentName(o), checked: covered || delegates.includes(o), disabled: covered };
											}),
										]}
										onToggle={(v, on) => put("delegates", v === "*" ? (on ? ["*"] : []) : toggle(delegates, v, on))}
									/>
								) : (
									<FieldDescription>You haven't created any other agents yet.</FieldDescription>
								)}
							</FieldSet>
						</SettingsRows>
					</Section>
					<Section
						title="Folders outside the workspace"
						data-find="agent-folders"
						about="Extra folders this agent is allowed to open in Safe and Manual modes. In Auto and Bypass modes, it can already reach all your files."
						flush={folders.length > 0}
						actions={
							<DropdownMenu>
								<DropdownMenuTrigger render={<Button variant="outline" size="sm" />}>
									<PlusIcon data-icon="inline-start" />
									Add folder
									<ChevronDownIcon data-icon="inline-end" />
								</DropdownMenuTrigger>
								<DropdownMenuContent align="end">
									<DropdownMenuGroup>
										<DropdownMenuItem onClick={() => void addFolder("read")}>Read only…</DropdownMenuItem>
										<DropdownMenuItem onClick={() => void addFolder("write")}>Read and write…</DropdownMenuItem>
									</DropdownMenuGroup>
								</DropdownMenuContent>
							</DropdownMenu>
						}
					>
						{folders.length ? (
							<ItemGroup className={FLUSH_LIST}>
								{folders.map(({ p, write, added }, idx) => {
									const dropped = forget.includes(p);
									const action = added ? "Leave it out" : dropped ? "Keep it" : "Take it away";
									return (
										<Fragment key={`${added ? "new" : "had"}:${write}:${p}`}>
											{idx > 0 ? <ItemSeparator className="my-0" /> : null}
											<SettingsItem
												variant="default"
												media={added ? <PlusIcon /> : <FolderIcon />}
												mediaVariant="icon"
												title={<span className={cn("min-w-0 font-mono", dropped && "line-through")}>{tilde(p)}</span>}
												actions={<>
													<Badge variant="secondary">{`${write ? "read and write" : "read only"}${added ? ", not saved yet" : ""}`}</Badge>
													<HoverTooltip>
														<TooltipTrigger render={<Button variant="ghost" size="icon-sm" aria-label={action} onClick={() => (added ? leaveOut(p, write) : put("forget", dropped ? forget.filter((x) => x !== p) : [...forget, p]))}>{dropped ? <Undo2Icon /> : <XIcon />}</Button>} />
														<TooltipContent>{action}</TooltipContent>
													</HoverTooltip>
												</>}
											/>
										</Fragment>
									);
								})}
							</ItemGroup>
						) : (
							<NoneYet icon={FolderIcon} title="No other folders">Right now, this agent can only use its own workspace folder.</NoneYet>
						)}
					</Section>
					<Section
						title="Autonomous background runs"
						data-find="agent-autonomous"
						about="Control what this agent can do on its own during background event runs without blocking on an approval prompt."
					>
						<SettingsRows>
							<Field orientation="responsive" data-find="agent-unattended-approval">
								<FieldContent className="min-w-0">
									<FieldLabel htmlFor={`${field}-unattended`}>When a background run needs approval</FieldLabel>
									<FieldDescription>Fail fast blocks the action immediately and records an approval/blocked event so background alerts never stall the conversation.</FieldDescription>
								</FieldContent>
								{select(`${field}-unattended`, unattendedItems, ownUnattended, setUnattended)}
							</Field>
							<Field data-find="agent-allow-when-tainted">
								<FieldLabel htmlFor={`${field}-allow-tainted`}>Allowed after outside content</FieldLabel>
								<Input
									id={`${field}-allow-tainted`}
									placeholder="send:telegram, publish_event:alerts/*, mcp__github__*"
									value={allowingTainted ?? (d.allowWhenTainted ?? []).join(", ")}
									onChange={(e) => allowTainted(e.target.value)}
								/>
								<FieldDescription>Comma-separated patterns for send, publish_event, or MCP tools that may run after reading untrusted events or pages. Critical commands, own instruction files, and always-ask rules still require approval.</FieldDescription>
							</Field>
						</SettingsRows>
					</Section>
					{/* The main agent's routes listen to anything: a list would say nothing. */}
					{d.main ? null : (
						<Disclosure
							title="Events its routes can react to"
							about="Extra event topics this agent's own rules (routes) are allowed to watch."
							data-find="agent-listen"
							openWhen={d.listen.length > 0 || Boolean(listening) || matchesFind(s.settingsFind?.find, ["agent-listen"])}
						>
							<Field>
								<FieldLabel htmlFor={`${field}-listen`}>Topics</FieldLabel>
								<Input id={`${field}-listen`} placeholder="house/#, hook/door" value={listening ?? d.listen.join(", ")} onChange={(e) => listen(e.target.value)} />
								<FieldDescription>List your own event topics separated by commas, like ones you publish yourself or webhook events. You don't need to list the agent's own sources, schedules, or tasks.</FieldDescription>
							</Field>
						</Disclosure>
					)}
				</PageTabPanel>

				<PageTabPanel value="capabilities" className="gap-0 divide-y [&>section]:py-4 [&>section:first-child]:pt-0 [&>section:last-child]:pb-0">
					{/* What the agent has of its own, each where it can be opened, added and removed; things for all agents are on their pages. */}
					<McpList agent={d.id} />
					<SkillList agent={d.id} workspace={d.workspace} />
					<ExtensionList agent={d.id} />
				</PageTabPanel>

				<PageTabPanel value="automations" className="gap-0 divide-y [&>section]:py-4 [&>section:first-child]:pt-0 [&>section:last-child]:pb-0">
					<Sources agent={d.id} />
					<Schedules agent={d.id} />
					<Routes agent={d.id} />
				</PageTabPanel>

				<PageTabPanel value="work">
					<AgentWork agent={d.id} />
				</PageTabPanel>

				<PageTabPanel value="cleanup">
					<Section title="Workspace tidying" data-find="agent-cleanup" about="Custom cleanup settings just for this agent. Leave anything blank to use the default from Storage > Cleanup rules.">
						<SettingsRows>
							<Field orientation="responsive" data-find="agent-tidy">
								<FieldContent className="min-w-0">
									<FieldLabel htmlFor={`${field}-tidy`}>Workspace tidying</FieldLabel>
									<FieldDescription>{TIDY.find((x) => x.value === (ownTidy || tidyAll?.value))?.about}</FieldDescription>
								</FieldContent>
								{select(`${field}-tidy`, tidyItems, ownTidy, setTidy)}
							</Field>
							<Field data-invalid={cleanBad("protect") || undefined} data-find="agent-protect">
								<FieldLabel htmlFor={`${field}-protect`}>Protected files and folders</FieldLabel>
								<CleanupInput id={`${field}-protect`} placeholder="projects, contacts.csv" error={cleanBad("protect") ? "Use workspace paths up to 200 characters long, with forward slashes and no . or .. segments." : undefined} value={cleanText("protect")} onChange={(e) => clean("protect", e.target.value)} />
								<FieldDescription>Files or folders in this workspace that should never be deleted by automatic tidying, age rules, or the agent itself.</FieldDescription>
							</Field>
							<Field data-invalid={cleanBad("folders") || undefined}>
								<FieldLabel htmlFor={`${field}-sweep`}>Folders cleared by age</FieldLabel>
								<CleanupInput id={`${field}-sweep`} placeholder="audio: 2, exports: 14" error={cleanBad("folders") ? "Enter each folder and its retention period in days, for example audio: 2. Use 1 to 3650 days." : undefined} value={cleanText("folders")} onChange={(e) => clean("folders", e.target.value)} />
								<FieldDescription>Workspace folders and how many days to keep files in them, separated by commas (like audio: 2, exports: 14). Files left untouched that long are deleted permanently.</FieldDescription>
							</Field>
						</SettingsRows>
					</Section>
					<Section title="Retention overrides" about="Leave any box blank to use the default from Storage > Cleanup rules. Each box below explains what 0 does.">
						<div className="grid grid-cols-1 gap-x-6 gap-y-4 @lg/settings:grid-cols-2">
							{CLEANUP_FIELDS.map((f) => {
								const all = d.defaultCleanup?.[f.key];
								const error = !cleanBad(f.key) ? undefined : /^\d+$/.test(cleanText(f.key).trim()) ? "This number is too large. Enter a smaller value." : "Enter a whole number of 0 or more.";
								return (
									<Field key={f.key} data-invalid={error ? true : undefined}>
										<FieldLabel htmlFor={`${field}-${f.key}`}>{f.label}</FieldLabel>
										<CleanupInput id={`${field}-${f.key}`} inputMode="numeric" error={error} placeholder={all === undefined ? "Default" : `Default (${all})`} value={cleanText(f.key)} onChange={(e) => clean(f.key, e.target.value)} />
										<FieldDescription>{f.about} {f.zero}</FieldDescription>
									</Field>
								);
							})}
						</div>
					</Section>
				</PageTabPanel>
			</PageTabs>

			{/* While something is changed, the way to keep it stays in sight at the foot of the page, wherever the change was made. */}
			{dirty || anyCleanBad ? (
				<UnsavedBar busy={busy} invalid={anyCleanBad} discard={() => (setChange({}), setTexts({}), setRaw({}))} save={() => void save()}>
					{anyCleanBad ? <Button variant="link" className="h-auto min-h-6 px-0 whitespace-normal" onClick={showError}>Fix invalid cleanup fields</Button> : "Unsaved changes"}
				</UnsavedBar>
			) : null}
		</Page>
	);
}

/**
 * The dialog that makes a new agent, over whatever is in front (`store.newAgent`): the side bar's agent picker and
 * Settings > Agents open it. Once it is made, the agent's conversation opens in a tab: that is where
 * its owner meets it, and the card at its top leads on to its settings.
 */
export function NewAgent({ close, made }: { close: () => void; made: (id: string) => void }) {
	useModel(LISTS);
	const models = useLoad(() => api.models(), [LISTS.v]);
	const [f, setF] = useState({ name: "", instructions: "", model: "" });
	// Its id comes from the name: a name in capitals or with spaces is shown as it is written.
	const called = tidyAgentName(f.name);
	const id = agentIdFrom(called);
	const taken = agentNameTaken(store.agents, undefined, called) ?? (id ? agentNameTaken(store.agents, undefined, id) : undefined);
	const wrong = !called ? undefined : !isAgentName(called) ? `Use up to ${MAX_AGENT_NAME} characters, without < > " or \`.` : !id ? "Use at least two plain letters (a to z): the agent's folder is named after them." : taken ? `${agentName(taken)} already goes by that name.` : undefined;
	const name = useRef<HTMLInputElement>(null);
	const field = useId();
	const modelItems = modelChoices(models.data);
	const create = async () => {
		const done = await store.attempt(() => api.createAgent({ id, ...(called !== id ? { name: called } : {}), instructions: f.instructions.trim(), model: f.model || undefined }));
		if (!done) return;
		store.agents = await store.askAgents().catch(() => store.agents);
		void store.refreshConversations();
		store.flash(`Created the agent ${agentName(done.id)}.`, "good");
		made(done.id);
	};
	return (
		<Dialog open onOpenChange={(open) => open || close()}>
			<DialogContent showCloseButton={false} initialFocus={name} className="sm:max-w-xl">
				<DialogHeader>
					<DialogTitle>New agent</DialogTitle>
				</DialogHeader>
				<ScrollArea className="-mx-4 flex min-h-0 min-w-0 flex-1 flex-col wrap-break-word *:data-[slot=scroll-area-viewport]:scroll-fade">
					<ScrollContent>
						<FieldGroup className="px-4 select-text">
							<Field data-invalid={wrong ? true : undefined}>
								<FieldLabel htmlFor={`${field}-name`}>Name</FieldLabel>
								<Input id={`${field}-name`} ref={name} aria-invalid={wrong ? true : undefined} value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} />
								{wrong ? <FieldError>{wrong}</FieldError> : <FieldDescription>{called && called !== id ? <>Its id, for its folder and commands, will be <code className="font-mono">{id}</code>.</> : "What you call it, like Research, Home, or Household Books."}</FieldDescription>}
							</Field>
							<Field>
								<FieldLabel htmlFor={`${field}-instructions`}>Instructions</FieldLabel>
								<Textarea id={`${field}-instructions`} className="min-h-24 max-h-64" value={f.instructions} onChange={(e) => setF({ ...f, instructions: e.target.value })} placeholder={`You are ${called || "Books"}. You keep the household's accounts.\n\nHow you work: …`} />
								<FieldDescription>Describe what this agent does and how it should work. Pine saves this as the agent's AGENTS.md file, which the agent can update later. Other agents read the first paragraph to know when to hand tasks to it.</FieldDescription>
							</Field>
							<Field>
								<FieldLabel htmlFor={`${field}-model`}>Model</FieldLabel>
								{models.data || models.error ? (
									<Choose id={`${field}-model`} items={modelItems} value={f.model} onChange={(model) => setF({ ...f, model })} />
								) : <SelectPending id={`${field}-model`} />}
							</Field>
						</FieldGroup>
					</ScrollContent>
				</ScrollArea>
				<DialogFooter><Button variant="outline" onClick={close}>Cancel</Button><Button disabled={!called || Boolean(wrong) || !f.instructions.trim()} data-action="submit" data-create="" onClick={() => void create()}>Create agent</Button></DialogFooter>
			</DialogContent>
		</Dialog>
	);
}

const BUNDLE_SEMVER_RE = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/;

const EXPORT_FILE_ABOUT: Record<"AGENTS.md" | "SOUL.md" | "TOOLS.md" | "MEMORY.md", string> = {
	"AGENTS.md": "Core instructions and standing workflow rules",
	"SOUL.md": "Voice, tone, and editorial principles",
	"TOOLS.md": "Tool defaults and local CLI notes",
	"MEMORY.md": "Cross-conversation notes and past decisions (still scanned for secrets)",
};

const automationKey = (kind: "source" | "route" | "schedule", name: string) => `${kind}:${name}`;

function ExportChip({
	id,
	checked,
	disabled,
	onToggle,
	children,
}: {
	id: string;
	checked: boolean;
	disabled?: boolean;
	onToggle: (on: boolean) => void;
	children: ReactNode;
}) {
	return (
		<label
			htmlFor={id}
			className={cn(
				"inline-flex cursor-pointer items-center gap-1.5 rounded-md border px-2 py-1 text-xs transition-colors select-none",
				checked ? "border-primary/40 bg-primary/10 text-foreground" : "border-input bg-transparent text-muted-foreground hover:bg-muted/50",
				disabled && "pointer-events-none opacity-50",
			)}
		>
			<Checkbox id={id} checked={checked} disabled={disabled} className="size-3.5" onCheckedChange={(on) => onToggle(on === true)} />
			{children}
		</label>
	);
}

/** Configure and export an Agent Plugins 1.1.0 bundle as a .zip archive or local folder inside Settings > Agents > <agent> > Export. */
export function AgentExportTab({ agent }: { agent: { id: string } }) {
	const canDownload = typeof bridge.download === "function";
	const inv = useLoad(() => api.agentExportInfo(agent.id), [agent.id, LISTS.v]);
	const data = inv.data;
	const slug = agent.id.toLowerCase().replace(/_/g, "-");
	const field = useId();

	const [format, setFormat] = useState<"zip" | "dir">(canDownload ? "zip" : "dir");
	const [outDir, setOutDir] = useState("");
	const [version, setVersion] = useState("1.0.0");
	const [includeSoul, setIncludeSoul] = useState(true);
	const [includeTools, setIncludeTools] = useState(true);
	const [includeMemory, setIncludeMemory] = useState(false);
	const [includeDefaults, setIncludeDefaults] = useState(true);
	const [extraFiles, setExtraFiles] = useState<string[]>([]);
	const [extraDraft, setExtraDraft] = useState("");
	const [customizeOpen, setCustomizeOpen] = useState(false);
	const [selectedSkills, setSelectedSkills] = useState<string[]>([]);
	const [selectedMcp, setSelectedMcp] = useState<string[]>([]);
	const [selectedAutomations, setSelectedAutomations] = useState<string[]>([]);
	const [initializedFor, setInitializedFor] = useState<string>();
	const [busy, setBusy] = useState(false);

	useEffect(() => {
		if (!data || initializedFor === data.agentId) return;
		const byName = new Map(data.workspaceFiles.map((f) => [f.name, f]));
		setIncludeSoul(byName.get("SOUL.md")?.defaultIncluded ?? false);
		setIncludeTools(byName.get("TOOLS.md")?.defaultIncluded ?? false);
		setIncludeMemory(false);
		setIncludeDefaults(true);
		setSelectedSkills(data.skills);
		setSelectedMcp(data.mcpServers.map((m) => m.name));
		setSelectedAutomations(data.automations.map((a) => automationKey(a.kind, a.name)));
		setInitializedFor(data.agentId);
	}, [data, initializedFor]);

	const selectedSkillSet = useMemo(() => new Set(selectedSkills), [selectedSkills]);
	const selectedMcpSet = useMemo(() => new Set(selectedMcp), [selectedMcp]);
	const selectedAutoSet = useMemo(() => new Set(selectedAutomations), [selectedAutomations]);

	const requiredEnv = useMemo(() => {
		if (!data) return [];
		const out = new Set<string>();
		for (const m of data.mcpServers) {
			if (!selectedMcpSet.has(m.name)) continue;
			for (const env of m.requiredEnv) out.add(env);
		}
		for (const a of data.automations) {
			if (!selectedAutoSet.has(automationKey(a.kind, a.name))) continue;
			for (const env of a.requiredEnv) out.add(env);
		}
		return [...out].sort();
	}, [data, selectedMcpSet, selectedAutoSet]);

	if (inv.error) return <Failed error={inv.error} />;
	if (!data) {
		return (
			<>
				<SettingsGroupSkeleton rows={3} />
				<SettingsGroupSkeleton rows={4} />
			</>
		);
	}

	const versionTrimmed = version.trim();
	const versionBad = !BUNDLE_SEMVER_RE.test(versionTrimmed);

	const toggleIn = (list: string[], value: string, on: boolean) => (on ? (list.includes(value) ? list : [...list, value]) : list.filter((x) => x !== value));

	const addExtra = () => {
		const next = extraDraft.trim();
		if (!next) return;
		if (!extraFiles.includes(next)) setExtraFiles((prev) => [...prev, next]);
		setExtraDraft("");
	};

	const pickFolder = async () => {
		const dir = await store.chooseFolder(`Choose export folder for ${agent.id}`);
		if (dir) setOutDir(dir);
	};

	const buildOptions = (): AgentExportOptions => {
		const sources = data.automations.filter((a) => a.kind === "source" && selectedAutoSet.has(automationKey(a.kind, a.name))).map((a) => a.name);
		const routes = data.automations.filter((a) => a.kind === "route" && selectedAutoSet.has(automationKey(a.kind, a.name))).map((a) => a.name);
		const schedules = data.automations.filter((a) => a.kind === "schedule" && selectedAutoSet.has(automationKey(a.kind, a.name))).map((a) => a.name);
		const anyAutomationSelected = sources.length > 0 || routes.length > 0 || schedules.length > 0;
		return {
			version: versionTrimmed || "1.0.0",
			includeSoul,
			includeTools,
			includeMemory,
			includeDefaults,
			includeAutomations: anyAutomationSelected,
			skills: selectedSkills,
			mcpServers: selectedMcp,
			...(anyAutomationSelected ? { automations: { sources, routes, schedules } } : {}),
			...(extraFiles.length ? { include: extraFiles } : {}),
		};
	};

	const doExport = async () => {
		if (busy || versionBad) return;
		const opts = buildOptions();
		if (format === "zip") {
			if (typeof bridge.download !== "function") return;
			setBusy(true);
			try {
				const suggested = data.filename || `${slug}.pine-agent.zip`;
				const saved = await bridge.download(`/agents/${encodeURIComponent(agent.id)}/export`, { format: "zip", ...opts }, suggested);
				if (!saved) return;
				const label = saved.split(/[/\\]/).pop() || suggested;
				store.flash(`Exported ${label}.`, "good", 4000);
			} catch (e) {
				store.flash(`Could not export ${agent.id}: ${errText(e)}`, "bad", 6000);
			} finally {
				setBusy(false);
			}
			return;
		}
		if (!outDir.trim()) return;
		setBusy(true);
		try {
			const done = await store.attempt(() => api.exportAgent(agent.id, { outDir: outDir.trim(), ...opts }));
			if (done) store.flash(`Exported ${agent.id} to ${done.outDir}.`, "good", 4000);
		} finally {
			setBusy(false);
		}
	};

	const defaultsSummary = [
		data.defaults.model,
		data.defaults.mode,
		`reasoning ${data.defaults.thinking}`,
		plural(data.defaults.toolCount, "tool"),
	]
		.filter(Boolean)
		.join(" · ");

	const includedFileCount =
		data.workspaceFiles.filter((file) => {
			if (!file.exists) return false;
			if (file.name === "AGENTS.md") return true;
			if (file.name === "SOUL.md") return includeSoul;
			if (file.name === "TOOLS.md") return includeTools;
			return includeMemory;
		}).length + extraFiles.length;
	const customizeSummary = [
		`v${versionTrimmed || "1.0.0"}`,
		plural(includedFileCount, "file"),
		selectedSkills.length ? plural(selectedSkills.length, "skill") : "",
		selectedMcp.length ? plural(selectedMcp.length, "MCP server") : "",
		selectedAutomations.length ? plural(selectedAutomations.length, "automation") : "",
		requiredEnv.length ? plural(requiredEnv.length, "env var") : "",
	]
		.filter(Boolean)
		.join(" · ");

	return (
		<>
			<Section title="Destination" about="Package this agent as a portable, secret-free bundle ready to share or commit." data-find="agent-export">
				<SettingsRows>
					<Field orientation="responsive" data-disabled={busy || undefined}>
						<FieldContent className="min-w-0">
							<FieldLabel>Format</FieldLabel>
							<FieldDescription>Download a shareable archive or write directly to a local folder (ready for git).</FieldDescription>
						</FieldContent>
						<ToggleGroup
							variant="outline"
							spacing={0}
							value={[format]}
							onValueChange={(next) => {
								const picked = next[0];
								if (picked === "zip" || picked === "dir") setFormat(picked);
							}}
							className="w-full @md/field-group:w-auto"
						>
							<ToggleGroupItem value="zip" disabled={busy || !canDownload} className="flex-1 gap-1.5 @md/field-group:flex-none">
								<FileArchiveIcon className="size-3.5" />
								.zip archive
							</ToggleGroupItem>
							<ToggleGroupItem value="dir" disabled={busy} className="flex-1 gap-1.5 @md/field-group:flex-none">
								<FolderIcon className="size-3.5" />
								Local folder
							</ToggleGroupItem>
						</ToggleGroup>
					</Field>
					{format === "dir" ? (
						<Field orientation="responsive" data-disabled={busy || undefined}>
							<FieldContent className="min-w-0">
								<FieldLabel htmlFor={`${field}-outdir`}>Destination folder</FieldLabel>
								<FieldDescription>
									Must be outside <span className="font-mono">~/.pine</span>. Existing bundle files are replaced cleanly.
								</FieldDescription>
							</FieldContent>
							<div className="w-full shrink-0 @md/field-group:w-72">
								{store.remote ? (
									<Input
										id={`${field}-outdir`}
										className="font-mono"
										disabled={busy}
										value={outDir}
										placeholder={`/path/to/${slug}-plugin`}
										onChange={(e) => setOutDir(e.target.value)}
									/>
								) : (
									<InputGroup>
										<InputGroupInput
											id={`${field}-outdir`}
											className="font-mono"
											disabled={busy}
											value={outDir}
											placeholder={`~/exports/${slug}-plugin`}
											onChange={(e) => setOutDir(e.target.value)}
										/>
										<InputGroupAddon align="inline-end">
											<InputGroupButton disabled={busy} onClick={() => void pickFolder()}>
												<FolderIcon data-icon="inline-start" />
												Browse
											</InputGroupButton>
										</InputGroupAddon>
									</InputGroup>
								)}
							</div>
						</Field>
					) : null}
					<div className="flex flex-wrap items-center justify-between gap-2">
						<span className="min-w-0 truncate font-mono text-xs text-muted-foreground">
							{format === "zip" ? data.filename : outDir.trim() || `~/exports/${slug}-plugin`}
						</span>
						<Button
							data-action="export-confirm"
							disabled={busy || versionBad || (format === "zip" ? !canDownload : !outDir.trim())}
							onClick={() => void doExport()}
						>
							{busy ? <Spinner data-icon="inline-start" /> : <UploadIcon data-icon="inline-start" />}
							{busy ? "Exporting" : format === "zip" ? "Export .zip" : "Export to folder"}
						</Button>
					</div>
				</SettingsRows>
			</Section>

			<Collapsible
				open={customizeOpen || versionBad}
				onOpenChange={setCustomizeOpen}
				className="flex flex-col gap-4.5"
				data-find="agent-export-customize"
			>
				<CollapsibleTrigger
					render={
						<Button
							variant="ghost"
							className="-mx-2 h-auto justify-between gap-3 px-2 py-1.5 text-left whitespace-normal"
						/>
					}
				>
					<span className="flex min-w-0 flex-1 flex-col gap-0.5">
						<span className="text-sm font-medium">Customize contents</span>
						<span className="text-xs font-normal text-muted-foreground">{customizeSummary}</span>
					</span>
					<ChevronDownIcon className={cn("size-4 shrink-0 text-muted-foreground transition-transform duration-150", (customizeOpen || versionBad) && "rotate-180")} />
				</CollapsibleTrigger>
				<CollapsibleContent className="flex flex-col gap-4.5">
					<Section title="Version">
						<SettingsRows>
							<Field orientation="responsive" data-invalid={versionBad || undefined} data-disabled={busy || undefined}>
								<FieldContent className="min-w-0">
									<FieldLabel htmlFor={`${field}-version`}>Version</FieldLabel>
									<FieldDescription>
										Semver written to <span className="font-mono">plugin.json</span>.
									</FieldDescription>
								</FieldContent>
								<div className="flex w-full shrink-0 flex-col gap-1 @md/field-group:w-40">
									<Input
										id={`${field}-version`}
										className="font-mono"
										disabled={busy}
										value={version}
										placeholder="1.0.0"
										aria-invalid={versionBad || undefined}
										onChange={(e) => setVersion(e.target.value)}
									/>
									{versionBad ? <FieldError>Use semver, e.g. 1.0.0</FieldError> : null}
								</div>
							</Field>
						</SettingsRows>
					</Section>

					<Section
						title="Workspace files"
						about={
							<>
								Copied under <span className="font-mono">dev.pmndre.pine/</span> with local paths normalized to <span className="font-mono">{"${PINE_WORKSPACE}"}</span>.
							</>
						}
					>
						<SettingsRows>
							{data.workspaceFiles.map((file) => {
								const checked =
									file.name === "AGENTS.md"
										? true
										: file.name === "SOUL.md"
											? includeSoul
											: file.name === "TOOLS.md"
												? includeTools
												: includeMemory;
								const setChecked = (on: boolean) => {
									if (file.name === "SOUL.md") setIncludeSoul(on);
									else if (file.name === "TOOLS.md") setIncludeTools(on);
									else if (file.name === "MEMORY.md") setIncludeMemory(on);
								};
								const disabled = busy || file.required || !file.exists;
								const inputId = `${field}-file-${file.name}`;
								return (
									<Field key={file.name} orientation="horizontal" data-disabled={disabled || undefined}>
										<Checkbox id={inputId} checked={checked && file.exists} disabled={disabled} onCheckedChange={(on) => setChecked(on === true)} />
										<FieldContent className="min-w-0">
											<div className="flex flex-wrap items-center gap-1.5">
												<FieldLabel htmlFor={inputId} className="font-mono font-medium">
													{file.name}
												</FieldLabel>
												{file.required ? <Badge variant="secondary">Required</Badge> : null}
												{file.name === "MEMORY.md" && file.exists ? (
													<Badge variant={includeMemory ? "destructive" : "outline"}>
														{includeMemory ? "Included" : "Excluded by default"}
													</Badge>
												) : null}
												{!file.exists ? <Badge variant="outline">Not present</Badge> : null}
											</div>
											<FieldDescription>{EXPORT_FILE_ABOUT[file.name]}</FieldDescription>
										</FieldContent>
										{file.exists ? <span className="shrink-0 font-mono text-xs text-muted-foreground tabular-nums">{sizeText(file.bytes)}</span> : null}
									</Field>
								);
							})}
							<Field data-disabled={busy || undefined}>
								<div className="flex flex-wrap items-center gap-1.5">
									<FieldLabel htmlFor={`${field}-extra`}>Extra workspace files</FieldLabel>
									<Badge variant="outline" className="font-mono">
										--include
									</Badge>
								</div>
								{extraFiles.length > 0 ? (
									<div className="flex flex-wrap gap-1.5">
										{extraFiles.map((p) => (
											<Badge key={p} variant="secondary" className="gap-1 pr-1 font-mono">
												<span>{p}</span>
												<button
													type="button"
													disabled={busy}
													aria-label={`Remove ${p}`}
													className="rounded-sm p-0.5 text-muted-foreground hover:text-foreground"
													onClick={() => setExtraFiles((prev) => prev.filter((x) => x !== p))}
												>
													<XIcon className="size-3" />
												</button>
											</Badge>
										))}
									</div>
								) : null}
								<div className="flex gap-2">
									<Input
										id={`${field}-extra`}
										className="font-mono"
										disabled={busy}
										value={extraDraft}
										placeholder="Add relative path, e.g. scripts/ or guides/style.md"
										onChange={(e) => setExtraDraft(e.target.value)}
										onKeyDown={(e) => {
											if (e.key === "Enter") {
												e.preventDefault();
												addExtra();
											}
										}}
									/>
									<Button variant="outline" disabled={busy || !extraDraft.trim()} onClick={addExtra}>
										<PlusIcon data-icon="inline-start" />
										Add
									</Button>
								</div>
							</Field>
						</SettingsRows>
					</Section>

					{includeMemory ? (
						<Alert data-find="agent-export-memory-warning">
							<TriangleAlertIcon />
							<AlertDescription>
								<span className="font-mono">MEMORY.md</span> may contain personal context or machine-specific notes. Review it before sharing publicly — <span className="font-mono">.env</span> values and token patterns are still blocked automatically.
							</AlertDescription>
						</Alert>
					) : null}

					<Section title="Capabilities & configuration" flush>
						<ItemGroup className={FLUSH_LIST}>
							<Item size="sm" className="flex-col items-stretch gap-2 rounded-none border-0 px-3.5 py-2.5">
								<div className="flex items-center justify-between gap-2">
									<span className="text-xs font-medium">Skills</span>
									<Badge variant="secondary" className="tabular-nums">
										{`${selectedSkills.length}/${data.skills.length}`}
									</Badge>
								</div>
								{data.skills.length > 0 ? (
									<div className="flex flex-wrap gap-1.5">
										{data.skills.map((skill) => (
											<ExportChip
												key={skill}
												id={`${field}-skill-${skill}`}
												checked={selectedSkillSet.has(skill)}
												disabled={busy}
												onToggle={(on) => setSelectedSkills((prev) => toggleIn(prev, skill, on))}
											>
												<span className="font-mono">{skill}</span>
											</ExportChip>
										))}
									</div>
								) : (
									<p className="text-xs text-muted-foreground">No agent-scoped skills.</p>
								)}
							</Item>
							<ItemSeparator className="my-0" />
							<Item size="sm" className="flex-col items-stretch gap-2 rounded-none border-0 px-3.5 py-2.5">
								<div className="flex items-center justify-between gap-2">
									<div className="flex items-center gap-1.5">
										<span className="text-xs font-medium">MCP servers</span>
										<Badge variant="outline">env refs only</Badge>
									</div>
									<Badge variant="secondary" className="tabular-nums">
										{`${selectedMcp.length}/${data.mcpServers.length}`}
									</Badge>
								</div>
								{data.mcpServers.length > 0 ? (
									<div className="flex flex-wrap gap-1.5">
										{data.mcpServers.map((mcp) => (
											<ExportChip
												key={mcp.name}
												id={`${field}-mcp-${mcp.name}`}
												checked={selectedMcpSet.has(mcp.name)}
												disabled={busy}
												onToggle={(on) => setSelectedMcp((prev) => toggleIn(prev, mcp.name, on))}
											>
												<span className="font-mono">{mcp.name}</span>
											</ExportChip>
										))}
									</div>
								) : (
									<p className="text-xs text-muted-foreground">No agent-scoped MCP servers.</p>
								)}
							</Item>
							<ItemSeparator className="my-0" />
							<Item size="sm" className="flex-col items-stretch gap-2 rounded-none border-0 px-3.5 py-2.5">
								<div className="flex items-center justify-between gap-2">
									<div className="flex items-center gap-1.5">
										<span className="text-xs font-medium">Automations</span>
										<Badge variant="outline">Imported disabled</Badge>
									</div>
									<Badge variant="secondary" className="tabular-nums">
										{`${selectedAutomations.length}/${data.automations.length}`}
									</Badge>
								</div>
								{data.automations.length > 0 ? (
									<div className="flex flex-wrap gap-1.5">
										{data.automations.map((auto) => {
											const key = automationKey(auto.kind, auto.name);
											return (
												<ExportChip
													key={key}
													id={`${field}-auto-${key}`}
													checked={selectedAutoSet.has(key)}
													disabled={busy}
													onToggle={(on) => setSelectedAutomations((prev) => toggleIn(prev, key, on))}
												>
													<span className="font-mono">{auto.name}</span>
													<span className="text-[11px] text-muted-foreground">{auto.kind}</span>
												</ExportChip>
											);
										})}
									</div>
								) : (
									<p className="text-xs text-muted-foreground">No sources, routes, or schedules.</p>
								)}
							</Item>
							<ItemSeparator className="my-0" />
							<Item size="sm" className="rounded-none border-0 px-3.5 py-2.5">
								<Field orientation="horizontal" data-disabled={busy || undefined}>
									<Checkbox id={`${field}-defaults`} checked={includeDefaults} disabled={busy} onCheckedChange={(on) => setIncludeDefaults(on === true)} />
									<FieldContent className="min-w-0">
										<FieldLabel htmlFor={`${field}-defaults`}>Model & runtime defaults</FieldLabel>
										<FieldDescription className="font-mono text-xs">{defaultsSummary}</FieldDescription>
									</FieldContent>
								</Field>
							</Item>
						</ItemGroup>
					</Section>

					<Section
						title="Required environment variables"
						about="Detected from selected MCP servers and automations — names only, importers provide their own values."
						data-find="agent-export-env"
					>
						{requiredEnv.length > 0 ? (
							<div className="flex flex-wrap gap-1.5">
								{requiredEnv.map((envName) => (
									<Badge key={envName} variant="secondary" className="font-mono">
										{envName}
									</Badge>
								))}
							</div>
						) : (
							<p className="text-sm text-muted-foreground">None referenced by the current selection.</p>
						)}
					</Section>
				</CollapsibleContent>
			</Collapsible>

			<Alert>
				<ShieldIcon />
				<AlertDescription>
					<span className="font-mono">.env</span>, <span className="font-mono">USER.md</span>, chats, and auth tokens are never exported. Every included file is scanned for secrets before packaging.
				</AlertDescription>
			</Alert>
		</>
	);
}

/** Standalone wrapper kept for Storybook and direct mounts of the unified Import / Browse view. */
export function ImportAgentTab({ imported }: { imported: (id: string) => void }) {
	return <ImportBrowseAgentsContent onOpenAgent={imported} />;
}

function Agents() {
	const s = useModel(store);
	// Which agent's page is open is the app's to say: the side bar and an agent's card open one too.
	const open = s.settingsAgent;
	const setOpen = (id?: string) => s.setSettingsPlace(s.settingsSection, id);
	// The dialog that makes one is the app's (App.tsx), the same one the side bar's agent picker opens.
	const setAdding = (on: boolean) => ((s.newAgent = on), s.touch());
	const catalogs = useLoad(() => api.catalogs().then((r) => r.catalogs), [LISTS.v]);
	const catalogCount = countCatalogEntries(catalogs.data);
	const [tab, setTab] = useSettingsTab(
		"agents",
		s.settingsSection === "instructions" ? "shared" : "list",
		["list", "shared", "import", "catalogs"],
		s.settingsFind?.tab ?? (s.settingsSection === "instructions" ? "shared" : undefined),
	);
	if (open && s.agents.some((a) => a.id === open)) return <AgentPage key={open} id={open} back={s.agentSettings() ? undefined : () => setOpen(undefined)} />;
	return (
		<Page
			title="Agents"
			actions={
				<Button variant="outline" data-action="new-agent" onClick={() => setAdding(true)}>
					<PlusIcon data-icon="inline-start" />
					New agent
				</Button>
			}
		>
			<PageTabs
				value={tab}
				onChange={setTab}
				tabs={[
					{ id: "list", label: "Agents", count: s.agents.length },
					{ id: "shared", label: "Shared instructions" },
					{ id: "import", label: "Import" },
					{ id: "catalogs", label: "Catalogs", count: catalogCount },
				]}
			>
				<PageTabPanel value="list">
					<Section title="Your agents" flush>
						<ItemGroup className={FLUSH_LIST}>
							{s.agents.map((a, idx) => (
								<Fragment key={a.id}>
									{idx > 0 ? <ItemSeparator className="my-0" /> : null}
									<SettingsItem
										variant="default"
										render={<button type="button" />}
										onClick={() => setOpen(a.id)}
										media={<AgentAvatar agent={a} />}
										title={<>
											{agentName(a.id)}
											{/* Said as on the agent's card: what makes it the main agent, not a word the owner has to look up. */}
											{a.main ? <Badge variant="secondary">administers pine</Badge> : null}
											{/* A mode is a fact, gray like the mode everywhere else; only bypass, where nothing asks, is marked. */}
											<Badge variant={a.mode === "bypass" ? "destructive" : "secondary"}>{a.mode}</Badge>
											{a.notify === false ? <Badge variant="outline">muted</Badge> : null}
										</>}
										description={a.description || "No description yet"}
										actions={<ChevronRightIcon className="size-4 text-muted-foreground" />}
									>
										<ItemDescription className="truncate"><span className="font-mono text-xs">{[a.model || "no model yet", `reasoning ${a.thinking}`, tilde(a.workspace)].join(" · ")}</span></ItemDescription>
									</SettingsItem>
								</Fragment>
							))}
						</ItemGroup>
					</Section>
					{s.peerAgents.length > 0 ? (
						<div className="flex items-center justify-between px-1 pt-2 text-xs text-muted-foreground">
							<span>
								{s.peerAgents.length} remote agent{s.peerAgents.length === 1 ? "" : "s"} reachable via paired peers.
							</span>
							<Button variant="link" size="sm" className="h-auto p-0 text-xs" onClick={() => s.openSettings("pair")}>
								Manage in Pair →
							</Button>
						</div>
					) : null}
				</PageTabPanel>
				<PageTabPanel value="shared">
					<SharedInstructions />
				</PageTabPanel>
				<PageTabPanel value="import">
					<ImportAgentTab imported={(id) => setOpen(id)} />
				</PageTabPanel>
				<PageTabPanel value="catalogs">
					<CatalogsTab catalogsState={catalogs} onOpenAgent={(id) => setOpen(id)} />
				</PageTabPanel>
			</PageTabs>
		</Page>
	);
}

// ---- storage ----------------------------------------------------------------------------------------

const CLEARABLE = [
	{ what: "designs", label: "Designs", field: "designs", about: "Saved design workspaces in agents/<agent>/designs. Clearing this deletes all design workspaces for this agent." },
	{ what: "caches", label: "Caches", field: "caches", about: "Saved downloads (caches) that can always be downloaded again. The agent will grab anything it needs next time." },
	{ what: "scratch", label: "Temp files", field: "scratch", about: "Temporary files in the agent's scratch folder. Output from background commands that are still running won't be touched." },
	{ what: "trash", label: "Trash", field: "trash", about: "Files moved to pine's trash (~/.pine/trash/<agent>) during cleanup. Clearing this deletes them for good." },
] as const;

/**
 * What pine keeps on disk and how much room it takes, per agent and for pine itself, what waits in
 * pine's trash, and the worktrees no conversation works in any more. What goes by itself is set
 * elsewhere (General > Cleanup, an agent's page); here the owner looks, inspects or restores trashed
 * files, has pine tidy now, and empties a place that holds nothing an agent relies on.
 */
function StoragePage() {
	const s = useModel(store);
	const storage = useLoad(() => api.storage());
	const settings = useLoad(() => api.settings());
	const trash = useLoad(() => api.trash());
	const [tab, setTab] = useSettingsTab("storage", "usage", ["usage", "trash", "cleanup"], s.settingsFind?.tab);
	const [busy, setBusy] = useState(false);
	const [clearing, setClearing] = useState<{ agent: string; what: (typeof CLEARABLE)[number] }>();
	const [discarding, setDiscarding] = useState<StorageReport["orphans"][number]>();
	const [discardingAll, setDiscardingAll] = useState(false);
	const [settling, setSettling] = useState<"all" | string>();
	const st = storage.data;
	const orphans = st?.orphans ?? [];
	const orphanBytes = orphans.reduce((n, o) => n + o.bytes, 0);
	const worktreeBusy = busy || Boolean(settling);
	const reloadAll = () => {
		storage.reload();
		trash.reload();
	};
	const tidy = async () => {
		setBusy(true);
		const done = await store.attempt(() => api.tidy());
		setBusy(false);
		if (!done) return;
		store.flash(tidySummary(done) ?? "Nothing to clean up.", "good", 4000);
		reloadAll();
	};
	const review = async () => {
		setBusy(true);
		const done = await store.attempt(() => api.reviewWorkspaces());
		setBusy(false);
		if (done) store.flash(done.started ? "The main agent is reviewing the workspaces with each agent." : "Nothing to review: no workspace has files old enough.", "good", 5000);
	};
	const clear = async () => {
		if (!clearing) return;
		const done = await store.attempt(() => api.clearStorage(clearing.agent, clearing.what.what));
		if (done) store.flash(`Cleared ${sizeText(done.freed)}.`, "good", 3500);
		reloadAll();
	};
	const settle = async (o: StorageReport["orphans"][number], how: "fold" | "discard") => {
		setSettling(o.path);
		try {
			const done = await store.attempt(() => api.removeOrphan(o.path, how));
			if (done) store.flash(how === "discard" ? `Discarded ${o.branch}.` : done.branch ? `Folded. Its work is on the branch ${done.branch}.` : "Folded. It held nothing.", "good", 5000);
			storage.reload();
		} finally {
			setSettling(undefined);
		}
	};
	const discardAll = async () => {
		if (!orphans.length) return;
		setSettling("all");
		let removed = 0;
		let freed = 0;
		const failed: string[] = [];
		try {
			for (const o of orphans) {
				try {
					await api.removeOrphan(o.path, "discard");
					removed++;
					freed += o.bytes;
				} catch (e) {
					failed.push(`${o.branch}: ${errText(e)}`);
				}
			}
			if (failed.length === 0) {
				store.flash(`Discarded all ${plural(removed, "abandoned worktree")} (${sizeText(freed)}).`, "good", 5000);
			} else if (removed > 0) {
				store.flash(`Discarded ${plural(removed, "worktree")} (${sizeText(freed)}); ${failed.length} failed (${failed[0]}).`, "warn", 7000);
			} else {
				store.flash(failed[0] ?? "Could not discard abandoned worktrees.", "bad", 7000);
			}
			storage.reload();
		} finally {
			setSettling(undefined);
		}
	};
	const total = (a: StorageReport["agents"][number]) => a.conversations + a.runs + a.workspace + a.designs + a.trash + a.scratch + a.caches + a.home;
	const own = [
		["Database", st?.pine.database, "Saved events, tasks, and shared data that agents pass around."],
		["Log", st?.pine.log, "Pine's behind-the-scenes activity log."],
		["Pictures from tools", st?.pine.media, "Screenshots and images from tools, kept as long as the event log."],
		["Image thumbnails", st?.pine.thumbs, "Cached resized image thumbnails for faster loading (capped at 128 MB)."],
		["Undo history", st?.pine.snapshots, "Saved backups of your folders so /undo can roll changes back."],
		["Received files", st?.pine.sources, "Files sent in through your sources, like email attachments, photos, and uploads."],
		["Shared links", st?.pine.shares, "Active read-only conversation share links and paired guest browsers."],
	] as const;

	const cleanupList = (settings.data ?? []).filter((x) => x.key.startsWith("cleanup."));
	const byKey = new Map(cleanupList.map((x) => [x.key, x]));
	const pick = (keys: string[]) => keys.map((k) => byKey.get(k)).filter((x): x is Setting => Boolean(x));
	const workspaceKeys = ["cleanup.tidy", "cleanup.idleDays", "cleanup.designDays", "cleanup.trashDays", "cleanup.reviewDays"];
	const historyKeys = ["cleanup.conversationDays", "cleanup.archiveDays", "cleanup.ephemeralDays", "cleanup.runDays", "cleanup.worktreeDays"];
	const seen = new Set([...workspaceKeys, ...historyKeys]);
	const workspaceCleanup = pick(workspaceKeys);
	const historyCleanup = pick(historyKeys);
	const cacheCleanup = cleanupList.filter((x) => !seen.has(x.key));

	return (
		<Page
			title="Storage"
			actions={<>
				<Button variant="outline" disabled={busy} data-action="review" onClick={() => void review()}>Review workspaces</Button>
				<Button variant="outline" disabled={busy} data-action="tidy" onClick={() => void tidy()}>{busy ? <Spinner data-icon="inline-start" /> : null}Tidy now</Button>
			</>}
		>
			<PageTabs
				value={tab}
				onChange={setTab}
				tabs={[
					{ id: "usage", label: "Disk usage" },
					{ id: "trash", label: "Trash", count: trash.data?.items.length },
					{ id: "cleanup", label: "Cleanup rules" },
				]}
			>
				<PageTabPanel value="usage">
					<Section
						title="Agents"
						data-find="storage-agents"
						about={st ? `${sizeText(st.total)} used in total. Clicking "Review workspaces" asks the main agent to check each agent's folder and find old files that can be tidied up.` : undefined}
						flush={Boolean(st || !storage.error)}
					>
						{st ? (
							<ItemGroup className={FLUSH_LIST}>
								{/* The largest first: that is what the page is opened for. */}
								{[...st.agents].sort((x, y) => total(y) - total(x)).map((a, idx) => {
									const can = CLEARABLE.filter((c) => a[c.field] > 0);
									// Only what holds something is named: a row of "empty" says nothing.
									const parts = ([["Conversations", a.conversations], ["sub-agent history", a.runs], ["workspace", a.workspace], ["designs", a.designs], ["temp files", a.scratch], ["caches", a.caches], ["trash", a.trash], ["other files in the agent's home", a.home]] as const).filter(([, n]) => n > 0).map(([name, n]) => `${name} ${sizeText(n)}`);
									const said = parts.join(" · ");
									return (
										<Fragment key={a.id}>
											{idx > 0 ? <ItemSeparator className="my-0" /> : null}
											<SettingsItem
												variant="default"
												data-storage-agent={a.id}
												title={<>{agentName(a.id)}<Badge variant="secondary">{sizeText(total(a))}</Badge></>}
												description={said ? `${said[0].toUpperCase()}${said.slice(1)}` : "Nothing stored yet."}
												actions={
													can.length ? (
														<DropdownMenu>
															<DropdownMenuTrigger render={<Button variant="ghost" size="sm" />}>
																Clear
																<ChevronDownIcon data-icon="inline-end" />
															</DropdownMenuTrigger>
															<DropdownMenuContent align="end">
																<DropdownMenuGroup>
																	{can.map((c) => (
																		<DropdownMenuItem key={c.what} onClick={() => setClearing({ agent: a.id, what: c })}>{c.label} ({sizeText(a[c.field])})…</DropdownMenuItem>
																	))}
																</DropdownMenuGroup>
															</DropdownMenuContent>
														</DropdownMenu>
													) : undefined
												}
											/>
										</Fragment>
									);
								})}
							</ItemGroup>
						) : storage.error ? (
							<Failed error={storage.error} />
						) : (
							<SettingsItemsSkeleton count={Math.max(1, s.agents.length)} />
						)}
					</Section>
					<Section title="pine itself" data-find="storage-pine" flush={Boolean(st || !storage.error)}>
						{st ? (
							<ItemGroup className={FLUSH_LIST}>
								{own.map(([title, bytes, about], idx) => (
									<Fragment key={title}>
										{idx > 0 ? <ItemSeparator className="my-0" /> : null}
										<SettingsItem variant="default" title={title} description={about} actions={<span className="text-muted-foreground tabular-nums">{sizeText(bytes ?? 0)}</span>} />
									</Fragment>
								))}
							</ItemGroup>
						) : storage.error ? null : (
							<SettingsItemsSkeleton count={own.length} />
						)}
					</Section>
					{orphans.length ? (
						<Section
							title="Abandoned worktrees"
							data-find="storage-worktrees"
							about="Leftover project copies (git worktrees) whose chats were deleted while they still had unsaved or unmerged changes. Fold saves the work to its git branch and removes the folder; Discard deletes both for good."
							actions={
								orphans.length > 1 ? (
									<Button
										variant="destructive"
										size="sm"
										data-action="worktrees-discard-all"
										disabled={worktreeBusy}
										onClick={() => setDiscardingAll(true)}
									>
										{settling === "all" ? <Spinner data-icon="inline-start" /> : <Trash2Icon data-icon="inline-start" />}
										{settling === "all" ? "Discarding…" : "Discard all…"}
									</Button>
								) : undefined
							}
							flush
						>
							<ItemGroup className={FLUSH_LIST}>
								{orphans.map((o, idx) => (
									<Fragment key={o.path}>
										{idx > 0 ? <ItemSeparator className="my-0" /> : null}
										<SettingsItem
											variant="default"
											media={<GitBranchIcon />}
											mediaVariant="icon"
											title={<><span className="font-mono">{o.branch}</span><Badge variant="secondary">{sizeText(o.bytes)}</Badge></>}
											description={<span className="font-mono">{tilde(o.path)}</span>}
											actions={<>
												<Button variant="outline" size="sm" disabled={worktreeBusy} onClick={() => void settle(o, "fold")}>Fold</Button>
												<Button variant="ghost" size="sm" disabled={worktreeBusy} onClick={() => setDiscarding(o)}>Discard…</Button>
											</>}
										/>
									</Fragment>
								))}
							</ItemGroup>
						</Section>
					) : null}
				</PageTabPanel>

				<PageTabPanel value="trash">
					<TrashSection data={trash.data} error={trash.error} onChanged={reloadAll} />
				</PageTabPanel>

				<PageTabPanel value="cleanup">
					{settings.error ? (
						<Failed error={settings.error} />
					) : !settings.data ? (
						<SettingsGroupSkeleton rows={5} />
					) : (
						<>
							{workspaceCleanup.length ? (
								<Section title="Workspace tidying" data-find="storage-cleanup" about="How Pine tidies up unused files in your agents' workspaces. You can set different rules for any agent on its Cleanup tab.">
									<SettingsRows>
										{workspaceCleanup.map((x) => <SettingRow key={x.key} s={x} reload={settings.reload} />)}
									</SettingsRows>
								</Section>
							) : null}
							{historyCleanup.length ? (
								<Section title="Conversations & runs" about="How long Pine keeps old chats, helper sub-agent logs, and leftover project copies (worktrees).">
									<SettingsRows>
										{historyCleanup.map((x) => <SettingRow key={x.key} s={x} reload={settings.reload} />)}
									</SettingsRows>
								</Section>
							) : null}
							{cacheCleanup.length ? (
								<Section title="Temp files, caches & logs" about="How long to keep temporary files, saved downloads (caches), received files, and logs before clearing them out.">
									<SettingsRows>
										{cacheCleanup.map((x) => <SettingRow key={x.key} s={x} reload={settings.reload} />)}
									</SettingsRows>
								</Section>
							) : null}
						</>
					)}
				</PageTabPanel>
			</PageTabs>
			<ConfirmDialog
				open={Boolean(clearing)}
				onOpenChange={(now) => now || setClearing(undefined)}
				title={`Clear ${clearing?.what.label.toLowerCase()} for ${agentName(clearing?.agent ?? "")}?`}
				description={clearing?.what.about}
				confirmLabel="Clear"
				onConfirm={clear}
			/>
			<ConfirmDialog
				open={Boolean(discarding)}
				onOpenChange={(now) => now || setDiscarding(undefined)}
				title={`Discard ${discarding?.branch}?`}
				description="This deletes the folder and its git branch, including any unmerged work. You can't undo this."
				confirmLabel="Discard"
				onConfirm={() => discarding && settle(discarding, "discard")}
			/>
			<ConfirmDialog
				open={discardingAll}
				onOpenChange={setDiscardingAll}
				title={`Discard all ${plural(orphans.length, "abandoned worktree")}?`}
				description={`This deletes all ${plural(orphans.length, "folder")} (${sizeText(orphanBytes)}) and their git branches, including any unmerged work. You can't undo this.`}
				confirmLabel="Discard all"
				confirmAction="confirm-discard-all-worktrees"
				onConfirm={() => void discardAll()}
			/>
		</Page>
	);
}

// ---- models -----------------------------------------------------------------------------------------

/**
 * pi's sign-in, shown step by step: a page to open, a code to type there, or a key to paste here. It is the
 * content of a stock Dialog, which unmounts it when it closes: a sign-in that is not done then is cancelled.
 */
function SignIn({ provider, type, reload }: { provider: string; type?: "api_key" | "oauth"; reload: () => void }) {
	const [run, setRun] = useState<SignInRun>();
	const [answer, setAnswer] = useState("");
	const field = useId();
	useEffect(() => {
		// A dialog closed before the sign-in is done cancels it (`end`).
		const started = new SignInRun(provider, type);
		setRun(started);
		return () => started.end();
	}, [provider, type]);
	useModel(run ?? IDLE);
	const state = run?.state;
	const error = run?.error;
	const send = async (text: string) => {
		setAnswer("");
		await run?.answer(text);
	};
	const q = state?.question;
	return (
		<>
			<DialogHeader>
				<DialogTitle>Sign in to {provider}</DialogTitle>
			</DialogHeader>
			<ScrollArea className="-mx-4 flex min-h-0 min-w-0 flex-1 flex-col wrap-break-word *:data-[slot=scroll-area-viewport]:scroll-fade">
				<ScrollContent className="flex flex-col gap-3 px-4 select-text">
					{error || state?.error ? <Alert id={`${field}-error`} variant="destructive"><TriangleAlertIcon /><AlertDescription>{error ?? state?.error}</AlertDescription></Alert> : null}
					{state?.lines.length ? <Printed sm text={state.lines.join("\n")} /> : null}
					{state?.url && !state.done ? <div className="flex flex-wrap items-center gap-2 wrap-anywhere"><Button variant="outline" onClick={() => void bridge.open(state.url!)}><ExternalLinkIcon data-icon="inline-start" />Open the sign-in page again</Button>{state.code ? <span>Code: <code className="cursor-auto font-semibold">{state.code}</code></span> : null}</div> : null}
					{q && !state?.done ? (
						q.options?.length ? (
							<FieldSet>
								<FieldLegend variant="label">{q.message}</FieldLegend>
								<ItemGroup>
									{q.options.map((o) => (
										<SettingsItem key={o.id} render={<button type="button" />} onClick={() => void send(o.id)} title={o.label} description={o.description || undefined} />
									))}
								</ItemGroup>
							</FieldSet>
						) : (
							<Field data-invalid={error ? true : undefined}>
								<FieldLabel htmlFor={`${field}-answer`}>{q.message}</FieldLabel>
								<InputGroup>
									<InputGroupInput id={`${field}-answer`} autoFocus className="font-mono" type={q.secret ? "password" : "text"} autoComplete="off" spellCheck={false} aria-invalid={error ? true : undefined} aria-describedby={error ? `${field}-error` : undefined} value={answer} onChange={(e) => setAnswer(e.target.value)} onKeyDown={(e) => e.key === "Enter" && answer.trim() && void send(answer.trim())} />
									<InputGroupAddon align="inline-end">
										<InputGroupButton variant="default" data-action="submit" disabled={!answer.trim()} onClick={() => void send(answer.trim())}>Continue</InputGroupButton>
									</InputGroupAddon>
								</InputGroup>
								{q.secret ? <FieldDescription>What you type stays hidden. Pine saves it in auth.json inside Pine's home folder, where no agent can read it.</FieldDescription> : null}
							</Field>
						)
					) : !state?.done && !state?.error && !error ? (
						<div className="flex items-start gap-2 text-muted-foreground"><Pulse label="Loading" className="translate-y-1.5" /> {state?.url ? "Waiting for you to sign in in the browser…" : "Starting…"}</div>
					) : null}
					{state?.done && !state.error ? (
						<Alert data-tone="good">
							<CheckIcon />
							<AlertDescription className="min-w-0 wrap-anywhere">{state.models?.length ? `${plural(state.models.length, "model")} available, for example ${state.models.slice(0, 4).join(", ")}.` : "Signed in."}</AlertDescription>
						</Alert>
					) : null}
					{/* Where the agents' model could not answer, pine took one of the new ones (src/owner.ts, settleModel), and says so; else the choice is offered here, where they were just made available. */}
					{state?.done && !state.error && state.chosen ? <div className="flex flex-wrap items-center gap-2 wrap-anywhere"><span>Your agents now run on <b className="font-mono">{state.chosen}</b>.</span><DialogClose render={<Button variant="outline" data-action="choose-model" />} onClick={() => void store.chooseDefaultModel(state.models).then(reload)}>Another one…</DialogClose></div> : null}
					{state?.done && !state.error && !state.chosen && state.models?.length ? <div className="flex flex-wrap items-center gap-2"><DialogClose render={<Button variant="outline" data-action="choose-model" className="h-auto min-h-8 max-w-full whitespace-normal" />} onClick={() => void store.chooseDefaultModel(state.models).then(reload)}>Choose the model your agents run on…</DialogClose><span className="text-muted-foreground">Or do it later with Change on the Models page.</span></div> : null}
				</ScrollContent>
			</ScrollArea>
			<DialogFooter><DialogClose render={<Button variant={state?.done ? "default" : "outline"} />}>{state?.done ? "Done" : "Cancel"}</DialogClose></DialogFooter>
		</>
	);
}

/** Open dialogs after the menu releases focus, so Cancel returns to More rather than a vanished menu item. */
function ModelMenu({ name, children }: { name: string; children: (afterClose: (open: () => void) => void) => ReactNode }) {
	const trigger = useRef<HTMLButtonElement>(null);
	const pending = useRef<(() => void) | null>(null);
	return (
		<DropdownMenu onOpenChangeComplete={(open) => {
			if (open || !pending.current) return;
			const show = pending.current;
			pending.current = null;
			trigger.current?.focus({ preventScroll: true });
			show();
		}}>
			<DropdownMenuTrigger ref={trigger} render={<Button variant="ghost" size="icon-sm" aria-label={`More options for ${name}`} />}><EllipsisIcon /></DropdownMenuTrigger>
			<DropdownMenuContent align="end" className="w-auto max-w-(--available-width)">
				<DropdownMenuGroup>{children((show) => { pending.current = show; })}</DropdownMenuGroup>
			</DropdownMenuContent>
		</DropdownMenu>
	);
}

// Providers and local servers share three detail columns and a 112px action column.
const MODEL_DETAILS = "grid min-w-0 flex-1 grid-cols-1 items-center gap-0.5 @lg/models:grid-cols-3 @lg/models:gap-3";
const MODEL_ACTIONS = "flex shrink-0 items-center justify-end gap-2 @lg/models:w-28";

/** How many models a closed row has, and how many of them pickers show. */
const shownText = (total: number, models: readonly string[], hidden: Set<string>) => {
	const shown = total - models.filter((m) => hidden.has(m)).length;
	return shown === total ? plural(total, "model") : `${shown} of ${plural(total, "model")} shown`;
};

/** Checked means the model stays in pickers. One change writes `providers.hiddenModels`. */
function showModels(models: readonly string[], hidden: Set<string>, shown: boolean, reload: () => void) {
	const next = new Set(hidden);
	for (const model of models) {
		if (shown) next.delete(model);
		else next.add(model);
	}
	const value = next.size ? [...next].sort().join(", ") : "none";
	void store.attempt(() => api.setSetting("providers.hiddenModels", value)).then((r) => r && reload());
}

function ModelShownBox({ model, shown, reload, children }: { model: string; shown: boolean; reload: () => void; children: ReactNode }) {
	const box = useId();
	return (
		<Field orientation="horizontal" className="min-w-0">
			<Checkbox
				id={box}
				checked={shown}
				data-action={shown ? "hide-model" : "show-model"}
				onCheckedChange={(on) => void store.attempt(() => api.setModelHidden(model, on !== true)).then((r) => r && reload())}
			/>
			<FieldLabel htmlFor={box} className="min-w-0 font-normal">{children}</FieldLabel>
		</Field>
	);
}

/** One checkbox for every model in the section: checked when they are all shown. */
function ShowAllModels({ models, hidden, label = "Show all", reload }: { models: readonly string[]; hidden: Set<string>; label?: string; reload: () => void }) {
	const box = useId();
	if (!models.length) return null;
	const all = models.every((m) => !hidden.has(m));
	return (
		<Field orientation="horizontal" className="px-6 py-1">
			<Checkbox id={box} checked={all} onCheckedChange={(on) => showModels(models, hidden, on === true, reload)} />
			<FieldLabel htmlFor={box} className="font-normal">{label}</FieldLabel>
		</Field>
	);
}

/** Models of one provider or program. A check keeps that model in the chat picker. */
function ModelVisibilityList({ models, hidden, fallback, reload }: { models: string[]; hidden: Set<string>; fallback?: string; reload: () => void }) {
	const [query, setQuery] = useState("");
	const q = query.trim().toLowerCase();
	const listed = q ? models.filter((m) => m.toLowerCase().includes(q)) : models;
	return (
		<div className="flex flex-col gap-1 pb-2">
			{models.length > 8 ? (
				<div className="px-6 pb-1">
					<InputGroup>
						<InputGroupInput aria-label="Search models" placeholder="Search models" value={query} onChange={(e) => setQuery(e.target.value)} />
						<InputGroupAddon><SearchIcon /></InputGroupAddon>
					</InputGroup>
				</div>
			) : null}
			<ShowAllModels models={listed} hidden={hidden} label={q ? "Show all matching" : undefined} reload={reload} />
			<ItemGroup className={FLUSH_LIST}>
				{listed.length ? listed.map((ref) => {
					const id = ref.slice(ref.indexOf("/") + 1);
					const shown = !hidden.has(ref);
					return (
						<Fragment key={ref}>
							<ItemSeparator className="my-0" />
							<SettingsItem
								variant="default"
								data-model={ref}
								data-hidden={shown ? undefined : "true"}
								className="pr-0 pl-6"
								contentClassName="basis-full @lg/models:basis-0"
								title={<ModelShownBox model={ref} shown={shown} reload={reload}>
									<ModelIcon model={ref} className="size-4 shrink-0" />
									<span className="font-mono wrap-anywhere">{id}</span>
									{ref === fallback ? <Badge variant="secondary">default</Badge> : null}
								</ModelShownBox>}
							/>
						</Fragment>
					);
				}) : (
					<>
						<ItemSeparator className="my-0" />
						<div className="px-4 py-3 text-sm text-muted-foreground">{q ? "No matching models." : "No models."}</div>
					</>
				)}
			</ItemGroup>
		</div>
	);
}

/** One provider: whether you are signed in, whether it is hidden from pickers, and the way in (a sign-in in the browser, or an API key). */
function ProviderRow({ p, models, hiddenModels, fallback, reload }: { p: Provider; models: string[]; hiddenModels: Set<string>; fallback?: string; reload: () => void }) {
	const [dialog, setDialog] = useState<"key" | "logout">();
	const name = providerName(p);
	const about = !p.signedIn && providerAbout(p);
	const key = p.apiKey !== false;
	const connect = !p.signedIn && (p.oauth || key);
	const account = SUBSCRIPTIONS[p.id] ? "Subscription" : "Account";
	const method = p.oauth ? (key ? `${account} or API key` : account) : key ? "API key" : "No sign-in method available.";
	const visibility = p.hidden ? "Show" : "Hide";
	const action = p.hidden ? "show-provider" : "hide-provider";
	const [open, setOpen] = useState(false);
	const toggleHidden = () =>
		void store.attempt(() => api.setProviderHidden(p.id, !p.hidden)).then((r) => {
			if (!r) return;
			store.flash(p.hidden ? `Showing ${name} in model pickers.` : `Hidden ${name} from model pickers.`, "good", 3000);
			reload();
		});
	const row = (
		<div className="flex min-h-13 items-center gap-3 py-2.5 @lg/models:py-1.5">
			{p.signedIn ? (
				<CollapsibleTrigger data-action="toggle-provider" data-action-row="" className={cn(MODEL_DETAILS, "group rounded-md py-1 text-left")}>
					<span className="flex min-w-0 items-center gap-2">
						<ChevronRightIcon className="size-3.5 shrink-0 text-muted-foreground group-data-panel-open:rotate-90" />
						<ModelIcon provider={p.id} className="size-4 shrink-0" />
						<span className="flex min-w-0 flex-wrap items-center gap-1.5">
							<span className="font-medium wrap-anywhere">{name}</span>
							{p.hidden ? <span className="inline-flex items-center gap-1 text-xs text-muted-foreground"><EyeOffIcon className="size-3.5 shrink-0" />Hidden</span> : null}
						</span>
					</span>
					<span className="text-[13px] text-muted-foreground tabular-nums">{shownText(p.models, models, hiddenModels)}</span>
					<span className="flex items-center gap-1.5 text-[13px] text-add"><CheckIcon className="size-3.5 shrink-0" />Signed in</span>
				</CollapsibleTrigger>
			) : (
			<div className={MODEL_DETAILS}>
				<div className="flex min-w-0 items-center gap-2">
					<ModelIcon provider={p.id} className="size-4 shrink-0" />
					<div className="flex min-w-0 flex-wrap items-center gap-1.5">
						<span className="font-medium wrap-anywhere">{name}</span>
						{p.hidden ? <span className="inline-flex items-center gap-1 text-xs text-muted-foreground"><EyeOffIcon className="size-3.5 shrink-0" />Hidden</span> : null}
					</div>
				</div>
				<span className="text-[13px] text-muted-foreground tabular-nums">{method}</span>
			</div>
			)}
			<div className={MODEL_ACTIONS}>
				{connect ? (
					<Dialog onOpenChange={(open) => open || reload()}>
						<DialogTrigger render={<Button variant="outline" size="sm" className="min-w-19" data-create={p.oauth ? undefined : ""} data-action={p.oauth ? undefined : "api-key"} />}>{p.oauth ? "Sign in" : "Add key"}</DialogTrigger>
						<DialogContent className="sm:max-w-xl"><SignIn provider={p.id} type={p.oauth ? "oauth" : "api_key"} reload={reload} /></DialogContent>
					</Dialog>
				) : (
					<Button variant="outline" size="sm" className="min-w-19" data-action={action} onClick={toggleHidden}>{visibility}</Button>
				)}
				{connect || p.signedIn ? (
					<ModelMenu name={name}>{(afterClose) => <>
						{about ? <DropdownMenuLabel className="max-w-60 whitespace-normal wrap-anywhere">{about}</DropdownMenuLabel> : null}
						{key && (p.signedIn || p.oauth) ? <DropdownMenuItem data-action="api-key" onClick={() => afterClose(() => setDialog("key"))}>{p.signedIn ? "New API key" : "Add key"}</DropdownMenuItem> : null}
						{connect ? <DropdownMenuItem data-action={action} onClick={toggleHidden}>{visibility}</DropdownMenuItem> : null}
						{p.signedIn ? <DropdownMenuItem variant="destructive" data-action="sign-out" onClick={() => afterClose(() => setDialog("logout"))}>Sign out</DropdownMenuItem> : null}
					</>}</ModelMenu>
				) : null}
				<Dialog open={dialog === "key"} onOpenChange={(open) => { if (!open) { setDialog(undefined); reload(); } }}>
					<DialogContent className="sm:max-w-xl"><SignIn provider={p.id} type="api_key" reload={reload} /></DialogContent>
				</Dialog>
				<ConfirmDialog open={dialog === "logout"} onOpenChange={(next) => { if (!next) setDialog(undefined); }} title={`Sign out of ${name}?`} confirmLabel="Sign out" onConfirm={() => store.attempt(() => api.logout(p.id)).then((r) => r && reload())} />
			</div>
		</div>
	);
	if (!p.signedIn) return <div role="listitem" data-provider={p.id} data-hidden={p.hidden ? "true" : undefined}>{row}</div>;
	return (
		<Collapsible role="listitem" open={open} onOpenChange={setOpen} data-provider={p.id} data-hidden={p.hidden ? "true" : undefined} data-find={`provider:${p.id}`}>
			{row}
			<CollapsibleContent>
				<ModelVisibilityList models={models} hidden={hiddenModels} fallback={fallback} reload={reload} />
			</CollapsibleContent>
		</Collapsible>
	);
}

/** The content of a stock Dialog: auto-detected local servers (Ping, Ollama, LM Studio, llama.cpp) or a custom address. */
function NewModelServer({ existing, taken, made }: { existing: ModelServer[]; taken: string[]; made: () => void }) {
	const [f, setF] = useState({ name: "", url: "", key: "", context: "" });
	const [locked, setLocked] = useState(false);
	const [busy, setBusy] = useState(false);
	const [connectingId, setConnectingId] = useState<string | undefined>();
	const [found, setFound] = useState<LocalServer[] | undefined>();
	const [scanError, setScanError] = useState<string | undefined>();
	const [scanning, setScanning] = useState(false);
	const field = useId();
	const scan = async () => {
		setScanning(true);
		setScanError(undefined);
		try {
			const res = await api.localServers();
			setFound(Array.isArray(res.found) ? res.found : []);
		} catch (e) {
			setFound([]);
			setScanError(errText(e));
		}
		setScanning(false);
	};
	useEffect(() => {
		void scan();
	}, []);
	const pickName = (base: string) => {
		const used = new Set(taken);
		let name = base;
		for (let n = 2; used.has(name); n++) name = `${base}-${n}`;
		return name;
	};
	const hostOf = (url: string) => {
		try {
			return new URL(url).host;
		} catch {
			return url;
		}
	};
	const detected = found ?? [];
	const connectFound = async (s: LocalServer) => {
		const name = pickName(s.id);
		if (s.locked) {
			setF((cur) => ({ ...cur, name, url: s.url }));
			setLocked(true);
			return;
		}
		setBusy(true);
		setConnectingId(s.id);
		try {
			const done = await api.addModelServer({ name, url: s.url });
			store.flash(`Connected ${name} with ${done.models.join(", ")}.${done.chosen ? ` Your agents now use ${done.chosen}.` : ""}`, "good");
			made();
		} catch (e: any) {
			if (e?.data?.locked) {
				setF((cur) => ({ ...cur, name, url: s.url }));
				setLocked(true);
			} else if (e?.data?.unsized) {
				setF((cur) => ({ ...cur, name, url: s.url }));
			}
			store.flash(errText(e), "bad");
		}
		setBusy(false);
		setConnectingId(undefined);
	};
	const add = async () => {
		setBusy(true);
		try {
			const done = await api.addModelServer({ name: f.name.trim(), url: f.url.trim(), key: f.key.trim() || undefined, context: Number(f.context) > 0 ? Number(f.context) : undefined });
			store.flash(`Connected ${f.name} with ${done.models.join(", ")}.${done.chosen ? ` Your agents now use ${done.chosen}.` : ""}`, "good");
			made();
		} catch (e: any) {
			if (e?.data?.locked) setLocked(true);
			store.flash(errText(e), "bad");
		}
		setBusy(false);
	};
	return (
		<>
			<DialogHeader>
				<DialogTitle>Connect a model server</DialogTitle>
				<DialogDescription>Connect a local AI server you run yourself, like Ping, LM Studio, Ollama, or llama.cpp.</DialogDescription>
			</DialogHeader>
			<ScrollArea className="-mx-4 flex max-h-[55vh] min-w-0 wrap-break-word min-h-0 flex-col *:data-[slot=scroll-area-viewport]:scroll-fade">
				<ScrollContent>
					<div className="flex flex-col gap-4 px-4 select-text">
						{scanning && !found ? (
							<div className="flex items-center gap-2 text-xs text-muted-foreground">
								<Spinner />
								<span>Looking for local servers on this computer…</span>
							</div>
						) : scanError ? (
							<div className="rounded-lg border px-3 py-2 text-xs text-muted-foreground">
								Could not scan local servers: {scanError}
							</div>
						) : detected.length ? (
							<div className="flex flex-col gap-2" data-detected-servers="true">
								<span className="text-xs font-medium text-muted-foreground">Found on this computer</span>
								<ItemGroup className={cn(FLUSH_LIST, "overflow-hidden rounded-lg border")}>
									{detected.map((s, idx) => {
										const sameUrls = existing.filter((e) => e.baseUrl === s.url);
										const alreadyConnected = sameUrls.some((e) => e.name === s.id || s.models.some((m) => e.models.some((em) => em.id === m)));
										const modelsText = s.models.length > 3 ? `${s.models.slice(0, 3).join(", ")} and ${s.models.length - 3} more` : s.models.join(", ");
										const desc = s.locked
											? `${hostOf(s.url)} · requires an API key`
											: `${hostOf(s.url)}${modelsText ? ` · ${modelsText}` : ""}`;
										return (
											<Fragment key={`${s.id}:${s.url}`}>
												{idx > 0 ? <ItemSeparator className="my-0" /> : null}
												<SettingsItem
													variant="default"
													data-local-server={s.id}
													media={<ServerIcon />}
													mediaVariant="icon"
													title={<>
														<span>{s.title}</span>
														{alreadyConnected ? <Badge variant="secondary">connected</Badge> : null}
													</>}
													description={desc}
													actions={
														alreadyConnected ? null : (
															<Button data-create="" size="sm" data-action={`connect-${s.id}`} disabled={busy} onClick={() => void connectFound(s)}>
																{connectingId === s.id ? <Spinner data-icon="inline-start" /> : null}
																Connect
															</Button>
														)
													}
												/>
											</Fragment>
										);
									})}
								</ItemGroup>
							</div>
						) : null}
						<FieldGroup>
							<Field>
								<FieldLabel htmlFor={`${field}-url`}>Address</FieldLabel>
								<Input id={`${field}-url`} autoFocus className="font-mono" placeholder="http://127.0.0.1:1234/v1" value={f.url} onChange={(e) => setF({ ...f, url: e.target.value })} />
								<FieldDescription>Ping: http://127.0.0.1:7464/v1. LM Studio: http://127.0.0.1:1234/v1. Ollama: http://127.0.0.1:11434/v1.</FieldDescription>
							</Field>
							<Field>
								<FieldLabel htmlFor={`${field}-name`}>Name</FieldLabel>
								<Input id={`${field}-name`} className="font-mono" placeholder="studio" value={f.name} onChange={(e) => setF({ ...f, name: e.target.value.toLowerCase() })} />
								<FieldDescription>Pick a short nickname. Its models will show up as {f.name.trim() || "studio"}/model.</FieldDescription>
							</Field>
							{locked || f.key ? (
								<Field>
									<FieldLabel htmlFor={`${field}-key`}>API key</FieldLabel>
									<Input id={`${field}-key`} className="font-mono" type="password" autoComplete="off" value={f.key} onChange={(e) => setF({ ...f, key: e.target.value })} />
									<FieldDescription>This server asks for an API key. Pine saves it in its .env file, where no agent can read it.</FieldDescription>
								</Field>
							) : null}
							<Field>
								<FieldLabel htmlFor={`${field}-context`}>Context size (tokens)</FieldLabel>
								<Input id={`${field}-context`} className="font-mono" placeholder="ask the server" value={f.context} onChange={(e) => setF({ ...f, context: e.target.value.replace(/\D/g, "") })} />
								<FieldDescription>Optional. Leave this blank and Pine will ask the server automatically. Only fill it in if the server doesn't report its limit.</FieldDescription>
							</Field>
						</FieldGroup>
					</div>
				</ScrollContent>
			</ScrollArea>
			<DialogFooter>
				<DialogClose render={<Button variant="outline" />}>Cancel</DialogClose>
				<Button data-create="" disabled={!f.name.trim() || !f.url.trim() || busy} onClick={() => void add()}>{busy && !connectingId ? <><Pulse label="Loading" data-icon="inline-start" />Asking the server…</> : "Connect"}</Button>
			</DialogFooter>
		</>
	);
}

/** How many runs a model may be given at a time, as the choices of a select: pine's own limit first. */
const RUNS = [1, 2, 3, 4, 6, 8, 12, 16];

/**
 * A model server of the owner's own: where it is, each of its models on a line of its own with what it can do,
 * who uses it, and for each model how many runs it takes at a time: pine's own limit unless it was given a number.
 * A model on one's own computer serves one or two requests at once, and one server's models are set up differently.
 */
function ModelServerCard({ server: x, inUse, fallback, hidden, hiddenModels, reload }: { server: ModelServer; inUse: string[]; fallback?: string; hidden?: boolean; hiddenModels: Set<string>; reload: () => void }) {
	const [open, setOpen] = useState(false);
	const [refreshing, setRefreshing] = useState(false);
	const [removing, setRemoving] = useState(false);
	const host = x.baseUrl.replace(/^https?:\/\//i, "").split("/")[0] || x.baseUrl;
	const runs = x.runs ?? 8;
	const refs = x.models.map((m) => `${x.name}/${m.id}`);
	const numbers = (own?: number) => [...new Set([...RUNS, ...(own ? [own] : [])])].sort((a, b) => a - b).map((n) => ({ value: String(n), label: `${n} at a time` }));
	const set = (v: string, model: string) => void store.attempt(() => api.limitModel(x.name, model, v === "default" ? null : Number(v))).then((r) => r && reload());
	const toggleHidden = () =>
		void store.attempt(() => api.setProviderHidden(x.name, !hidden)).then((r) => {
			if (!r) return;
			store.flash(hidden ? `Showing ${x.name} in model pickers.` : `Hidden ${x.name} from model pickers.`, "good", 3000);
			reload();
		});
	const refresh = async () => {
		setRefreshing(true);
		const res = await store.attempt(() => api.refreshModelServer(x.name));
		setRefreshing(false);
		if (!res) return;
		const changes: string[] = [];
		if (res.added.length) changes.push(`added ${res.added.join(", ")}`);
		if (res.removed.length) changes.push(`removed ${res.removed.join(", ")}`);
		store.flash(changes.length ? `Refreshed ${x.name}: ${changes.join("; ")}.` : `Refreshed ${x.name}: models are up to date.`, "good");
		reload();
	};
	return (
		<Collapsible role="listitem" open={open} onOpenChange={setOpen} data-find={`model-server:${x.name}`} data-server={x.name} data-hidden={hidden ? "true" : undefined}>
			<div className="flex min-h-13 items-center gap-3 py-1.5">
				<CollapsibleTrigger data-action="toggle-server" data-action-row="" className={cn(MODEL_DETAILS, "group rounded-md py-1 text-left @lg/models:py-2")}>
					<span className="flex min-w-0 items-start gap-2.5">
						<ChevronRightIcon className="size-3.5 shrink-0 translate-y-0.75 text-muted-foreground group-data-panel-open:rotate-90" />
						<ModelIcon provider={x.name} local className="size-4 shrink-0 translate-y-0.5" />
						<span className="flex min-w-0 flex-wrap items-center gap-1.5">
							<span className="font-medium wrap-anywhere">{x.name}</span>
							{hidden ? <span className="inline-flex items-center gap-1 text-xs text-muted-foreground"><EyeOffIcon className="size-3.5 shrink-0" />Hidden</span> : null}
						</span>
					</span>
					<code className="text-[13px] wrap-anywhere text-muted-foreground" title={x.baseUrl}>{host}</code>
					<span className="text-[13px] text-muted-foreground tabular-nums">{shownText(x.models.length, refs, hiddenModels)}</span>
				</CollapsibleTrigger>
				<div className={MODEL_ACTIONS}>
					<HoverTooltip>
						<TooltipTrigger render={<Button variant="ghost" size="icon-sm" aria-label={`Refresh ${x.name}`} data-action="refresh-server" disabled={refreshing} onClick={() => void refresh()} />}>
							{refreshing ? <Spinner /> : <RotateCwIcon />}
						</TooltipTrigger>
						<TooltipContent>Refresh</TooltipContent>
					</HoverTooltip>
					<ModelMenu name={x.name}>{(afterClose) => <>
						<DropdownMenuItem data-action={hidden ? "show-provider" : "hide-provider"} onClick={toggleHidden}>{hidden ? "Show" : "Hide"}</DropdownMenuItem>
						<DropdownMenuItem variant="destructive" onClick={() => afterClose(() => setRemoving(true))}>Remove server</DropdownMenuItem>
					</>}</ModelMenu>
					<ConfirmDialog
						open={removing}
						onOpenChange={setRemoving}
						title={`Remove the model server ${x.name}?`}
						confirmLabel="Remove"
						onConfirm={() => store.attempt(() => api.removeModelServer(x.name)).then((r) => r && (store.flash(`Removed ${x.name}.`), reload()))}
					/>
				</div>
			</div>
			<CollapsibleContent>
				<div className="flex flex-col gap-1 pb-3 pl-6 text-xs wrap-anywhere text-muted-foreground">
					<code>{x.baseUrl}</code>
					{inUse.length ? <span>Used by {inUse.join(", ")}.</span> : null}
				</div>
				<ShowAllModels models={refs} hidden={hiddenModels} reload={reload} />
				<ItemGroup className={FLUSH_LIST}>
					{x.models.length ? (
						/* (Each model says how many agents may use it at once, pine's own limit unless it was given a number: one server can serve models that are set up differently.) */
						x.models.map((m) => {
							const ref = `${x.name}/${m.id}`;
							const shown = !hiddenModels.has(ref);
							return (
								<Fragment key={m.id}>
									<ItemSeparator className="my-0" />
									<SettingsItem
										variant="default"
										data-model={ref}
										data-hidden={shown ? undefined : "true"}
										className="pr-0 pl-6"
										contentClassName="basis-full @lg/models:basis-0"
										title={<ModelShownBox model={ref} shown={shown} reload={reload}>
												<ModelIcon model={ref} className="size-4 shrink-0" />
												<span className="font-mono wrap-anywhere">{m.id}</span>
												{ref === fallback ? <Badge variant="secondary">default</Badge> : null}
											</ModelShownBox>}
										description={[m.contextWindow ? `${Math.round(m.contextWindow / 1000)}k context` : "", m.images && m.video ? "sees pictures & video" : m.images ? "sees pictures" : m.video ? "sees video" : "text only", m.reasoning ? "can reason" : ""].filter(Boolean).join(" · ")}
										actionsClassName="w-full @lg/models:w-48 @lg/models:shrink-0"
										actionsProps={{ "data-setting": `model-runs:${ref}` }}
										actions={<>
											<FieldLabel className="sr-only" htmlFor={`model-runs-${ref}`}>Simultaneous runs for {ref}</FieldLabel>
											<Choose row id={`model-runs-${ref}`} items={[{ value: "default", label: `Pine default (${runs})` }, ...numbers(m.limit)]} value={m.limit ? String(m.limit) : "default"} onChange={(v) => set(v, m.id)} />
										</>}
									/>
								</Fragment>
							);
						})
					) : (
						<>
							<ItemSeparator className="my-0" />
							<div className="px-4 py-3 text-sm text-muted-foreground">This server lists no models.</div>
						</>
					)}
				</ItemGroup>
			</CollapsibleContent>
		</Collapsible>
	);
}

function Models() {
	useModel(LISTS);
	const providers = useLoad(() => api.providers(), [LISTS.v]);
	const servers = useLoad(() => api.modelServers(), [LISTS.v]);
	const catalog = useLoad(() => api.models({ all: true }), [LISTS.v]);
	const hiddenModels = useLoad(() => api.hiddenModels(), [LISTS.v]);
	const s = useModel(store);
	const [tab, setTab] = useSettingsTab("models", "providers", MODEL_TABS.map((t) => t.id));
	// A provider picked in the search of Settings is shown by the search of this page: without words it lists only a few.
	const [query, setQuery] = useState(() => store.settingsFind?.filter ?? "");
	const [showAll, setShowAll] = useState(false);
	const searchField = useRef<HTMLInputElement>(null);
	useEffect(() => {
		if (s.settingsFind?.filter !== undefined) setQuery(s.settingsFind.filter);
	}, [s.settingsFind?.filter]);
	const connecting = useRef<DialogRootActions>(null);
	const fallback = useLoad(() => api.settings().then((all) => all.find((x) => x.key === "defaults.model")?.now), [LISTS.v]);
	// Only the first load shows a skeleton: a reload with no default set keeps what is there.
	const [fallbackSeen, setFallbackSeen] = useState(false);
	if (!fallbackSeen && !fallback.loading) setFallbackSeen(true);
	const stuck = s.agents.filter((a) => a.modelProblem);
	const reload = () => (LISTS.touch(), providers.reload(), servers.reload(), catalog.reload(), hiddenModels.reload(), fallback.reload(), void store.refreshAgents());
	const hiddenSet = new Set(hiddenModels.data ?? []);
	const mine = new Set((servers.data ?? []).map((x) => x.name));
	const hosted = (providers.data ?? []).filter((p) => !mine.has(p.id) && p.id !== "mock");
	const q = query.trim().toLowerCase();
	// Without a search: what you are signed in to, any provider you hid (so it stays easy to unhide), then the subscriptions people have.
	// With one: each provider whose name, id or what people call it has the words ("gemini" finds Google).
	const rank = (p: Provider) => (p.signedIn ? 0 : p.hidden ? 1 : SUBSCRIPTIONS[p.id] ? 2 : p.oauth ? 3 : 4);
	const usual = hosted.filter((p) => rank(p) < 3);
	const listed = (q ? hosted.filter((p) => matchesAllWords(q, providerWords(p))) : showAll || !usual.length ? hosted : usual).sort((a, b) => rank(a) - rank(b) || providerName(a).localeCompare(providerName(b)));
	const anyModel = Boolean(fallback.data && fallback.data !== "none") && !stuck.some((a) => !a.model);
	const fallbackWorks = anyModel && !stuck.some((a) => !a.ownModel);
	return (
		<Page title="Models" navigation={{ tabs: MODEL_TABS, value: tab, onChange: setTab }}>
			{/* With no model at all, connecting one is said once, not for every agent. */}
			{stuck.some((a) => !a.model) ? <ModelNotice agent="" problem="" /> : null}
			{stuck.filter((a) => a.model).map((a) => (
				<ModelNotice
					key={a.id}
					agent={a.id}
					model={a.model}
					problem={a.modelProblem!}
					actionLabel={a.ownModel && fallbackWorks && a.model !== fallback.data ? "Use default model" : undefined}
					onSetup={a.ownModel && fallbackWorks && a.model !== fallback.data ? () => void store.useDefaultModel(a.id).then(reload) : undefined}
				/>
			))}

			<PageTabPanel value="providers">
					<Section
						title="Subscriptions and API keys"
						data-find="providers"
						flush
						actions={
							<InputGroup className="w-58 max-w-full">
								<InputGroupInput ref={searchField} aria-label="Search providers" placeholder="Search providers" value={query} onChange={(e) => setQuery(e.target.value)} />
								<InputGroupAddon><SearchIcon /></InputGroupAddon>
								{query ? (
									<InputGroupAddon align="inline-end">
										<InputGroupButton size="icon-xs" aria-label="Clear search" onClick={() => { setQuery(""); searchField.current?.focus(); }}><XIcon /></InputGroupButton>
									</InputGroupAddon>
								) : null}
							</InputGroup>
						}
					>
						{listed.length ? (
							<ItemGroup className={cn(FLUSH_LIST, "@container/models px-3.5")}>
								{listed.map((p, i) => (
									<Fragment key={p.id}>
										{i > 0 ? <ItemSeparator className="my-0" /> : null}
										<ProviderRow p={p} models={(catalog.data ?? []).filter((m) => m.startsWith(`${p.id}/`))} hiddenModels={hiddenSet} fallback={fallback.data} reload={reload} />
									</Fragment>
								))}
							</ItemGroup>
						) : providers.error ? (
							<div className="p-4"><Failed error={providers.error} /></div>
						) : providers.data ? (
							<NoneYet icon={SearchIcon} title={q ? "No provider by that name" : "No providers available."}>Try a different search word, or connect your own local server below.</NoneYet>
						) : <SettingsItemsSkeleton />}
						{!q && usual.length > 0 && usual.length < hosted.length ? (
							<div className="px-3.5 pb-2">
								<Button variant="ghost" size="sm" className="-ml-2.5" aria-expanded={showAll} onClick={() => setShowAll(!showAll)}>{showAll ? "Show fewer providers" : `Show all ${hosted.length} providers`}</Button>
							</div>
						) : null}
					</Section>

					<Section
						title="Local servers"
						data-find="model-servers"
						flush
						actions={
							<Dialog actionsRef={connecting}>
								<DialogTrigger render={<Button data-create="" size="sm" />}><PlusIcon data-icon="inline-start" />Connect a server</DialogTrigger>
								<DialogContent showCloseButton={false} className="sm:max-w-xl">
									<NewModelServer
										existing={servers.data ?? []}
										taken={[...(servers.data ?? []).map((x) => x.name), ...(providers.data ?? []).map((p) => p.id)]}
										made={() => (connecting.current?.close(), reload())}
									/>
								</DialogContent>
							</Dialog>
						}
					>
						{servers.data?.length ? (
							<ItemGroup className={cn(FLUSH_LIST, "@container/models px-3.5")}>
								{servers.data.map((x, i) => (
									<Fragment key={x.name}>
										{i > 0 ? <ItemSeparator className="my-0" /> : null}
										<ModelServerCard server={x} inUse={s.agents.filter((a) => (a.model ?? fallback.data ?? "").startsWith(`${x.name}/`)).map((a) => agentName(a.id))} fallback={fallback.data} hidden={Boolean(providers.data?.find((p) => p.id === x.name)?.hidden)} hiddenModels={hiddenSet} reload={reload} />
									</Fragment>
								))}
							</ItemGroup>
						) : servers.error ? (
							<div className="p-4"><Failed error={servers.error} /></div>
						) : servers.data ? (
							<p className="px-3.5 py-3 text-muted-foreground">No local servers connected.</p>
						) : (
							<SettingsItemsSkeleton count={1} />
						)}
					</Section>

					{!fallbackSeen ? (
						<Section title="Default model" flush>
							<SettingsItemsSkeleton count={1} />
						</Section>
					) : fallback.error ? (
						<Section title="Default model" flush><div className="p-4"><Failed error={fallback.error} /></div></Section>
					) : anyModel ? (
						<Section title="Default model" flush>
							<div data-setting="fallback-model" className="flex min-h-15.5 items-center justify-between gap-3 px-3.5 py-2.5">
								<div className="flex min-w-0 flex-col gap-0.5">
									<span className="flex min-w-0 items-center gap-2">
										<ModelIcon model={fallback.data} className="size-4 shrink-0" />
										<code className="wrap-anywhere">{fallback.data}</code>
									</span>
									<span className="text-[13px] text-muted-foreground">Agents can override this model.</span>
								</div>
								<Button variant="outline" size="sm" data-action="change" onClick={() => void store.chooseDefaultModel().then(reload)}>Change…</Button>
							</div>
						</Section>
					) : null}
			</PageTabPanel>

			<PageTabPanel value="acp">
				<AcpSection />
			</PageTabPanel>

			<PageTabPanel value="decisions">
				<DecisionModels servers={(servers.data ?? []).map((x) => x.name)} />
			</PageTabPanel>
		</Page>
	);
}

// ---- Agent Client Protocol --------------------------------------------------------------------------

/** Where pine runs, said for a command the owner types there. */
function wherePineRuns(s: { remote?: string; local: boolean; platform: string }): string {
	return s.remote ? `on ${s.remote}, where pine runs` : s.local ? `on this ${computerWord(s.platform)}` : "on the computer pine runs on";
}

/** A program that is installed: its models, whether it is signed in and running, who uses it; asked again, signed in again, or removed when nothing uses it. */
function AcpProgramRow({ p, acp, hiddenModels, reload }: { p: AcpProgram; acp: AcpPrograms; hiddenModels: Set<string>; reload: () => void }) {
	const [removing, setRemoving] = useState(false);
	const [open, setOpen] = useState(false);
	const answer = acp.answers.get(p.id);
	const busy = acp.busy?.id === p.id ? acp.busy.step : undefined;
	const inUse = p.users.length > 0;
	const signIn = answer?.signIn ?? p.signIn;
	const signedIn = !signIn;
	return (
		<Collapsible open={open} onOpenChange={setOpen} data-acp={p.id} data-state={p.running ? "running" : "stopped"} data-signed-in={signedIn ? "true" : "false"}>
		<SettingsItem
			variant="default"
			title={<>
					<CollapsibleTrigger data-action="toggle-acp" data-action-row="" className="group flex min-w-0 items-center gap-2 text-left">
						<ChevronRightIcon className="size-3.5 shrink-0 text-muted-foreground group-data-panel-open:rotate-90" />
						<ModelIcon provider={p.id} className="size-4 shrink-0" />
						{p.name}
					</CollapsibleTrigger>
					{p.version ? <Badge variant="secondary">{p.version}</Badge> : null}
					{busy === "refresh" && !signedIn ? (
						<Badge variant="secondary"><Spinner data-icon="inline-start" />Checking</Badge>
					) : signedIn ? (
						<Badge>signed in</Badge>
					) : (
						<Badge variant="outline">not signed in</Badge>
					)}
					{p.running ? <Badge>running</Badge> : null}
				</>}
			description={[
				shownText(p.models.length, p.models, hiddenModels),
				...(p.limit ? [limitText(p.limit)] : []),
				...(inUse ? [`Used by ${p.users.join(", ")}. Switch those agents to another model first if you want to remove this.`] : []),
			]}
			actions={<>
				{signedIn ? (
					<Button variant="outline" size="sm" data-action="ask-again" disabled={Boolean(acp.busy)} onClick={() => void acp.refresh(p.id)}>
						{busy === "refresh" ? <><Spinner data-icon="inline-start" />Asking</> : "Ask for models again"}
					</Button>
				) : (
					<Button variant="outline" size="sm" data-action="sign-in" disabled={Boolean(acp.busy || acp.signing)} onClick={() => void acp.signIn(p.id)}>Sign in</Button>
				)}
				<ModelMenu name={p.name}>{(afterClose) => <>
					{signedIn ? (
						<DropdownMenuItem data-action="sign-in" disabled={Boolean(acp.busy || acp.signing)} onClick={() => afterClose(() => void acp.signIn(p.id))}>Sign in again</DropdownMenuItem>
					) : (
						<DropdownMenuItem data-action="ask-again" disabled={Boolean(acp.busy)} onClick={() => void acp.refresh(p.id)}>
							{busy === "refresh" ? "Asking…" : "Ask for models again"}
						</DropdownMenuItem>
					)}
					<DropdownMenuItem variant="destructive" data-action="remove" disabled={inUse || Boolean(acp.busy)} onClick={() => afterClose(() => setRemoving(true))}>
						{busy === "remove" ? "Removing…" : "Remove"}
					</DropdownMenuItem>
				</>}</ModelMenu>
				<ConfirmDialog
					open={removing}
					onOpenChange={setRemoving}
					title={`Remove ${p.name}?`}
					description="This removes the program and signs you out of it inside Pine. You can always install it again later."
					confirmLabel="Remove"
					onConfirm={() => acp.remove(p.id)}
				/>
			</>}
		>
			{signIn ? <AcpAnswerNote name={p.name} signIn={signIn} /> : null}
		</SettingsItem>
		<CollapsibleContent>
			<ModelVisibilityList models={p.models} hidden={hiddenModels} reload={reload} />
		</CollapsibleContent>
		</Collapsible>
	);
}

/** What a program said when it needed a sign-in (persisted from the last check, or from installing or asking just now). */
function AcpAnswerNote({ name, signIn }: { name: string; signIn: string }) {
	return (
		<Alert data-acp-answer="sign-in">
			<InfoIcon />
			<AlertTitle>{name} needs a sign-in</AlertTitle>
			<AlertDescription className="wrap-anywhere">It said: {signIn}</AlertDescription>
		</Alert>
	);
}

/**
 * The program's own sign-in, which pine runs: the page to open in the browser, and the code that page may
 * show, pasted back here. Closing it stops the sign-in. Done closes it with a notice (`AcpPrograms.signIn`).
 */
function AcpSignInDialog({ acp }: { acp: AcpPrograms }) {
	useModel(acp);
	const st = useModel(store);
	const [code, setCode] = useState("");
	const field = useId();
	const s = acp.signing;
	if (!s) return null;
	const prog = acp.list?.installed.find((p) => p.id === s.id);
	const name = prog?.name ?? s.id;
	const cmd = prog?.login ?? `pine acp login ${s.id}`;
	const send = async () => {
		if (await acp.sendCode(code)) setCode("");
	};
	const host = s.url ? new URL(s.url).host : undefined;
	return (
		<Dialog open onOpenChange={(open) => open || void acp.cancelSignIn()}>
			<DialogContent showCloseButton={false} className="sm:max-w-lg" data-acp-sign-in={s.id}>
				<DialogHeader>
					<DialogTitle>Sign in to {name}</DialogTitle>
					<DialogDescription>
						{s.step === "terminal"
							? `${name} needs you to sign in from a terminal. Run this command ${wherePineRuns(st)}, then click "Ask for models again".`
							: `Sign in with your account in the browser. Pine keeps your sign-in saved privately for ${name} inside Pine's home folder.`}
					</DialogDescription>
				</DialogHeader>
				<DialogFields className="select-text">
					{s.step === "terminal" ? (
						<CodeBlock size="sm">
							<CodeBlockHeader>
								<CodeBlockTitle>Terminal</CodeBlockTitle>
								<CodeBlockActions>
									<CodeBlockCopyButton value={cmd} />
								</CodeBlockActions>
							</CodeBlockHeader>
							<CodeBlockContent wrap>{cmd}</CodeBlockContent>
						</CodeBlock>
					) : null}
					{s.step === "failed" ? <Failed error={`The sign-in did not work: ${s.error ?? "it ended"}`} /> : null}
					{s.step !== "failed" && s.step !== "terminal" && s.url ? (
						<ItemGroup>
							<SettingsItem title="Open the sign-in page" description={<span className="font-mono wrap-anywhere">{host}</span>} actions={<Button variant={s.asks ? "outline" : "default"} size="sm" data-action="open-sign-in" onClick={() => void bridge.open(s.url!)}><ExternalLinkIcon data-icon="inline-start" />Open</Button>} />
						</ItemGroup>
					) : null}
					{s.step === "waiting" && s.asks ? (
						<Field>
							<FieldLabel htmlFor={`${field}-code`}>Code</FieldLabel>
							<InputGroup>
								<InputGroupInput id={`${field}-code`} autoFocus className="font-mono" autoComplete="off" spellCheck={false} value={code} onChange={(e) => setCode(e.target.value)} onKeyDown={(e) => e.key === "Enter" && code.trim() && void send()} />
								<InputGroupAddon align="inline-end">
									<InputGroupButton variant="default" data-action="send-code" disabled={!code.trim()} onClick={() => void send()}>Continue</InputGroupButton>
								</InputGroupAddon>
							</InputGroup>
							<FieldDescription>After you sign in, the page will show you a code. Paste it here.</FieldDescription>
						</Field>
					) : s.step !== "failed" && s.step !== "terminal" ? (
						<div className="flex items-start gap-2 text-muted-foreground"><Pulse label="Loading" className="translate-y-1.5" /> {s.url ? "Waiting for you to sign in in the browser…" : "Starting…"}</div>
					) : null}
				</DialogFields>
				<DialogFooter>
					{s.step === "terminal" ? <Button onClick={() => void acp.cancelSignIn().then(() => acp.refresh(s.id))}>Ask for models again</Button> : null}
					{s.step === "failed" ? <Button variant="outline" onClick={() => void acp.signIn(s.id)}>Try again</Button> : null}
					<Button variant="outline" onClick={() => void acp.cancelSignIn()}>{s.step === "failed" || s.step === "terminal" ? "Close" : "Cancel"}</Button>
				</DialogFooter>
			</DialogContent>
		</Dialog>
	);
}

/**
 * What can be installed, read from the ACP Registry when the owner opened this; then, for the one picked,
 * what installing it means, and after it is installed what it said.
 */
function AcpInstallDialog({ acp, close }: { acp: AcpPrograms; close: () => void }) {
	useModel(acp);
	const s = useModel(store);
	const [picked, setPicked] = useState<AcpAvailable>();
	const busy = acp.busy?.step === "install";
	const install = async () => {
		if (!picked) return;
		// Done is said in a notice, and a sign-in it needs on its row: there is nothing more to show here.
		if (await acp.install(picked.id)) close();
	};
	const whose = picked ? (picked.vendor ?? picked.name) : "";
	return (
		<Dialog open onOpenChange={(open) => open || busy || close()}>
			<DialogContent showCloseButton={false} className="sm:max-w-xl">
				{picked ? (
					<>
						<DialogHeader>
							<DialogTitle>Install {picked.name}?</DialogTitle>
							<DialogDescription>
								This installs and runs {whose}'s program {wherePineRuns(s)} using your {whose} account (check your plan's terms to make sure that's allowed). Pine keeps it in a sandbox (a locked-down space) with its own tools turned off, so it can only use Pine's tools and follows all your usual approval rules.
							</DialogDescription>
						</DialogHeader>
						{picked.terms && /^https?:\/\//.test(picked.terms) ? (
							<ItemGroup className="select-text">
								<SettingsItem title="Its terms" description={<span className="font-mono">{picked.terms}</span>} actions={<Button variant="outline" size="sm" onClick={() => void bridge.open(picked.terms!)}><ExternalLinkIcon data-icon="inline-start" />Open</Button>} />
							</ItemGroup>
						) : null}
						{busy ? (
							<Progress data-acp-progress="" value={progressValue(acp.progress)}>
								<ProgressLabel>{progressText(acp.progress)}</ProgressLabel>
								{progressValue(acp.progress) === null ? null : <ProgressValue />}
							</Progress>
						) : null}
						<DialogFooter>
							<Button variant="outline" disabled={busy} onClick={() => setPicked(undefined)}>Back</Button>
							<Button data-action="install" disabled={busy} onClick={() => void install()}>{busy ? <><Spinner data-icon="inline-start" />Installing</> : "Install"}</Button>
						</DialogFooter>
					</>
				) : (
					<>
						<DialogHeader>
							<DialogTitle>Install a program</DialogTitle>
							<DialogDescription>Coding agents from other companies (via the ACP Registry) that Pine can use as an AI model. You sign in to each one with your own account.</DialogDescription>
						</DialogHeader>
						<ScrollArea className="-mx-4 flex max-h-[50vh] min-w-0 wrap-break-word min-h-0 flex-col *:data-[slot=scroll-area-viewport]:scroll-fade">
							<ScrollContent className="px-4 select-text">
								{acp.lookError ? (
									<Failed error={acp.lookError} />
								) : acp.available && !acp.available.length ? (
									<NoneYet icon={BotIcon} title="Nothing to install">None of the supported coding agents are available in the ACP Registry right now.</NoneYet>
								) : (
									<ItemGroup>
										{acp.available && !acp.looking ? acp.available.map((a) => (
											<SettingsItem
												key={a.id}
												data-acp-available={a.id}
												title={<>
														{a.name}
														<Badge variant="secondary">{a.version}</Badge>
														{a.installed ? <Badge>installed</Badge> : null}
													</>}
												description={[
													...(a.description ? [a.description] : []),
													...(a.vendor ? [`By ${a.vendor}.`] : []),
													...(a.cannot ? [`Cannot be installed here: ${a.cannot}.`] : a.installed && a.installed !== a.version ? [`Version ${a.installed} is installed.`] : []),
												]}
												actions={a.cannot ? null : <Button variant="outline" data-create={a.installed ? undefined : ""} size="sm" disabled={a.installed === a.version || Boolean(acp.busy)} onClick={() => setPicked(a)}>{a.installed && a.installed !== a.version ? "Update" : a.installed ? "Installed" : "Install"}</Button>}
											/>
										)) : <SettingsItemsSkeleton count={3} />}
									</ItemGroup>
								)}
							</ScrollContent>
						</ScrollArea>
						<DialogFooter>
							<DialogClose render={<Button variant="outline" />}>Close</DialogClose>
						</DialogFooter>
					</>
				)}
			</DialogContent>
		</Dialog>
	);
}

/**
 * Settings › Models › Agent Client Protocol: another company's agent program (Antigravity, Gemini CLI, Claude
 * Code, Codex, OpenCode) used as the model of a pine agent, signed in with the owner's own plan. What can be installed
 * is read from the registry on the web, so only when the owner asks.
 */
function AcpSection() {
	const [acp] = useState(() => new AcpPrograms());
	useModel(acp);
	useEffect(() => void acp.load(), [acp]);
	// Leaving the page stops a sign-in that is not done, as closing its dialog does.
	useEffect(() => () => void acp.cancelSignIn(), [acp]);
	const [installing, setInstalling] = useState(false);
	const hiddenModels = useLoad(() => api.hiddenModels(), [LISTS.v]);
	const hiddenSet = new Set(hiddenModels.data ?? []);
	const reloadHidden = () => (LISTS.touch(), hiddenModels.reload(), void store.refreshAgents());
	const cannot = acp.list?.cannot;
	return (
		<>
			<Section
				title="Agent Client Protocol"
				data-find="acp"
				about="Use a coding agent you already pay for, like Google Antigravity, Gemini CLI, Claude Code, or Codex, as the AI model behind a Pine agent."
				flush
				actions={acp.list && !cannot ? (
					<Button data-create="" size="sm" data-action="acp-available" onClick={() => (setInstalling(true), void acp.look())}><PlusIcon data-icon="inline-start" />Install a program…</Button>
				) : null}
			>
				{cannot ? (
					<div className={cn("p-4", acp.list?.installed?.length && "border-b")}>
						<Alert data-acp-cannot="">
							<TriangleAlertIcon />
							<AlertTitle>These programs cannot run here</AlertTitle>
							<AlertDescription>The reason: {cannot}.</AlertDescription>
						</Alert>
					</div>
				) : null}
				<Listed load={acp} list={acp.list?.installed} bars={1} empty={cannot ? null : <NoneYet icon={BotIcon} title="No program installed">Install a coding agent here, then sign in with your account to start using its models.</NoneYet>}>
					{(p) => <AcpProgramRow key={p.id} p={p} acp={acp} hiddenModels={hiddenSet} reload={reloadHidden} />}
				</Listed>
				{installing ? <AcpInstallDialog acp={acp} close={() => setInstalling(false)} /> : null}
				<AcpSignInDialog acp={acp} />
			</Section>
			<Alert data-acp-about="">
				<InfoIcon />
				<AlertTitle>What is this for?</AlertTitle>
				<AlertDescription className="flex flex-col gap-2">
					<span>If your subscription or API key works under Providers, use that instead. It's simpler and direct. Some companies, especially Anthropic and Google, block consumer plans like Claude Pro/Max or Google AI Pro/Ultra from working directly in third-party apps, forcing you to go through their own coding agent CLIs.</span>
					<span>ACP (Agent Client Protocol) is the workaround. Install their CLI here, sign in with your plan, and Pine runs it in a sandbox for model replies while handling your tools, approvals, and history.</span>
				</AlertDescription>
			</Alert>
		</>
	);
}

/** Settings › Models › Decision models: models that answer routes' typed questions fast, by name; TypeSafe's sign-in. */
function DecisionModels({ servers }: { servers: string[] }) {
	const list = useLoad(() => api.decisions());
	const adding = useRef<DialogRootActions>(null);
	return (
		<Section
			title="Decision models"
			data-find="decision-models"
			about="Fast models that help event rules (routes) make quick yes/no, multiple-choice, or rating decisions in a split second. Regular agents don't chat with these models."
			flush={!list.error}
			actions={
				<Dialog actionsRef={adding}>
					<DialogTrigger render={<Button variant="outline" size="sm" data-action="new-decision" disabled={!list.data} />}><PlusIcon data-icon="inline-start" />Add a decision model</DialogTrigger>
					<DialogContent showCloseButton={false} className="sm:max-w-xl">{list.data ? <NewDecision servers={servers} signedIn={list.data.typesafe.signedIn} made={() => (adding.current?.close(), list.reload())} /> : <DialogHeader><DialogTitle>Add a decision model</DialogTitle></DialogHeader>}</DialogContent>
				</Dialog>
			}
		>
			{list.data ? (
				<ItemGroup className={FLUSH_LIST}>
					{list.data.models.map((d, idx) => (
						<Fragment key={d.name}>
							{idx > 0 ? <ItemSeparator className="my-0" /> : null}
							<SettingsItem
								variant="default"
								data-find={`decision:${d.name}`}
								title={<>
										{d.name}
										<Badge variant="secondary">{d.model}</Badge>
									</>}
								description={`${d.where}${d.routes.length ? ` · used by ${d.routes.join(", ")}` : ""}`}
								actions={
									<ConfirmButton
										label="Remove"
										ariaLabel={`Remove the decision model ${d.name}`}
										title={`Remove the decision model ${d.name}?`}
										description={d.routes.length ? `Still used by ${d.routes.length === 1 ? "route" : "routes"} ${d.routes.join(", ")}. Remove ${d.routes.length === 1 ? "it" : "them"} under Events first.` : undefined}
										confirmLabel="Remove"
										onConfirm={d.routes.length ? undefined : () => store.attempt(() => api.removeDecision(d.name)).then((r) => r && list.reload())}
									/>
								}
							/>
						</Fragment>
					))}
					{list.data.models.length > 0 ? <ItemSeparator className="my-0" /> : null}
					<TypesafeRow decisions={list.data} reload={list.reload} />
				</ItemGroup>
			) : list.error ? (
				<Failed error={list.error} />
			) : (
				<SettingsItemsSkeleton count={2} />
			)}
		</Section>
	);
}

/** TypeSafe, whose decision model Jev is reached with a key: signed in or not, and the way in. */
function TypesafeRow({ decisions, reload }: { decisions: Decisions; reload: () => void }) {
	const signedIn = decisions.typesafe.signedIn;
	return (
		<SettingsItem
			variant="default"
			data-provider="typesafe"
			title={<>
					TypeSafe
					{signedIn ? <Badge>signed in</Badge> : null}
				</>}
			description={signedIn ? 'You\'re signed in. Click "Add a decision model" and pick TypeSafe to add Jev.' : "Offers the fast Jev decision model. Add an API key from your TypeSafe account to use it."}
			actions={<>
				{signedIn ? (
					<ConfirmButton
						label="Sign out"
						action="sign-out"
						title="Sign out of TypeSafe?"
						description="Your TypeSafe decision models will stop working until you sign in again."
						confirmLabel="Sign out"
						onConfirm={() => store.attempt(() => api.typesafeSignOut()).then((r) => r && reload())}
					/>
				) : null}
				<Dialog onOpenChange={(open) => open || reload()}>
					<DialogTrigger render={<Button variant="outline" size="sm" data-create={signedIn ? "" : undefined} />}>{signedIn ? "New API key" : "API key"}</DialogTrigger>
					<DialogContent showCloseButton={false} className="sm:max-w-xl">
						<ApiKeyDialog
							title="Sign in to TypeSafe"
							description="Paste an API key from your TypeSafe account. Pine checks that it works and saves it in its .env file, where no agent can read it."
							doneText='Signed in! Click "Add a decision model" and pick TypeSafe to add Jev.'
							submitLabel="Sign in"
							busyLabel="Asking TypeSafe…"
							console={decisions.typesafe.console}
							onSave={(key) => api.typesafeSignIn(key)}
						/>
					</DialogContent>
				</Dialog>
			</>}
		/>
	);
}

/** Shared Dialog body for verifying and saving an API key into pine's .env file (TypeSafe, web search engines). */
function ApiKeyDialog({ title, description, doneText, submitLabel, busyLabel, console: where, onSave }: { title: string; description: string; doneText: string; submitLabel: string; busyLabel: string; console: string; onSave: (key: string) => Promise<unknown> }) {
	const [key, setKey] = useState("");
	const [busy, setBusy] = useState(false);
	const [refused, setRefused] = useState("");
	const [done, setDone] = useState(false);
	const field = useId();
	const save = async () => {
		setBusy(true);
		try {
			await onSave(key.trim());
			setDone(true);
		} catch (e) {
			setRefused(errText(e));
		}
		setBusy(false);
	};
	return (
		<>
			<DialogHeader>
				<DialogTitle>{title}</DialogTitle>
				<DialogDescription>{description}</DialogDescription>
			</DialogHeader>
			<DialogFields>
				<Field data-invalid={refused ? true : undefined} data-disabled={done || undefined}>
					<FieldLabel htmlFor={`${field}-key`}>API key</FieldLabel>
					<Input id={`${field}-key`} autoFocus className="font-mono" type="password" autoComplete="off" aria-invalid={refused ? true : undefined} value={key} disabled={done} onChange={(e) => (setKey(e.target.value), setRefused(""))} onKeyDown={(e) => e.key === "Enter" && key.trim() && !busy && void save()} />
					<FieldDescription>{done ? doneText : refused || <>Get one at <Button variant="link" className="h-auto p-0" onClick={() => void bridge.open(where)}>{where.replace(/^https:\/\//, "")}</Button>.</>}</FieldDescription>
				</Field>
			</DialogFields>
			<DialogFooter>
				<DialogClose render={<Button variant={done ? "default" : "outline"} />}>{done ? "Done" : "Cancel"}</DialogClose>
				{done ? null : <Button disabled={!key.trim() || busy} onClick={() => void save()}>{busy ? <><Pulse label="Checking" data-icon="inline-start" />{busyLabel}</> : submitLabel}</Button>}
			</DialogFooter>
		</>
	);
}

/** The content of a stock Dialog: a decision model, on a model server of yours, at TypeSafe, or at an address. */
function NewDecision({ servers, signedIn, made }: { servers: string[]; signedIn: boolean; made: () => void }) {
	const [f, setF] = useState({ name: "", where: servers[0] ?? "typesafe", model: "", url: "", local: false, key: "" });
	const [busy, setBusy] = useState(false);
	const field = useId();
	const whereItems = [...servers.map((x) => ({ value: x, label: `The model server ${x}` })), { value: "typesafe", label: signedIn ? "TypeSafe" : "TypeSafe (sign in first)" }, { value: "url", label: "Another server, by address" }];
	const typesafe = f.where === "typesafe";
	const ready = f.name.trim() && (typesafe ? signedIn : f.model.trim()) && (f.where !== "url" || f.url.trim());
	const add = async () => {
		setBusy(true);
		const done = await store.attempt(() =>
			api.addDecision({ name: f.name.trim(), model: f.model.trim() || undefined, ...(f.where === "url" ? { url: f.url.trim(), local: f.local, key: f.key.trim() || undefined } : { server: f.where }) }),
		);
		setBusy(false);
		if (!done) return;
		store.flash(`Added the decision model ${done.name}: ${done.lines.join("; ")}.`, "good", 8000);
		made();
	};
	return (
		<>
			<DialogHeader>
				<DialogTitle>Add a decision model</DialogTitle>
				<DialogDescription>Give this decision model a name so your event rules can use it. To put it to work, go to Events &gt; New route &gt; Make a decision.</DialogDescription>
			</DialogHeader>
			<DialogFields>
				<Field>
					<FieldLabel htmlFor={`${field}-where`}>Where it runs</FieldLabel>
					<Choose id={`${field}-where`} items={whereItems} value={f.where} onChange={(where) => setF({ ...f, where })} />
					<FieldDescription>{typesafe ? (signedIn ? "Uses TypeSafe's Jev model with your saved TypeSafe key." : "Sign in to TypeSafe below the list first.") : f.where === "url" ? "Any server that supports the TypeSafe decision API (POST /v1/systemone)." : "Uses a local model server you already connected, with its saved address and key."}</FieldDescription>
				</Field>
				{f.where === "url" ? (
					<>
						<Field>
							<FieldLabel htmlFor={`${field}-url`}>Address</FieldLabel>
							<Input id={`${field}-url`} className="font-mono" placeholder="http://box.tail1234.ts.net:8080" value={f.url} onChange={(e) => setF({ ...f, url: e.target.value })} />
						</Field>
						<Field orientation="horizontal">
							<Switch id={`${field}-local`} checked={f.local} onCheckedChange={(local) => setF({ ...f, local })} />
							<FieldContent>
								<FieldLabel htmlFor={`${field}-local`}>On my network, under a name that does not look local (Tailscale)</FieldLabel>
							</FieldContent>
						</Field>
						<Field>
							<FieldLabel htmlFor={`${field}-key`}>Key</FieldLabel>
							<Input id={`${field}-key`} className="font-mono" type="password" autoComplete="off" value={f.key} onChange={(e) => setF({ ...f, key: e.target.value })} />
							<FieldDescription>Optional. Only needed if this server asks for a key. Saved in Pine's .env file, where no agent can read it.</FieldDescription>
						</Field>
					</>
				) : null}
				<Field>
					<FieldLabel htmlFor={`${field}-model`}>Model</FieldLabel>
					<Input id={`${field}-model`} className="font-mono" placeholder={typesafe ? "jev-latest" : "decider"} value={f.model} onChange={(e) => setF({ ...f, model: e.target.value })} />
					<FieldDescription>{typesafe ? "Optional. Leave blank to use jev-latest." : "The exact model name your server expects (for Pinecone, use the resource name)."}</FieldDescription>
				</Field>
				<Field>
					<FieldLabel htmlFor={`${field}-name`}>Name</FieldLabel>
					<Input id={`${field}-name`} className="font-mono" placeholder="decider" value={f.name} onChange={(e) => setF({ ...f, name: e.target.value.toLowerCase() })} />
					<FieldDescription>A short nickname your routes will use. Lowercase letters, numbers, dashes (-), and underscores (_) only.</FieldDescription>
				</Field>
			</DialogFields>
			<DialogFooter>
				<DialogClose render={<Button variant="outline" />}>Cancel</DialogClose>
				<Button data-action="submit" data-create="" disabled={busy || !ready} onClick={() => void add()}>Add decision model</Button>
			</DialogFooter>
		</>
	);
}

// ---- MCP servers ------------------------------------------------------------------------------------

/** A command line cut into its words, with quotes kept together. */
function words(line: string): string[] {
	const out: string[] = [];
	const re = /"((?:[^"\\]|\\.)*)"|'([^']*)'|(\S+)/g;
	for (let m = re.exec(line); m; m = re.exec(line)) out.push(m[1] !== undefined ? m[1].replace(/\\(.)/g, "$1") : (m[2] ?? m[3]));
	return out;
}

/** The content of a stock Dialog: an MCP server, remote by its address or a program on this computer. */
function NewMcpServer({ agent, made }: { agent?: string; made: () => void }) {
	const [f, setF] = useState({ name: "", kind: "remote" as "remote" | "local", target: "", agent: agent ?? "", description: "", taints: false });
	const s = useModel(store);
	const field = useId();
	const forItems = whom(s.agents);
	const add = async () => {
		const argv = words(f.target);
		const server = f.kind === "remote" ? { url: f.target.trim() } : { command: argv[0], args: argv.slice(1) };
		const done = await store.attempt(() => api.addMcp(f.name.trim(), { ...server, ...(f.description.trim() ? { description: f.description.trim() } : {}), ...(f.taints ? { taints: true } : {}) }, f.agent || undefined));
		if (!done) return;
		store.flash(`Added ${f.name} for ${f.agent ? agentName(f.agent) : "all agents"}.${f.kind === "remote" ? " If the server needs a sign-in, press Sign in on that row." : ""}`, "good", 6000);
		LISTS.touch();
		made();
	};
	return (
		<>
			<DialogHeader>
				<DialogTitle>Add an MCP server</DialogTitle>
				<DialogDescription>MCP (Model Context Protocol) servers give your agents extra tools. Paste the web address or command from the server's setup guide.</DialogDescription>
			</DialogHeader>
			<ScrollArea className="-mx-4 flex max-h-[50vh] min-w-0 wrap-break-word min-h-0 flex-col *:data-[slot=scroll-area-viewport]:scroll-fade">
				<ScrollContent>
					<FieldGroup className="px-4 select-text">
						<Field>
							<FieldLabel htmlFor={`${field}-kind`}>Kind</FieldLabel>
							<Choose id={`${field}-kind`} items={[{ value: "remote" as const, label: "On the internet (an https address)" }, { value: "local" as const, label: "A program on this computer" }]} value={f.kind} onChange={(kind) => setF({ ...f, kind, target: "" })} />
						</Field>
						<Field>
							<FieldLabel htmlFor={`${field}-target`}>{f.kind === "remote" ? "Address" : "Command"}</FieldLabel>
							<Input id={`${field}-target`} className="font-mono" placeholder={f.kind === "remote" ? "https://mcp.example.com/mcp" : "npx -y @example/mcp@latest"} value={f.target} onChange={(e) => setF({ ...f, target: e.target.value })} />
							<FieldDescription>{f.kind === "remote" ? "The server's https web address." : "The program and its arguments as one command (don't use shell symbols like | or &&). In Safe and Manual modes, it runs inside the agent's sandbox (locked-down area)."}</FieldDescription>
						</Field>
						<FieldGroup className={FORM_GRID}>
							<Field>
								<FieldLabel htmlFor={`${field}-name`}>Name</FieldLabel>
								<Input id={`${field}-name`} className="font-mono" placeholder="home_link" value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} />
								<FieldDescription>Lowercase letters, numbers, and underscores (_) only.</FieldDescription>
							</Field>
							{agent ? null : <ForField id={`${field}-for`} items={forItems} value={f.agent} onChange={(v) => setF({ ...f, agent: v })} />}
						</FieldGroup>
						<Field>
							<FieldLabel htmlFor={`${field}-description`}>Description</FieldLabel>
							<Input id={`${field}-description`} placeholder="Reads and writes my notes" value={f.description} onChange={(e) => setF({ ...f, description: e.target.value })} />
							<FieldDescription>Optional. One short sentence explaining when agents should use this tool.</FieldDescription>
						</Field>
						<Field orientation="horizontal">
							<FieldContent>
								<FieldLabel htmlFor={`${field}-taints`}>Brings in outside content</FieldLabel>
								<FieldDescription>Turn this on if this server reads websites, email, or messages from other people. Pine will treat its answers carefully and ask for your OK before the agent sends anything out.</FieldDescription>
							</FieldContent>
							<Switch id={`${field}-taints`} checked={f.taints} onCheckedChange={(taints) => setF({ ...f, taints })} />
						</Field>
					</FieldGroup>
				</ScrollContent>
			</ScrollArea>
			<DialogFooter>
				<DialogClose render={<Button variant="outline" />}>Cancel</DialogClose>
				<Button data-action="submit" data-create="" disabled={!f.name.trim() || !f.target.trim()} onClick={() => void add()}>Add server</Button>
			</DialogFooter>
		</>
	);
}

/** MCP servers: those for all agents (no `agent`), or one agent's own and its conversations'. */
function McpList({ agent }: { agent?: string }) {
	useModel(LISTS);
	const servers = useLoad(() => api.mcp(), [LISTS.v]);
	const states = useLoad(() => api.mcpStates(), [LISTS.v]);
	const [busy, setBusy] = useState<string>();
	const [out, setOut] = useState<string>();
	const adding = useRef<DialogRootActions>(null);
	const list = servers.data?.filter((x) => (agent ? x.scope === agent : x.scope === "global"));
	const login = async (name: string, of?: string) => {
		setBusy(name);
		setOut(undefined);
		const r = await store.attempt(() => api.mcpLogin(name, of));
		setBusy(undefined);
		if (r) (setOut(r.out.trim() || (r.code === 0 ? "Signed in." : `The sign-in ended with exit code ${r.code}.`)), changed());
	};
	const compactEmpty = Boolean(agent && list && !list.length && !out);
	return (
		<Section
			title="MCP servers"
			data-find={agent ? "agent-mcp" : "mcp-servers"}
			about={agent ? `Extra tool servers (MCP) that only ${agentName(agent)} can use.` : "Extra tool servers (MCP) that every agent can use."}
			flush
			actions={
				<Dialog actionsRef={adding}>
					<DialogTrigger render={<Button variant="outline" size="sm" className={SECTION_ACTION} data-action="new-server" />}><PlusIcon data-icon="inline-start" />Add server</DialogTrigger>
					<DialogContent showCloseButton={false} className="sm:max-w-2xl"><NewMcpServer agent={agent} made={() => adding.current?.close()} /></DialogContent>
				</Dialog>
			}
		>
			{compactEmpty ? null : (
				<>
					<Listed load={servers} list={list} bars={agent ? 1 : 3} empty={<NoneYet agent={agent} icon={PlugIcon} title="No MCP servers for all agents">Add a tool server with its web address or command, or just ask an agent to set one up for you.</NoneYet>}>
						{(x) => {
							const state = !x.enabled ? "turned off" : (states.data?.[x.name] ?? (states.loading ? undefined : x.remote ? "unknown" : "local"));
							const of = x.scope === "global" ? undefined : x.scope;
							const tone = state === undefined ? undefined : /connected|ok|local|authenticated/i.test(state) ? "good" : /needs|error|fail|unauth/i.test(state) ? "warn" : undefined;
							return (
								<SettingsItem
									key={`${x.scope}:${x.name}`}
									variant="default"
									data-find={`mcp:${x.scope}:${x.name}`}
									data-tone={tone}
									title={<>
											{x.name}
											{state === undefined ? <Skeleton className="h-5 w-16 rounded-full" /> : <Badge variant={tone === "good" ? "default" : tone === "warn" ? "destructive" : "secondary"}>{state}</Badge>}
											<OnlyIn session={x.session} />
											{x.taints ? <Badge variant="secondary">brings in outside content</Badge> : null}
											{x.allowTools?.length ? <Badge variant="secondary">allow: {x.allowTools.join(", ")}</Badge> : null}
										</>}
									description={<span className="font-mono text-[13px]">{x.target}</span>}
									actionsClassName={SELECT_ACTION_GRID}
									actions={x.target.startsWith("bundled:") && !x.remote ? undefined : <>
										{x.target.startsWith("bundled:") ? null : (
											<Choose
												row
												id={`mcp-approve-${x.scope}-${x.name}`}
												label={`Approval for ${x.name}`}
												items={[
													{ value: "never", label: "No approval" },
													{ value: "tainted", label: "Ask after outside content" },
													{ value: "always", label: "Always ask" },
												]}
												value={x.approve === "always" || x.approve === "tainted" ? x.approve : "never"}
												onChange={(approve) => void store.attempt(() => api.updateMcp(x.name, { approve: approve as "never" | "tainted" | "always" }, of)).then((r) => r && (store.flash(`Updated ${x.name}.`), changed()))}
											/>
										)}
										{x.remote ? <Button variant="outline" size="sm" className="@min-[36rem]/page:order-first @min-[36rem]/page:w-23" data-action="sign-in" disabled={busy === x.name} onClick={() => void login(x.name, of)}>{busy === x.name ? <><Pulse label="Loading" data-icon="inline-start" />In your browser…</> : "Sign in"}</Button> : null}
										{x.target.startsWith("bundled:") ? null : <RemoveButton className="col-start-2 @min-[36rem]/page:w-23" what={`the MCP server ${x.name}`} onRemove={() => store.attempt(() => api.removeMcp(x.name, of)).then((r) => r && (store.flash(`Removed ${x.name}.`), changed()))} />}
									</>}
								/>
							);
						}}
					</Listed>
					{out ? (
						<div className="border-t p-4">
							<Printed sm text={out} />
						</div>
					) : null}
				</>
			)}
		</Section>
	);
}

/** The engines of web search that take a key, as the app names and describes them. */
const SEARCH_KEYS = [
	{ engine: "brave", name: "Brave", with: "Each search counts toward your Brave plan.", without: "Add a key to search Brave’s web and news index." },
	{ engine: "keenable", name: "Keenable", with: "Your key removes the hourly search limit.", without: "Free for 1,000 searches an hour. Add a key to remove the limit." },
] as const;

/** Settings › Tools & Web › Web search: the engine agents search with when they name none, and keys for Brave and Keenable. */
function WebSearchSection() {
	useModel(LISTS);
	const state = useLoad(() => api.search(), [LISTS.v]);
	const settings = useLoad(() => api.settings(), [LISTS.v]);
	const setting = settings.data?.find((x) => x.key === "defaults.search");
	const reload = () => (state.reload(), settings.reload());
	return (
		<Section title="Web search" data-find="web-search" flush>
			<SettingsRows className="border-b px-3.5">
				{setting ? <SettingRow s={setting} reload={reload} /> : settings.error ? <Failed error={settings.error} /> : <FieldSkeleton />}
			</SettingsRows>
			{state.data ? (
				<ItemGroup className={FLUSH_LIST}>
					{SEARCH_KEYS.map((k, idx) => (
						<Fragment key={k.engine}>
							{idx > 0 ? <ItemSeparator className="my-0" /> : null}
							<SearchKeyRow engine={k} state={state.data!} reload={reload} />
						</Fragment>
					))}
				</ItemGroup>
			) : state.error ? (
				<div className="p-4"><Failed error={state.error} /></div>
			) : (
				<SettingsItemsSkeleton count={2} />
			)}
		</Section>
	);
}

/** One engine that takes a key: whether pine has one, and the way to give or take it. */
function SearchKeyRow({ engine: k, state, reload }: { engine: (typeof SEARCH_KEYS)[number]; state: WebSearch; reload: () => void }) {
	const set = state.keys[k.engine].set;
	return (
		<SettingsItem
			variant="default"
			data-engine={k.engine}
			data-state={set ? "set" : "unset"}
			title={<>
					{k.name}
					{set ? <Badge>key kept</Badge> : null}
					{state.engine === k.engine ? <Badge variant="secondary">default</Badge> : null}
				</>}
			description={set ? k.with : k.without}
			actionsClassName={ACTION_GRID}
			actions={<>
				{set ? (
					<ConfirmButton
						label="Remove key"
						action="remove-key"
						title={`Remove pine's ${k.name} key?`}
						description="Agents will keep searching with the free engines that don't need an API key."
						confirmLabel="Remove key"
						onConfirm={() => store.attempt(() => api.searchKeyRemove(k.engine)).then((r) => r && reload())}
					/>
				) : null}
				<Dialog onOpenChange={(open) => open || reload()}>
					<DialogTrigger render={<Button variant="outline" size="sm" className="col-start-2" data-create={set ? "" : undefined} data-action="api-key" />}>{set ? "New key" : "API key"}</DialogTrigger>
					<DialogContent showCloseButton={false} className="sm:max-w-xl">
						<ApiKeyDialog
							title={`${k.name} API key`}
							description={`Pine tests your key with one quick search and saves it in Pine's .env file, where no agent can read it. Agents can start searching with ${k.name} on their next message.`}
							doneText={`Saved! Agents can search with ${k.name} now.`}
							submitLabel="Save key"
							busyLabel={`Asking ${k.name}…`}
							console={state.keys[k.engine].console}
							onSave={(key) => api.searchKey(k.engine, key)}
						/>
					</DialogContent>
				</Dialog>
			</>}
		/>
	);
}

/** Settings › Tools & Web › Browser: default browser choice, your own Chrome/Brave/Edge extension, and bundled Chromium build. */
function BrowserToolsSection() {
	const s = useModel(store);
	const local = s.local;
	const settings = useLoad(() => api.settings(), [LISTS.v]);
	const browserSetting = settings.data?.find((x) => x.key === "defaults.browser");
	const closeTabs = settings.data?.find((x) => x.key === "defaults.closeBrowserTabs");
	// Checked each time this page opens: the browser may have been fetched in a terminal.
	useEffect(() => void (local && store.checkBrowser()), [local]);
	return (
		<Section title="Browser" data-find="browser-tools">
			<SettingsRows>
				{browserSetting ? <SettingRow s={browserSetting} reload={settings.reload} /> : settings.loading ? <FieldSkeleton data-setting-key="defaults.browser" /> : null}
				<OwnBrowser />
				{closeTabs ? <SettingRow s={closeTabs} reload={settings.reload} /> : null}
				{local && !s.browserChecked && !s.browserFetching ? <FieldSkeleton data-setting="browser" /> : null}
				{local && (s.browser !== undefined || s.browserFetching) ? (
					<Field orientation="responsive" data-setting="browser" data-state={s.browser ? "here" : s.browserFetching ? "fetching" : "missing"}>
						<FieldContent>
							<FieldTitle>
								Browser for the web tools
								<Badge variant={s.browser ? "default" : "secondary"} className="h-4">{`${s.browser ? "on" : "not on"} this ${computerWord(s.platform)}`}</Badge>
							</FieldTitle>
							<FieldDescription>{s.browser ? "Pine's built-in browser is ready for agents to visit and interact with websites." : "Pine's built-in browser isn't downloaded yet (about 600 MB, downloaded once). Agents can still search the web and read pages without it."}</FieldDescription>
							{!s.browser && s.initLines.length ? <Printed sm text={s.initLines.slice(-12).join("\n")} /> : null}
						</FieldContent>
						{s.browser ? null : (
							<Control>
								<Button data-create="" data-action="download" className="min-w-23" disabled={s.browserFetching} onClick={() => void s.fetchBrowser()}>{s.browserFetching ? <><Pulse label="Loading" data-icon="inline-start" />Downloading…</> : "Download"}</Button>
							</Control>
						)}
					</Field>
				) : null}
			</SettingsRows>
		</Section>
	);
}

function Mcp() {
	useModel(LISTS);
	const servers = useLoad(() => api.mcp(), [LISTS.v]);
	return (
		<Page title="Tools & Web">
			<McpList />
			<WebSearchSection />
			<BrowserToolsSection />
			<AgentsOwn own={ownBy(servers.data, (x) => (x.scope === "global" ? undefined : x.scope), (x) => x.name)} find="mcp" about="Tool servers that belong to just one agent. Click an agent to open its page." />
		</Page>
	);
}

// ---- skills -----------------------------------------------------------------------------------------

/** What the skill dialog edits: a skill there is (`was`), or a new one. */
type SkillDraft = { name: string; description: string; instructions: string; agent: string; was?: Skill };

/** Whether a skill can be removed by itself here: one pine keeps, or one with a folder of its own in an agent's skill folder. */
const removable = (x: Skill) => x.managed || Boolean(x.own && x.folder && x.dir !== x.folder);

/** Remove one skill, after a question that says where it goes: a word in its dialog, a bin in its row. */
function RemoveSkill({ skill, row, onRemoved }: { skill: Skill; row?: boolean; onRemoved?: () => void }) {
	const remove = async () => {
		const done = await store.attempt(() => api.removeSkill(skill.name, skill.agent, skill.session));
		if (!done) return;
		store.flash(done.trashed ? `Moved the skill ${skill.name} to the trash. You can put it back in Settings › Storage.` : `Removed the skill ${skill.name}.`);
		changed();
		onRemoved?.();
	};
	return (
		<ConfirmButton
			label={row ? <Trash2Icon /> : "Remove"}
			ariaLabel={row ? `Remove the skill ${skill.name}` : undefined}
			variant={row ? "ghost" : undefined}
			size={row ? "icon-sm" : "default"}
			className={row ? "absolute inset-y-0 right-2.5 my-auto text-muted-foreground" : "sm:mr-auto"}
			action="remove"
			title={`Remove the skill ${skill.name}?`}
			description={skill.own ? "Its folder goes to Pine's trash, where you can put it back until the trash is emptied. If you set the trash to keep nothing, it is deleted for good." : "It is deleted for good."}
			confirmLabel="Remove"
			onConfirm={remove}
		/>
	);
}

/** A skill opened to read or change, or a new one, in a dialog: its name, whom it is for, when to use it, and its steps. */
function SkillDialog({ draft, close, lockAgent }: { draft: SkillDraft; close: () => void; lockAgent?: boolean }) {
	const [edit, setEdit] = useState(draft);
	const s = useModel(store);
	const field = useId();
	const was = draft.was;
	// A skill in a folder of the owner's own (pine.json names it), or one of a single conversation, is read here and changed elsewhere.
	const managed = !was || (was.managed && was.scope !== "local");
	const save = async () => {
		const done = await store.attempt(() => api.addSkill({ name: edit.name.trim(), description: edit.description.trim(), instructions: edit.instructions, agent: edit.agent || undefined }));
		if (!done) return;
		store.flash(`${done.replaced ? "Saved" : "Added"} the skill ${done.name}.`, "good");
		changed();
		close();
	};
	return (
		<Dialog open onOpenChange={(open) => open || close()}>
			<DialogContent showCloseButton={false} className="sm:max-w-3xl">
				<DialogHeader>
					<DialogTitle>{was ? was.name : "New skill"}</DialogTitle>
					<DialogDescription>{managed ? "A saved checklist for a specific task. The agent always sees the “When to use it” summary and opens the full steps only when needed." : was?.fromExtension ? `This skill comes from the extension “${was.fromExtension}”. Update or remove that extension under Extensions to change it.` : was?.own ? `This skill lives in ${agentName(was.agent ?? "")}'s own skill folder at ${tilde(was.dir)}, where ${was.agent} can edit it itself.` : was?.scope === "local" ? `This skill only exists in ${agentName(was.agent ?? "")}'s chat “${was.session}”. Ask the agent in that chat if you want to change it.` : was?.standard ? `This skill comes from ~/.agents/skills at ${tilde(was.dir)} (read-only in Pine). Edit its files directly there, or disable standard skills under Settings › Skills.` : "This skill comes from a folder you added in pine.json. Edit the files directly in that folder."}</DialogDescription>
				</DialogHeader>
				<ScrollArea className="-mx-4 flex min-h-0 min-w-0 flex-1 flex-col wrap-break-word *:data-[slot=scroll-area-viewport]:scroll-fade">
					<ScrollContent>
						<FieldGroup className="px-4 select-text">
							<FieldGroup className={FORM_GRID}>
								<Field>
									<FieldLabel htmlFor={`${field}-name`}>Name</FieldLabel>
									<Input id={`${field}-name`} className="font-mono" disabled={!!was} value={edit.name} onChange={(e) => setEdit({ ...edit, name: e.target.value.toLowerCase() })} placeholder="invoices" />
									{was ? null : <FieldDescription>Lowercase letters, numbers, and single dashes (-) only.</FieldDescription>}
								</Field>
								{was || lockAgent ? (
									<Field>
										<FieldLabel htmlFor={`${field}-for`}>For</FieldLabel>
										<Input id={`${field}-for`} disabled value={edit.agent ? (was?.session ? `${agentName(edit.agent)}, in “${was.session}”` : agentName(edit.agent)) : was?.agents?.length ? was.agents.map(agentName).join(", ") : "all agents"} />
									</Field>
								) : (
									<ForField id={`${field}-for`} items={whom(s.agents)} value={edit.agent} onChange={(agent) => setEdit({ ...edit, agent })} />
								)}
								<Field className="col-span-full">
									<FieldLabel htmlFor={`${field}-description`}>When to use it</FieldLabel>
									<Textarea id={`${field}-description`} className="min-h-14 max-h-30" value={edit.description} onChange={(e) => setEdit({ ...edit, description: e.target.value })} readOnly={!managed} />
								</Field>
							</FieldGroup>
							<div className="flex h-80 overflow-hidden rounded-lg border">
								<Editor file="SKILL.md" text={edit.instructions} readOnly={!managed} onChange={(instructions) => setEdit((x) => ({ ...x, instructions }))} onSave={() => void save()} />
							</div>
						</FieldGroup>
					</ScrollContent>
				</ScrollArea>
				<DialogFooter>
					{was && removable(was) ? <RemoveSkill skill={was} onRemoved={close} /> : null}
					<DialogClose render={<Button variant="outline" />}>{managed ? "Cancel" : "Close"}</DialogClose>
					{managed ? <Button disabled={!edit.name.trim() || !edit.description.trim() || !edit.instructions.trim()} data-action="submit" data-create={was ? undefined : ""} onClick={() => void save()}>{was ? "Save changes" : "Add skill"}</Button> : null}
				</DialogFooter>
			</DialogContent>
		</Dialog>
	);
}

/** A folder of an agent's workspace made a skill folder: where it is, and what that means next to a skill pine keeps. */
function SkillFolderDialog({ agent, workspace, close }: { agent: string; workspace?: string; close: () => void }) {
	const [folder, setFolder] = useState("");
	const field = useId();
	const add = async () => {
		const done = await store.attempt(() => api.addSkillFolder(agent, folder.trim()));
		if (!done) return;
		store.flash(`${tilde(done.dir)} is a skill folder of ${agentName(agent)} now, with ${plural(done.skills.length, "skill")}.`, "good");
		changed();
		close();
	};
	return (
		<Dialog open onOpenChange={(open) => open || close()}>
			<DialogContent showCloseButton={false}>
				<DialogHeader>
					<DialogTitle>Add a skill folder</DialogTitle>
					<DialogDescription>Pick a folder inside {agentName(agent)}'s workspace where {agentName(agent)} can write and update its own skills. Any subfolder containing a SKILL.md file counts as a skill.</DialogDescription>
				</DialogHeader>
				<DialogFields>
					<Field>
						<FieldLabel htmlFor={`${field}-folder`}>Folder</FieldLabel>
						<Input id={`${field}-folder`} className="font-mono" value={folder} onChange={(e) => setFolder(e.target.value)} placeholder="skills" onKeyDown={(e) => e.key === "Enter" && folder.trim() && void add()} />
						<FieldDescription>{workspace ? `Must already exist inside ${tilde(workspace)}.` : `Must already exist inside ${agentName(agent)}'s workspace.`}</FieldDescription>
					</Field>
					<Alert>
						<InfoIcon />
						<AlertTitle>{agentName(agent)} changes these skills without asking you</AlertTitle>
						<AlertDescription>Handy for notes and skills that grow over time. After {agentName(agent)} reads outside content (like a web page), Pine asks for your OK before letting it edit these files in Safe and Manual modes, though not in Auto or Bypass modes. If you want a skill the agent can't change itself, use "New skill" instead.</AlertDescription>
					</Alert>
				</DialogFields>
				<DialogFooter>
					<DialogClose render={<Button variant="outline" />}>Cancel</DialogClose>
					<Button disabled={!folder.trim()} data-action="submit" data-create="" onClick={() => void add()}>Add skill folder</Button>
				</DialogFooter>
			</DialogContent>
		</Dialog>
	);
}

/** Skills: those for all agents (no `agent`), or one agent's own and its conversations'. A row opens the skill. An agent's also lists its skill folders. */
function SkillList({ agent, workspace }: { agent?: string; workspace?: string }) {
	useModel(LISTS);
	const skills = useLoad(() => api.skills(), [LISTS.v]);
	// (An older pine has no skill folders to list.)
	const folders = useLoad(() => (agent ? api.skillFolders().catch(() => []) : Promise.resolve([])), [LISTS.v, agent]);
	const [adding, setAdding] = useState(false);
	const list = skills.data?.filter((x) => (agent ? x.agent === agent : x.scope === "global"));
	const mine = (folders.data ?? []).filter((f) => f.agent === agent);
	const removeFolder = async (dir: string) => {
		if (!agent || !(await store.attempt(() => api.removeSkillFolder(agent, dir)))) return;
		store.flash(`${tilde(dir)} is no longer a skill folder. Its files are where they were.`);
		changed();
	};
	const compactEmpty = Boolean(agent && list && !list.length && !mine.length);
	return (
		<>
		{agent && adding ? <SkillFolderDialog agent={agent} workspace={workspace} close={() => setAdding(false)} /> : null}
		<Section
			title={agent ? "Skills" : "For all agents"}
			data-find={agent ? "agent-skills" : undefined}
			about={agent ? `Saved checklists that only ${agentName(agent)} uses.` : "Saved checklists that every agent can use."}
			flush
			actions={<>
					{agent ? <Button variant="outline" size="sm" className={SECTION_ACTION} data-action="add-skill-folder" onClick={() => setAdding(true)}><FolderIcon data-icon="inline-start" />Add skill folder</Button> : null}
					<Button variant="outline" size="sm" className={SECTION_ACTION} data-action="new-skill" onClick={() => openThing({ kind: "skill", agent })}><PlusIcon data-icon="inline-start" />New skill</Button>
				</>}
		>
			{compactEmpty ? null : (
				<>
					{mine.length ? (
						<ItemGroup className={cn(FLUSH_LIST, list?.length && "border-b")}>
							{mine.map((f, idx) => (
								<Fragment key={f.dir}>
									{idx > 0 ? <ItemSeparator className="my-0" /> : null}
									<SettingsItem
										variant="default"
										data-find={`skill-folder:${f.dir}`}
										media={<FolderIcon />}
										mediaVariant="icon"
										title={<>
												<span className="font-mono">{f.folder}</span>
												<Badge variant="secondary">skill folder</Badge>
											</>}
										description={`${f.skills.length ? plural(f.skills.length, "skill") : "No skills yet"} · ${agentName(agent ?? "")} edits these itself in ${tilde(f.dir)}.`}
										actions={f.listed ? <RemoveButton what={`${f.folder} as a skill folder (its files stay)`} onRemove={() => removeFolder(f.dir)} /> : null}
									/>
								</Fragment>
							))}
						</ItemGroup>
					) : null}
					<Listed load={skills} list={list} bars={agent ? 1 : 3} empty={mine.length ? null : <NoneYet agent={agent} icon={BookIcon} title="No skills for all agents">Tell an agent “make a skill of this” to save a workflow, or click New skill to write one yourself.</NoneYet>}>
						{(x) => (
							// The row opens the skill; the bin lies over its end, since a button can't hold another.
							<div key={x.dir} className="relative min-w-0">
								<SettingsItem
									variant="default"
									className={removable(x) ? "pr-12" : undefined}
									data-find={`skill:${x.dir}`}
									render={<button type="button" />}
									onClick={() => openThing({ kind: "skill", skill: x })}
									title={<>
											{x.name}
											<OnlyIn session={x.session} />
											{x.managed ? null : <Badge variant="secondary">{x.own ? "in a skill folder" : x.fromExtension ? `from ${x.fromExtension}` : x.standard ? "~/.agents/skills" : "in your own folder"}</Badge>}
											{x.scope === "global" && x.agents?.length ? <Badge variant="secondary">{x.agents.map(agentName).join(", ")}</Badge> : null}
										</>}
									description={short(x.description, 220)}
									actions={<ChevronRightIcon className="size-4 text-muted-foreground" />}
								/>
								{removable(x) ? <RemoveSkill skill={x} row /> : null}
							</div>
						)}
					</Listed>
				</>
			)}
		</Section>
		</>
	);
}

function Skills() {
	useModel(LISTS);
	const settings = useLoad(() => api.settings(), [LISTS.v]);
	const skills = useLoad(() => api.skills(), [LISTS.v]);
	const standardSetting = settings.data?.find((x) => x.key === "defaults.standardSkills");
	return (
		<Page title="Skills">
			<Section title="Standard skills" data-find="skills-standard" about="Shared read-only skills from ~/.agents/skills and from .agents/skills and .claude/skills inside an opened project folder.">
				<SettingsRows>
					{standardSetting ? <SettingRow s={standardSetting} reload={() => (settings.reload(), changed())} /> : settings.loading ? <FieldSkeleton data-setting-key="defaults.standardSkills" /> : null}
				</SettingsRows>
			</Section>
			<SkillList />
			<AgentsOwn own={ownBy(skills.data, (x) => x.agent, (x) => x.name)} find="skills" about="Skills that belong to just one agent. Click an agent to open its page." />
		</Page>
	);
}

// ---- extensions -------------------------------------------------------------------------------------

/** What an extension brings, in a line. */
const brings = (x: Extension) => [x.extensions.length ? `${x.extensions.length} extension file${x.extensions.length === 1 ? "" : "s"}` : "", x.skills.length ? `skill${x.skills.length === 1 ? "" : "s"} ${x.skills.join(", ")}` : ""].filter(Boolean).join(", ") || "nothing pine loads";
/** Where a source comes from, in words. */
const cameFrom = (x: { kind: string; source: string; from?: string }) => (x.kind === "npm" ? "npm" : x.kind === "git" ? x.source.replace(/^git:/, "").replace(/@[^@/]*$/, "") : x.kind === "file" ? "a file you placed yourself" : (x.from ?? "a file copied into pine"));

/**
 * Install an extension: a source is looked up first (what it is, pinned to a version), and what was found
 * is what gets installed. Two steps in one dialog, since an extension is a program inside pine.
 */
function InstallExtensionDialog({ agent, source, close }: { agent?: string; source?: string; close: () => void }) {
	const s = useModel(store);
	const field = useId();
	const [edit, setEdit] = useState({ source: source ?? "", agent: agent ?? "", scripts: false });
	const [found, setFound] = useState<ExtensionProposal>();
	const [busy, setBusy] = useState(false);
	const work = async <T,>(what: () => Promise<T>) => {
		setBusy(true);
		try {
			return await store.attempt(what);
		} finally {
			setBusy(false);
		}
	};
	const look = async () => setFound((await work(() => api.proposeExtension(edit.source.trim()))) || undefined);
	const install = async () => {
		if (!found) return;
		// A copied file is named again by where it lies: its pinned name says only where pine will keep it.
		const made = await work(() => api.installExtension({ source: found.kind === "local" ? (found.from ?? edit.source.trim()) : found.source, agent: edit.agent || undefined, scripts: edit.scripts }));
		if (!made) return;
		store.flash(`Installed the extension ${made.name}.`, "good");
		changed();
		close();
	};
	return (
		<Dialog open onOpenChange={(open) => open || busy || close()}>
			<DialogContent showCloseButton={false} className="sm:max-w-2xl">
				<DialogHeader>
					<DialogTitle>Install an extension</DialogTitle>
					<DialogDescription>Install a pi extension or package to add new tools and features. Pine copies it into Pine's folder, locks it to one version, and never auto-updates it.</DialogDescription>
				</DialogHeader>
				<DialogFields className="select-text">
					<Field data-disabled={busy || undefined}>
						<FieldLabel htmlFor={`${field}-source`}>Source</FieldLabel>
						<Input
							id={`${field}-source`}
							className="font-mono"
							autoFocus
							disabled={busy}
							value={edit.source}
							placeholder="npm:pi-example"
							onChange={(e) => (setEdit({ ...edit, source: e.target.value }), setFound(undefined))}
							onKeyDown={(e) => e.key === "Enter" && edit.source.trim() && !found && void look()}
						/>
						<FieldDescription>
							Paste an npm package (<code>npm:name</code> or <code>npm:name@1.2.3</code>), a git link (<code>git:github.com/owner/repo</code>), or a local file or folder path on the computer running Pine.
						</FieldDescription>
					</Field>
					{agent ? null : <ForField id={`${field}-for`} items={whom(s.agents)} value={edit.agent} onChange={(a) => setEdit({ ...edit, agent: a })} />}
					{found ? (
						<>
							<ItemGroup data-find="extension-found">
								<SettingsItem title={<>{found.name}{found.version ? <Badge variant="secondary">{found.version}</Badge> : null}</>} description={found.description ?? "No description provided."} />
								<SettingsItem title="From" description={cameFrom(found)} />
							</ItemGroup>
							{found.kind === "local" ? null : (
								<Field orientation="horizontal">
									<FieldContent className="min-w-0">
										<FieldLabel htmlFor={`${field}-scripts`}>Run its install scripts</FieldLabel>
										<FieldDescription>Some packages run their own setup code during install to compile or build files. Leave this off unless the package specifically says it needs it.</FieldDescription>
									</FieldContent>
									<Switch id={`${field}-scripts`} checked={edit.scripts} onCheckedChange={(scripts) => setEdit({ ...edit, scripts })} />
								</Field>
							)}
							<Alert>
								<TriangleAlertIcon />
								<AlertDescription>Extensions are real programs. They run inside Pine with your full computer permissions (outside the sandbox) in every chat for {edit.agent ? agentName(edit.agent) : "all agents"}. Only install extensions you trust.</AlertDescription>
							</Alert>
						</>
					) : null}
				</DialogFields>
				<DialogFooter>
					<DialogClose render={<Button variant="outline" disabled={busy} />}>Cancel</DialogClose>
					{found ? (
						<Button data-action="install" disabled={busy} onClick={() => void install()}>{busy ? <Spinner data-icon="inline-start" /> : null}{busy ? "Installing" : "Install"}</Button>
					) : (
						<Button disabled={busy || !edit.source.trim()} onClick={() => void look()}>{busy ? <Spinner data-icon="inline-start" /> : null}Look it up</Button>
					)}
				</DialogFooter>
			</DialogContent>
		</Dialog>
	);
}

/** An installed extension, opened: what it is, where it came from, what it brings; update and remove. */
function ExtensionDialog({ x, close }: { x: Extension; close: () => void }) {
	const [busy, setBusy] = useState(false);
	// What an update would bring: not asked yet (undefined), nothing newer (null), or the version.
	const [next, setNext] = useState<string | null>();
	const work = async <T,>(what: () => Promise<T>) => {
		setBusy(true);
		try {
			return await store.attempt(what);
		} finally {
			setBusy(false);
		}
	};
	const check = async () => {
		const seen = await work(() => api.updateExtension(x.source, x.agent, true));
		if (seen) setNext(seen.to);
	};
	const update = async () => {
		const done = await work(() => api.updateExtension(x.source, x.agent));
		if (!done) return;
		store.flash(done.updated ? `Updated ${x.name} to ${done.to}.` : `${x.name} is up to date.`, "good");
		changed();
		close();
	};
	const remove = async () => {
		if (!(await work(() => api.removeExtension(x.source, x.agent)))) return;
		store.flash(`Removed the extension ${x.name}.`);
		changed();
		close();
	};
	const updates = x.managed && x.kind !== "local" && !x.problem;
	return (
		<Dialog open onOpenChange={(open) => open || busy || close()}>
			<DialogContent showCloseButton={false} className="sm:max-w-2xl">
				<DialogHeader>
					<DialogTitle>{x.name}</DialogTitle>
					<DialogDescription>{x.description ?? "No description provided."}</DialogDescription>
				</DialogHeader>
				<ScrollArea className="-mx-4 flex max-h-[65vh] min-h-0 min-w-0 flex-col wrap-break-word *:data-[slot=scroll-area-viewport]:scroll-fade">
					<ScrollContent>
						<FieldGroup className="px-4 select-text">
							{x.problem ? <Alert variant="destructive"><TriangleAlertIcon /><AlertDescription>{x.problem}</AlertDescription></Alert> : null}
							<ItemGroup>
								<SettingsItem title="Version" description={x.version ?? "Not specified"} />
								<SettingsItem title="For" description={x.agent ? agentName(x.agent) : "all agents"} />
								<SettingsItem title="From" description={cameFrom(x)} />
								{x.kind === "npm" || x.kind === "git" ? <SettingsItem title="Source" description={<code>{x.source}</code>} /> : null}
								<SettingsItem title="Brings" description={brings(x)} />
								{x.unused.length ? <SettingsItem title="Not used by pine" description={x.unused.join(", ")} /> : null}
							</ItemGroup>
							{x.managed ? null : <FieldDescription>You added this file manually in {x.path}. Pine loads it as-is. To remove or change it, edit that folder directly.</FieldDescription>}
							{next === null ? <FieldDescription>You're already on the latest version.</FieldDescription> : null}
						</FieldGroup>
					</ScrollContent>
				</ScrollArea>
				<DialogFooter>
					{x.managed ? <RemoveButton what={`the extension ${x.name}`} size="default" className="sm:mr-auto" onRemove={remove} /> : null}
					<DialogClose render={<Button variant="outline" disabled={busy} />}>Close</DialogClose>
					{updates ? (
						next ? (
							<Button disabled={busy} onClick={() => void update()}>{busy ? <Spinner data-icon="inline-start" /> : null}Update to {next}</Button>
						) : (
							<Button variant="outline" disabled={busy || next === null} onClick={() => void check()}>{busy ? <Spinner data-icon="inline-start" /> : null}Check for an update</Button>
						)
					) : null}
				</DialogFooter>
			</DialogContent>
		</Dialog>
	);
}

/** Extensions: those for all agents (no `agent`), or one agent's own. A row opens the extension. */
function ExtensionList({ agent }: { agent?: string }) {
	useModel(LISTS);
	const all = useLoad(() => api.extensions(), [LISTS.v]);
	const list = all.data?.filter((x) => (agent ? x.agent === agent : x.scope === "global"));
	const compactEmpty = Boolean(agent && list && !list.length);
	return (
		<Section
			title={agent ? "Extensions" : "For all agents"}
			data-find={agent ? "agent-extensions" : undefined}
			about={agent ? `Extensions loaded only for ${agentName(agent)}.` : "Extensions loaded for every agent."}
			flush
			actions={<Button data-create="" size="sm" className={SECTION_ACTION} onClick={() => openThing({ kind: "extension", agent })}><PlusIcon data-icon="inline-start" />Install extension</Button>}
		>
			{compactEmpty ? null : (
				<Listed load={all} list={list} bars={agent ? 1 : 3} empty={<NoneYet agent={agent} icon={BlocksIcon} title="No extensions">Click Install extension here, or ask the main agent (for example, “install the extension npm:name”).</NoneYet>}>
					{(x) => (
						<SettingsItem
							key={`${x.agent ?? ""}:${x.source}`}
							variant="default"
							data-find={`extension:${x.agent ?? ""}:${x.source}`}
							render={<button type="button" />}
							onClick={() => openThing({ kind: "extension", extension: x })}
							title={<>
									{x.name}
									{x.version ? <Badge variant="secondary">{x.version}</Badge> : null}
									{x.managed ? null : <Badge variant="secondary">placed by you</Badge>}
									{x.problem ? <Badge variant="destructive">not installed</Badge> : null}
								</>}
							description={short(x.description ?? brings(x), 220)}
							actions={<ChevronRightIcon className="size-4 text-muted-foreground" />}
						/>
					)}
				</Listed>
			)}
		</Section>
	);
}

/** What pi itself has on this computer, to bring over. Shown only while there is something pine does not have. */
function FromPi() {
	useModel(LISTS);
	const pi = useLoad(() => api.piExtensions(), [LISTS.v]);
	const list = pi.data?.filter((x) => !x.installed);
	if (!list?.length) return null;
	return (
		<Section title="In pi" data-find="extensions-pi" about="Extensions found in pi on this computer. Click Install to copy one into Pine." flush>
			<ItemGroup className={FLUSH_LIST}>
				{list.map((x, idx) => (
					<Fragment key={x.source}>
						{idx > 0 ? <ItemSeparator className="my-0" /> : null}
						<SettingsItem
							variant="default"
							title={<>{x.name}{x.version ? <Badge variant="secondary">{x.version}</Badge> : null}</>}
							description={short(x.description ?? x.source, 220)}
							actions={<Button data-create="" size="sm" onClick={() => openThing({ kind: "extension", source: x.source })}>Install</Button>}
						/>
					</Fragment>
				))}
			</ItemGroup>
		</Section>
	);
}

function Extensions() {
	const s = useModel(store);
	useModel(LISTS);
	const all = useLoad(() => api.extensions(), [LISTS.v]);
	return (
		<Page title="Extensions" lead="Extensions run inside Pine with your full computer permissions, outside the sandbox.">
			<ExtensionList />
			<AgentsOwn own={ownBy(all.data, (x) => x.agent, (x) => x.name)} find="extensions" about="Extensions loaded for just one agent. Click an agent to open its page." />
			<FromPi />
			<Section title="Catalogs" about="Browse and install Pine agents and plugins from Git or local catalogs.">
				<CatalogsTab onOpenAgent={(id) => s.setSettingsPlace("agents", id)} />
			</Section>
		</Page>
	);
}


// ---- events: sources, schedules, routes -----------------------------------------------------------------

/** One option of a source type, drawn by what its schema says it is. */
function OptionField({ name, schema, required, value, onChange }: { name: string; schema: any; required: boolean; value: unknown; onChange: (v: unknown) => void }) {
	const type = schema?.type ?? (schema?.anyOf ? "any" : "string");
	const label = `${name}${required ? " *" : ""}`;
	const hint: string | undefined = schema?.description;
	const id = useId();
	if (type === "boolean")
		return (
			<Field orientation="horizontal" className="col-span-full">
				<FieldContent>
					<FieldLabel htmlFor={id}>{label}</FieldLabel>
					{hint ? <FieldDescription>{hint}</FieldDescription> : null}
				</FieldContent>
				<Switch id={id} checked={value === true} onCheckedChange={onChange} />
			</Field>
		);
	if (Array.isArray(schema?.enum)) {
		const items = [{ value: "", label: "not set" }, ...schema.enum.map((v: string) => ({ value: v, label: v }))];
		return (
			<Field>
				<FieldLabel htmlFor={id}>{label}</FieldLabel>
				<Choose id={id} items={items} value={String(value ?? "")} onChange={(v) => onChange(v || undefined)} required={required} />
				{hint ? <FieldDescription>{hint}</FieldDescription> : null}
			</Field>
		);
	}
	if (type === "number" || type === "integer")
		return (
			<Field>
				<FieldLabel htmlFor={id}>{label}</FieldLabel>
				<Input id={id} aria-required={required || undefined} value={value === undefined ? "" : String(value)} onChange={(e) => onChange(e.target.value === "" ? undefined : Number(e.target.value))} inputMode="decimal" />
				{hint ? <FieldDescription>{hint}</FieldDescription> : null}
			</Field>
		);
	if (type === "array")
		return (
			<Field className="col-span-full">
				<FieldLabel htmlFor={id}>{label}</FieldLabel>
				<Input id={id} aria-required={required || undefined} className="font-mono" value={Array.isArray(value) ? value.join(", ") : ""} onChange={(e) => onChange(e.target.value.trim() ? e.target.value.split(",").map((x) => x.trim()).filter(Boolean) : undefined)} />
				<FieldDescription>{`${hint ?? ""} Separate several with commas.`.trim()}</FieldDescription>
			</Field>
		);
	if (type === "object" || type === "any")
		return (
			<Field className="col-span-full">
				<FieldLabel htmlFor={id}>{label}</FieldLabel>
				<Input id={id} aria-required={required || undefined} className="font-mono" value={typeof value === "string" ? value : value === undefined ? "" : JSON.stringify(value)} onChange={(e) => onChange(e.target.value === "" ? undefined : e.target.value)} />
				<FieldDescription>{`${hint ?? ""} As JSON.`.trim()}</FieldDescription>
			</Field>
		);
	return (
		<Field className={String(hint ?? "").length > 90 ? "col-span-full" : undefined}>
			<FieldLabel htmlFor={id}>{label}</FieldLabel>
			<Input id={id} aria-required={required || undefined} className="font-mono" value={String(value ?? "")} onChange={(e) => onChange(e.target.value === "" ? undefined : e.target.value)} />
			{hint ? <FieldDescription>{hint}</FieldDescription> : null}
		</Field>
	);
}

/** The content of a stock Dialog: a new source in two steps, its options then what it will do. */
function NewSource({ types, agent, defaultAgent, made }: { types: SourceType[]; agent?: string; defaultAgent?: string; made: () => void }) {
	const [f, setF] = useState({ name: "", type: "", description: "", agent: agent ?? defaultAgent ?? "", own: false, note: "" });
	const [options, setOptions] = useState<Record<string, unknown>>({});
	const [plan, setPlan] = useState<Awaited<ReturnType<typeof api.proposeSource>>>();
	const [values, setValues] = useState<Record<string, string>>({});
	const [busy, setBusy] = useState(false);
	const s = useModel(store);
	const field = useId();
	const forItems = whom(s.agents);
	const typeItems = [{ value: "", label: "Choose a source type…" }, ...types.map((t) => ({ value: t.name, label: `${t.name}: ${short(t.summary, 80)}` }))];
	const type = types.find((t) => t.name === f.type);
	const props = Object.entries<any>(type?.options?.properties ?? {}).filter(([, schema]) => schema?.secret !== true);
	const required = new Set(type?.options?.required ?? []);
	// What was typed as JSON is handed on as what it says.
	const clean = () => Object.fromEntries(Object.entries(options).filter(([, v]) => v !== undefined).map(([k, v]) => {
		const kind = type?.options?.properties?.[k]?.type;
		if (typeof v === "string" && (kind === "object" || kind === undefined && type?.options?.properties?.[k]?.anyOf)) {
			try {
				return [k, JSON.parse(v)];
			} catch {
				return [k, v];
			}
		}
		return [k, v];
	}));
	const check = async () => {
		setBusy(true);
		const p = await store.attempt(() => api.proposeSource({ name: f.name.trim(), type: f.type, options: clean(), agent: f.agent || undefined }));
		setBusy(false);
		if (p) (setPlan(p), setValues({}));
	};
	const add = async () => {
		setBusy(true);
		const done = await store.attempt(() => api.addSource({ name: f.name.trim(), type: f.type, description: f.description.trim() || type?.summary || f.type, options: clean(), agent: f.agent || undefined, own: f.own || undefined, values: plan?.needs.length ? values : undefined }));
		if (done && f.note.trim()) {
			const note = f.note.trim();
			await store.attempt(() => (f.agent ? api.subscribe(f.agent, done.name, { note }) : api.subscribeAll(done.name, { note })));
		}
		setBusy(false);
		if (!done) return;
		store.flash(`Added the source ${done.name}.${done.tell ? ` ${done.tell}` : ""}`, "good", done.tell ? 12_000 : 4000);
		made();
	};
	return (
		<>
			<DialogHeader>
				<DialogTitle>New source</DialogTitle>
			</DialogHeader>
			<ScrollArea className="-mx-4 flex max-h-[50vh] min-w-0 wrap-break-word min-h-0 flex-col *:data-[slot=scroll-area-viewport]:scroll-fade">
				<ScrollContent className="flex flex-col gap-3 px-4 select-text">
					{plan ? (
						<>
							<div><b>{f.name}</b> ({f.type}) for {f.agent ? agentName(f.agent) : "all agents"} will:</div>
							<ul className="list-disc pl-5">{plan.does.map((d, i) => <li key={i}>{d}</li>)}</ul>
							{plan.owner ? (
								<Alert>
									<TriangleAlertIcon />
									<AlertDescription>Events from this source are trusted like messages you typed yourself, so the agent can use all of its tools.</AlertDescription>
								</Alert>
							) : null}
							<FieldGroup>
								{plan.needs.map((n) => {
									const at = n.label.indexOf(": ");
									return (
										<Field key={n.name}>
											<FieldLabel htmlFor={`${field}-need-${n.name}`}>{at > 0 ? n.label.slice(0, at) : n.name}</FieldLabel>
											<Input id={`${field}-need-${n.name}`} className="font-mono" type="password" autoComplete="off" value={values[n.name] ?? ""} onChange={(e) => setValues({ ...values, [n.name]: e.target.value })} />
											<FieldDescription>{`${at > 0 ? n.label.slice(at + 2) : ""} Saved in Pine's .env file, where no agent can read it.`.trim()}</FieldDescription>
										</Field>
									);
								})}
								<Field>
									<FieldLabel htmlFor={`${field}-note`}>Wake an agent right away</FieldLabel>
									<Input id={`${field}-note`} placeholder="for example: file the scan and tell me what it is" value={f.note} onChange={(e) => setF({ ...f, note: e.target.value })} />
									<FieldDescription>{`Tell the agent what to do when something arrives. If you fill this in, ${f.agent ? agentName(f.agent) : "all agents"} will start listening right away. Leave it blank if you want to connect listeners later.`}</FieldDescription>
								</Field>
							</FieldGroup>
						</>
					) : (
						<FieldGroup className={FORM_GRID}>
							<Field>
								<FieldLabel htmlFor={`${field}-name`}>Name</FieldLabel>
								<Input id={`${field}-name`} autoFocus className="font-mono" placeholder="scans" value={f.name} onChange={(e) => setF({ ...f, name: e.target.value.toLowerCase() })} />
								<FieldDescription>Lowercase letters, numbers, dashes (-), and underscores (_) only.</FieldDescription>
							</Field>
							{agent ? null : <ForField id={`${field}-for`} items={forItems} value={f.agent} onChange={(v) => setF({ ...f, agent: v })} />}
							<Field className="col-span-full">
								<FieldLabel htmlFor={`${field}-type`}>Type</FieldLabel>
								<Choose id={`${field}-type`} items={typeItems} value={f.type} onChange={(type) => (setF({ ...f, type }), setOptions({}))} />
								{type?.summary ? <FieldDescription>{type.summary}</FieldDescription> : null}
							</Field>
							{type ? (
								<Field className="col-span-full">
									<FieldLabel htmlFor={`${field}-description`}>Description</FieldLabel>
									<Input id={`${field}-description`} placeholder={type.summary} value={f.description} onChange={(e) => setF({ ...f, description: e.target.value })} />
								</Field>
							) : null}
							{props.map(([name, schema]) => <OptionField key={name} name={name} schema={schema} required={required.has(name)} value={options[name]} onChange={(v) => setOptions({ ...options, [name]: v })} />)}
							{type ? (
								<Field orientation="horizontal" className="col-span-full">
									<FieldContent>
										<FieldLabel htmlFor={`${field}-own`}>It counts as me</FieldLabel>
										<FieldDescription>Only turn this on for a folder or device that nobody else can touch. Pine will trust its events just like messages you sent yourself.</FieldDescription>
									</FieldContent>
									<Switch id={`${field}-own`} checked={f.own} onCheckedChange={(own) => setF({ ...f, own })} />
								</Field>
							) : null}
							{type ? <FieldDescription className="col-span-full">On the next screen, Pine will ask for any password or token this source needs.</FieldDescription> : null}
						</FieldGroup>
					)}
				</ScrollContent>
			</ScrollArea>
			<DialogFooter>{plan ? <><Button variant="outline" onClick={() => setPlan(undefined)}>Back</Button><Button disabled={busy || plan.needs.some((n) => !values[n.name]?.trim())} data-action="submit" data-create="" onClick={() => void add()}>Add source</Button></> : <><DialogClose render={<Button variant="outline" />}>Cancel</DialogClose><Button data-action="continue" disabled={busy || !f.name.trim() || !f.type} onClick={() => void check()}>Continue</Button></>}</DialogFooter>
		</>
	);
}


/**
 * Sources: those for all agents (no `agent`), or one agent's own and the sources for all agents it listens to.
 * Each row says who listens and lets you add or end a subscription.
 */
function Sources({ agent }: { agent?: string }) {
	const s = useModel(store);
	useModel(LISTS);
	const sources = useLoad(() => api.sources(), [LISTS.v]);
	const types = useLoad(() => api.sourceTypes());
	const adding = useRef<DialogRootActions>(null);
	const mine = (x: SourceInfo) => !!agent && x.subscribers.some((w) => subscriber(w).agent === agent);
	const list = sources.data?.filter((x) => (agent ? x.scope === agent || (x.scope === "global" && (mine(x) || x.subscribers.includes("all agents"))) : x.scope === "global"));
	const shared = sources.data?.filter((x) => agent && x.scope === "global" && !mine(x) && !x.subscribers.includes("all agents")) ?? [];
	const subscribe = async (name: string) => {
		const who = agent ?? (await store.pick({ title: `Who listens to ${name}?`, items: [{ value: "*", label: "All agents", about: "each in its main conversation" }, ...s.agents.map((a) => ({ value: a.id, label: agentName(a.id), about: "in its main conversation" }))] }));
		if (!who) return;
		const note = await store.pick({ title: "What should happen when it reports something?", items: [{ value: "-", label: "Nothing in particular", about: "the agent decides from the event" }], free: true, placeholder: "A note sent with each event" });
		if (note === undefined) return;
		const details = note === "-" ? {} : { note };
		const done = await store.attempt(() => (who === "*" ? api.subscribeAll(name, details) : api.subscribe(who, name, details)));
		if (done) (store.flash(`${who === "*" ? "All agents now listen" : `${agentName(who)} now listens`} to ${name}.`, "good"), changed());
	};
	const unsubscribe = async (name: string, who: string) => {
		const sub = subscriber(who);
		const done = await store.attempt(() => (who === "all agents" ? api.unsubscribeAll(name) : api.unsubscribe(sub.agent, name, sub.session)));
		if (done) changed();
	};
	const compactEmpty = Boolean(agent && list && !list.length);
	return (
		<Section
			title="Sources"
			data-find={agent ? "agent-sources" : "sources"}
			about={agent ? `Connections that wake ${agentName(agent)} up when something happens.` : "Watch folders, web pages, chats, emails, or devices and let your agents know when something happens."}
			flush
			actions={<>
				{agent && shared.length ? (
					<DropdownMenu>
						<DropdownMenuTrigger render={<Button variant="outline" size="sm" />}>Listen to<ChevronDownIcon data-icon="inline-end" /></DropdownMenuTrigger>
						<DropdownMenuContent align="end">
							<DropdownMenuGroup>
								{shared.map((x) => <DropdownMenuItem key={x.name} onClick={() => void subscribe(x.name)}>{x.name}</DropdownMenuItem>)}
							</DropdownMenuGroup>
						</DropdownMenuContent>
					</DropdownMenu>
				) : null}
				<Dialog actionsRef={adding}>
					<DialogTrigger render={<Button variant="outline" size="sm" className={SECTION_ACTION} data-action="new-source" disabled={!types.data} />}><PlusIcon data-icon="inline-start" />New source</DialogTrigger>
					<DialogContent showCloseButton={false} className="sm:max-w-2xl">{types.data ? <NewSource types={types.data} agent={agent} made={() => (adding.current?.close(), changed())} /> : <DialogHeader><DialogTitle>New source</DialogTitle></DialogHeader>}</DialogContent>
				</Dialog>
			</>}
		>
			{compactEmpty ? null : (
				<Listed load={sources} list={list} bars={agent ? 1 : 3} empty={<NoneYet agent={agent} icon={ZapIcon} title="No sources for all agents">Add a source here, or ask an agent things like “watch ~/Scans” or “tell me when the price drops”.</NoneYet>}>
					{(x) => {
						const all = x.subscribers.includes("all agents");
						// On an agent's page only its own subscriptions can be ended; "all agents" is ended on the Events page.
						const who = x.subscribers.filter((w) => (agent ? w !== "all agents" && subscriber(w).agent === agent : true));
						return (
							<SettingsItem
								key={`${x.scope}:${x.name}`}
								variant="default"
								data-find={`source:${x.scope}:${x.name}`}
								media={<span className={cn("size-2 rounded-full", x.error ? "bg-destructive" : x.running ? "bg-primary" : "bg-muted-foreground")} />}
								mediaVariant="icon"
								title={<>
										{x.name}
										<Badge variant="secondary">{x.type}</Badge>
										{agent && x.scope === "global" ? <Badge variant="secondary">for all agents</Badge> : null}
										{x.trust === "owner" ? <Badge>counts as you</Badge> : null}
									</>}
								description={<>
										{x.description ? <>{x.description}<br /></> : null}
										{x.error ? `not running: ${x.error}` : x.running ? (x.status ?? "running") : "idle, nobody is listening"} · {x.last ? `last event ${ago(x.last.ts)}, ${x.events} since pine started` : "no events since pine started"}
									</>}
								actionsClassName={SELECT_ACTION_GRID}
								actions={agent && x.scope === "global" ? undefined : <>
									<Choose
										row
										id={`source-trust-${x.scope}-${x.name}`}
										label={`Trust for ${x.name}`}
										items={[
											{ value: "untrusted", label: "Outside content" },
											{ value: "owner", label: "Trusted as you" },
										]}
										value={x.trust === "owner" ? "owner" : "untrusted"}
										onChange={(trust) => void store.attempt(() => api.setSourceTrust(x.name, trust as "owner" | "untrusted", x.scope === "global" ? undefined : x.scope)).then((r) => r && (store.flash(`Updated ${x.name}.`), changed()))}
									/>
									<RemoveButton className="col-start-2 @min-[36rem]/page:w-23" what={`the source ${x.name}`} onRemove={() => store.attempt(() => api.removeSource(x.name, x.scope === "global" ? undefined : x.scope)).then((r) => r && (store.flash(`Removed the source ${x.name}.`), changed()))} />
								</>}
							>
								<div className="flex flex-wrap items-center gap-1">
									{agent && all ? <Badge variant="secondary">all agents listen</Badge> : null}
									{who.map((w) => (
										<HoverTooltip key={w}>
											<TooltipTrigger render={<Button variant="outline" size="sm" aria-label={`Stop ${w} listening`} onClick={() => void unsubscribe(x.name, w)}>{agent ? (subscriber(w).session === "main" ? "main conversation" : subscriber(w).session === "new" ? "a new conversation each time" : `“${subscriber(w).session}”`) : w}<XIcon data-icon="inline-end" /></Button>} />
											<TooltipContent>Stop {w} listening</TooltipContent>
										</HoverTooltip>
									))}
									{agent && who.length ? null : <Button data-create="" size="sm" onClick={() => void subscribe(x.name)}><PlusIcon data-icon="inline-start" />{agent ? "Listen" : "Add listener"}</Button>}
								</div>
							</SettingsItem>
						);
					}}
				</Listed>
			)}
		</Section>
	);
}

const WHEN: Record<"cron" | "every" | "at" | "in" | "start", { label: string; name: string; hint: string; example: string }> = {
	cron: { label: "At set times", name: "Times", example: "0 7 * * 1-5", hint: "Cron format (minute hour day month weekday): 0 7 * * 1-5 runs weekdays at 7:00 AM; 30 18 * * * runs every day at 6:30 PM." },
	every: { label: "Every", name: "Interval", example: "6h", hint: "How often to repeat (at least 1 minute), like 30m, 6h, or 1d." },
	at: { label: "Once, at", name: "Moment", example: "2026-12-24 17:00", hint: "Runs one time at this date and time in your local timezone." },
	in: { label: "Once, in", name: "From now", example: "20m", hint: "Runs one time after waiting this long, like 20m or 2h." },
	// (No time to fill in: the choice says it all.)
	start: { label: "When pine starts", name: "", example: "", hint: "Runs every time Pine starts up (like after a computer restart). It won't run right now; the first run happens on the next start." },
};

/** The options or levels as the form takes them: one on each line; an option as "name: when it applies". */
function decideChoices(type: keyof typeof DECIDE_ANSWERS, text: string): { options?: Record<string, string>; levels?: string[] } {
	const lines = text.split("\n").map((l) => l.trim()).filter(Boolean);
	if (type === "score") return { levels: lines };
	if (type === "yesno") return {};
	return {
		options: Object.fromEntries(lines.map((l) => {
			const at = l.indexOf(":");
			return at > 0 ? [l.slice(0, at).trim(), l.slice(at + 1).trim() || l.slice(0, at).trim()] : [l, l];
		})),
	};
}

// What a route does when its event arrives: one of five, and the form shows the fields of that one only.
// `takes` is what of the form goes to POST /routes for it (checkRoute in src/admin.ts).
const ROUTE_DOES = {
	wake: { label: "Wake an agent", about: "Sends the event to an agent as a task in the chat you pick.", takes: ["agent", "session", "prompt"] },
	set: { label: "Set shared state", about: "Saves a value to shared state (state.<key>) that agents and other rules can read, without waking any agent.", takes: ["set"] },
	publish: { label: "Publish an event", about: "Creates a new event for another route, a listening agent, or an outgoing source like out/source/<name>.", takes: ["publish_topic", "publish_payload"] },
	ask: { label: "Ask a model", about: "Asks an AI model a single quick question (no tools or chat history) and publishes its reply as a new event in payload.text.", takes: ["call_prompt", "call_system", "call_model", "publish_topic"] },
	decide: { label: "Make a decision", about: "Uses a fast decision model to score or sort the event (yes/no chance, best choice, or rating level) and publishes the result in payload.answers.", takes: ["publish_topic"] },
} as const;

// How often a route fires: every event, at most once per pause with what came meanwhile (throttle), or a burst at its end (debounce).
const ROUTE_PACE = {
	every: { label: "Each event", time: "", about: "" },
	throttle: { label: "Limit how often", time: "At most one per", about: "Handles the first event right away, then collects any repeats during the wait time and handles them together when the timer ends. Great for noisy alarms." },
	debounce: { label: "Wait for a burst to end", time: "Once quiet for", about: "Waits until events stop arriving for this long, then handles the whole batch together. Great for a camera that uploads five photos in a row." },
} as const;

/**
 * A schedule in a dialog: When (set times, an interval, or once), Then (whom it wakes, with what task), a name.
 * New, or one there is (`schedule`), which is saved in its place. On an agent's page (`agent`) it is that agent's.
 */
export function ScheduleForm({ schedule: was, agent, defaultAgent, made }: { schedule?: Schedule; agent?: string; defaultAgent?: string; made: () => void }) {
	const s = useModel(store);
	const kindOf = (x?: Schedule): keyof typeof WHEN => (x?.start ? "start" : x?.every ? "every" : x?.at ? "at" : "cron");
	const [f, setF] = useState({ name: was?.name ?? "", kind: kindOf(was), when: was?.cron ?? was?.every ?? was?.at ?? "", task: was?.task ?? "", agent: was ? (was.scope === "global" ? "" : was.scope) : (agent ?? defaultAgent ?? "") });
	const [busy, setBusy] = useState(false);
	const field = useId();
	const fixed = !!was || !!agent;
	const forItems = [{ value: "", label: "All agents, each in its main conversation" }, ...s.agents.map((a) => ({ value: a.id, label: was?.session && was.session !== "main" && was.scope === a.id ? `${agentName(a.id)}, in “${was.session}”` : `${agentName(a.id)}, in its main conversation` }))];
	const save = async () => {
		setBusy(true);
		const session = was?.session && was.session !== "main" ? was.session : undefined;
		const done = await store.attempt(() => api.addSchedule({ name: f.name.trim(), task: f.task.trim(), [f.kind]: f.kind === "start" ? true : f.when.trim(), agent: f.agent || undefined, session, replace: was?.name } as any));
		setBusy(false);
		if (!done) return;
		store.flash(`${was ? "Saved" : "Scheduled"} ${done.name}: ${done.when}.`, "good");
		changed();
		made();
	};
	const remove = async () => {
		if (!was || !(await store.attempt(() => api.removeSchedule(was.name, was.scope === "global" ? undefined : was.scope)))) return;
		changed();
		made();
	};
	return (
		<>
			<DialogHeader>
				<DialogTitle>{was ? was.name : "New schedule"}</DialogTitle>
				<DialogDescription>At the time you pick (or whenever Pine starts), the agent gets this task just as if you typed it yourself.</DialogDescription>
			</DialogHeader>
			<ScrollArea className="-mx-4 flex max-h-[50vh] min-w-0 wrap-break-word min-h-0 flex-col *:data-[slot=scroll-area-viewport]:scroll-fade">
				<ScrollContent>
					<FieldGroup className="px-4">
						<FieldSet>
							<FieldLegend>When</FieldLegend>
							<FieldGroup>
								<Field>
									<FieldLabel htmlFor={`${field}-kind`}>Runs</FieldLabel>
									<Choose id={`${field}-kind`} items={Object.entries(WHEN).map(([value, w]) => ({ value: value as keyof typeof WHEN, label: w.label }))} value={f.kind} onChange={(kind) => setF({ ...f, kind, when: "" })} />
									{f.kind === "start" ? <FieldDescription>{WHEN.start.hint}</FieldDescription> : null}
								</Field>
								{f.kind === "start" ? null : (
									<Field>
										<FieldLabel htmlFor={`${field}-when`}>{WHEN[f.kind].name}</FieldLabel>
										<Input id={`${field}-when`} className="font-mono" placeholder={WHEN[f.kind].example} value={f.when} onChange={(e) => setF({ ...f, when: e.target.value })} />
										<FieldDescription>{WHEN[f.kind].hint}</FieldDescription>
									</Field>
								)}
							</FieldGroup>
						</FieldSet>
						<FieldSeparator />
						<FieldSet>
							<FieldLegend>Then</FieldLegend>
							<FieldGroup>
								<Field>
									<FieldLabel htmlFor={`${field}-for`}>Wake</FieldLabel>
									<Choose id={`${field}-for`} items={forItems} value={f.agent} onChange={(agent) => setF({ ...f, agent })} disabled={fixed} />
									{fixed ? null : <FieldDescription>{f.agent ? `This schedule will show up on ${agentName(f.agent)}'s page.` : "Every agent gets this task, which is rarely what you want. Pick a single agent for most schedules."}</FieldDescription>}
								</Field>
								<Field>
									<FieldLabel htmlFor={`${field}-task`}>Task</FieldLabel>
									<Textarea id={`${field}-task`} className="min-h-14 max-h-44" placeholder="Look at my calendar for today and tell me what is coming." value={f.task} onChange={(e) => setF({ ...f, task: e.target.value })} />
									<FieldDescription>Write out everything the agent needs to know. This is the only prompt it gets when the schedule runs.</FieldDescription>
								</Field>
							</FieldGroup>
						</FieldSet>
						<FieldSeparator />
						<Field>
							<FieldLabel htmlFor={`${field}-name`}>Name</FieldLabel>
							<Input id={`${field}-name`} className="font-mono" placeholder="morning" value={f.name} onChange={(e) => setF({ ...f, name: e.target.value.toLowerCase() })} />
							<FieldDescription>Lowercase letters, numbers, dashes (-), and underscores (_) only.</FieldDescription>
						</Field>
					</FieldGroup>
				</ScrollContent>
			</ScrollArea>
			<DialogFooter>
				{was ? <RemoveButton what={`the schedule ${was.name}`} size="default" className="sm:mr-auto" onRemove={remove} /> : null}
				<DialogClose render={<Button variant="outline" />}>Cancel</DialogClose>
				<Button disabled={busy || !f.name.trim() || (f.kind !== "start" && !f.when.trim()) || !f.task.trim()} data-action="submit" data-create={was ? undefined : ""} onClick={() => void save()}>{was ? "Save changes" : "Add schedule"}</Button>
			</DialogFooter>
		</>
	);
}

/** The form for a new schedule (Storybook and the pages call it so). */
export const NewSchedule = ({ made, agent }: { made: () => void; agent?: string }) => <ScheduleForm made={made} agent={agent} />;

/** Schedules: those for all agents (no `agent`), or one agent's own. A row opens the schedule to change or remove it. */
export function Schedules({ agent }: { agent?: string }) {
	useModel(LISTS);
	const list = useLoad(() => api.schedules(), [LISTS.v]);
	const mine = list.data?.filter((x) => x.scope === (agent ?? "global"));
	const compactEmpty = Boolean(agent && mine && !mine.length);
	return (
		<Section
			title="Schedules"
			data-find={agent ? "agent-schedules" : "schedules"}
			about={agent ? `Tasks ${agentName(agent)} runs automatically on a timer or when Pine starts.` : "Scheduled tasks sent to every agent at once. Schedules for a single agent live on that agent's page."}
			flush
			actions={<Button variant="outline" size="sm" className={SECTION_ACTION} data-action="new-schedule" onClick={() => openThing({ kind: "schedule", agent })}><PlusIcon data-icon="inline-start" />New schedule</Button>}
		>
			{compactEmpty ? null : (
				<Listed load={list} list={mine} bars={agent ? 1 : 3} empty={<NoneYet agent={agent} icon={ClockIcon} title="No schedules for all agents">Most schedules belong to one agent. You'll find those on that agent's page.</NoneYet>}>
					{(x) => (
						<SettingsItem
							key={`${x.scope}:${x.name}`}
							variant="default"
							data-find={`schedule:${x.scope}:${x.name}`}
							render={<button type="button" />}
							onClick={() => openThing({ kind: "schedule", schedule: x })}
							title={<>
									{x.name}
									<OnlyIn session={x.session} />
									{x.paused ? <Badge variant="outline">paused</Badge> : x.next ? <Badge variant="secondary">next {new Date(x.next).toLocaleString("sv-SE").slice(0, 16)}</Badge> : null}
								</>}
							description={[
								<><span className="font-medium text-foreground">When</span> {x.when}</>,
								<><span className="font-medium text-foreground">Then</span> {x.task ? `wake ${wakes(x.scope, x.session)}: “${short(x.task, 160)}”` : `publish ${x.topic}`}</>,
							]}
							actions={<ChevronRightIcon className="size-4 text-muted-foreground" />}
						/>
					)}
				</Listed>
			)}
		</Section>
	);
}

const ROUTE_BLANK = { name: "", on: "", when: "", pace: "every" as keyof typeof ROUTE_PACE, time: "", does: "wake" as keyof typeof ROUTE_DOES, agent: "", session: "", prompt: "", set: "", publish_topic: "", publish_payload: "", call_prompt: "", call_system: "", call_model: "", decide_name: "", decide_type: "yesno" as keyof typeof DECIDE_ANSWERS, decide_question: "", decide_choices: "", decide_data: "", decide_by: "" };
type RouteFields = typeof ROUTE_BLANK;

/** A value as the form's text field holds it: text as it is, anything else as JSON. */
const asText = (v: unknown) => (v === undefined ? "" : typeof v === "string" ? v : JSON.stringify(v));

/**
 * A route as the form shows it, or nothing when it does more than the form can say: a command, two things
 * at once, several questions.
 */
function routeFields(r: Route): RouteFields | undefined {
	if (r.run) return undefined;
	const base: RouteFields = { ...ROUTE_BLANK, name: r.name, on: r.on.join(", "), when: r.when ? JSON.stringify(r.when) : "", pace: r.throttleMs ? "throttle" : r.debounceMs ? "debounce" : "every", time: r.throttleMs ? span(r.throttleMs) : r.debounceMs ? span(r.debounceMs) : "" };
	const acts = [r.agent && "wake", r.set && "set", r.call && "ask", r.ask && "decide", r.publish && !r.call && !r.ask && "publish"].filter(Boolean);
	if (acts.length !== 1 || ((r.call || r.ask) && r.publish?.payload !== undefined)) return undefined;
	if (r.agent) return { ...base, does: "wake", agent: r.agent, session: !r.session || r.session === "main" ? "" : r.session, prompt: r.prompt ?? "" };
	if (r.set) return { ...base, does: "set", set: JSON.stringify(r.set) };
	if (r.call) return { ...base, does: "ask", call_prompt: r.call.prompt, call_system: r.call.system ?? "", call_model: r.call.model ?? "", publish_topic: r.publish?.topic ?? "" };
	if (r.ask) {
		const questions = Object.entries(r.ask.questions);
		if (questions.length !== 1) return undefined;
		const [name, q] = questions[0];
		const choices = q.options ? Object.entries(q.options).map(([k, v]) => (v === k ? k : `${k}: ${v}`)).join("\n") : (q.levels ?? []).join("\n");
		return { ...base, does: "decide", decide_name: name, decide_type: q.type, decide_question: q.question, decide_choices: choices, decide_data: asText(r.ask.data), decide_by: r.ask.model ?? "", publish_topic: r.publish?.topic ?? "" };
	}
	return { ...base, does: "publish", publish_topic: r.publish!.topic, publish_payload: asText(r.publish!.payload) };
}

/**
 * A route in a dialog: When (topic, condition, pace), Then (one of five actions), a name. New, or one there is
 * (`route`), saved in its place. On an agent's page (`agent`) a new route wakes that agent unless you change it.
 */
export function RouteForm({ route: was, agent, defaultAgent, made, does: first = "wake" }: { route?: Route; agent?: string; defaultAgent?: string; made: () => void; does?: keyof typeof ROUTE_DOES }) {
	const s = useModel(store);
	useModel(LISTS);
	const models = useLoad(() => api.models(), [LISTS.v]);
	const [f, setF] = useState<RouteFields>(() => (was && routeFields(was)) || { ...ROUTE_BLANK, does: first, agent: agent ?? defaultAgent ?? "" });
	const decisions = useLoad(() => api.decisions());
	const [busy, setBusy] = useState(false);
	const field = useId();
	// Who makes a decision: a decision model by its name, a chat model, or the default model ("").
	const decideItems = (decisions.data?.models ?? []).map((d) => ({ value: d.name, label: `${d.name} (${d.where})` }));
	const decider = decisions.data?.models.find((d) => d.name === f.decide_by);
	const decideName = f.decide_name.trim() || "answer";
	const decideReady = decider && f.decide_question.trim() && (f.decide_type === "yesno" || f.decide_choices.split("\n").filter((l) => l.trim()).length >= 2) && f.publish_topic.trim();
	const agentItems = s.agents.map((a) => ({ value: a.id, label: agentName(a.id) }));
	const modelItems = modelChoices(models.data);
	const does = ROUTE_DOES[f.does];
	const pace = ROUTE_PACE[f.pace];
	const ready = f.name.trim() && f.on.trim() && (f.pace === "every" || f.time.trim()) && { wake: f.agent, set: f.set.trim(), publish: f.publish_topic.trim(), ask: f.call_prompt.trim() && f.publish_topic.trim(), decide: decideReady }[f.does];
	const add = async () => {
		// Only the chosen action's fields are sent: one typed under another action and left there would add a second action.
		const body: Record<string, string> = { name: f.name, on: f.on, when: f.when, ...(f.pace === "every" ? {} : { [f.pace]: f.time }) };
		for (const key of does.takes) body[key] = f[key];
		if (f.does === "decide") {
			body.ask_questions = JSON.stringify({ [decideName]: { type: f.decide_type, question: f.decide_question.trim(), ...decideChoices(f.decide_type, f.decide_choices) } });
			body.ask_data = f.decide_data;
			if (f.decide_by) body.ask_model = f.decide_by;
		}
		setBusy(true);
		// A route that changes keeps what the form does not show.
		Object.assign(body, routeKept(was, Boolean(body.agent?.trim())));
		if (was) body.replace = was.name;
		const done = await store.attempt(() => api.addRoute(Object.fromEntries(Object.entries(body).map(([k, v]) => [k, v.trim() || undefined]))));
		setBusy(false);
		if (!done) return;
		store.flash(`${was ? "Saved" : "Added"} the route ${done.name}: ${done.lines.join("; ").replace(/\.$/, "")}.${done.wider ? ` Note: ${done.wider}` : ""}`, done.wider ? "warn" : "good", 8000);
		changed();
		made();
	};
	const remove = async () => {
		if (!was || !(await store.attempt(() => api.removeRoute(was.name)))) return;
		changed();
		made();
	};
	return (
		<>
			<DialogHeader>
				<DialogTitle>{was ? was.name : "New route"}</DialogTitle>
				<DialogDescription>Automatically do something whenever a matching event arrives.{was?.of ? ` ${was.of} created this route for itself, so it only watches ${was.of}'s own sources and state.` : ""}</DialogDescription>
			</DialogHeader>
			<ScrollArea className="-mx-4 flex max-h-[50vh] min-w-0 wrap-break-word min-h-0 flex-col *:data-[slot=scroll-area-viewport]:scroll-fade">
				<ScrollContent>
					<FieldGroup className="px-4">
						<FieldSet>
							<FieldLegend>When</FieldLegend>
							<FieldGroup>
								<Field>
									<FieldLabel htmlFor={`${field}-on`}>An event arrives on</FieldLabel>
									<Input id={`${field}-on`} className="font-mono" placeholder="source/door/message" value={f.on} onChange={(e) => setF({ ...f, on: e.target.value })} />
									<FieldDescription>The event topic from the Event log (separate multiple topics with commas). Use + as a wildcard for one level (cam/+/motion) and # for everything underneath (source/door/#).</FieldDescription>
								</Field>
								<Field>
									<FieldLabel htmlFor={`${field}-when`}>Only if</FieldLabel>
									<Input id={`${field}-when`} className="font-mono" placeholder={'{"payload.value.open": true}'} value={f.when} onChange={(e) => setF({ ...f, when: e.target.value })} />
									<FieldDescription>{'Optional JSON filter to match only certain events, like {"payload.value.temperature": {"gt": 30}} for temperatures above 30.'}</FieldDescription>
								</Field>
								<Field>
									<FieldLabel htmlFor={`${field}-pace`}>How often</FieldLabel>
									<Choose id={`${field}-pace`} items={Object.entries(ROUTE_PACE).map(([value, p]) => ({ value: value as keyof typeof ROUTE_PACE, label: p.label }))} value={f.pace} onChange={(pace) => setF({ ...f, pace })} />
								</Field>
								{f.pace === "every" ? null : (
									<Field>
										<FieldLabel htmlFor={`${field}-time`}>{pace.time}</FieldLabel>
										<Input id={`${field}-time`} className="font-mono" placeholder="5m" value={f.time} onChange={(e) => setF({ ...f, time: e.target.value })} />
										<FieldDescription>{pace.about}</FieldDescription>
									</Field>
								)}
							</FieldGroup>
						</FieldSet>
						<FieldSeparator />
						<FieldSet>
							<FieldLegend>Then</FieldLegend>
							<FieldGroup>
								<Field>
									<FieldLabel htmlFor={`${field}-does`}>What happens</FieldLabel>
									<Choose id={`${field}-does`} items={Object.entries(ROUTE_DOES).map(([value, d]) => ({ value: value as keyof typeof ROUTE_DOES, label: d.label }))} value={f.does} onChange={(does) => setF({ ...f, does })} />
									<FieldDescription>{does.about}</FieldDescription>
								</Field>
								{f.does === "wake" ? (
									<>
										<Field>
											<FieldLabel htmlFor={`${field}-agent`}>Agent</FieldLabel>
											<Choose id={`${field}-agent`} items={agentItems} value={f.agent} onChange={(agent) => setF({ ...f, agent })} placeholder="Choose an agent…" />
										</Field>
										<Field>
											<FieldLabel htmlFor={`${field}-session`}>In the conversation</FieldLabel>
											<Input id={`${field}-session`} className="font-mono" placeholder="main" value={f.session} onChange={(e) => setF({ ...f, session: e.target.value })} />
											<FieldDescription>Leave blank to use the agent's main chat, type “new” to start a fresh chat for every event, or type any chat name you want.</FieldDescription>
										</Field>
										<Field>
											<FieldLabel htmlFor={`${field}-prompt`}>Telling it</FieldLabel>
											<Textarea id={`${field}-prompt`} className="min-h-14 max-h-44" placeholder="The front door opened at {{time}}." value={f.prompt} onChange={(e) => setF({ ...f, prompt: e.target.value })} />
											<FieldDescription>{"Optional message for the agent. Leave it blank to send the raw event. Use {{payload.field}} to insert a value from the event, or {{time}} for when it happened."}</FieldDescription>
										</Field>
									</>
								) : f.does === "set" ? (
									<Field>
										<FieldLabel htmlFor={`${field}-set`}>Shared state</FieldLabel>
										<Input id={`${field}-set`} className="font-mono" placeholder={'{"house/mode": "{{payload.value}}"}'} value={f.set} onChange={(e) => setF({ ...f, set: e.target.value })} />
										<FieldDescription>{"JSON listing each key and value to save. Use {{payload.field}} to insert data from the event, or set a key to null to delete it."}</FieldDescription>
									</Field>
								) : f.does === "publish" ? (
									<>
										<Field>
											<FieldLabel htmlFor={`${field}-topic`}>Topic</FieldLabel>
											<Input id={`${field}-topic`} className="font-mono" placeholder="house/door" value={f.publish_topic} onChange={(e) => setF({ ...f, publish_topic: e.target.value })} />
											<FieldDescription>Pick any topic name you like. Using out/source/&lt;name&gt; sends the message out through that source.</FieldDescription>
										</Field>
										<Field>
											<FieldLabel htmlFor={`${field}-payload`}>Payload</FieldLabel>
											<Input id={`${field}-payload`} className="font-mono" placeholder={'{"open": "{{payload.value.open}}"}'} value={f.publish_payload} onChange={(e) => setF({ ...f, publish_payload: e.target.value })} />
											<FieldDescription>Optional JSON or plain text. Leave it blank to pass along the original event's data as-is.</FieldDescription>
										</Field>
									</>
								) : f.does === "decide" ? (
									<>
										<Field>
											<FieldLabel htmlFor={`${field}-decide-question`}>The question</FieldLabel>
											<Textarea id={`${field}-decide-question`} className="min-h-14 max-h-44" placeholder="Does this need an answer today?" value={f.decide_question} onChange={(e) => setF({ ...f, decide_question: e.target.value })} />
											<FieldDescription>{"Ask a question about the event in plain English. Keep it fixed text ({{…}} placeholders aren't filled in here). Pick which event data to look at in the box below."}</FieldDescription>
										</Field>
										<Field>
											<FieldLabel htmlFor={`${field}-decide-type`}>Answered with</FieldLabel>
											<Choose id={`${field}-decide-type`} items={Object.entries(DECIDE_ANSWERS).map(([value, a]) => ({ value: value as keyof typeof DECIDE_ANSWERS, label: a.label }))} value={f.decide_type} onChange={(decide_type) => setF({ ...f, decide_type })} />
											<FieldDescription>{DECIDE_ANSWERS[f.decide_type].about}</FieldDescription>
										</Field>
										{f.decide_type === "yesno" ? null : (
											<Field>
												<FieldLabel htmlFor={`${field}-decide-choices`}>{f.decide_type === "choice" ? "Options" : "Levels"}</FieldLabel>
												<Textarea id={`${field}-decide-choices`} className="min-h-20 max-h-44 font-mono" placeholder={f.decide_type === "choice" ? "invoice: A bill to pay\nnewsletter: Sent to many, nothing to do\nother: Anything else" : "Can wait\nThis week\nToday"} value={f.decide_choices} onChange={(e) => setF({ ...f, decide_choices: e.target.value })} />
												<FieldDescription>{f.decide_type === "choice" ? "Put one option per line (at least two). Write a short label, a colon, and when to pick it." : "Put one level per line, from lowest to highest (between 2 and 10 levels)."}</FieldDescription>
											</Field>
										)}
										<Field>
											<FieldLabel htmlFor={`${field}-decide-data`}>Looking at</FieldLabel>
											<Input id={`${field}-decide-data`} className="font-mono" placeholder="{{payload.subject}} {{payload.text}}" value={f.decide_data} onChange={(e) => setF({ ...f, decide_data: e.target.value })} />
											<FieldDescription>{"Optional. Pick which part of the event the model should look at. Leave blank to send the whole event."}</FieldDescription>
										</Field>
										<Field>
											<FieldLabel htmlFor={`${field}-decide-by`}>Decided by</FieldLabel>
											{decisions.data || decisions.error ? (
												<Choose id={`${field}-decide-by`} items={decideItems} value={f.decide_by} onChange={(by) => setF({ ...f, decide_by: by })} placeholder={decideItems.length ? "Choose a decision model…" : "No decision model yet"} disabled={!decideItems.length} />
											) : <SelectPending id={`${field}-decide-by`} />}
											<FieldDescription>{decider ? `Event data will be sent to ${decider.where}.` : decideItems.length ? "A decision model answers in a split second." : "Add a decision model first under Models > Decision models."}</FieldDescription>
										</Field>
										<Field>
											<FieldLabel htmlFor={`${field}-decide-name`}>Call the answer</FieldLabel>
											<Input id={`${field}-decide-name`} className="font-mono" placeholder="answer" value={f.decide_name} onChange={(e) => setF({ ...f, decide_name: e.target.value.replace(/[^A-Za-z0-9_-]/g, "") })} />
											<FieldDescription>Pick a short name like urgent. Other rules will check the answer using this name.</FieldDescription>
										</Field>
										<Field>
											<FieldLabel htmlFor={`${field}-decide-answer`}>Publish the answer as</FieldLabel>
											<Input id={`${field}-decide-answer`} className="font-mono" placeholder="mail/judged" value={f.publish_topic} onChange={(e) => setF({ ...f, publish_topic: e.target.value })} />
											<FieldDescription>Pick a topic name to publish the result on. Another route can watch that topic and wake an agent using “Only if” set to {`{"payload.answers.${decideName}.${DECIDE_ANSWERS[f.decide_type].field}": ${DECIDE_ANSWERS[f.decide_type].filter}}`}. The original event is saved in payload.of.</FieldDescription>
										</Field>
									</>
								) : (
									<>
										<Field>
											<FieldLabel htmlFor={`${field}-call`}>Asking it</FieldLabel>
											<Textarea id={`${field}-call`} className="min-h-14 max-h-44" placeholder="Is this message urgent? Answer YES or NO. {{payload.text}}" value={f.call_prompt} onChange={(e) => setF({ ...f, call_prompt: e.target.value })} />
											<FieldDescription>{"Use {{payload.field}} to insert values from the event. If the event includes an image and the model can see images, Pine sends it along too."}</FieldDescription>
										</Field>
										<Field>
											<FieldLabel htmlFor={`${field}-system`}>Instructions</FieldLabel>
											<Input id={`${field}-system`} placeholder="Answer in one line." value={f.call_system} onChange={(e) => setF({ ...f, call_system: e.target.value })} />
											<FieldDescription>Optional extra instructions telling the model how to answer.</FieldDescription>
										</Field>
										<Field>
											<FieldLabel htmlFor={`${field}-model`}>Model</FieldLabel>
											{models.data || models.error ? (
												<Choose id={`${field}-model`} items={modelItems} value={f.call_model} onChange={(m) => setF({ ...f, call_model: m })} />
								) : <SelectPending id={`${field}-model`} />}
										</Field>
										<Field>
											<FieldLabel htmlFor={`${field}-answer`}>Publish the answer as</FieldLabel>
											<Input id={`${field}-answer`} className="font-mono" placeholder="mail/urgent" value={f.publish_topic} onChange={(e) => setF({ ...f, publish_topic: e.target.value })} />
											<FieldDescription>Pick a topic name for the reply. Another route can watch that topic and wake an agent using “Only if” set to {'{"payload.text": {"regex": "^YES"}}'}.</FieldDescription>
										</Field>
									</>
								)}
							</FieldGroup>
						</FieldSet>
						<FieldSeparator />
						<Field>
							<FieldLabel htmlFor={`${field}-name`}>Name</FieldLabel>
							<Input id={`${field}-name`} className="font-mono" placeholder="front-door" value={f.name} onChange={(e) => setF({ ...f, name: e.target.value.toLowerCase() })} />
							<FieldDescription>Lowercase letters, numbers, dashes (-), and underscores (_) only.</FieldDescription>
						</Field>
					</FieldGroup>
				</ScrollContent>
			</ScrollArea>
			<DialogFooter>
				{was ? <RemoveButton what={`the route ${was.name}`} size="default" className="sm:mr-auto" onRemove={remove} /> : null}
				<DialogClose render={<Button variant="outline" />}>Cancel</DialogClose>
				<Button data-action="submit" data-create={was ? undefined : ""} disabled={busy || !ready} onClick={() => void add()}>{was ? "Save changes" : "Add route"}</Button>
			</DialogFooter>
		</>
	);
}

/** The form for a new route (Storybook calls it so). */
export const NewRoute = (props: { made: () => void; does?: keyof typeof ROUTE_DOES; agent?: string }) => <RouteForm {...props} />;

/** A route the form cannot show (a command, two things at once): read in full, and removed. */
function RouteAsIs({ route: r, made }: { route: Route; made: () => void }) {
	const said = routeSaid(r);
	const { name: _, ...rest } = r;
	return (
		<>
			<DialogHeader>
				<DialogTitle>{r.name}</DialogTitle>
				<DialogDescription>This route has advanced options that don't fit in this form. Ask your main agent if you want to edit it.</DialogDescription>
			</DialogHeader>
			<ScrollArea className="-mx-4 flex max-h-[50vh] min-w-0 wrap-break-word min-h-0 flex-col *:data-[slot=scroll-area-viewport]:scroll-fade">
				<ScrollContent className="flex flex-col gap-3 px-4 select-text">
					<p><span className="font-medium">When</span> {said.when}</p>
					<p><span className="font-medium">Then</span> {said.then}</p>
					<CodeBlock size="sm">
						<CodeBlockActions>
							<CodeBlockCopyButton value={JSON.stringify(rest, null, 2)} />
						</CodeBlockActions>
						<CodeBlockContent wrap className="select-text">{JSON.stringify(rest, null, 2)}</CodeBlockContent>
					</CodeBlock>
				</ScrollContent>
			</ScrollArea>
			<DialogFooter>
				<RemoveButton what={`the route ${r.name}`} size="default" className="sm:mr-auto" onRemove={() => store.attempt(() => api.removeRoute(r.name)).then((x) => x && (changed(), made()))} />
				<DialogClose render={<Button variant="outline" />}>Close</DialogClose>
			</DialogFooter>
		</>
	);
}

/**
 * Routes: those of pine (no `agent`), or every route that concerns one agent. A row opens the route to read,
 * change or remove it.
 */
export function Routes({ agent }: { agent?: string }) {
	useModel(LISTS);
	const list = useLoad(() => api.routes(), [LISTS.v]);
	const mine = list.data?.filter((r) => (agent ? routeOf(r, agent) : !r.of));
	const compactEmpty = Boolean(agent && mine && !mine.length);
	return (
		<Section
			title="Routes"
			data-find={agent ? "agent-routes" : "routes"}
			about={agent ? `Automatic rules that react to events for ${agentName(agent)}.` : "Automatic rules that react to events right away, often without even waking an agent. Most setups don't need any."}
			flush
			actions={<Button variant="outline" size="sm" className={SECTION_ACTION} data-action="new-route" onClick={() => openThing({ kind: "route", agent })}><PlusIcon data-icon="inline-start" />New route</Button>}
		>
			{compactEmpty ? null : (
				<Listed load={list} list={mine} bars={agent ? 1 : 3} empty={<NoneYet agent={agent} icon={GitBranchIcon} title="No routes">You don't need any routes to get started. Sources and schedules work fine on their own.</NoneYet>}>
					{(r) => {
						const said = routeSaid(r);
						return (
							<SettingsItem
								key={r.name}
								variant="default"
								data-find={`route:${r.name}`}
								render={<button type="button" />}
								onClick={() => openThing({ kind: "route", route: r })}
								title={<>
										{r.name}
										{r.trust === "owner" ? <Badge>counts as you</Badge> : null}
									</>}
								description={[
									<><span className="font-medium text-foreground">When</span> {said.when}</>,
									<><span className="font-medium text-foreground">Then</span> {said.then}</>,
								]}
								actions={<ChevronRightIcon className="size-4 text-muted-foreground" />}
							/>
						);
					}}
				</Listed>
			)}
		</Section>
	);
}

function SourceDialog({ agent, defaultAgent, close }: { agent?: string; defaultAgent?: string; close: () => void }) {
	const types = useLoad(() => api.sourceTypes());
	return (
		<Dialog open onOpenChange={(o) => o || close()}>
			<DialogContent showCloseButton={false} className="sm:max-w-2xl">{types.data ? <NewSource types={types.data} agent={agent} defaultAgent={defaultAgent} made={() => (close(), changed())} /> : <DialogHeader><DialogTitle>New source</DialogTitle></DialogHeader>}</DialogContent>
		</Dialog>
	);
}

/**
 * The one dialog a route, a schedule or a skill opens in (`openThing`), over whatever is in front: Settings'
 * lists and the side panel's Agent tab open the same one, so a thing is read and changed the same way from
 * either. App.tsx holds it.
 */
export function ThingDialog() {
	const { thing } = useModel(OPENED);
	const close = () => openThing(undefined);
	if (!thing) return null;
	if (thing.kind === "extension") return thing.extension ? <ExtensionDialog key={thing.extension.source} x={thing.extension} close={close} /> : <InstallExtensionDialog agent={thing.agent} source={thing.source} close={close} />;
	if (thing.kind === "source") return <SourceDialog agent={thing.agent} defaultAgent={thing.defaultAgent} close={close} />;
	if (thing.kind === "skill") {
		const x = thing.skill;
		return <SkillDialog key={x?.dir ?? "new"} draft={x ? { name: x.name, description: x.description, instructions: x.instructions ?? "", agent: x.agent ?? "", was: x } : { name: "", description: "", instructions: "", agent: thing.agent ?? "" }} lockAgent={!!thing.agent} close={close} />;
	}
	return (
		<Dialog open onOpenChange={(o) => o || close()}>
			<DialogContent showCloseButton={false} className="sm:max-w-2xl">
				{thing.kind === "schedule" ? (
					<ScheduleForm key={thing.schedule ? `${thing.schedule.scope}:${thing.schedule.name}` : "new"} schedule={thing.schedule} agent={thing.agent} defaultAgent={thing.defaultAgent} made={close} />
				) : !thing.route || routeFields(thing.route) ? (
					<RouteForm key={thing.route?.name ?? "new"} route={thing.route} agent={thing.agent} defaultAgent={thing.defaultAgent} made={close} />
				) : (
					<RouteAsIs route={thing.route} made={close} />
				)}
			</DialogContent>
		</Dialog>
	);
}

function EventsPage() {
	useModel(LISTS);
	const s = useModel(store);
	const [tab, setTab] = useSettingsTab("events", "sources", ["sources", "schedules", "routes"], s.settingsFind?.tab);
	const sources = useLoad(() => api.sources(), [LISTS.v]);
	const schedules = useLoad(() => api.schedules(), [LISTS.v]);
	const routes = useLoad(() => api.routes(), [LISTS.v]);
	const globalSources = sources.data?.filter((x) => x.scope === "global").length;
	const globalSchedules = schedules.data?.filter((x) => x.scope === "global").length;
	const globalRoutes = routes.data?.filter((r) => !r.of).length;
	// Each agent's own, in one line: its sources, schedules and the routes it made.
	const own: Array<[string, string, string?]> = store.agents
		.map((a) => {
			const kinds: Array<[string, number]> = [["source", sources.data?.filter((x) => x.scope === a.id).length ?? 0], ["schedule", schedules.data?.filter((x) => x.scope === a.id).length ?? 0], ["route", routes.data?.filter((r) => r.of === a.id).length ?? 0]];
			const had = kinds.filter(([, n]) => n);
			// The row opens the agent's page at the first kind it has.
			return [a.id, had.map(([word, n]) => plural(n, word)).join(", "), had[0] ? `${had[0][0]}s` : undefined] as [string, string, string?];
		})
		.filter(([, what]) => what);
	return (
		<Page title="Events" actions={<Button variant="outline" onClick={() => void store.openEvents()}><AudioLinesIcon data-icon="inline-start" />Event log</Button>}>
			<PageTabs
				value={tab}
				onChange={setTab}
				tabs={[
					{ id: "sources", label: "Sources", count: globalSources },
					{ id: "schedules", label: "Schedules", count: globalSchedules },
					{ id: "routes", label: "Routes", count: globalRoutes },
				]}
			>
				<PageTabPanel value="sources">
					<Sources />
				</PageTabPanel>
				<PageTabPanel value="schedules">
					<Schedules />
				</PageTabPanel>
				<PageTabPanel value="routes">
					<Routes />
				</PageTabPanel>
			</PageTabs>
			<AgentsOwn own={own} find="sources" about="Sources, schedules, and routes set up for just one agent. Click an agent to open its page." />
		</Page>
	);
}

// ---- instructions for all agents -------------------------------------------------------------------------

/**
 * The files for all agents in pine's home (AGENTS.md, TOOLS.md, USER.md), at the foot of Settings > Agents: one
 * tab each, and the bar of unsaved changes as on an agent's page, which saves every file that was changed.
 */
function SharedInstructions() {
	const files = useLoad(() => api.shared());
	const [name, setName] = useState("AGENTS.md");
	const [texts, setTexts, saved, refreshing] = usePendingEdits<string>(files.data);
	const [writing, setWriting] = useState(false);
	const busy = writing || refreshing;
	const changed = (files.data ?? []).filter((f) => texts[f.name] !== undefined && texts[f.name] !== f.text);
	const save = async () => {
		if (busy || !changed.length) return;
		setWriting(true);
		for (const f of changed) {
			const done = await store.attempt(() => api.setShared(f.name, texts[f.name]));
			if (!done) return setWriting(false);
		}
		setWriting(false);
		store.flash(`Saved ${changed.map((f) => f.name).join(", ")}. All agents read the change from their next message on.`, "good");
		saved();
		files.reload();
	};
	return (
		<Section data-find="shared-instructions" contentClassName="flex flex-col gap-6" title="Instructions for all agents" about="Shared files (AGENTS.md, TOOLS.md, and USER.md) that every agent reads so they all know your preferences and setup.">
			{files.data ? (
				<FileTabs files={files.data.map((f) => ({ key: f.name, label: f.name, about: f.about }))} value={name} onChange={setName}>
					{(key) => (
						<div className="flex h-96 overflow-hidden rounded-lg border">
							<Editor key={key} file={key} text={texts[key] ?? files.data!.find((f) => f.name === key)?.text ?? ""} onChange={(v) => setTexts((was) => ({ ...was, [key]: v }))} onSave={() => void save()} />
						</div>
					)}
				</FileTabs>
			) : files.error ? (
				<Failed error={files.error} />
			) : (
				<FilesSkeleton shared />
			)}
			{changed.length ? <UnsavedBar busy={busy} discard={() => setTexts({})} save={() => void save()}>Unsaved changes in {changed.map((f) => f.name).join(", ")}</UnsavedBar> : null}
		</Section>
	);
}

// ---- the app itself ----------------------------------------------------------------------------------------

/** A theme's look in a few colors: the page, the text, the accent and three kinds of code. */
function Swatch({ colors }: { colors: Record<string, string> }) {
	const dots = [colors.brand, colors["code-keyword"], colors["code-string"], colors["code-function"]];
	return (
		<span aria-hidden className="inline-flex flex-none items-center gap-0.5 rounded-sm border px-1 py-0.5" style={{ backgroundColor: colors.bg }}>
			<span className="text-xs font-semibold leading-none" style={{ color: colors.text }}>Aa</span>
			{dots.map((c, i) => <span key={i} className="size-1.5 rounded-full" style={{ backgroundColor: c }} />)}
		</span>
	);
}

function WindowBackdropField() {
	const s = useModel(store);
	const id = useId();
	const options = materialsFor(s.platform);
	if (!s.windowAppearance || !options.length) return null;
	const { material } = s.appearance;
	const label = s.platform === "darwin" ? "Window blur" : "Window backdrop";
	const about = s.platform === "win32"
		? "On Windows 11, Mica uses colors from your wallpaper. Acrylic blurs the windows behind Pine."
		: s.platform === "linux" ? "Your compositor controls the blur behind transparent windows." : undefined;
	const items = options.map((m) => ({ value: m.value, label: m.label }));
	return (
		<Field orientation="responsive" data-find="window-backdrop">
			<FieldContent className="min-w-0">
				<div className="flex items-center gap-1.5">
					<FieldLabel htmlFor={id}>{label}</FieldLabel>
					{about ? <AboutPopover label={label} text={about} /> : null}
				</div>
				{s.appearanceNeedsReopen ? <FieldDescription>Reopen the window to apply transparency.</FieldDescription> : null}
			</FieldContent>
			<Control>
				<Select items={items} value={material} onValueChange={(v) => v && v !== material && void s.setAppearance({ material: v as WindowMaterial })}>
					<SelectTrigger size="sm" id={id} className={PICKER}>
						<SelectValue />
					</SelectTrigger>
					<SelectContent alignItemWithTrigger={false} align="end" className={LIST}>
						<SelectGroup>
							{options.map((m) => (
								<SelectItem key={m.value} value={m.value} data-value={m.value}>
									{m.label}
								</SelectItem>
							))}
						</SelectGroup>
					</SelectContent>
				</Select>
			</Control>
		</Field>
	);
}

function WindowOpacityField() {
	const s = useModel(store);
	const id = useId();
	if (!s.windowAppearance || !materialsFor(s.platform).length) return null;
	const { material, opacity } = s.appearance;
	const opaque = material === "none";
	const pct = Math.round(opacity * 100);
	const toOpacity = (v: number | readonly number[]) => (Array.isArray(v) ? v[0] : v) / 100;
	return (
		<Field orientation="responsive" data-find="window-opacity" data-disabled={opaque || undefined}>
			<FieldContent className="min-w-0">
				<FieldLabel htmlFor={id}>Background opacity</FieldLabel>
				{opaque ? <FieldDescription>{s.platform === "darwin" ? "Turn on window blur to adjust opacity." : "Choose a window backdrop to adjust opacity."}</FieldDescription> : null}
			</FieldContent>
			<Control>
				<div className={cn("flex items-center gap-3", CONTROL)}>
					<Slider
						id={id}
						aria-label="Background opacity"
						min={Math.round(MIN_OPACITY * 100)}
						max={Math.round(MAX_OPACITY * 100)}
						step={1}
						value={[pct]}
						disabled={opaque}
						onValueChange={(v) => s.previewAppearance({ opacity: toOpacity(v) })}
						onValueCommitted={(v) => void s.setAppearance({ opacity: toOpacity(v) })}
					/>
					<output htmlFor={id} className="w-10 shrink-0 text-right font-mono text-xs text-muted-foreground tabular-nums">{pct}%</output>
				</div>
			</Control>
		</Field>
	);
}

/** The name and logo the app wears in place of pine's: at the foot of the side bar, in the window's title and on the screens it starts with. */
function BrandSection() {
	const s = useModel(store);
	const id = useId();
	const picker = useRef<HTMLInputElement>(null);
	const [name, setName] = useState<string>();
	const [error, setError] = useState<string>();
	const commit = () => {
		if (name !== undefined && name.trim() !== (s.brand.name ?? "")) void s.setBrand({ name });
		setName(undefined);
	};
	const choose = async (file: File | undefined) => {
		if (!file) return;
		setError(undefined);
		try {
			await s.setBrand({ logo: await logoFrom(file) });
		} catch (e) {
			setError(e instanceof Error ? e.message : String(e));
		}
	};
	const shows: Array<{ value: BrandShow; label: string }> = [
		{ value: "both", label: "Logo and name" },
		{ value: "logo", label: "Logo only" },
		{ value: "none", label: "Nothing" },
	];
	return (
		<Section title="Branding">
			<SettingsRows>
				<Field orientation="responsive" data-find="brand-name">
					<FieldContent>
						<FieldLabel htmlFor={`${id}-name`}>App name</FieldLabel>
					</FieldContent>
					<Control>
						<Input id={`${id}-name`} className={CONTROL} maxLength={MAX_BRAND_NAME} placeholder={BRAND_NAME} value={name ?? s.brand.name ?? ""} onChange={(e) => setName(e.target.value)} onBlur={commit} onKeyDown={(e) => (e.key === "Enter" ? commit() : e.key === "Escape" ? setName(undefined) : undefined)} />
					</Control>
				</Field>
				<Field orientation="responsive" data-find="brand-logo" data-invalid={error ? true : undefined}>
					<FieldContent>
						<FieldTitle>Logo</FieldTitle>
						{error ? <FieldError>{error}</FieldError> : null}
					</FieldContent>
					<Control>
						<BrandLogo className="size-7" />
						{s.brand.logo ? <Button variant="outline" size="sm" data-action="reset-logo" onClick={() => (setError(undefined), void s.setBrand({ logo: undefined }))}>Reset</Button> : null}
						<Button variant="outline" size="sm" data-action="choose-logo" onClick={() => picker.current?.click()}>Choose…</Button>
						<input ref={picker} type="file" accept="image/png,image/jpeg,image/webp,image/svg+xml" aria-label="Logo file" hidden onChange={(e) => (void choose(e.target.files?.[0]), (e.target.value = ""))} />
					</Control>
				</Field>
				<Field orientation="responsive" data-find="brand-show">
					<FieldContent>
						<FieldLabel htmlFor={`${id}-show`}>Show in the sidebar</FieldLabel>
					</FieldContent>
					<Control>
						<Select items={shows} value={s.brand.show ?? "both"} onValueChange={(show) => show && void s.setBrand({ show })}>
							<SelectTrigger size="sm" id={`${id}-show`} className={PICKER}>
								<SelectValue />
							</SelectTrigger>
							<SelectContent alignItemWithTrigger={false} align="end" className={LIST}>
								<SelectGroup>
									{shows.map((x) => <SelectItem key={x.value} value={x.value} data-value={x.value}>{x.label}</SelectItem>)}
								</SelectGroup>
							</SelectContent>
						</Select>
					</Control>
				</Field>
			</SettingsRows>
		</Section>
	);
}

/**
 * The theme of the window: a VS Code color theme from the themes folder of pine's home, chosen as
 * pine's setting `ui.theme`. The colors are pine's (theme.ts): the page draws nothing a file says
 * but colors. A file pine cannot read is named with what is wrong with it.
 */
export function ThemePicker() {
	const s = useModel(store);
	const id = useId();
	const usable = s.themes.filter((t): t is Look => !("problem" in t));
	const broken = s.themes.filter((t): t is Extract<ThemeEntry, { problem: string }> => "problem" in t);
	const items = usable.map((t) => ({ value: t.id, label: t.name }));
	const folder = s.service.status === "ready" ? `${tilde(s.service.home)}/themes` : "the themes folder of pine's home";
	return (
		<>
			<Field orientation="responsive" data-setting="theme">
				<FieldContent className="min-w-0 flex-row items-center gap-1.5">
					<FieldLabel htmlFor={id}>Theme</FieldLabel>
					<AboutPopover label="Theme" text={`All apps connected to this Pine use the same theme. To add a VS Code theme, put its JSON file in ${folder}.`} />
				</FieldContent>
				<Control>
					{s.themesRead ? <Select items={items} value={s.theme} onValueChange={(v) => v && v !== s.theme && void s.setTheme(v)} disabled={!usable.length}>
						<SelectTrigger size="sm" id={id} className={PICKER}>
							<SelectValue className="min-w-0">{(v) => <span className="truncate">{items.find((t) => t.value === v)?.label ?? v}</span>}</SelectValue>
						</SelectTrigger>
						{/* Below the trigger, not over it: a long list next to the window's edge stays on screen. */}
						<SelectContent alignItemWithTrigger={false} align="end" className={LIST}>
							{(["dark", "light"] as const).map((kind, i) => {
								const of = usable.filter((t) => t.kind === kind);
								return of.length ? (
									<Fragment key={kind}>
										{i && usable.some((t) => t.kind === "dark") ? <SelectSeparator /> : null}
										<SelectGroup>
											<SelectLabel>{kind === "dark" ? "Dark" : "Light"}</SelectLabel>
											{of.map((t) => (
												<SelectItem key={t.id} value={t.id} data-value={t.id}>
													<Swatch colors={t.colors} />
													<Wrapped>{t.name}</Wrapped>
												</SelectItem>
											))}
										</SelectGroup>
									</Fragment>
								) : null;
							})}
						</SelectContent>
					</Select> : <SelectPending id={id} />}
				</Control>
			</Field>
			{broken.length ? (
				<Alert variant="destructive">
					<TriangleAlertIcon />
					<AlertDescription>
						{broken.map((t) => <p key={t.id}>{t.id}.json: {t.problem}</p>)}
					</AlertDescription>
				</Alert>
			) : null}
		</>
	);
}

// ---- environments: the pine of this computer, or of another machine ------------------------------------

/**
 * The bridge's own SSH key (the phone's), with Copy and Share: what goes into ~/.ssh/authorized_keys
 * on a machine. Nothing under a bridge that has none (the desktop app uses the owner's ssh).
 */
function DeviceKey() {
	// Undefined while it is asked, null when the bridge has none.
	const [key, setKey] = useState<{ key: string; copy: () => Promise<void>; share: () => Promise<void> } | null>();
	// (Asked by its answer: Storybook's stand-in answers every name with a function that gives no key.)
	useEffect(() => {
		if (typeof bridge.deviceKey !== "function") return setKey(null);
		Promise.resolve(bridge.deviceKey()).then((k) => setKey(typeof k?.key === "string" ? k : null), () => setKey(null));
	}, []);
	if (key === undefined) return <SettingsItem skeleton data-slot="device-key-skeleton" />;
	if (!key) return null;
	return (
		// A stock Card: what it is for under its title, the key on one line (cut short on screen, whole in the page
		// and in what Copy and Share give), and its two buttons in the footer.
		<Card size="sm" data-slot="device-key">
			<CardHeader>
				<CardTitle>This device's key</CardTitle>
				<CardDescription>Paste this public SSH key as a new line in ~/.ssh/authorized_keys on each computer you want to connect to.</CardDescription>
			</CardHeader>
			<CardContent>
				<code className="block truncate text-xs select-text" title={key.key}>{key.key}</code>
			</CardContent>
			<CardFooter className="gap-2">
				<Button variant="outline" size="sm" onClick={() => void key.copy().then(() => store.flash("Key copied.", "good", 3000), (e: unknown) => store.flash(errText(e), "bad"))}>Copy</Button>
				<Button variant="outline" size="sm" onClick={() => void store.attempt(() => key.share())}>Share</Button>
			</CardFooter>
		</Card>
	);
}

/**
 * A host as text that may break after its `@` and before each `.` and `:` (user@machine.tailnet.ts.net:10000),
 * so that a long one wraps between its parts rather than inside a word; `wrap-anywhere` around it is the fallback.
 */
export function Breakable({ host }: { host: string }) {
	const parts = host.split(/(?<=@)|(?=[.:])/);
	return <>{parts.map((part, i) => <Fragment key={i}>{i ? <wbr /> : null}{part}</Fragment>)}</>;
}

/**
 * The machines whose pine the app can use, their state, and a field to add one: Settings >
 * Environments, and the Gate under a bridge with no local machine, where it is the only way to a pine.
 */
export function MachineList({ gate = false, section = false }: { gate?: boolean; section?: boolean }) {
	const s = useModel(store);
	const [host, setHost] = useState("");
	const [error, setError] = useState<string>();
	// What was said of the host typed into the field, while it is still the one typed.
	const [refused, setRefused] = useState<string>();
	const [forgetting, setForgetting] = useState<{ host: string; count: number }>();
	const field = useId();
	const state = s.service;
	// Gate already shows the error, fingerprint and recovery actions above this list.
	const key = gate ? undefined : s.keyToTrust;
	const here = `This ${computerWord(s.platform)}`;
	// How to pair, or the user@host machines over SSH: never both at once (`machinesView`).
	const shown = s.machinesShown;
	// WSL on Windows: the distributions this computer has, and what the app says when it brings pine into one.
	const [distros, setDistros] = useState<string[]>([]);
	const [installed, setInstalled] = useState<{ distro: string; sandbox: string }>();
	const [installing, setInstalling] = useState<string>();
	const [pairingPeer, setPairingPeer] = useState<string>();
	useEffect(() => {
		// (A bridge without WSL, or a stand-in, may answer with anything: only a list of names counts.)
		if (s.local) {
			void s.refreshLocalDaemons();
			Promise.resolve(bridge.wslDistros?.())
				.then((d) => setDistros(Array.isArray(d) ? d.filter((x): x is string => typeof x === "string") : []))
				.catch(() => setDistros([]));
		}
	}, [s, s.local]);
	const addSpec = async (spec: string) => {
		setError(undefined);
		try {
			s.prefs = await bridge.addHost(spec);
			s.touch();
		} catch (e) {
			setError(errText(e));
		}
	};
	const addLocalHome = (dir: string) => addSpec(`local:${dir}`);
	const addWsl = (d: string) => addSpec(`wsl:${d}`);
	const install = async (d: string) => {
		setError(undefined);
		setInstalling(d);
		try {
			const r = await bridge.wslInstall!(d);
			setInstalled({ distro: d, sandbox: r.sandbox });
			void bridge.retry();
		} catch (e) {
			setError(errText(e));
		} finally {
			setInstalling(undefined);
		}
	};
	const add = async () => {
		setRefused(undefined);
		try {
			s.prefs = await bridge.addHost(host);
			setHost("");
			s.touch();
		} catch (e) {
			setRefused(errText(e));
		}
	};
	// A paired computer is asked about first: forgetting it here leaves its access open (`forgetMachine`).
	// A remote host open in other windows is confirmed before closing those windows.
	const forget = (h: string) => {
		const count = s.otherWindowsOn(h);
		if (count > 0) return void setForgetting({ host: h, count });
		return s.forgetMachine(h);
	};
	const isSshHost = (h: string | undefined): h is string => Boolean(h && !isLocalHome(h) && !isPaired(h) && !h.startsWith("wsl:"));
	const pairedPeerFor = (h: string | undefined) => (isSshHost(h) ? s.peersStatus?.peers.find((p) => p.transport === "ssh" && p.sshHost === h) : undefined);
	const pairSshAsPeer = async (h: string) => {
		setError(undefined);
		setPairingPeer(h);
		try {
			const existing = (s.peersStatus?.peers ?? []).map((p) => p.name);
			const alias = peerAliasFromHost(h, s.nameOf(h), existing);
			const res = await api.peersAdd({ name: alias, sshHost: h, trust: "owner", agents: ["*"] });
			await s.refreshPeers();
			toast.add({ title: `Paired ${res.peer.label ?? res.peer.name} as peer`, description: "Its agents are now available in your sidebar." });
		} catch (e) {
			setError(errText(e));
		} finally {
			setPairingPeer(undefined);
		}
	};
	/** How the pine of a row is, when it is the one the app uses; nothing is asked of the others. */
	const status = (h?: string) => {
		if (state.host !== h) return null;
		// Ready, with its agents still being loaded: the event stream may not be up yet, which is no loss.
		if (state.status === "starting" || (state.status === "ready" && !s.opened && !s.loadError)) return <Badge variant="secondary"><Pulse label="Loading" data-icon="inline-start" />connecting</Badge>;
		// It answered and its agents did not load: no wait to show, the Gate says why and offers Try again.
		if (state.status === "ready" && s.loadError) return <Badge variant="destructive">not loaded</Badge>;
		if (state.status === "error") return <Badge variant="destructive">unreachable</Badge>;
		return <Badge variant={s.connected ? "default" : "secondary"} data-state={s.connected ? "in-use" : "not-answering"}>{s.connected ? "in use" : "not answering"}</Badge>;
	};
	/** What a row says of its machine when nothing is wrong: a local home by its path, a paired computer by its name (its id says nothing), user@host as written. */
	const about = (h: string) =>
		isLocalHome(h) ? (
			<span className="font-mono wrap-anywhere">{tilde(localHomeOf(h)!)}</span>
		) : isPaired(h) ? (
			<>Paired with the Pine app on {s.nameOf(h)}.</>
		) : (
			<>Pine running on <Breakable host={h} /> over SSH.</>
		);
	const row = (h: string | undefined) => {
		const pairedPeer = pairedPeerFor(h);
		const canPairAsPeer = s.local && !gate && isSshHost(h) && !pairedPeer;
		return (
			<SettingsItem
				key={h ?? ""}
				variant={section ? "default" : "outline"}
				data-environment={h ?? "local"}
				media={isLocalHome(h) ? <FolderIcon /> : h?.startsWith("wsl:") ? <TerminalSquareIcon /> : h && !isPaired(h) ? <ServerIcon /> : <LaptopIcon />}
				mediaVariant="icon"
				// The text asks for 20rem before it shares its line: where the buttons would leave it less (a phone, the Gate, the four of a machine in error), the Item wraps them onto a line of their own.
				contentClassName="basis-[min(20rem,85%)]"
				// A long host (a Tailscale Funnel name and its port) wraps where it breaks naturally, and the badge goes onto the next line: neither spills out of the row. `flex` again after `line-clamp-none`, which sets `display: block`.
				titleClassName="name line-clamp-none flex w-full min-w-0 flex-wrap"
				title={<>
					{/* A machine with a name (a local home, a paired computer, one the owner renamed) is shown by it; user@host without one as written, in mono. */}
					<span className={cn("min-w-0 wrap-anywhere", h && !isLocalHome(h) && !isPaired(h) && !h.startsWith("wsl:") && !s.prefs.names?.[h] && "font-mono")}>{h?.startsWith("wsl:") ? `${h.slice(4)} (WSL)` : h ? isLocalHome(h) || isPaired(h) || s.prefs.names?.[h] ? s.nameOf(h) : <Breakable host={h} /> : here}</span>
					{status(h)}
					{pairedPeer ? <Badge variant="secondary" data-slot="paired-peer">peer: {pairedPeer.label ?? pairedPeer.name}</Badge> : null}
					{h && isLocalHome(h) && state.host !== h && s.isLocalDaemonRunning(h) ? <Badge data-slot="local-running">running</Badge> : null}
					{h && s.otherWindowsOn(h) > 0 ? <Badge variant="secondary" data-slot="in-another-window">in another window</Badge> : null}
				</>}
				description={!gate && state.host === h && state.status === "error" ? state.message : h?.startsWith("wsl:") ? `Pine inside ${h.slice(4)} (a Windows Subsystem for Linux environment on this PC), which gives agents a full sandbox.` : h ? about(h) : "Pine running right on this computer, either one you already started or one this app starts for you."}
				actions={<>
					{key && key.host === h ? <Button size="sm" data-slot="trust-host-key" onClick={() => void s.trustHostKey(key)}>Trust this key</Button> : null}
					{h?.startsWith("wsl:") && state.host === h && state.status === "error" && /is not installed in/.test(state.message ?? "") && bridge.wslInstall ? (
						<Button data-create="" size="sm" data-slot="wsl-install" disabled={installing === h.slice(4)} onClick={() => void install(h.slice(4))}>
							{installing === h.slice(4) ? <Pulse label="Installing" data-icon="inline-start" /> : null}Install pine
						</Button>
					) : null}
					{!gate && state.host === h && state.status === "error" ? <Button variant="outline" size="sm" onClick={() => void bridge.retry()}>Try again</Button> : null}
					{canPairAsPeer ? (
						<Button variant="outline" size="sm" data-slot="pair-as-peer" disabled={pairingPeer === h} onClick={() => void pairSshAsPeer(h)}>
							{pairingPeer === h ? <Pulse label="Pairing" data-icon="inline-start" /> : null}Pair as peer
						</Button>
					) : null}
					{state.host === h ? null : <Button variant="outline" size="sm" onClick={() => void s.useMachine(h)}>Use</Button>}
					{s.canOpenWindow ? <Button variant="outline" size="sm" data-slot="open-in-new-window" onClick={() => void s.openMachineWindow(h)}>Open in new window</Button> : null}
					{state.host === h && s.canDisconnect ? <Button variant="outline" size="sm" data-slot="disconnect" onClick={() => void s.disconnect()}>Disconnect</Button> : null}
					{h && s.canRename ? <Button variant="outline" size="sm" data-slot="rename-machine" onClick={() => void s.renameMachine(h)}>Rename</Button> : null}
					{/* With no local machine to fall back on, the one in use may go when it is not reached (its host key changed, say). */}
					{h && (state.host !== h || (!s.local && state.status === "error")) ? <Button variant="ghost" size="sm" data-action="forget" onClick={() => void forget(h)}>Forget</Button> : null}
				</>}
			>
				{h && reachedThrough(h, s.serviceHost) ? <ItemDescription className="line-clamp-none wrap-anywhere" data-slot="reached-through">{reachedThrough(h, s.serviceHost)}</ItemDescription> : null}
				{key && key.host === h ? <ItemDescription className="line-clamp-none break-all select-text" data-slot="host-key-fingerprint"><code className="text-xs">{key.fingerprint}</code></ItemDescription> : null}
			</SettingsItem>
		);
	};
	// Each part is a block of the column it is drawn in, a FieldGroup (Settings > Environments, the Gate): one gap
	// between any two, which that FieldGroup says. A part with nothing to show is not drawn, so it takes no gap.
	const rows = [...(s.local ? [undefined] : []), ...s.prefs.hosts];
	const runningLocal = s.local ? s.runningLocalDaemons : [];
	const wsl = distros.filter((d) => !s.prefs.hosts.includes(`wsl:${d}`));
	return (
		<>
			{rows.length ? (
				section ? (
					<Section
						title="Switch machine"
						about="Switch this app to manage another computer's Pine directly over SSH or WSL, or pair an SSH machine as a peer to use its agents from here."
						data-find="pair-machines"
						flush
					>
						<ItemGroup className={FLUSH_LIST}>
							{rows.map((h, idx) => (
								<Fragment key={h ?? ""}>
									{idx > 0 ? <ItemSeparator className="my-0" /> : null}
									{row(h)}
								</Fragment>
							))}
						</ItemGroup>
					</Section>
				) : (
					<ItemGroup>{rows.map(row)}</ItemGroup>
				)
			) : null}
			{runningLocal.length ? (
				<FieldSet data-slot="local-daemons">
					<FieldLegend>Running on this {computerWord(s.platform)}</FieldLegend>
					<FieldDescription>Other Pine daemons currently running on this {computerWord(s.platform)}. Switch straight to one, or save it to keep it in your list.</FieldDescription>
					<ItemGroup>
						{runningLocal.map((d) => (
							<SettingsItem
								key={d.host}
								data-environment={d.host}
								media={<FolderIcon />}
								mediaVariant="icon"
								contentClassName="basis-[min(20rem,85%)]"
								titleClassName="name line-clamp-none flex w-full min-w-0 flex-wrap"
								title={
									<>
										<span className="min-w-0 wrap-anywhere">{s.nameOf(d.host)}</span>
										{status(d.host) ?? <Badge data-slot="local-running">running</Badge>}
										{s.otherWindowsOn(d.host) > 0 ? <Badge variant="secondary" data-slot="in-another-window">in another window</Badge> : null}
									</>
								}
								description={!gate && state.host === d.host && state.status === "error" ? state.message : <span className="font-mono wrap-anywhere">{tilde(d.home)}</span>}
								actions={
									<>
										{!gate && state.host === d.host && state.status === "error" ? <Button variant="outline" size="sm" onClick={() => void bridge.retry()}>Try again</Button> : null}
										{state.host === d.host ? null : <Button variant="outline" size="sm" onClick={() => void s.useMachine(d.host)}>Use</Button>}
										{s.canOpenWindow ? <Button variant="outline" size="sm" data-slot="open-in-new-window" onClick={() => void s.openMachineWindow(d.host)}>Open in new window</Button> : null}
										<Button variant="outline" size="sm" data-action="save-local" onClick={() => void addLocalHome(d.home)}><PlusIcon data-icon="inline-start" />Save</Button>
									</>
								}
							/>
						))}
					</ItemGroup>
				</FieldSet>
			) : null}
			{installed ? (
				<Alert data-slot="wsl-installed">
					<InfoIcon />
					<AlertDescription>
						<p>Pine is now installed in {installed.distro}. To turn on the sandbox (locked-down mode), it needs a tool called bubblewrap, which asks for your {installed.distro} password. Run this command once in Windows Terminal and follow the prompt:</p>
						<p className="font-mono text-xs select-text">{installed.sandbox}</p>
					</AlertDescription>
				</Alert>
			) : null}
			{wsl.length ? (
				<FieldSet data-slot="wsl-distros">
					<FieldLegend>WSL on this computer</FieldLegend>
					<FieldDescription>Running Pine inside WSL (Windows Subsystem for Linux) gives your agents a sandbox (locked-down mode), which Windows doesn't support directly yet.</FieldDescription>
					<ItemGroup>
						{wsl.map((d) => (
							<Item key={d} variant="outline" data-environment={`wsl:${d}`}>
								<ItemMedia variant="icon"><TerminalSquareIcon /></ItemMedia>
								<ItemContent><ItemTitle>{d}</ItemTitle></ItemContent>
								<ItemActions><Button data-create="" size="sm" onClick={() => void addWsl(d)}><PlusIcon data-icon="inline-start" />Add</Button></ItemActions>
							</Item>
						))}
					</ItemGroup>
				</FieldSet>
			) : null}
			{/* The pairing view has no user@host to add, nor a key for one. */}
			{shown.pairHowTo ? <PairHowTo /> : shown.view === "ssh" && !s.local ? <DeviceKey /> : null}
			{/* The way to the other view closes the column: under the Gate's centred header it is centred too.
			    Under a remote bridge without Disconnect (the mobile app), keep a discreet way to pair another computer while connecting so the owner is never trapped offline. */}
			{shown.toSsh ? (
				<Button variant="link" size="sm" className="self-start in-data-[slot=gate-machines]:self-center" data-slot="ssh-instead" onClick={() => s.showMachines("ssh")}>
					Or connect to a server over SSH
				</Button>
			) : shown.view === "pair" && !shown.pairHowTo && !s.local && !s.canDisconnect && s.canPair ? (
				<Button variant="link" size="sm" className="self-start in-data-[slot=gate-machines]:self-center" data-slot="pair-another" onClick={() => s.showMachines("pair")}>
					Pair another computer
				</Button>
			) : null}
			{shown.view === "ssh" && !section ? <FieldSeparator /> : null}
			{shown.view === "ssh" ? (
				// Where a relay is in play (the web client), it is said under the section's title, plainly, so that nobody forgets it.
				<Section title="Add a machine" about={s.serviceHost ? <span data-slot="relay-line">{relayLine(s.serviceHost)}</span> : undefined} data-find="add-machine">
					<FieldGroup>
						<Field data-invalid={refused ? true : undefined}>
							<FieldLabel htmlFor={`${field}-host`}>Host</FieldLabel>
							<InputGroup>
								<InputGroupInput id={`${field}-host`} data-field="host" className="font-mono" placeholder="you@server" autoComplete="off" autoCapitalize="off" autoCorrect="off" spellCheck={false} aria-invalid={refused ? true : undefined} value={host} onChange={(e) => (setHost(e.target.value), setRefused(undefined))} onKeyDown={(e) => e.key === "Enter" && host.trim() && void add()} />
								<InputGroupAddon align="inline-end">
									<InputGroupButton data-create="" data-action="add" disabled={!host.trim()} onClick={() => void add()}><PlusIcon data-icon="inline-start" />Add</InputGroupButton>
								</InputGroupAddon>
							</InputGroup>
							<FieldDescription>{s.local ? "Type the same address you'd use with ssh, like host, user@host, or a nickname from ~/.ssh/config. Pine connects once you pick it." : "Type the same address you'd use with ssh, like user@host or user@host:port. Pine connects once you pick it."}</FieldDescription>
							{refused ? <FieldError>{refused}</FieldError> : null}
						</Field>
						{s.local ? (
							<Field orientation="responsive" data-find="add-local-home">
								<FieldContent>
									<FieldTitle>Local home folder</FieldTitle>
									<FieldDescription>Add another Pine home folder on this {computerWord(s.platform)} to switch to it from the sidebar even when its daemon isn't running yet.</FieldDescription>
								</FieldContent>
								<Control>
									<Button variant="outline" data-action="add-local-home" onClick={() => void bridge.pickFolder("Choose a pine home folder").then((dir: string | undefined) => (dir ? addLocalHome(dir) : undefined))}><FolderIcon data-icon="inline-start" />Choose folder…</Button>
								</Control>
							</Field>
						) : null}
						{error ? <Failed error={error} /> : null}
					</FieldGroup>
				</Section>
			) : null}
			{forgetting ? (
				<ConfirmDialog
					open
					onOpenChange={(open) => open || setForgetting(undefined)}
					title={`Forget ${s.nameOf(forgetting.host)}?`}
					description={`${s.nameOf(forgetting.host)} is currently open in ${forgetting.count === 1 ? "another window" : `${forgetting.count} other windows`}. Forgetting it closes ${forgetting.count === 1 ? "that window" : "those windows"}, ends the connection, and removes it from your list of environments.`}
					confirmLabel={forgetting.count === 1 ? "Close the window and forget" : `Close the ${forgetting.count} windows and forget`}
					onConfirm={() => s.forgetMachine(forgetting.host, { closeWindows: true })}
				/>
			) : null}
		</>
	);
}

/**
 * The computers on this network, looked for while this is shown (and only then: a phone asks for the
 * local network the first time, never at launch). A tap asks the computer without a code.
 */
function PairNearby() {
	const s = useModel(store);
	const [found, setFound] = useState<NearbyFound>({ computers: [] });
	useEffect(() => {
		const stop = bridge.nearby!((next) => setFound({ computers: Array.isArray(next?.computers) ? next.computers : [], denied: next?.denied === true }));
		return () => void (typeof stop === "function" && stop());
	}, []);
	return <NearbyComputers found={found} device={s.device} onPick={(c) => void s.pairNearby(c)} />;
}

/**
 * How a device is paired with a computer: first the computers found on this network where the bridge
 * looks (the mobile app's), or the Pine app on this computer where the browser runs beside it (the
 * web client's on a computer); then the code, in short, and where the Pine app is for a computer
 * without it. Under a bridge that takes a link from the owner's hand (the mobile app's), the field to
 * paste one into.
 */
function PairHowTo() {
	const s = useModel(store);
	return (
		<>
			{s.canFindNearby ? <PairNearby /> : null}
			{s.canOpenApp ? (
				// The button and what it does, as one stock Field: the button as wide as the column, its line under it.
				<Field data-slot="open-app">
					<Button data-slot="open-pine-here" onClick={() => void store.attempt(() => bridge.openApp!())}><ExternalLinkIcon data-icon="inline-start" />Open Pine on this computer</Button>
					<FieldDescription>If the Pine app is open on this computer, this starts pairing and sends the link straight to your browser.</FieldDescription>
					{/* A preview of the web client: the app pairs here only with Test services on, which the page cannot know. */}
					{isTestServiceHost(s.serviceHost) ? (
						<FieldDescription data-slot="open-app-preview">
							Turn on Test services in Pine's Settings &gt; Pair &gt; Advanced first.
						</FieldDescription>
					) : null}
				</Field>
			) : null}
			{/* A stock Card, as the device's key in the SSH view: where the pairing is found under its title, the steps, the app in the footer. */}
			<Card size="sm" data-slot="pair-how-to">
				<CardHeader>
					<CardTitle>{s.canFindNearby ? "Or pair with a code" : "Pair with your computer"}</CardTitle>
					{/* A long service host breaks anywhere rather than spill out of the card. */}
					{s.serviceHost ? <CardDescription className="wrap-anywhere"><span data-slot="meeting-line">{meetingLine(s.serviceHost)}</span></CardDescription> : null}
				</CardHeader>
				<CardContent>
					<FieldGroup>
						<ol className="flex list-decimal flex-col gap-1 ps-5 text-muted-foreground">
							<li>On your computer: Pine &gt; Add a device.</li>
							<li>{s.canPasteLink ? "Scan the code with this phone's camera and open it in Pine, or paste the link shown with the code below." : "Scan the code with this device's camera, or open the link shown with the code in this browser."}</li>
						</ol>
						{s.canPasteLink ? <PairLinkField onLink={(text) => s.askToPair(text)} /> : null}
					</FieldGroup>
				</CardContent>
				<CardFooter>
					<Button data-create="" size="sm" data-slot="get-the-app" onClick={() => void store.attempt(() => bridge.open(APP_DOWNLOAD))}><ExternalLinkIcon data-icon="inline-start" />Get the Pine app</Button>
				</CardFooter>
			</Card>
		</>
	);
}

function Pair() {
	const s = useModel(store);
	const needs = s.local
		? [
				<>The other computer needs Pine installed and set up with <span className="font-mono">pine init</span>.</>,
				<>SSH must let you sign in without typing a password, using an SSH key in ssh-agent or Tailscale SSH. Connect once from a terminal (<span className="font-mono">ssh</span> and the computer's name) first so your computer trusts it.</>,
				<>Pine on that computer stays private and never opens a public port. This app connects over SSH and forwards a private local link to it.</>,
				<>Switching machines leaves both running, so active agents keep working. Any remote Pine started by this app stops when you quit the app.</>,
				<>When using a remote computer, project folders point to files on that computer. The built-in terminal and Run buttons are turned off since they only run on this computer.</>,
			]
		: [
				<>The remote computer needs Pine installed and set up with <span className="font-mono">pine init</span>.</>,
				<>Add this device's SSH key as a new line in <span className="font-mono">~/.ssh/authorized_keys</span> for the user you sign in as.</>,
				<>The first time you connect, Pine shows the computer's fingerprint (a unique ID). Check that it matches the computer, then tap Trust.</>,
			];
	return (
		<PairPage
			hasAccess={offersAccess(s)}
			machines={<MachineList section={s.local} />}
			machineNeeds={
				<ul className="flex list-disc flex-col gap-1.5 ps-5 text-muted-foreground">
					{needs.map((line, i) => <li key={i}>{line}</li>)}
				</ul>
			}
		/>
	);
}

/** What Settings > General says of a newer app, by where its update stands (`Store.updatePhase`). */
const UPDATE_TEXT: Record<UpdatePhase["phase"], (u: UpdatePhase) => string> = {
	waiting: () => "The new version is downloaded. Pine will restart to install it as soon as your agents finish what they're doing. Cancel the wait to restart or quit on your own time. Your Pine data stays safe.",
	ready: (u) => `${u.interrupted ? "The previous update was interrupted because Pine reopened before it finished. " : ""}The new version is ready to install. Restart now and wait a moment for Pine to reopen, or it'll install automatically next time you quit Pine. Your Pine data stays safe.`,
	installing: () => "Finishing the update in the background…",
	downloading: () => "Downloading the new version of Pine…",
	link: (u) => `${u.reason ? `${u.reason} ` : ""}You can get the new version (${newApp().what}) on GitHub: ${newApp().how}. Your Pine data stays safe.`,
};

/**
 * The owner's own browser (Chrome, Brave, Edge) as the agents' browser: connect pine to the browsers of its
 * computer, then add the extension there. pine does both parts' checking; the page only says where it stands.
 */
function OwnBrowser() {
	const s = useModel(store);
	const state = useLoad(() => api.ownBrowser());
	const [busy, setBusy] = useState(false);
	const b = state.data;
	const waiting = Boolean(b?.set && !b.connected);
	// The extension answers some seconds after the browser loaded it: look again until it does.
	useInterval(state.reload, waiting && !state.loading && !busy ? 3000 : null);
	// An older pine has no such thing: the row is left out, like any other it does not know.
	if (state.error) return null;
	if (!b) return <FieldSkeleton data-setting="own-browser" />;
	const connect = (on: boolean) => {
		setBusy(true);
		void s.attempt(() => api.connectOwnBrowser(on)).finally(() => (setBusy(false), state.reload()));
	};
	const here = s.local && !s.remote;
	const names = b.browsers.filter((x) => x.registered).map((x) => x.name);
	return (
		<Field orientation="responsive" data-setting="own-browser" data-state={b.connected ? "connected" : b.set ? "waiting" : "none"}>
			<FieldContent className="min-w-0">
				<FieldTitle>
					Your own browser
					{b.connected ? <Badge className="h-4">{`connected to ${b.connected.browser}`}</Badge> : b.set ? <Badge variant="secondary" className="h-4">waiting for the extension</Badge> : null}
				</FieldTitle>
				<FieldDescription>
					{b.connected
						? "Agents can browse inside your own browser in a separate tab group, using the sites you're already signed into. Ask an agent to use your browser, or make it the default above. Drag any tab into the agent's group to share it, and drag it back out to take it back."
						: b.set
							? `${names.length ? `Pine is linked to ${names.join(", ")}.` : "Pine hasn't spotted Chrome, Brave, or Edge on this computer yet."} One last step: install the Pine extension in your browser. ${b.store ? "Grab it from the extension store." : "Open chrome://extensions, turn on Developer mode, and drag the extension folder onto the page."} If your browser was already open, restart it once.`
							: "Normally, agents use Pine's own built-in browser. Connect Chrome, Brave, or Edge if you want them to work in a separate tab group inside your browser. That's handy for sites that need your logins or block automated browsers."}
				</FieldDescription>
				{waiting && !b.store ? <FieldDescription><span className="block font-mono wrap-anywhere">{tilde(b.folder)}</span></FieldDescription> : null}
			</FieldContent>
			<Control>
				{waiting && b.store ? <Button data-create="" data-action="extension" onClick={() => void bridge.open(b.store!)}><ExternalLinkIcon data-icon="inline-start" />Get the extension</Button> : null}
				{waiting && !b.store && here ? <Button variant="outline" data-action="extension" onClick={() => void bridge.reveal(b.folder)}><FolderIcon data-icon="inline-start" />Show the folder</Button> : null}
				{b.set ? <Button variant="ghost" data-action="disconnect" disabled={busy} onClick={() => connect(false)}>Disconnect</Button> : <Button data-create="" data-action="connect" className="min-w-23" disabled={busy} onClick={() => connect(true)}>Connect</Button>}
			</Control>
		</Field>
	);
}

// ---- search -----------------------------------------------------------------------------------------

/**
 * Everything the search of Settings can find, for as long as `on`: the lists are asked for when the search
 * starts and again each time it starts anew, so that what was added since is found too.
 */
export function useSettingsIndex(on: boolean): Entry[] {
	const s = useModel(store);
	const [lists, setLists] = useState<Lists>({});
	useEffect(() => {
		if (!on) return;
		let live = true;
		const ask = <K extends keyof Lists>(key: K, p: Promise<Lists[K]>) => void p.then((v) => live && setLists((was) => ({ ...was, [key]: v })), () => undefined);
		ask("settings", api.settings());
		ask("providers", api.providers());
		ask("modelServers", api.modelServers());
		ask("mcp", api.mcp());
		ask("skills", api.skills());
		ask("extensions", api.extensions());
		ask("sources", api.sources());
		ask("schedules", api.schedules());
		ask("routes", api.routes());
		return () => void (live = false);
	}, [on]);
	const access = offersAccess(s);
	const all = useMemo(
		() => entries({ local: s.local, updates: s.updates, selfUpdate: s.selfUpdate, access, windowAppearance: Boolean(s.windowAppearance), mobilePush: Boolean(bridge.pushStatus) }, { ...lists, agents: s.agents, machines: s.prefs.hosts.map((host) => ({ host, name: s.nameOf(host) })) }),
		// eslint-disable-next-line react-hooks/exhaustive-deps
		[lists, s.agents, s.prefs.hosts, s.local, s.updates, s.selfUpdate, access, s.windowAppearance],
	);
	// The shared instructions are on General where there is no Agents page (`OFFERED`).
	return useMemo(() => all.map((e) => (e.id === "place:shared-instructions" ? { ...e, path: [LABELS.general, SHARED_TAB.label], place: { ...e.place, section: "general" } } : e)), [all]);
}

/** What fits the words, as a page of its own in place of the page that was open. */
function Found({ query, list, pick, back }: { query: string; list: Entry[]; pick: (e: Entry) => void; back: () => void }) {
	return (
		<Page title={`“${query.trim()}”`} lead={list.length ? `${plural(list.length, "match")} in Settings. Click one to jump straight there.` : undefined}>
			{list.length ? (
				<Section flush>
					<ItemGroup data-slot="settings-results" className={FLUSH_LIST} onKeyDown={resultKeys(back)}>
						{list.slice(0, 60).map((e, idx) => (
							<Fragment key={e.id}>
								{idx > 0 ? <ItemSeparator className="my-0" /> : null}
								<SettingsItem
									variant="default"
									data-result={e.id}
									render={<button type="button" />}
									onClick={() => pick(e)}
									title={e.title}
									description={[e.path.join(" › "), e.about].filter(Boolean).join(" · ")}
									descriptionClassName="line-clamp-1"
									actions={<ChevronRightIcon className="size-4 text-muted-foreground" />}
								/>
							</Fragment>
						))}
					</ItemGroup>
				</Section>
			) : (
				<Section>
					<NoneYet icon={SearchIcon} title="No matches in Settings">Try a different word or fewer words. You can also ask your main agent. It knows every setting in Pine.</NoneYet>
				</Section>
			)}
		</Page>
	);
}

const PAGE_SCROLL = "flex min-h-0 min-w-0 flex-1 flex-col *:data-[slot=scroll-area-viewport]:scroll-fade";

function page(section: string) {
	return section === "agents"
		? <Agents />
		: section === "models"
			? <Models />
			: section === "mcp"
				? <Mcp />
				: section === "vault"
					? <VaultPage />
					: section === "skills"
						? <Skills />
						: section === "extensions"
							? <Extensions />
							: section === "events"
								? <EventsPage />
								: section === "safety"
									? <SafetyPage />
									: section === "storage"
										? <StoragePage />
										: section === "pair"
											? <Pair />
											: <General />;
}

function SettingsSearch({ field, query, setQuery, keys, narrow }: { field: React.RefObject<HTMLInputElement | null>; query: string; setQuery: (q: string) => void; keys: (e: React.KeyboardEvent<HTMLInputElement>) => void; narrow?: boolean }) {
	return (
		<InputGroup className="min-w-0">
			<InputGroupAddon>
				<SearchIcon />
			</InputGroupAddon>
			<InputGroupInput ref={field} type="search" className="[&::-webkit-search-cancel-button]:hidden" aria-label="Search Settings" placeholder={narrow ? "Search" : "Search settings"} data-slot="settings-search" value={query} onChange={(e) => setQuery(e.target.value)} onKeyDown={keys} />
			{query ? (
				<InputGroupAddon align="inline-end">
					<InputGroupButton size="icon-xs" aria-label="Clear search" onClick={() => (setQuery(""), field.current?.focus())}><XIcon /></InputGroupButton>
				</InputGroupAddon>
			) : null}
		</InputGroup>
	);
}

const markDirty = (dirty: boolean) => void (store.agentSettingsDirty = dirty);

/** The agent's own page, for the drawer that opens it beside the conversation. */
export function AgentSettingsPage({ id }: { id: string }) {
	const root = useRef<HTMLDivElement>(null);
	// The drawer opens from no width: the tab strip can keep the end it scrolled to while it was narrow.
	useLayoutEffect(() => {
		const host = root.current;
		if (!host) return;
		const reveal = () => {
			const list = host.querySelector<HTMLElement>("[role=tablist]");
			const selected = list?.querySelector<HTMLElement>('[role=tab][aria-selected="true"]');
			if (!list || !selected) return;
			const box = list.getBoundingClientRect();
			const tab = selected.getBoundingClientRect();
			if (tab.left < box.left) list.scrollLeft -= Math.ceil(box.left - tab.left);
			else if (tab.right > box.right) list.scrollLeft += Math.ceil(tab.right - box.right);
		};
		reveal();
		const resize = new ResizeObserver(reveal);
		resize.observe(host);
		const mutation = new MutationObserver(reveal);
		mutation.observe(host, { childList: true, subtree: true });
		return () => (resize.disconnect(), mutation.disconnect());
	}, [id]);
	return (
		<div ref={root} className="@container/settings flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden text-sm">
			<ScrollArea className={PAGE_SCROLL}>
				<ScrollContent>
					{/* By its agent: what was typed for one is never another's. */}
					<AgentPage key={id} id={id} onDirty={markDirty} />
				</ScrollContent>
			</ScrollArea>
		</div>
	);
}

export function Settings() {
	const s = useModel(store);
	const sections = OFFERED;
	const offered = new Set(sections.map((x) => x.id));
	// Legacy section names open where they live now: App → General, Instructions → Agents, Security/Limits → Safety & Limits, Cleanup → Storage, Environments/Browser access/Peers → Pair.
	const current = s.settingsSection;
	const asked =
		current === "app"
			? "general"
			: current === "instructions"
				? "general"
				: current === "security" || current === "limits"
					? "safety"
					: current === "cleanup"
						? "storage"
						: current === "environments" || current === "access" || current === "peers"
							? "pair"
							: current;
	// An agent's own page, opened from the agent: no navigation and no search of Settings around it.
	const alone = s.agentSettings() !== undefined;
	const section = alone || offered.has(asked) || asked === "agents" ? asked : "general";
	const [query, setQuery] = useState("");
	const [visited, setVisited] = useState<string[]>([]);
	if (!visited.includes(section)) setVisited([...visited, section]);
	const searching = !alone && query.trim() !== "";
	const index = useSettingsIndex(searching);
	const found = useMemo(() => search(index, query), [index, query]);
	const hits = new Set(found.map((e) => e.place.section));
	// Two search fields like Manual.tsx: left sidebar on wide screens, top bar on narrow/mobile screens.
	const wideField = useRef<HTMLInputElement>(null);
	const narrowField = useRef<HTMLInputElement>(null);
	const activeField = () => (wideField.current?.offsetParent ? wideField.current : narrowField.current);
	const root = useRef<HTMLDivElement>(null);

	// ⌘F (the menu's Find) looks in Settings while they are in front.
	useSignal("find", () => {
		if (s.active?.kind !== "settings") return;
		const input = activeField();
		input?.focus();
		input?.select();
	});
	const pick = (e: Entry) => (setQuery(""), goTo(e.place));
	// What was picked is shown once its page has drawn it: scrolled to the middle and marked for a moment. A page
	// draws what it asked the daemon for a moment later, so it is looked for a few times; then the page stays at its top.
	const want = s.settingsFind;
	useEffect(() => {
		if (searching || !want) return;
		let tries = 0;
		const look = setInterval(() => {
			const el = want.find ? root.current?.querySelector<HTMLElement>(`[data-active-page="true"] [data-slot=settings-page] ${want.find}`) : undefined;
			if (want.find && !el && ++tries < 30) return;
			clearInterval(look);
			if (store.settingsFind === want) store.settingsFind = undefined;
			if (!el) return;
			el.scrollIntoView({ block: "center" });
			el.setAttribute("data-found", "");
			// The mark goes after its moment whatever is drawn again meanwhile: this effect ends with the next
			// drawing (what was looked for is no longer wanted), and a timer that ended with it left the mark for good.
			setTimeout(() => el.removeAttribute("data-found"), 1600);
		}, 100);
		return () => {
			clearInterval(look);
			// Left before it was found (another page, Settings put away): it is not looked for at the next visit,
			// where the page would jump to it under the owner's hand.
			if (store.settingsFind === want) store.settingsFind = undefined;
		};
	}, [want, searching, section, s.settingsAgent]);

	const keys = (e: React.KeyboardEvent<HTMLInputElement>) => {
		if (e.key === "Enter" && found[0]) (e.preventDefault(), pick(found[0]));
		else if (e.key === "ArrowDown") (e.preventDefault(), root.current?.querySelector<HTMLElement>("[data-result]")?.focus());
		else if (e.key === "Escape" && query) (e.preventDefault(), e.stopPropagation(), setQuery(""));
	};

	const groups = NAV_GROUPS.map((g) => ({
		...g,
		items: sections.filter((x) => g.sections.includes(x.id)),
	})).filter((g) => g.items.length > 0);

	const openPage = (id: string) => {
		setQuery("");
		if (id === "agents") SECTION_TABS.set("agents", "list");
		s.setSettingsPlace(id, undefined);
	};

	return (
		<div ref={root} className="@container/settings flex min-h-0 min-w-0 flex-1 overflow-hidden rounded-xl border bg-background text-sm **:data-found:rounded-md **:data-found:outline-2 **:data-found:outline-offset-4 **:data-found:outline-ring">
			{/* A provider of its own, as in Manual.tsx and shadcn's sidebar in a dialog: the page needs one where no app side bar is around it (Storybook).
			    Its ⌘B listener changes nothing here (open is fixed and the side bar cannot collapse); the app's provider still gets the key. */}
			<SidebarProvider open className="min-h-0 w-full min-w-0 flex-1">
				{alone ? null : <SidebarRoot collapsible="none" className="hidden w-53 flex-none border-r bg-muted @3xl/settings:flex">
					<SidebarHeader className="px-2.5 pt-4 pb-0">
						<SettingsSearch field={wideField} query={query} setQuery={setQuery} keys={keys} />
					</SidebarHeader>
					<SidebarContent>
						<ScrollArea className="flex min-h-0 min-w-0 flex-1 flex-col *:data-[slot=scroll-area-viewport]:scroll-fade">
							<ScrollContent role="navigation" aria-label="Settings sections" className="pb-4">
								{groups.map((g) => (
									<SidebarGroup key={g.id} className="px-2.5 pt-3 pb-0">
										<SidebarGroupLabel className="h-7 px-2.25 text-muted-foreground">{g.label}</SidebarGroupLabel>
										<SidebarGroupContent>
											<SidebarMenu className="gap-0.5">
												{g.items.map((x) => {
													const active = !searching && section === x.id;
													const dimmed = searching && !hits.has(x.id);
													return (
														<SidebarMenuItem key={x.id}>
															<SidebarMenuButton data-section={x.id} data-dimmed={dimmed || undefined} isActive={active} aria-current={active ? "page" : undefined} className={cn("gap-2.25 px-2.25", dimmed && "opacity-50")} onClick={() => openPage(x.id)}>
																<x.icon />
																<span className="truncate">{x.label}</span>
															</SidebarMenuButton>
														</SidebarMenuItem>
													);
												})}
											</SidebarMenu>
										</SidebarGroupContent>
									</SidebarGroup>
								))}
							</ScrollContent>
						</ScrollArea>
					</SidebarContent>
				</SidebarRoot>}

				<div className="flex min-h-0 min-w-0 flex-1 flex-col">
					{/* Narrower than desktop sidebar (mobile / narrow panel): search and grouped section picker above the page, matching Manual.tsx. */}
					{alone ? null : <div className="grid flex-none grid-cols-1 items-center gap-2 border-b px-4 py-2.5 @min-[19rem]/settings:grid-cols-2 @lg/settings:px-8 @3xl/settings:hidden">
						<SettingsSearch field={narrowField} query={query} setQuery={setQuery} keys={keys} narrow />
						<Select
							value={section}
							onValueChange={(v) => v && openPage(v)}
							items={sections.map((x) => ({ value: x.id, label: x.label }))}
						>
							<SelectTrigger aria-label="Settings section" className="w-full min-w-0">
								<SelectValue className="min-w-0">{(v) => <span className="truncate">{LABELS[v]}</span>}</SelectValue>
							</SelectTrigger>
							<SelectContent>
								{groups.map((g) => (
									<SelectGroup key={g.id}>
										<SelectLabel>{g.label}</SelectLabel>
										{g.items.map((x) => (
											<SelectItem key={x.id} value={x.id}>{x.label}</SelectItem>
										))}
									</SelectGroup>
								))}
							</SelectContent>
						</Select>
					</div>}

					<div className="flex min-h-0 min-w-0 flex-1">
						{/* A page that was open stays mounted while hidden (React's Activity), with what it loaded and where it was
						    scrolled, so going back to it shows it at once instead of its skeletons. The page in front comes first,
						    so that what looks for a part of the page finds it there and not in a hidden one. */}
						{searching ? (
							<ScrollArea className={PAGE_SCROLL} key="search">
								<ScrollContent>
									<Found query={query} list={found} pick={pick} back={() => activeField()?.focus()} />
								</ScrollContent>
							</ScrollArea>
						) : null}
						{[section, ...visited.filter((x) => x !== section)].map((id) => {
							const active = !searching && id === section;
							return (
								<Activity key={id} mode={active ? "visible" : "hidden"}>
									<div data-active-page={active ? "true" : undefined} className="flex min-h-0 min-w-0 flex-1">
										<ScrollArea className={PAGE_SCROLL}>
											<ScrollContent>{page(id)}</ScrollContent>
										</ScrollArea>
									</div>
								</Activity>
							);
						})}
					</div>
				</div>
			</SidebarProvider>
		</div>
	);
}

/** Platform-native push controls rendered on Android and iOS in place of the desktop toggle. */
function MobilePushFields({
	field,
	connected,
	onSyncNotify,
}: {
	field: string;
	connected: boolean;
	onSyncNotify: (enabled: boolean) => void;
}) {
	const [status, setStatus] = useState<PushStatus | undefined>();
	const [busy, setBusy] = useState(false);
	const [testing, setTesting] = useState(false);
	const [testMsg, setTestMsg] = useState<{ ok: boolean; text: string } | undefined>();

	useEffect(() => {
		let live = true;
		void bridge.pushStatus?.().then((s) => {
			if (!live || !s) return;
			setStatus(s);
			store.setPushStatus(s);
			onSyncNotify(s.enabled && s.permission === "granted");
		}).catch(() => {});
		return () => {
			live = false;
		};
	}, []);

	const toggleEnabled = async (next: boolean) => {
		if (!bridge.pushEnable || busy) return;
		setBusy(true);
		setTestMsg(undefined);
		try {
			const updated = await bridge.pushEnable(next);
			setStatus(updated);
			store.setPushStatus(updated);
			onSyncNotify(updated.enabled && updated.permission === "granted");
		} finally {
			setBusy(false);
		}
	};

	const toggleLive = async (next: boolean) => {
		if (!bridge.pushSetLiveActivities || busy) return;
		setBusy(true);
		try {
			const updated = await bridge.pushSetLiveActivities(next);
			setStatus(updated);
			store.setPushStatus(updated);
		} finally {
			setBusy(false);
		}
	};

	const sendTest = async () => {
		if (!bridge.pushTest || testing) return;
		setTesting(true);
		setTestMsg(undefined);
		try {
			const res = await bridge.pushTest();
			setTestMsg(res.ok ? { ok: true, text: "Test notification sent." } : { ok: false, text: res.error || "Could not send test notification." });
		} catch (e) {
			setTestMsg({ ok: false, text: errText(e) });
		} finally {
			setTesting(false);
		}
	};

	const isIos = status?.platform === "ios";
	const denied = status?.permission === "denied";
	const enabled = !!status?.enabled && status.permission === "granted";
	const needsFirebase = status?.platform === "android" && status.firebaseReady === false;

	return (
		<>
			<Field orientation="responsive" data-find="notifications">
				<FieldContent className="min-w-0">
					<FieldTitle>
						<FieldLabel htmlFor={`${field}-notify`}>System notifications</FieldLabel>
						{denied ? <Badge variant="destructive" className="h-4">blocked in OS</Badge> : null}
						{!denied && needsFirebase ? <Badge variant="secondary" className="h-4">local build</Badge> : null}
						{enabled && !needsFirebase ? <Badge className="h-4">on</Badge> : null}
					</FieldTitle>
					<FieldDescription>
						{denied
							? "Allow Pine in system notification settings to receive end-to-end encrypted alerts for approvals, questions, and finished turns."
							: needsFirebase
								? "This debug build has no Firebase config (google-services.json), so background FCM delivery is unavailable."
								: "End-to-end encrypted push alerts with inline approvals and quick reply. Silenced automatically while Pine Desktop is focused."}
					</FieldDescription>
					{testMsg ? <FieldDescription>{testMsg.text}</FieldDescription> : null}
				</FieldContent>
				<Control>
					{denied ? (
						<Button variant="outline" onClick={() => void bridge.pushOpenSettings?.()}>
							<ExternalLinkIcon data-icon="inline-start" />
							System settings
						</Button>
					) : null}
					{enabled && connected && !needsFirebase ? (
						<Button variant="outline" disabled={testing} onClick={() => void sendTest()}>
							{testing ? <Spinner data-icon="inline-start" /> : <ZapIcon data-icon="inline-start" />}
							Send test
						</Button>
					) : null}
					<Switch
						id={`${field}-notify`}
						checked={enabled}
						disabled={busy || denied}
						onCheckedChange={(checked) => void toggleEnabled(checked)}
					/>
				</Control>
			</Field>
			{enabled ? (
				<Field orientation="responsive" data-find="live-activities">
					<FieldContent className="min-w-0">
						<FieldTitle>
							<FieldLabel htmlFor={`${field}-live-activities`}>{isIos ? "Live Activities" : "Live Updates"}</FieldLabel>
						</FieldTitle>
						<FieldDescription>
							{isIos
								? "Show active agent progress on the Lock Screen and Dynamic Island. Only minimal status (agent name, step count, timer) is sent."
								: "Show an ongoing progress notification while an agent works (promoted Live Updates on Android 16)."}
						</FieldDescription>
					</FieldContent>
					<Control>
						{!isIos && status?.promotedAllowed === false ? (
							<Button variant="outline" onClick={() => void bridge.pushOpenSettings?.("live")}>
								<ExternalLinkIcon data-icon="inline-start" />
								Allow live updates
							</Button>
						) : null}
						<Switch
							id={`${field}-live-activities`}
							checked={status?.liveActivities !== false}
							disabled={busy}
							onCheckedChange={(checked) => void toggleLive(checked)}
						/>
					</Control>
				</Field>
			) : null}
		</>
	);
}

function formatVoiceMb(bytes: number): string {
	const mb = bytes / (1024 * 1024);
	return mb >= 10 ? `${Math.round(mb)} MB` : `${mb.toFixed(1)} MB`;
}

function voicePackLanguages(langs: string[]): string {
	if (langs.length > 6) return `${langs.length} languages`;
	return langs.map((l) => l.toUpperCase()).join(", ");
}

/** On-device neural TTS voice selector and downloadable voice packs (Desktop / Android / iOS). */
function VoiceModelsField({
	field,
	voiceLanguage,
}: {
	field: string;
	voiceLanguage?: string;
}) {
	const [state, setState] = useState<VoiceModelsState | undefined>();
	const [busyId, setBusyId] = useState<string | undefined>();
	const [error, setError] = useState<string | undefined>();

	useEffect(() => {
		let live = true;
		void bridge.voiceModelsStatus?.().then((next) => {
			if (live && next) setState(next);
		}).catch((e) => {
			if (live) setError(errText(e));
		});
		const off = bridge.onVoiceModels?.((next) => {
			if (live) setState(next);
		});
		return () => {
			live = false;
			off?.();
		};
	}, []);

	const run = async (id: string, fn: () => Promise<VoiceModelsState> | undefined) => {
		setBusyId(id);
		setError(undefined);
		try {
			const next = await fn();
			if (next) setState(next);
		} catch (e) {
			setError(errText(e));
		} finally {
			setBusyId(undefined);
		}
	};

	const snap = useSyncExternalStore(readAloud.subscribe, readAloud.snapshot);
	const speechActive = snap.speakingSource !== "none";

	const models = state?.models ?? [];
	const installed = models.filter((m) => m.status === "installed");
	const active = state?.active ?? "system";
	const activePack = models.find((m) => m.id === active && m.status === "installed");

	const previewVoice = () => {
		if (speechActive) return;
		const pref = (voiceLanguage ?? "").trim();
		const prefBase = pref.toLowerCase().split(/[-_]/)[0] ?? "";
		let lang: string;
		let useFrench: boolean;
		if (activePack && activePack.languages.length > 0) {
			if (prefBase === "fr" && activePack.languages.includes("fr")) {
				lang = pref || "fr-FR";
				useFrench = true;
			} else if (prefBase === "en" && activePack.languages.includes("en")) {
				lang = pref || "en-US";
				useFrench = false;
			} else if (activePack.languages.includes("fr") && !activePack.languages.includes("en")) {
				lang = "fr-FR";
				useFrench = true;
			} else if (activePack.languages.includes("en")) {
				lang = "en-US";
				useFrench = false;
			} else {
				lang = activePack.languages[0];
				useFrench = lang.toLowerCase().startsWith("fr");
			}
		} else {
			useFrench = prefBase === "fr";
			lang = useFrench ? (pref || "fr-FR") : "en-US";
		}
		const text = useFrench
			? "Bonjour, voici votre voix Pine hors ligne."
			: "Hello, this is your offline Pine voice.";
		setError(undefined);
		void bridge.speechClaim?.().catch(() => {});
		void bridge.speak?.(text, {
			id: `settings-preview-${Date.now()}`,
			language: lang,
			flush: true,
		})?.catch((e) => setError(errText(e)));
	};

	const selectItems = [
		{ value: "system", label: "System (OS default)" },
		...installed.map((m) => ({ value: m.id, label: m.name })),
	];

	const formatPackMeta = (m: VoiceModelInfo) => {
		const size = m.status === "installed" && m.installedBytes > 0 ? formatVoiceMb(m.installedBytes) : formatVoiceMb(m.sizeBytes);
		return `${voicePackLanguages(m.languages)} · ${size}`;
	};

	return (
		<>
			<Field orientation="responsive" data-find="voice-models">
				<FieldContent className="min-w-0">
					<FieldLabel htmlFor={`${field}-voice-model`}>Speech voice</FieldLabel>
					<FieldDescription>
						Download an on-device neural voice pack for natural offline speech. Falls back to the system voice for unsupported languages.
					</FieldDescription>
					{error ? <FieldDescription>{error}</FieldDescription> : null}
				</FieldContent>
				<Control>
					<Choose
						id={`${field}-voice-model`}
						row
						value={activePack ? activePack.id : "system"}
						items={selectItems}
						onChange={(val) => void run("select", () => bridge.voiceModelSelect?.(val || "system"))}
					/>
					<Button
						variant="outline"
						size="sm"
						disabled={speechActive}
						title={speechActive ? "Stop Read Aloud before testing a voice" : undefined}
						onClick={previewVoice}
					>
						<Volume2Icon data-icon="inline-start" />
						Test
					</Button>
				</Control>
			</Field>
			{models.length > 0 ? (
				<Field orientation="vertical" data-find="voice-model-packs">
					<FieldContent className="min-w-0">
						<FieldTitle>
							<FieldLabel>On-device voice packs</FieldLabel>
							<Badge variant="secondary">
								{formatVoiceMb(state?.totalBytes ?? 0)} / {formatVoiceMb(state?.maxBytes ?? 300 * 1024 * 1024)}
							</Badge>
						</FieldTitle>
						<FieldDescription>
							Verified with SHA-256 on download; synthesis stays 100% offline on this device.
						</FieldDescription>
					</FieldContent>
					<ItemGroup className="w-full gap-2">
						{models.map((m) => {
							const pct = Math.round((m.progress ?? 0) * 100);
							const isActive = active === m.id && m.status === "installed";
							const busy = busyId === m.id;
							return (
								<Item key={m.id} size="sm" variant="outline">
									<ItemContent className="min-w-0">
										<ItemTitle>
											<span>{m.name}</span>
											<Badge variant="secondary">{m.license}</Badge>
											{isActive ? <Badge>active</Badge> : null}
										</ItemTitle>
										<ItemDescription>
											{formatPackMeta(m)}
											{m.licenseNote ? ` — ${m.licenseNote}` : ""}
										</ItemDescription>
										{m.status === "error" && m.error ? (
											<ItemDescription>{m.error}</ItemDescription>
										) : null}
										{m.status === "downloading" ? (
											<Progress value={pct} className="w-full">
												<ProgressValue />
											</Progress>
										) : null}
									</ItemContent>
									<ItemActions>
										{m.status === "downloading" ? (
											<Button variant="outline" size="sm" disabled={busy} onClick={() => void run(m.id, () => bridge.voiceModelCancel?.(m.id))}>
												<XIcon data-icon="inline-start" />
												Cancel
											</Button>
										) : m.status === "installed" ? (
											<>
												{!isActive ? (
													<Button variant="outline" size="sm" disabled={busy} onClick={() => void run(m.id, () => bridge.voiceModelSelect?.(m.id))}>
														Use
													</Button>
												) : null}
												<Button
													variant="ghost"
													size="icon-sm"
													disabled={busy}
													aria-label={`Delete ${m.name}`}
													onClick={() => void run(m.id, () => bridge.voiceModelDelete?.(m.id))}
												>
													<Trash2Icon />
												</Button>
											</>
										) : (
											<Button variant="outline" size="sm" disabled={busy} onClick={() => void run(m.id, () => bridge.voiceModelDownload?.(m.id))}>
												{busy ? <Spinner data-icon="inline-start" /> : <DownloadIcon data-icon="inline-start" />}
												Download
											</Button>
										)}
									</ItemActions>
								</Item>
							);
						})}
					</ItemGroup>
				</Field>
			) : null}
		</>
	);
}

function wakeWordBadge(state: WakeWordState): { label: string; variant: "default" | "secondary" | "destructive" } | undefined {
	if (state.state === "listening") return { label: "Listening", variant: "default" };
	if (state.state === "starting") return { label: "Starting…", variant: "secondary" };
	if (state.state === "downloading") return { label: "Downloading…", variant: "secondary" };
	if (state.state === "paused") {
		const why =
			state.pauseReason === "dictating"
				? "Paused · dictating"
				: state.pauseReason === "speaking"
					? "Paused · reading aloud"
					: state.pauseReason === "sleep"
						? "Paused · sleep"
						: "Paused";
		return { label: why, variant: "secondary" };
	}
	if (state.state === "error") return { label: "Error", variant: "destructive" };
	return undefined;
}

function WakeWordField({ field }: { field: string }) {
	const [state, setState] = useState<WakeWordState | undefined>();
	const [busy, setBusy] = useState(false);
	const [error, setError] = useState<string | undefined>();

	useEffect(() => {
		let live = true;
		void bridge.wakeWordStatus?.().then((next) => {
			if (live && next) setState(next);
		}).catch((e) => {
			if (live) setError(errText(e));
		});
		const off = bridge.onWakeWord?.((next) => {
			if (live) setState(next);
		});
		return () => {
			live = false;
			off?.();
		};
	}, []);

	if (!state?.supported) return null;

	const run = async (fn: () => Promise<WakeWordState> | undefined) => {
		setBusy(true);
		setError(undefined);
		try {
			const next = await fn();
			if (next) setState(next);
		} catch (e) {
			setError(errText(e));
		} finally {
			setBusy(false);
		}
	};

	const badge = wakeWordBadge(state);
	const pct = Math.round((state.progress ?? 0) * 100);
	const shownError = error ?? state.error;
	const sizeLabel = formatVoiceMb(state.installedBytes > 0 ? state.installedBytes : state.modelSizeBytes);

	return (
		<>
			<Field orientation="horizontal" data-find="wake-word">
				<FieldContent className="min-w-0">
					<FieldTitle>
						<FieldLabel htmlFor={`${field}-wake-word`}>Wake word</FieldLabel>
						{badge ? <Badge variant={badge.variant}>{badge.label}</Badge> : null}
					</FieldTitle>
					<FieldDescription>
						Listen on-device while Pine is open and start dictation when you say the wake phrase (never auto-sent). Pauses during dictation and Read Aloud.
					</FieldDescription>
					{state.modelStatus === "downloading" ? (
						<div className="flex w-full items-center gap-2 pt-1">
							<Progress value={pct} className="w-full">
								<ProgressValue />
							</Progress>
							<Button
								variant="outline"
								size="sm"
								disabled={busy}
								onClick={() => void run(() => bridge.wakeWordCancelDownload?.())}
							>
								<XIcon data-icon="inline-start" />
								Cancel
							</Button>
						</div>
					) : null}
					{shownError ? <FieldDescription>{shownError}</FieldDescription> : null}
				</FieldContent>
				<Switch
					id={`${field}-wake-word`}
					checked={state.enabled}
					disabled={busy}
					onCheckedChange={(on) => void run(() => bridge.wakeWordSetEnabled?.(on))}
				/>
			</Field>
			{state.enabled || state.modelStatus === "installed" ? (
				<Field orientation="responsive" data-find="wake-word-phrase">
					<FieldContent className="min-w-0">
						<FieldLabel htmlFor={`${field}-wake-word-phrase`}>Wake phrase</FieldLabel>
						<FieldDescription>
							{state.phrase === "pine"
								? `Shorter to say, but may trigger more often during normal speech. Zipformer KWS 3M · ${state.license} · ${sizeLabel}.`
								: `Two syllables for fewer false triggers. Zipformer KWS 3M · ${state.license} · ${sizeLabel}.`}
						</FieldDescription>
					</FieldContent>
					<Control>
						<Choose
							id={`${field}-wake-word-phrase`}
							row
							value={state.phrase}
							items={[
								{ value: "hey-pine", label: "Hey Pine" },
								{ value: "pine", label: "Pine" },
							]}
							onChange={(val) => void run(() => bridge.wakeWordSetPhrase?.((val === "pine" ? "pine" : "hey-pine") as WakeWordPhrase))}
						/>
						{state.modelStatus === "installed" ? (
							<Button
								variant="ghost"
								size="icon-sm"
								disabled={busy}
								aria-label="Delete wake-word model"
								onClick={() => void run(() => bridge.wakeWordDeleteModel?.())}
							>
								<Trash2Icon />
							</Button>
						) : null}
					</Control>
				</Field>
			) : null}
		</>
	);
}
