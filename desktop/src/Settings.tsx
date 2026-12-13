// Settings: everything about pine that is otherwise a command in a shell or a sentence to the
// main agent. Each page asks the daemon what there is and tells it what to change; the daemon
// checks every change as it checks the main agent's, and nothing here writes a file itself.
import { AudioLinesIcon, BlocksIcon, BookIcon, BotIcon, MonitorSmartphoneIcon, LaptopIcon, ServerIcon, CheckIcon, ChevronDownIcon, ChevronRightIcon, ClockIcon, CpuIcon, ExternalLinkIcon, FolderIcon, GitBranchIcon, HardDriveIcon, InfoIcon, MessageSquareIcon, PlugIcon, PlusIcon, RotateCwIcon, SearchIcon, ShieldIcon, SlidersHorizontalIcon, Trash2Icon, TriangleAlertIcon, Undo2Icon, UsersIcon, XIcon, ZapIcon, TerminalSquareIcon } from "lucide-react";
import type { LucideIcon } from "lucide-react";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardDescription, CardFooter, CardHeader, CardTitle } from "@/components/ui/card";
import { Checkbox } from "@/components/ui/checkbox";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import { DropdownMenu, DropdownMenuContent, DropdownMenuGroup, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Button } from "@/components/ui/button";
import { Field, FieldContent, FieldDescription, FieldError, FieldGroup, FieldLabel, FieldLegend, FieldSeparator, FieldSet, FieldTitle } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { InputGroup, InputGroupAddon, InputGroupButton, InputGroupInput } from "@/components/ui/input-group";
import { Item, ItemActions, ItemContent, ItemDescription, ItemGroup, ItemMedia, ItemSeparator, ItemTitle } from "@/components/ui/item";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Sidebar as SidebarRoot, SidebarContent, SidebarGroup, SidebarGroupContent, SidebarGroupLabel, SidebarHeader, SidebarMenu, SidebarMenuAction, SidebarMenuButton, SidebarMenuItem, SidebarMenuSkeleton, SidebarMenuSub, SidebarMenuSubButton, SidebarMenuSubItem, SidebarProvider } from "@/components/ui/sidebar";
import { Pulse } from "@/components/pulse";
import { Skeleton } from "@/components/ui/skeleton";
import { Slider } from "@/components/ui/slider";
import { Switch } from "@/components/ui/switch";
import { Progress, ProgressLabel, ProgressValue } from "@/components/ui/progress";
import { Spinner } from "@/components/ui/spinner";
import { cn } from "cn";
import { Activity, type ComponentProps, Fragment, type ReactNode, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from "react";
import { type AcpAnswer, type AcpAvailable, type AcpProgram, type AgentDetail, api, type Decisions, type Extension, type ExtensionProposal, type LocalServer, type ModelServer, type PermissionRule, type Provider, type Route, type Schedule, type Setting, type Skill, type SourceInfo, type SourceType, type Storage as StorageReport, type WebSearch } from "./api.ts";
import { bridge, type WindowMaterial } from "./bridge.ts";
import { MAX_OPACITY, materialsFor, MIN_OPACITY } from "../electron/window-appearance.ts";
import { useInterval } from "usehooks-ts";
import { AgentFiles, changedFiles, FilesSkeleton, FileTabs, UnsavedBar, usePendingEdits } from "./AgentFiles.tsx";
import { Editor } from "./Editor.tsx";
import { resultKeys } from "./lists.tsx";
import { DISK, Model, store, type UpdatePhase, useModel, useSignal } from "./model.ts";
import { SignInRun } from "./sign-in.ts";
import { AcpPrograms, limitText, progressText, progressValue } from "./acp-programs.ts";

/** What a part follows while what it follows is not there yet. */
const IDLE = new Model();
import { ago, commaList, errText, MODES, newApp, plural, REASONING, sameList, SCROLLS, short, SUBAGENT_WAITS, tilde } from "./text.ts";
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
import { BrowserAccess } from "./BrowserAccess.tsx";
import { Control, CONTROL, DialogFields, Disclosure, Failed, FLUSH_LIST, LIST, Page, PageTabPanel, PageTabs, Section, SettingsDialog as DialogContent, SettingsRows, Wrapped } from "./settings-parts.tsx";
import { subscriber } from "./lenses.ts";
import { changed, DECIDE_ANSWERS, goTo, LISTS, OPENED, openThing, routeKept, routeOf, routeSaid, span, wakes } from "./things.ts";
import { type Entry, entries, GENERAL_DEFAULT_KEYS, LABELS, type Lists, NAV_GROUPS, search, TIMEOUT_KEYS } from "./settings-index.ts";
import { providerAbout, providerName, providerWords, SUBSCRIPTIONS } from "./providers.ts";
import { CLEANUP_FIELDS, type CleanupKey, foldersChange, foldersText, numberChange, protectChange, sizeText, TIDY, tidySummary } from "./cleanup-fields.ts";
import { TrashSection } from "./TrashSection.tsx";
import { NearbyComputers, PairLinkField } from "./Pairing.tsx";

const SECTION_ICONS: Record<string, LucideIcon> = {
	general: SlidersHorizontalIcon,
	models: CpuIcon,
	agents: UsersIcon,
	mcp: PlugIcon,
	skills: BookIcon,
	extensions: BlocksIcon,
	events: ZapIcon,
	safety: ShieldIcon,
	storage: HardDriveIcon,
	environments: ServerIcon,
	access: MonitorSmartphoneIcon,
};

const SECTIONS: Array<{ id: string; label: string; icon: LucideIcon }> = NAV_GROUPS.flatMap((g) => g.sections).map((id) => ({ id, label: LABELS[id], icon: SECTION_ICONS[id] }));

/**
 * Whether Settings > Browser access is offered: only by the desktop app's bridge, which has its calls,
 * and only while the app uses this computer's pine. Browser access is this computer's door: the web client,
 * the mobile apps and another machine's pine have none to show.
 */
export const offersAccess = (s: { local: boolean; remote?: string; service?: { host?: string } }) => s.local && !s.remote && !s.service?.host && typeof bridge.access === "function";

/** The sections the navigation lists for this state: every one, but Browser access only where it is offered. */
const offeredSections = (s: { local: boolean; remote?: string; service?: { host?: string } }) => SECTIONS.filter((x) => x.id !== "access" || offersAccess(s));

/** Shared sub-tab state per Settings page so the left TOC tree and in-page PageTabs stay in lockstep. */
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

function Access() {
	return (
		<Page title="Browser access" lead={`Use your Pine chats from a browser or phone on another device, powered by this ${computerWord(store.platform)}. Pair a device once by scanning a QR code here, and it connects automatically after that.`}>
			<BrowserAccess />
		</Page>
	);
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

/**
 * A setting's description: keeps every row crisp (the lead line, plus the current option's brief explanation
 * when available). The full option table lives in a Popover (`AboutPopover`) instead of bloating every row.
 */
function About({ text, current }: { text: string; current?: string }) {
	const { first, values, extra } = parseAbout(text);
	const active = current ? values.find(([k]) => k === current) : undefined;
	return (
		<>
			<span className="block">{first}</span>
			{active ? <span className="mt-0.5 block text-xs text-muted-foreground"><span className="font-medium text-foreground">{active[0]}:</span> {active[1]}</span> : null}
			{extra ? <span className="mt-0.5 block whitespace-pre-line">{extra}</span> : null}
		</>
	);
}

/** Compact popover button showing every option's meaning for settings with multi-line value descriptions. */
function AboutPopover({ text }: { text: string }) {
	const { values } = parseAbout(text);
	if (!values.length) return null;
	return (
		<Popover>
			<PopoverTrigger render={<Button type="button" variant="ghost" size="icon-xs" aria-label="Option details" className="text-muted-foreground hover:text-foreground" />}>
				<InfoIcon />
			</PopoverTrigger>
			<PopoverContent align="start" className="w-80 text-xs">
				<dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1.5">
					{values.map(([k, v]) => (
						<Fragment key={k}>
							<dt className="font-medium text-foreground">{k}</dt>
							<dd className="text-muted-foreground">{v}</dd>
						</Fragment>
					))}
				</dl>
			</PopoverContent>
		</Popover>
	);
}

/** Who something can be for, as the items of a Select: all agents ("") or one. */
const whom = (agents: Array<{ id: string }>) => [{ value: "", label: "all agents" }, ...agents.map((a) => ({ value: a.id, label: a.id }))];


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
							onClick={() => goTo({ section: "agents", agent, tab: "capabilities", find: `[data-find="agent-${part ?? find}"]` })}
							media={<AgentAvatar agent={store.agent(agent) ?? { id: agent }} size="sm" />}
							title={agent}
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
function Choose<T extends string>({ id, items, value, onChange, row, placeholder, disabled, required }: { id: string; items: Array<{ value: T; label: string }>; value: T | ""; onChange: (value: T) => void; row?: boolean; placeholder?: string; disabled?: boolean; required?: boolean }) {
	// Only what the list offers is handed on: the select itself may say "nothing".
	const pick = (v: string | null) => {
		const next = (v ?? "") as T;
		if (items.some((o) => o.value === next)) onChange(next);
	};
	return (
		<Select items={items as Array<{ value: string; label: string }>} value={(placeholder !== undefined && !value ? null : value) as string | null} onValueChange={pick}>
			<SelectTrigger id={id} className={row ? CONTROL : "w-full"} disabled={disabled} aria-required={required || undefined}>
				<SelectValue className="min-w-0" placeholder={placeholder}>
					{(v) => <span className="truncate">{items.find((o) => o.value === v)?.label ?? placeholder}</span>}
				</SelectValue>
			</SelectTrigger>
			<SelectContent className={LIST} {...(row ? { alignItemWithTrigger: false, align: "end" as const } : {})}>
				<SelectGroup>
					{items.map((o) => (
						<SelectItem key={o.value} value={o.value} data-value={o.value}>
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
	{ value: "", label: fallback ? `The default (${fallback})` : "The default model" },
	...(current && !(models ?? []).includes(current) ? [{ value: current, label: `${current} (unavailable)` }] : []),
	...(models ?? []).map((m) => ({ value: m, label: m })),
];

// ---- general ----------------------------------------------------------------------------------------

type SettingsItemProps = Omit<ComponentProps<typeof Item>, "title" | "size"> &
	(
		| {
				skeleton?: false;
				title: ReactNode;
				/** One line, or a few, each an ItemDescription; `children` follow them, for lines of another shape. */
				description?: ReactNode | ReactNode[];
				media?: ReactNode;
				mediaVariant?: ComponentProps<typeof ItemMedia>["variant"];
				actions?: ReactNode;
				titleClassName?: string;
				descriptionClassName?: string;
				contentClassName?: string;
				actionsClassName?: string;
				/** data-* attributes of the actions, for a test to find a setting by. */
				actionsProps?: { [data: `data-${string}`]: string };
			}
		| { skeleton: true; title?: undefined; description?: undefined; media?: undefined; actions?: undefined }
	);

/**
 * The row the Settings lists are made of: outlined when standalone (`variant="outline"`, default), or flush
 * inside a Section card (`variant="default"`) with hover highlight on clickable rows and zero double borders.
 */
export function SettingsItem(props: SettingsItemProps) {
	if (props.skeleton) {
		const { skeleton: _, title: _t, description: _d, media: _m, actions: _a, children: _c, variant = "outline", className, ...rest } = props;
		const flush = variant === "default";
		return (
			<Item data-slot="settings-item-skeleton" variant={variant} size="sm" className={cn(flush && "rounded-none border-0 px-4 py-3.5", className)} {...rest}>
				<ItemContent className="min-w-0 gap-2">
					<Skeleton className="h-4 w-32" />
					<Skeleton className="h-3.5 w-3/4" />
				</ItemContent>
				<ItemActions><Skeleton className="h-8 w-20" /></ItemActions>
			</Item>
		);
	}
	// A real row keeps Item's own data-slot (item): the tests find rows by it.
	const { skeleton: _, title, description, media, mediaVariant, actions, titleClassName, descriptionClassName, contentClassName, actionsClassName, actionsProps, children, variant = "outline", className, render, ...rest } = props;
	const lines = Array.isArray(description) ? description : description === undefined ? [] : [description];
	const flush = variant === "default";
	const interactive = Boolean(render);
	return (
		<Item
			variant={variant}
			size="sm"
			render={render}
			className={cn(
				flush && "rounded-none border-0 px-4 py-3.5 text-left",
				interactive && "cursor-pointer hover:bg-muted/50",
				className,
			)}
			{...rest}
		>
			{media ? <ItemMedia variant={mediaVariant}>{media}</ItemMedia> : null}
			<ItemContent className={cn("min-w-0", actions && !interactive && "basis-44", contentClassName)}>
				<ItemTitle className={cn("line-clamp-none flex max-w-full flex-wrap wrap-anywhere", titleClassName)}>{title}</ItemTitle>
				{lines.map((line, i) => <ItemDescription key={i} className={cn("line-clamp-none wrap-anywhere", descriptionClassName)}>{line}</ItemDescription>)}
				{children}
			</ItemContent>
			{actions ? <ItemActions className={cn("max-w-full flex-wrap", actionsClassName)} {...actionsProps}>{actions}</ItemActions> : null}
		</Item>
	);
}

/** A select whose options are still loading: its place, pending, rather than a partial list. */
function SelectPending({ id }: { id?: string }) {
	return <Skeleton id={id} data-pending="" className={cn(CONTROL, "h-8")} />;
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

function SettingRow({ s, models, reload }: { s: Setting; models?: string[]; reload: () => void }) {
	const [draft, setDraft] = useState<string>();
	const id = useId();
	const name = s.title ?? s.key;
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
						...(!unset && !models!.includes(s.now) ? [{ value: s.now, label: `${s.now} (unavailable)` }] : []),
						...models!.map((m) => ({ value: m, label: m })),
					]
				: [...(k.one.includes(s.now) ? [] : [{ value: "", label: s.now }]), ...k.one.map((v) => ({ value: v, label: s.labels?.[v] ?? v }))];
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
			<FieldContent className="min-w-0">
				<FieldLabel htmlFor={id}>
					{s.title ? (
						<HoverTooltip>
							<TooltipTrigger render={<span>{s.title}</span>} />
							<TooltipContent>
								In pine.json: <span className="font-mono">{s.key}</span>. The main agent knows the setting by this name.
							</TooltipContent>
						</HoverTooltip>
					) : (
						<span className="font-mono">{s.key}</span>
					)}
					{s.live ? null : <Badge variant="secondary" className="h-4">after a restart</Badge>}
					{saved ? <Badge className="h-4">after a restart: {saved}</Badge> : null}
					<AboutPopover text={s.about} />
				</FieldLabel>
				<FieldDescription>
					<About text={s.about} current={typeof k === "object" && "one" in k ? s.now : undefined} />
				</FieldDescription>
			</FieldContent>
			<Control>{control}</Control>
		</Field>
	);
}

function General() {
	const s = useModel(store);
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
	const replySuggestions = settings.data?.find((x) => x.key === "defaults.replySuggestions");
	const quickDefaults = settings.data ? GENERAL_DEFAULT_KEYS.map((k) => settings.data!.find((x) => x.key === k)).filter((x): x is Setting => Boolean(x)) : undefined;
	const modelList = models.data ?? (models.error ? [] : undefined);
	const systemOpen = matchesFind(s.settingsFind?.find, ["command", "home"]);

	return (
		<Page title="General" lead="How Pine looks, everyday agent defaults, app updates, and the Pine background service.">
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

			<Section title="Appearance & conversations" about="Pick your theme, tune window transparency, choose how chats look, and set up notifications.">
				<SettingsRows>
					<ThemePicker />
					{s.windowAppearance && materialsFor(s.platform).length ? <WindowBackdropField /> : null}
					{s.windowAppearance && materialsFor(s.platform).length ? <WindowOpacityField /> : null}
					<Field orientation="responsive" data-find="sidebar-layout">
						<FieldContent>
							<FieldLabel htmlFor={`${field}-sidebar-layout`}>Sidebar layout</FieldLabel>
							<FieldDescription>Indent conversations under folders and agents along a curved or straight tree rail, or keep them flush-left for wider titles.</FieldDescription>
						</FieldContent>
						<Control>
							<Choose
								id={`${field}-sidebar-layout`}
								row
								value={s.sidebarLayout}
								items={[
									{ value: "curved", label: "Curved rail" },
									{ value: "tree", label: "Straight rail" },
									{ value: "flush", label: "Flush" },
								]}
								onChange={(sidebarLayout) => void setPref({ sidebarLayout })}
							/>
						</Control>
					</Field>
					<Field orientation="horizontal" data-find="hover-previews">
						<FieldContent>
							<FieldLabel htmlFor={`${field}-hover-previews`}>Show sidebar previews on hover</FieldLabel>
							<FieldDescription>When on, hovering a conversation in the sidebar opens a preview card with recent messages and live status. Open chat tabs always show a preview on hover.</FieldDescription>
						</FieldContent>
						<Switch id={`${field}-hover-previews`} checked={s.hoverPreviews} onCheckedChange={(hoverPreviews) => void setPref({ hoverPreviews })} />
					</Field>
					{toolCalls ? <SettingRow s={toolCalls} reload={settings.reload} /> : null}
					{replySuggestions ? <SettingRow s={replySuggestions} reload={settings.reload} /> : null}
					<Field orientation="horizontal" data-find="question-cards">
						<FieldContent>
							<FieldLabel htmlFor={`${field}-question-cards`}>Answer questions with a card</FieldLabel>
							<FieldDescription>When on, an agent's questions appear in a collapsible card above the input. When off, they show in full in the conversation and you answer by typing.</FieldDescription>
						</FieldContent>
						<Switch id={`${field}-question-cards`} checked={s.prefs.questionCards !== false} onCheckedChange={(questionCards) => void setPref({ questionCards })} />
					</Field>
					<Field orientation="horizontal" data-find="worktree-by-default">
						<FieldContent>
							<FieldLabel htmlFor={`${field}-worktree-by-default`}>Start repo conversations in a worktree</FieldLabel>
							<FieldDescription>When on, starting a new conversation in a git repository checks "As worktree" by default (and starts in a worktree when one agent is shown).</FieldDescription>
						</FieldContent>
						<Switch id={`${field}-worktree-by-default`} checked={s.prefs.worktreeByDefault !== false} onCheckedChange={(worktreeByDefault) => void setPref({ worktreeByDefault })} />
					</Field>
					<Field orientation="horizontal" data-find="worktree-nudges">
						<FieldContent>
							<FieldLabel htmlFor={`${field}-worktree-nudges`}>Suggest attaching worktrees</FieldLabel>
							<FieldDescription>When on, shows a quiet one-line suggestion above the input if an Agent workspace conversation edits a git repository or creates a worktree.</FieldDescription>
						</FieldContent>
						<Switch id={`${field}-worktree-nudges`} checked={s.prefs.worktreeNudges !== false} onCheckedChange={(worktreeNudges) => void setPref({ worktreeNudges })} />
					</Field>
					<Field orientation="horizontal" data-find="notifications">
						<FieldContent>
							<FieldLabel htmlFor={`${field}-notify`}>Notifications</FieldLabel>
							<FieldDescription>Send a desktop notification when Pine is in the background and an agent finishes, stops, or needs your OK.</FieldDescription>
						</FieldContent>
						<Switch id={`${field}-notify`} checked={s.prefs.notify} onCheckedChange={(notify) => void setPref({ notify })} />
					</Field>
				</SettingsRows>
			</Section>

			{settings.data ? (
				quickDefaults && quickDefaults.length > 0 ? (
					<Section
						title="Agent defaults"
						about="Starting settings for every agent. You can still pick different ones on any agent's page."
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

			<Section title="App & pine" about="The Pine background service that runs your agents, plus app updates.">
				<SettingsRows>
					<Field orientation="responsive" data-find="pine">
						<FieldContent className="min-w-0">
							<FieldTitle>
								{service ? `pine ${service.version ?? ""}` : "pine"}
								<Badge variant={s.connected ? "default" : "secondary"} className="h-4">{s.connected ? "connected" : "not connected"}</Badge>
							</FieldTitle>
							{overview.data ? <FieldDescription>{`Main agent: ${overview.data.main} · ${overview.data.sandbox ? "sandbox ready (safe locked-down mode works)" : "no sandbox on this computer"}`}</FieldDescription> : !overview.error ? <Skeleton data-slot="settings-overview-skeleton" className="h-3.5 w-48" /> : null}
							<FieldDescription>{service?.host && !isLocalHome(service.host) ? `Connected to ${service.host} over SSH (remote connection).` : service ? (service.started ? `Started by this app (${service.mode}).` : isLocalHome(service.host) ? "Already running on this computer." : "Already running when you opened the app.") : "Not running."}</FieldDescription>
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
							<FieldContent>
								<FieldLabel htmlFor={`${field}-keep-running`}>Keep pine running after the app quits</FieldLabel>
								<FieldDescription>{s.platform === "linux" || s.platform === "win32" ? "When on, closing the last window keeps Pine in the system tray, and schedules, sources, and Telegram keep working even after you quit. When off, closing the last window quits and stops Pine too." : "When on, Pine stays running after you quit the app so schedules, sources, and Telegram keep working. When off, quitting the app stops Pine too."}</FieldDescription>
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
								<FieldDescription>{update ? UPDATE_TEXT[update.phase](update) : s.selfUpdate ? "Checks GitHub for new versions and installs them next time you restart or quit." : "Checks GitHub for new versions and gives you a link to download them."}</FieldDescription>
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
							<FieldContent>
								<FieldLabel htmlFor={`${field}-updates`}>Check for updates at start</FieldLabel>
								<FieldDescription>Checks GitHub once when Pine opens to see if there's a newer version, without sending any personal info.</FieldDescription>
							</FieldContent>
							<Switch id={`${field}-updates`} checked={s.prefs.updates} onCheckedChange={(updates) => void setPref({ updates })} />
						</Field>
					) : null}
					{s.updates && s.selfUpdate ? (
						<Field orientation="horizontal" data-find="auto-update">
							<FieldContent>
								<FieldLabel htmlFor={`${field}-auto-update`}>Update automatically</FieldLabel>
								<FieldDescription>Downloads new versions quietly in the background and installs them next time you restart or quit Pine.</FieldDescription>
							</FieldContent>
							<Switch id={`${field}-auto-update`} checked={s.prefs.autoUpdate !== false} onCheckedChange={(autoUpdate) => void setPref({ autoUpdate })} />
						</Field>
					) : null}
				</SettingsRows>
			</Section>

			{local ? (
				<Disclosure title="System & CLI" about="Set up the pine terminal command and see where Pine saves its files." openWhen={systemOpen}>
					<SettingsRows>
						{command === undefined ? <FieldSkeleton data-find="command" /> : null}
						{command && (command.state !== "unavailable" || command.why) ? (
							<Field orientation="responsive" data-find="command">
								<FieldContent>
									<FieldTitle>
										The pine command in a terminal
										{command.state === "here" ? <Badge className="h-4">set up</Badge> : null}
									</FieldTitle>
									<FieldDescription>{command.text}</FieldDescription>
								</FieldContent>
								{(command.state === "none" || command.state === "here") && !command.managed ? (
									<Control>
										{command.state === "none" ? <Button variant="outline" onClick={() => void bridge.command("install").then(setCommand)}>Set up</Button> : <Button variant="outline" onClick={() => void bridge.command("remove").then(setCommand)}>Remove</Button>}
									</Control>
								) : null}
							</Field>
						) : null}
						<Field orientation="responsive" data-find="home">
							<FieldContent className="min-w-0">
								<FieldTitle>Home folder</FieldTitle>
								<FieldDescription>
									<span className="block font-mono wrap-anywhere">{tilde((service?.host && !isLocalHome(service.host) ? undefined : service?.home) ?? s.prefs.home ?? "~/.pine")}</span>
									{isLocalHome(service?.host) ? `This window is using another local home folder. Switch back to this ${computerWord(s.platform)} to change your default home folder.` : `The folder on this ${computerWord(s.platform)} where Pine saves your agents, chats, and settings.`}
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
								{agentIds.map((id) => <SelectItem key={id} value={id}>{id}</SelectItem>)}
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
			x.key !== "defaults.standardSkills" &&
			x.key !== "defaults.replySuggestions",
	);

	return (
		<Page title="Safety & Limits" lead="When agents ask for your OK, saved permission rules, how long tasks can run, and extra agent defaults.">
			{settings.data ? (
				<>
					{security.length ? (
						<Section title="Security & approvals" data-find="safety-security" about="Choose when Pine should pause and ask for your OK before an agent acts.">
							<SettingsRows>
								{security.map((x) => <SettingRow key={x.key} s={x} models={modelList} reload={settings.reload} />)}
							</SettingsRows>
						</Section>
					) : null}
					<SavedPermissionsSection />
					{limits.length ? (
						<Section title="Limits & timeouts" data-find="safety-limits" about="Set how many jobs can run at the same time and how long commands or tasks can take before stopping.">
							<SettingsRows>
								{limits.map((x) => <SettingRow key={x.key} s={x} models={modelList} reload={settings.reload} />)}
							</SettingsRows>
						</Section>
					) : null}
					{moreDefaults.length ? (
						<Section title="More agent defaults" data-find="safety-defaults" about="Whether agents wait for helper sub-agents, whether new agents introduce themselves, and which models check goals and swarms.">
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
 * opens its color and initials, the name turns into a field that renames it. Both are saved at once, apart from
 * the page's other changes.
 */
function AgentHeading({ id, color, initials }: { id: string; color?: string; initials?: string }) {
	const [editing, setEditing] = useState(false);
	return (
		<span className="flex items-center gap-2">
			<AgentAvatarPicker agent={{ id, color, initials, main: store.agent(id)?.main }} onChange={(c) => void store.colorAgent(id, c)} onInitials={(i) => void store.initialsAgent(id, i)} trigger={<Button variant="ghost" size="icon" className="rounded-full" data-action="agent-color" aria-label={`Avatar of ${id}`} title="Change the agent's avatar" />}>
				<AgentAvatar agent={{ id, color, initials, main: store.agent(id)?.main }} />
			</AgentAvatarPicker>
			{editing ? (
				<AgentNameInput id={id} className="max-w-60" onDone={(to) => (setEditing(false), to && void store.renameAgent(id, to))} />
			) : (
				<Button variant="ghost" className="-mx-1 h-auto px-1" title="Rename it" onClick={() => setEditing(true)}>
					<span className="text-xl font-semibold tracking-tight">{id}</span>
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
				) : tab === "capabilities" ? (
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

function AgentPage({ id, back }: { id: string; back: () => void }) {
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
	const [writing, setWriting] = useState(false);
	const busy = writing || refreshing;
	const [clearingDesigns, setClearingDesigns] = useState(false);
	const field = useId();
	const [tab, setTab] = useSettingsTab(`agent:${id}`, "overview", AGENT_TABS.map((t) => t.id), s.settingsFind?.tab);
	if (!d) {
		const agent = s.agent(id);
		return (
			<Page
				back={{ label: "Agents", onClick: back }}
				title={<span className="flex min-h-8 items-center gap-2">{agent ? <AgentAvatar agent={agent} /> : null}{id}</span>}
				lead={agent && agentLead(agent)}
				actions={!detail.error && <Skeleton className="h-8 w-42" />}
			>
				{detail.error ? <Failed error={detail.error} /> : <AgentPageSkeleton tab={tab} setTab={setTab} />}
			</Page>
		);
	}
	const now = <K extends keyof AgentDetail>(key: K): AgentDetail[K] => (key in change ? (change[key as string] as AgentDetail[K]) : d[key]);
	const put = (key: string, value: unknown) => setChange({ ...change, [key]: value });
	const dirtyFiles = changedFiles(d.files, texts);
	const dirty = Object.keys(change).length > 0 || dirtyFiles.length > 0;
	const save = async () => {
		if (busy || !dirty || anyCleanBad) return;
		setWriting(true);
		const body = { ...change, ...Object.fromEntries(dirtyFiles.map((f) => [f.key, texts[f.key]])) };
		const done = await store.attempt(() => api.updateAgent(id, body));
		setWriting(false);
		if (!done) return;
		store.flash(`Updated ${id}. The change applies from the next message on.${done.warnings.length ? ` Note: ${done.warnings.join("; ")}` : ""}`, done.warnings.length ? "warn" : "good", done.warnings.length ? 9000 : 3500);
		if ("standardSkills" in change) changed();
		savedChanges();
		savedFiles();
		savedFields();
		detail.reload();
		await store.refreshAgents();
	};
	const remove = async () => {
		if (await store.removeAgent(id)) back();
	};
	const addFolder = async (kind: "read" | "write") => {
		const dir = await store.chooseFolder(kind === "write" ? `Choose a folder ${id} may read and change` : `Choose a folder ${id} may read`);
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
	const waitItems = [{ value: "", label: `Use the global setting (${globalWait?.label})` }, ...SUBAGENT_WAITS.map((x) => ({ value: x.value, label: x.label }))];
	const setWait = (v: string) => {
		const { subagentWait: omit, ...rest } = change;
		setChange((v || undefined) === d.subagentWait ? rest : { ...rest, subagentWait: v || "default" });
	};
	const globalStandard = d.defaultStandardSkills !== false;
	const ownStandard = change.standardSkills === "default" ? "" : typeof change.standardSkills === "boolean" ? (change.standardSkills ? "on" : "off") : d.standardSkills === undefined ? "" : d.standardSkills ? "on" : "off";
	const standardItems = [
		{ value: "", label: `Use the global setting (${globalStandard ? "On" : "Off"})` },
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
	return (
		<Page
			back={{ label: "Agents", onClick: back }}
			title={<AgentHeading id={d.id} color={(store.agent(d.id) ?? d).color} initials={(store.agent(d.id) ?? d).initials} />}
			lead={agentLead(d)}
			actions={<Button variant="outline" data-action="open-conversation" onClick={() => void store.openTab(id, "main")}><MessageSquareIcon data-icon="inline-start" />Open conversation</Button>}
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
									<FieldDescription>The AI model that powers this agent.</FieldDescription>
								</FieldContent>
								{models.data || models.error ? select(`${field}-model`, modelItems, (change.model as string) ?? d.model ?? "", (v) => put("model", v || "default")) : <SelectPending id={`${field}-model`} />}
							</Field>
							<Field orientation="responsive" data-find="agent-reasoning">
								<FieldContent className="min-w-0">
									<FieldLabel htmlFor={`${field}-reasoning`}>Reasoning</FieldLabel>
									<FieldDescription>How hard the model thinks before answering. Higher levels can give better answers, but take longer.</FieldDescription>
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
								<FieldContent className="min-w-0">
									<FieldLabel htmlFor={`${field}-scroll`}>When you send a message</FieldLabel>
									<FieldDescription>{SCROLLS.find((x) => x.value === scroll)?.about}</FieldDescription>
								</FieldContent>
								{select(`${field}-scroll`, scrollItems, scroll, (v) => v && put("scroll", v))}
							</Field>
							{d.subagents === false ? null : (
								<Field orientation="responsive" data-find="agent-subagent-wait">
									<FieldContent className="min-w-0">
										<FieldLabel htmlFor={`${field}-subagent-wait`}>Wait for sub-agents</FieldLabel>
										<FieldDescription>{SUBAGENT_WAITS.find((x) => x.value === (ownWait || globalWait?.value))?.about}</FieldDescription>
									</FieldContent>
									{select(`${field}-subagent-wait`, waitItems, ownWait, setWait)}
								</Field>
							)}
							<Field orientation="responsive" data-find="agent-standard-skills">
								<FieldContent className="min-w-0">
									<FieldLabel htmlFor={`${field}-standard-skills`}>Standard skills</FieldLabel>
									<FieldDescription>Load read-only skills from <code>~/.agents/skills</code> and from <code>.agents/skills</code> and <code>.claude/skills</code> in an opened project folder.</FieldDescription>
								</FieldContent>
								{select(`${field}-standard-skills`, standardItems, ownStandard, setStandard)}
							</Field>
							<Field orientation="horizontal" data-find="agent-notify">
								<FieldContent className="min-w-0">
									<FieldLabel htmlFor={`${field}-notify`}>Notifications</FieldLabel>
									<FieldDescription>
										{s.prefs.notify
											? "Send a desktop notification when Pine is in the background and this agent finishes, stops, or needs your OK."
											: "Send a desktop notification when Pine is in the background and this agent finishes, stops, or needs your OK. Desktop notifications are currently turned off in General settings."}
									</FieldDescription>
								</FieldContent>
								<Switch id={`${field}-notify`} checked={notify} onCheckedChange={setNotify} />
							</Field>
						</SettingsRows>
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
												<Button variant="outline" data-action="clear-designs" onClick={() => setClearingDesigns(true)}><Trash2Icon data-icon="inline-start" />Clear…</Button>
											) : null}
										</div>
									</Control>
								</Field>
							) : null}
							<ConfirmDialog
								open={clearingDesigns}
								onOpenChange={setClearingDesigns}
								title={`Clear designs for ${d.id}?`}
								description={`Deletes all ${plural(d.holdings.designs?.length ?? 0, "design workspace")} in ${tilde(d.designsDir ?? "")}. You can't undo this.`}
								confirmLabel="Clear"
								onConfirm={async () => {
									const done = await store.attempt(() => api.clearStorage(d.id, "designs"));
									if (done) store.flash(`Cleared ${sizeText(done.freed)} of designs.`, "good", 3500);
									detail.reload();
								}}
							/>
						</SettingsRows>
					</Section>
					{d.main ? null : (
						<Section data-find="agent-remove" tocTitle="Remove this agent">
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
												return { value: o, label: o, checked: covered || delegates.includes(o), disabled: covered };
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

				<PageTabPanel value="capabilities">
					{/* What the agent has of its own, each where it can be opened, added and removed; things for all agents are on their pages. */}
					<McpList agent={d.id} />
					<SkillList agent={d.id} workspace={d.workspace} />
					<ExtensionList agent={d.id} />
					<Sources agent={d.id} />
					<Schedules agent={d.id} />
					<Routes agent={d.id} />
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
	const [f, setF] = useState({ id: "", instructions: "", model: "" });
	const name = useRef<HTMLInputElement>(null);
	const field = useId();
	const modelItems = modelChoices(models.data);
	const create = async () => {
		const done = await store.attempt(() => api.createAgent({ id: f.id.trim(), instructions: f.instructions.trim(), model: f.model || undefined }));
		if (!done) return;
		store.agents = await store.askAgents().catch(() => store.agents);
		void store.refreshConversations();
		store.flash(`Created the agent ${done.id}.`, "good");
		made(done.id);
	};
	return (
		<Dialog open onOpenChange={(open) => open || close()}>
			<DialogContent showCloseButton={false} initialFocus={name} className="sm:max-w-xl">
				<DialogHeader>
					<DialogTitle>New agent</DialogTitle>
				</DialogHeader>
				<ScrollArea className="-mx-4 flex max-h-[50vh] min-w-0 wrap-break-word min-h-0 flex-col *:data-[slot=scroll-area-viewport]:scroll-fade">
					<ScrollContent>
						<FieldGroup className="px-4 select-text">
							<Field>
								<FieldLabel htmlFor={`${field}-name`}>Name</FieldLabel>
								<Input id={`${field}-name`} ref={name} className="font-mono" value={f.id} onChange={(e) => setF({ ...f, id: e.target.value.toLowerCase() })} />
								<FieldDescription>Use lowercase letters, numbers, dashes (-), or underscores (_), like research, home, or books.</FieldDescription>
							</Field>
							<Field>
								<FieldLabel htmlFor={`${field}-instructions`}>Instructions</FieldLabel>
								<Textarea id={`${field}-instructions`} className="min-h-24 max-h-64" value={f.instructions} onChange={(e) => setF({ ...f, instructions: e.target.value })} placeholder={`You are ${f.id || "books"}. You keep the household's accounts.\n\nHow you work: …`} />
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
				<DialogFooter><Button variant="outline" onClick={close}>Cancel</Button><Button disabled={!f.id.trim() || !f.instructions.trim()} data-action="submit" onClick={() => void create()}>Create agent</Button></DialogFooter>
			</DialogContent>
		</Dialog>
	);
}

function Agents() {
	const s = useModel(store);
	// Which agent's page is open is the app's to say: the side bar and an agent's card open one too.
	const open = s.settingsAgent;
	const setOpen = (id?: string) => s.setSettingsPlace(s.settingsSection, id);
	// The dialog that makes one is the app's (App.tsx), the same one the side bar's agent picker opens.
	const setAdding = (on: boolean) => ((s.newAgent = on), s.touch());
	const [tab, setTab] = useSettingsTab(
		"agents",
		s.settingsSection === "instructions" ? "shared" : "list",
		["list", "shared"],
		s.settingsFind?.tab ?? (s.settingsSection === "instructions" ? "shared" : undefined),
	);
	if (open && s.agents.some((a) => a.id === open)) return <AgentPage key={open} id={open} back={() => setOpen(undefined)} />;
	return (
		<Page
			title="Agents"
			lead="Every agent has its own job, instructions, AI model, permissions, and workspace folder."
			actions={<Button variant="outline" data-action="new-agent" onClick={() => setAdding(true)}><PlusIcon data-icon="inline-start" />New agent</Button>}
		>
			<PageTabs
				value={tab}
				onChange={setTab}
				tabs={[
					{ id: "list", label: "Agents", count: s.agents.length },
					{ id: "shared", label: "Shared instructions" },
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
											{a.id}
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
				</PageTabPanel>
				<PageTabPanel value="shared">
					<SharedInstructions />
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
	const st = storage.data;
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
		const done = await store.attempt(() => api.removeOrphan(o.path, how));
		if (done) store.flash(how === "discard" ? `Discarded ${o.branch}.` : done.branch ? `Folded. Its work is on the branch ${done.branch}.` : "Folded. It held nothing.", "good", 5000);
		storage.reload();
	};
	const total = (a: StorageReport["agents"][number]) => a.conversations + a.runs + a.workspace + a.designs + a.trash + a.scratch + a.caches + a.home;
	const own = [
		["Database", st?.pine.database, "Saved events, tasks, and shared data that agents pass around."],
		["Log", st?.pine.log, "Pine's behind-the-scenes activity log."],
		["Pictures from tools", st?.pine.media, "Screenshots and images from tools, kept as long as the event log."],
		["Undo history", st?.pine.snapshots, "Saved backups of your folders so /undo can roll changes back."],
		["Received files", st?.pine.sources, "Files sent in through your sources, like email attachments, photos, and uploads."],
	] as const;

	const cleanupList = (settings.data ?? []).filter((x) => x.key.startsWith("cleanup."));
	const byKey = new Map(cleanupList.map((x) => [x.key, x]));
	const pick = (keys: string[]) => keys.map((k) => byKey.get(k)).filter((x): x is Setting => Boolean(x));
	const workspaceKeys = ["cleanup.tidy", "cleanup.idleDays", "cleanup.designDays", "cleanup.trashDays", "cleanup.reviewDays"];
	const historyKeys = ["cleanup.conversationDays", "cleanup.ephemeralDays", "cleanup.runDays", "cleanup.worktreeDays"];
	const seen = new Set([...workspaceKeys, ...historyKeys]);
	const workspaceCleanup = pick(workspaceKeys);
	const historyCleanup = pick(historyKeys);
	const cacheCleanup = cleanupList.filter((x) => !seen.has(x.key));

	return (
		<Page
			title="Storage"
			lead="See how much disk space Pine and your agents use, clear out old files, and set automatic cleanup rules."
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
												title={<>{a.id}<Badge variant="secondary">{sizeText(total(a))}</Badge></>}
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
					{st?.orphans.length ? (
						<Section title="Abandoned worktrees" data-find="storage-worktrees" about="Leftover project copies (git worktrees) whose chats were deleted while they still had unsaved or unmerged changes. Fold saves the work to its git branch and removes the folder; Discard deletes both for good." flush>
							<ItemGroup className={FLUSH_LIST}>
								{st.orphans.map((o, idx) => (
									<Fragment key={o.path}>
										{idx > 0 ? <ItemSeparator className="my-0" /> : null}
										<SettingsItem
											variant="default"
											media={<GitBranchIcon />}
											mediaVariant="icon"
											title={<><span className="font-mono">{o.branch}</span><Badge variant="secondary">{sizeText(o.bytes)}</Badge></>}
											description={<span className="font-mono">{tilde(o.path)}</span>}
											actions={<>
												<Button variant="outline" size="sm" onClick={() => void settle(o, "fold")}>Fold</Button>
												<Button variant="ghost" size="sm" onClick={() => setDiscarding(o)}>Discard…</Button>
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
				title={`Clear ${clearing?.what.label.toLowerCase()} for ${clearing?.agent}?`}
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
			<ScrollArea className="-mx-4 flex max-h-[50vh] min-w-0 wrap-break-word min-h-0 flex-col *:data-[slot=scroll-area-viewport]:scroll-fade">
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

/** One provider: whether you are signed in, whether it is hidden from pickers, and the way in (a sign-in in the browser, or an API key). */
function ProviderRow({ p, reload }: { p: Provider; reload: () => void }) {
	const name = providerName(p);
	const baseAbout = p.signedIn ? `Signed in · ${plural(p.models, "model")}` : providerAbout(p) ?? (p.oauth ? (p.apiKey === false ? "Sign in with your account" : "Sign in with your account or paste an API key") : "Paste an API key to connect");
	const about = p.hidden ? `${baseAbout} · Hidden from model pickers` : baseAbout;
	const toggleHidden = () =>
		void store.attempt(() => api.setProviderHidden(p.id, !p.hidden)).then((r) => {
			if (!r) return;
			store.flash(p.hidden ? `Showing ${name} in model pickers.` : `Hidden ${name} from model pickers.`, "good", 3000);
			reload();
		});
	return (
		<SettingsItem
			variant="default"
			data-provider={p.id}
			data-hidden={p.hidden ? "true" : undefined}
			title={<>
					{name}
					{p.signedIn ? <Badge>signed in</Badge> : null}
					{p.hidden ? <Badge variant="secondary">hidden</Badge> : null}
				</>}
			description={about}
			actions={<>
				<Button variant="outline" size="sm" data-action={p.hidden ? "show-provider" : "hide-provider"} onClick={toggleHidden}>
					{p.hidden ? "Show" : "Hide"}
				</Button>
				{p.signedIn ? (
					<ConfirmButton label="Sign out" action="sign-out" title={`Sign out of ${name}?`} confirmLabel="Sign out" onConfirm={() => store.attempt(() => api.logout(p.id)).then((r) => r && reload())} />
				) : null}
				{!p.signedIn && p.oauth ? (
					<Dialog onOpenChange={(open) => open || reload()}>
						<DialogTrigger render={<Button variant="outline" size="sm" />}>Sign in</DialogTrigger>
						<DialogContent showCloseButton={false} className="sm:max-w-xl"><SignIn provider={p.id} type="oauth" reload={reload} /></DialogContent>
					</Dialog>
				) : null}
				{p.apiKey !== false ? (
					<Dialog onOpenChange={(open) => open || reload()}>
						<DialogTrigger render={<Button variant="outline" size="sm" data-action="api-key" />}>{p.signedIn ? "New API key" : "API key"}</DialogTrigger>
						<DialogContent showCloseButton={false} className="sm:max-w-xl"><SignIn provider={p.id} type="api_key" reload={reload} /></DialogContent>
					</Dialog>
				) : null}
			</>}
		/>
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
															<Button variant="outline" size="sm" data-action={`connect-${s.id}`} disabled={busy} onClick={() => void connectFound(s)}>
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
				<Button disabled={!f.name.trim() || !f.url.trim() || busy} onClick={() => void add()}>{busy && !connectingId ? <><Pulse label="Loading" data-icon="inline-start" />Asking the server…</> : "Connect"}</Button>
			</DialogFooter>
		</>
	);
}

/**
 * Settings > Models, in the order a newcomer needs it: what is missing, which model the agents use once there is
 * one, the subscriptions they may have, and a model on their own computer.
 */
/** How many runs a model may be given at a time, as the choices of a select: pine's own limit first. */
const RUNS = [1, 2, 3, 4, 6, 8, 12, 16];

/**
 * A model server of the owner's own: where it is, each of its models on a line of its own with what it can do,
 * who uses it, and for each model how many runs it takes at a time: pine's own limit unless it was given a number.
 * A model on one's own computer serves one or two requests at once, and one server's models are set up differently.
 */
function ModelServerCard({ server: x, inUse, fallback, hidden, reload }: { server: ModelServer; inUse: string[]; fallback?: string; hidden?: boolean; reload: () => void }) {
	const [open, setOpen] = useState(false);
	const [refreshing, setRefreshing] = useState(false);
	const runs = x.runs ?? 8;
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
		<Collapsible open={open} onOpenChange={setOpen}>
			<ItemGroup data-find={`model-server:${x.name}`} data-server={x.name} data-hidden={hidden ? "true" : undefined} className={cn(FLUSH_LIST, "overflow-hidden rounded-lg border")}>
				<div className="flex flex-wrap items-center gap-3 bg-muted/50 px-4 py-3">
					<CollapsibleTrigger
						render={
							<button
								type="button"
								data-action="toggle-server"
								className="group flex min-w-0 flex-1 cursor-pointer items-center gap-3 rounded-md text-left outline-none focus-visible:ring-2 focus-visible:ring-ring/50"
							/>
						}
					>
						<ChevronRightIcon className="size-4 shrink-0 text-muted-foreground transition-transform group-data-panel-open:rotate-90" />
						<span className="flex size-8 shrink-0 items-center justify-center rounded-sm border bg-muted [&_svg]:size-4">
							<ServerIcon />
						</span>
						<span className="flex min-w-0 flex-1 flex-col gap-0.5">
							<span className="flex flex-wrap items-center gap-2 text-sm font-medium leading-snug text-foreground">
								<span>{x.name}</span>
								<Badge variant="secondary">{plural(x.models.length, "model")}</Badge>
								{hidden ? <Badge variant="secondary">hidden</Badge> : null}
							</span>
							<span className="truncate font-mono text-xs text-muted-foreground">{x.baseUrl}</span>
							{inUse.length ? <span className="text-xs text-muted-foreground">Used by {inUse.join(", ")}.</span> : null}
						</span>
					</CollapsibleTrigger>
					<div className="flex shrink-0 items-center gap-2">
						<Button variant="outline" size="sm" data-action="refresh-server" disabled={refreshing} onClick={() => void refresh()}>
							{refreshing ? <Spinner data-icon="inline-start" /> : <RotateCwIcon data-icon="inline-start" />}
							Refresh
						</Button>
						<Button variant="outline" size="sm" data-action={hidden ? "show-provider" : "hide-provider"} onClick={toggleHidden}>
							{hidden ? "Show" : "Hide"}
						</Button>
						<ConfirmButton
							label="Remove"
							title={`Remove the model server ${x.name}?`}
							confirmLabel="Remove"
							onConfirm={() => store.attempt(() => api.removeModelServer(x.name)).then((r) => r && (store.flash(`Removed ${x.name}.`), reload()))}
						/>
					</div>
				</div>
				<CollapsibleContent>
					{x.models.length ? (
						/* (Each model says how many agents may use it at once, pine's own limit unless it was given a number: one server can serve models that are set up differently.) */
						x.models.map((m) => {
							const ref = `${x.name}/${m.id}`;
							return (
								<Fragment key={m.id}>
									<ItemSeparator className="my-0" />
									<SettingsItem
										variant="default"
										data-model={ref}
										contentClassName="basis-full @lg/settings:basis-0"
										title={<>
												<span className="font-mono wrap-anywhere">{m.id}</span>
												{ref === fallback ? <Badge variant="secondary">default</Badge> : null}
											</>}
										description={[m.contextWindow ? `${Math.round(m.contextWindow / 1000)}k context` : "", m.images ? "sees pictures" : "text only", m.reasoning ? "can reason" : ""].filter(Boolean).join(" · ")}
										actionsClassName="w-full @lg/settings:w-48 @lg/settings:shrink-0"
										actionsProps={{ "data-setting": `model-runs:${ref}` }}
										actions={<Choose id={`model-runs-${ref}`} items={[{ value: "default", label: `Pine default (${runs})` }, ...numbers(m.limit)]} value={m.limit ? String(m.limit) : "default"} onChange={(v) => set(v, m.id)} />}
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
				</CollapsibleContent>
			</ItemGroup>
		</Collapsible>
	);
}

function Models() {
	useModel(LISTS);
	const providers = useLoad(() => api.providers(), [LISTS.v]);
	const servers = useLoad(() => api.modelServers(), [LISTS.v]);
	const s = useModel(store);
	const [tab, setTab] = useSettingsTab("models", "providers", ["providers", "acp", "decisions"], s.settingsFind?.tab);
	// A provider picked in the search of Settings is shown by the search of this page: without words it lists only a few.
	const [query, setQuery] = useState(() => store.settingsFind?.filter ?? "");
	useEffect(() => {
		if (s.settingsFind?.filter !== undefined) setQuery(s.settingsFind.filter);
	}, [s.settingsFind?.filter]);
	const connecting = useRef<DialogRootActions>(null);
	const fallback = useLoad(() => api.settings().then((all) => all.find((x) => x.key === "defaults.model")?.now), [LISTS.v]);
	// Only the first load shows a skeleton: a reload with no default set keeps what is there.
	const [fallbackSeen, setFallbackSeen] = useState(false);
	if (!fallbackSeen && !fallback.loading) setFallbackSeen(true);
	const stuck = s.agents.filter((a) => a.modelProblem);
	const reload = () => (LISTS.touch(), providers.reload(), servers.reload(), fallback.reload(), void store.refreshAgents());
	const mine = new Set((servers.data ?? []).map((x) => x.name));
	const hosted = (providers.data ?? []).filter((p) => !mine.has(p.id) && p.id !== "mock");
	const q = query.trim().toLowerCase();
	// Without a search: what you are signed in to, any provider you hid (so it stays easy to unhide), then the subscriptions people have.
	// With one: each provider whose name, id or what people call it has the words ("gemini" finds Google).
	const rank = (p: Provider) => (p.signedIn ? 0 : p.hidden ? 1 : SUBSCRIPTIONS[p.id] ? 2 : p.oauth ? 3 : 4);
	const listed = (q ? hosted.filter((p) => providerWords(p).includes(q)) : hosted.filter((p) => rank(p) < 3)).sort((a, b) => rank(a) - rank(b) || providerName(a).localeCompare(providerName(b)));
	const more = hosted.length - listed.length;
	const anyModel = Boolean(fallback.data && fallback.data !== "none") && !stuck.some((a) => !a.model);
	const fallbackWorks = anyModel && !stuck.some((a) => !a.ownModel);
	return (
		<Page title="Models" lead="Connect the AI models that power your agents using a subscription, an API key, a local server on your computer, or a coding agent you already pay for.">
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

			<PageTabs
				value={tab}
				onChange={setTab}
				tabs={[
					{ id: "providers", label: "Models & providers" },
					{ id: "acp", label: "Coding agents" },
					{ id: "decisions", label: "Decision models" },
				]}
			>
				<PageTabPanel value="providers">
					{!fallbackSeen ? (
						<Section title="Default model" flush>
							<SettingsItemsSkeleton count={1} />
						</Section>
					) : anyModel ? (
						<Section title="Default model">
							<Field orientation="responsive" data-setting="fallback-model">
								<FieldContent className="min-w-0">
									<FieldTitle className="max-w-full"><span className="min-w-0 font-mono wrap-anywhere">{fallback.data}</span></FieldTitle>
									<FieldDescription>Every agent uses this model by default unless you pick a different one on the agent's page or inside a chat.</FieldDescription>
								</FieldContent>
								<Control>
									<Button variant="outline" data-action="change" onClick={() => void store.chooseDefaultModel().then(reload)}>Change…</Button>
								</Control>
							</Field>
						</Section>
					) : null}

					<Section
						title="Subscriptions and API keys"
						about="Online AI services you connect with an account sign-in or an API key."
						data-find="providers"
						flush
						footer={providers.data && !q && more > 0 ? <p className="text-xs text-muted-foreground">{plural(more, "more provider")} available with an API key or account. Search above to find one.</p> : undefined}
					>
						<div className="border-b px-4 py-3">
							<InputGroup>
								<InputGroupAddon>
									<SearchIcon />
								</InputGroupAddon>
								<InputGroupInput aria-label="Search providers" placeholder={`Search ${hosted.length || ""} providers: Gemini, Mistral, OpenRouter…`} value={query} onChange={(e) => setQuery(e.target.value)} />
								{query ? (
									<InputGroupAddon align="inline-end">
										<InputGroupButton size="icon-xs" aria-label="Clear search" onClick={() => setQuery("")}><XIcon /></InputGroupButton>
									</InputGroupAddon>
								) : null}
							</InputGroup>
						</div>
						<Listed load={providers} list={providers.data ? listed : undefined} empty={<NoneYet icon={SearchIcon} title="No provider by that name">Try a different search word, or connect your own local server below.</NoneYet>}>
							{(p) => <ProviderRow key={p.id} p={p} reload={reload} />}
						</Listed>
					</Section>

					<Section
						title="Models on your own computer"
						data-find="model-servers"
						about="Run AI models right on your own computer with Ping, LM Studio, Ollama, or llama.cpp, then connect them here and pick how many chats each model handles at once."
						flush={!servers.data && !servers.error}
						actions={
							<Dialog actionsRef={connecting}>
								<DialogTrigger render={<Button variant="outline" size="sm" />}><PlusIcon data-icon="inline-start" />Connect a server</DialogTrigger>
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
							<div className="flex flex-col gap-4">
								{servers.data.map((x) => (
									<ModelServerCard key={x.name} server={x} inUse={s.agents.filter((a) => (a.model ?? fallback.data ?? "").startsWith(`${x.name}/`)).map((a) => a.id)} fallback={fallback.data} hidden={Boolean(providers.data?.find((p) => p.id === x.name)?.hidden)} reload={reload} />
								))}
							</div>
						) : servers.error ? (
							<Failed error={servers.error} />
						) : servers.data ? null : (
							<SettingsItemsSkeleton count={1} />
						)}
					</Section>
				</PageTabPanel>

				<PageTabPanel value="acp">
					<AcpSection />
				</PageTabPanel>

				<PageTabPanel value="decisions">
					<DecisionModels servers={(servers.data ?? []).map((x) => x.name)} />
				</PageTabPanel>
			</PageTabs>
		</Page>
	);
}

// ---- Agent Client Protocol --------------------------------------------------------------------------

/** Where pine runs, said for a command the owner types there. */
function wherePineRuns(s: { remote?: string; local: boolean; platform: string }): string {
	return s.remote ? `on ${s.remote}, where pine runs` : s.local ? `on this ${computerWord(s.platform)}` : "on the computer pine runs on";
}

/** A program that is installed: its models, whether it runs, who uses it; asked again, or removed when nothing uses it. */
function AcpProgramRow({ p, acp }: { p: AcpProgram; acp: AcpPrograms }) {
	const answer = acp.answers.get(p.id);
	const busy = acp.busy?.id === p.id ? acp.busy.step : undefined;
	const inUse = p.users.length > 0;
	return (
		<SettingsItem
			variant="default"
			data-acp={p.id}
			data-state={p.running ? "running" : "stopped"}
			title={<>
					{p.name}
					{p.version ? <Badge variant="secondary">{p.version}</Badge> : null}
					{p.running ? <Badge>running</Badge> : null}
				</>}
			description={[
				`Models: ${p.models.map((m) => m.slice(`acp-${p.id}/`.length)).join(", ")}`,
				...(p.limit ? [limitText(p.limit)] : []),
				...(inUse ? [`Used by ${p.users.join(", ")}. Switch those agents to another model first if you want to remove this.`] : []),
			]}
			actions={<>
				<Button variant="outline" size="sm" data-action="sign-in" disabled={Boolean(acp.busy || acp.signing)} onClick={() => void acp.signIn(p.id)}>Sign in</Button>
				<Button variant="outline" size="sm" data-action="ask-again" disabled={Boolean(acp.busy)} onClick={() => void acp.refresh(p.id)}>
					{busy === "refresh" ? <><Spinner data-icon="inline-start" />Asking</> : "Ask for models again"}
				</Button>
				<ConfirmButton
					label={busy === "remove" ? <><Spinner data-icon="inline-start" />Removing</> : "Remove"}
					action="remove"
					disabled={inUse || Boolean(acp.busy)}
					title={`Remove ${p.name}?`}
					description="This removes the program and signs you out of it inside Pine. You can always install it again later."
					confirmLabel="Remove"
					onConfirm={() => acp.remove(p.id)}
				/>
			</>}
		>
			{answer ? <AcpAnswerNote answer={answer} acp={acp} id={p.id} /> : null}
		</SettingsItem>
	);
}

/** What a program said when it was installed or asked again that the owner has to act on: that it needs a sign-in. */
function AcpAnswerNote({ answer, acp, id }: { answer: AcpAnswer; acp: AcpPrograms; id: string }) {
	if (!answer.signIn) return null;
	return (
		<Alert data-acp-answer="sign-in">
			<InfoIcon />
			<AlertTitle>{answer.name} needs a sign-in</AlertTitle>
			<AlertDescription className="flex flex-col items-start gap-2">
				<span className="wrap-anywhere">It said: {answer.signIn}</span>
				<Button size="sm" disabled={Boolean(acp.signing)} onClick={() => void acp.signIn(id)}>Sign in</Button>
			</AlertDescription>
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
												actions={a.cannot ? null : <Button variant="outline" size="sm" disabled={a.installed === a.version || Boolean(acp.busy)} onClick={() => setPicked(a)}>{a.installed && a.installed !== a.version ? "Update" : a.installed ? "Installed" : "Install"}</Button>}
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
	const cannot = acp.list?.cannot;
	return (
		<Section
			title="Agent Client Protocol"
			data-find="acp"
			about="Use a coding agent you already pay for, like Google Antigravity, Gemini CLI, Claude Code, or Codex, as the AI model behind a Pine agent."
			flush
			actions={acp.list && !cannot ? (
				<Button variant="outline" size="sm" data-action="acp-available" onClick={() => (setInstalling(true), void acp.look())}><PlusIcon data-icon="inline-start" />Install a program…</Button>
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
				{(p) => <AcpProgramRow key={p.id} p={p} acp={acp} />}
			</Listed>
			{installing ? <AcpInstallDialog acp={acp} close={() => setInstalling(false)} /> : null}
			<AcpSignInDialog acp={acp} />
		</Section>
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
					<DialogTrigger render={<Button variant="outline" size="sm" />}>{signedIn ? "New API key" : "API key"}</DialogTrigger>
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
				<Button data-action="submit" disabled={busy || !ready} onClick={() => void add()}>Add decision model</Button>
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
		store.flash(`Added ${f.name} for ${f.agent || "all agents"}.${f.kind === "remote" ? " If the server needs a sign-in, press Sign in on that row." : ""}`, "good", 6000);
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
				<Button data-action="submit" disabled={!f.name.trim() || !f.target.trim()} onClick={() => void add()}>Add server</Button>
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
			about={agent ? `Extra tool servers (MCP) that only ${agent} can use.` : "Extra tool servers (MCP) that every agent can use."}
			flush
			actions={
				<Dialog actionsRef={adding}>
					<DialogTrigger render={<Button variant="outline" size="sm" data-action="new-server" />}><PlusIcon data-icon="inline-start" />Add server</DialogTrigger>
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
									description={<span className="font-mono">{x.target}</span>}
									actions={<>
										{x.target.startsWith("bundled:") ? null : (
											<Choose
												row
												id={`mcp-approve-${x.scope}-${x.name}`}
												items={[
													{ value: "never", label: "No approval" },
													{ value: "tainted", label: "Ask after outside content" },
													{ value: "always", label: "Always ask" },
												]}
												value={x.approve === "always" || x.approve === "tainted" ? x.approve : "never"}
												onChange={(approve) => void store.attempt(() => api.updateMcp(x.name, { approve: approve as "never" | "tainted" | "always" }, of)).then((r) => r && (store.flash(`Updated ${x.name}.`), changed()))}
											/>
										)}
										{x.remote ? <Button variant="outline" size="sm" data-action="sign-in" disabled={busy === x.name} onClick={() => void login(x.name, of)}>{busy === x.name ? <><Pulse label="Loading" data-icon="inline-start" />In your browser…</> : "Sign in"}</Button> : null}
										{x.target.startsWith("bundled:") ? null : <RemoveButton what={`the MCP server ${x.name}`} onRemove={() => store.attempt(() => api.removeMcp(x.name, of)).then((r) => r && (store.flash(`Removed ${x.name}.`), changed()))} />}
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
	{ engine: "brave", name: "Brave", with: "Agents can search Brave, which is great for news, recent pages, exact names, and hard-to-find sites. Each search counts toward your Brave plan.", without: "A search engine with its own big web index, great for news and recent pages. Add a Brave API key so agents can search with it." },
	{ engine: "keenable", name: "Keenable", with: "Agents search Keenable with your key, with no hourly limit.", without: "A search engine built for AI agents, great with everyday questions. Works for free up to 1,000 searches an hour; add a key to remove that limit." },
] as const;

/** Settings › Tools & Web › Web search: the engine agents search with when they name none, and keys for Brave and Keenable. */
function WebSearchSection() {
	useModel(LISTS);
	const state = useLoad(() => api.search(), [LISTS.v]);
	const settings = useLoad(() => api.settings(), [LISTS.v]);
	const setting = settings.data?.find((x) => x.key === "defaults.search");
	const reload = () => (state.reload(), settings.reload());
	return (
		<Section title="Web search" data-find="web-search" about="Pick which search engine agents use by default, and add optional API keys for Brave or Keenable." flush>
			<div className="border-b px-4 py-4">
				<FieldGroup>{setting ? <SettingRow s={setting} reload={reload} /> : settings.error ? <Failed error={settings.error} /> : <FieldSkeleton />}</FieldGroup>
			</div>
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
					{state.engine === k.engine ? <Badge variant="secondary">used when none is named</Badge> : null}
				</>}
			description={set ? k.with : k.without}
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
					<DialogTrigger render={<Button variant="outline" size="sm" data-action="api-key" />}>{set ? "New API key" : "API key"}</DialogTrigger>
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
	// Checked each time this page opens: the browser may have been fetched in a terminal.
	useEffect(() => void (local && store.checkBrowser()), [local]);
	return (
		<Section title="Browser" data-find="browser-tools" about="Choose which browser your agents use to open websites, click buttons, and fill out forms.">
			<SettingsRows>
				{browserSetting ? <SettingRow s={browserSetting} reload={settings.reload} /> : settings.loading ? <FieldSkeleton data-setting-key="defaults.browser" /> : null}
				<OwnBrowser />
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
								<Button variant="outline" data-action="download" disabled={s.browserFetching} onClick={() => void s.fetchBrowser()}>{s.browserFetching ? <><Pulse label="Loading" data-icon="inline-start" />Downloading…</> : "Download"}</Button>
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
		<Page title="Tools & Web" lead="Extra tool servers (MCP), web search engines, and browsers your agents can use.">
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
	const remove = async () => {
		if (!was || !(await store.attempt(() => api.removeSkill(was.name, was.agent, was.session)))) return;
		store.flash(`Removed the skill ${was.name}.`);
		changed();
		close();
	};
	return (
		<Dialog open onOpenChange={(open) => open || close()}>
			<DialogContent showCloseButton={false} className="sm:max-w-3xl">
				<DialogHeader>
					<DialogTitle>{was ? was.name : "New skill"}</DialogTitle>
					<DialogDescription>{managed ? "A saved checklist for a specific task. The agent always sees the “When to use it” summary and opens the full steps only when needed." : was?.fromExtension ? `This skill comes from the extension “${was.fromExtension}”. Update or remove that extension under Extensions to change it.` : was?.own ? `This skill lives in ${was.agent}'s own skill folder at ${tilde(was.dir)}, where ${was.agent} can edit it itself.` : was?.scope === "local" ? `This skill only exists in ${was.agent}'s chat “${was.session}”. Ask the agent in that chat if you want to change it.` : was?.standard ? `This skill comes from ~/.agents/skills at ${tilde(was.dir)} (read-only in Pine). Edit its files directly there, or disable standard skills under Settings › Skills.` : "This skill comes from a folder you added in pine.json. Edit the files directly in that folder."}</DialogDescription>
				</DialogHeader>
				<ScrollArea className="-mx-4 flex max-h-[65vh] min-w-0 wrap-break-word min-h-0 flex-col *:data-[slot=scroll-area-viewport]:scroll-fade">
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
										<Input id={`${field}-for`} disabled value={edit.agent ? (was?.session ? `${edit.agent}, in “${was.session}”` : edit.agent) : was?.agents?.length ? was.agents.join(", ") : "all agents"} />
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
					{was?.managed ? <RemoveButton what={`the skill ${was.name}`} size="default" className="sm:mr-auto" onRemove={remove} /> : null}
					<DialogClose render={<Button variant="outline" />}>{managed ? "Cancel" : "Close"}</DialogClose>
					{managed ? <Button disabled={!edit.name.trim() || !edit.description.trim() || !edit.instructions.trim()} data-action="submit" onClick={() => void save()}>{was ? "Save changes" : "Add skill"}</Button> : null}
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
		store.flash(`${tilde(done.dir)} is a skill folder of ${agent} now, with ${plural(done.skills.length, "skill")}.`, "good");
		changed();
		close();
	};
	return (
		<Dialog open onOpenChange={(open) => open || close()}>
			<DialogContent showCloseButton={false}>
				<DialogHeader>
					<DialogTitle>Add a skill folder</DialogTitle>
					<DialogDescription>Pick a folder inside {agent}'s workspace where {agent} can write and update its own skills. Any subfolder containing a SKILL.md file counts as a skill.</DialogDescription>
				</DialogHeader>
				<DialogFields>
					<Field>
						<FieldLabel htmlFor={`${field}-folder`}>Folder</FieldLabel>
						<Input id={`${field}-folder`} className="font-mono" value={folder} onChange={(e) => setFolder(e.target.value)} placeholder="skills" onKeyDown={(e) => e.key === "Enter" && folder.trim() && void add()} />
						<FieldDescription>{workspace ? `Must already exist inside ${tilde(workspace)}.` : `Must already exist inside ${agent}'s workspace.`}</FieldDescription>
					</Field>
					<Alert>
						<InfoIcon />
						<AlertTitle>{agent} changes these skills without asking you</AlertTitle>
						<AlertDescription>Handy for notes and skills that grow over time. After {agent} reads outside content (like a web page), Pine asks for your OK before letting it edit these files in Safe and Manual modes, though not in Auto or Bypass modes. If you want a skill the agent can't change itself, use "New skill" instead.</AlertDescription>
					</Alert>
				</DialogFields>
				<DialogFooter>
					<DialogClose render={<Button variant="outline" />}>Cancel</DialogClose>
					<Button disabled={!folder.trim()} data-action="submit" onClick={() => void add()}>Add skill folder</Button>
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
		<Section
			title={agent ? "Skills" : "For all agents"}
			data-find={agent ? "agent-skills" : undefined}
			about={agent ? `Saved checklists that only ${agent} uses.` : "Saved checklists that every agent can use."}
			flush
			actions={<>
					{agent ? <Button variant="outline" size="sm" data-action="new-skill-folder" onClick={() => setAdding(true)}><FolderIcon data-icon="inline-start" />Add skill folder</Button> : null}
					<Button variant="outline" size="sm" data-action="new-skill" onClick={() => openThing({ kind: "skill", agent })}><PlusIcon data-icon="inline-start" />New skill</Button>
				</>}
		>
			{agent && adding ? <SkillFolderDialog agent={agent} workspace={workspace} close={() => setAdding(false)} /> : null}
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
										description={`${f.skills.length ? plural(f.skills.length, "skill") : "No skills yet"} · ${agent} edits these itself in ${tilde(f.dir)}.`}
										actions={f.listed ? <RemoveButton what={`${f.folder} as a skill folder (its files stay)`} onRemove={() => removeFolder(f.dir)} /> : null}
									/>
								</Fragment>
							))}
						</ItemGroup>
					) : null}
					<Listed load={skills} list={list} bars={agent ? 1 : 3} empty={mine.length ? null : <NoneYet agent={agent} icon={BookIcon} title="No skills for all agents">Tell an agent “make a skill of this” to save a workflow, or click New skill to write one yourself.</NoneYet>}>
						{(x) => (
							<SettingsItem
								key={x.dir}
								variant="default"
								data-find={`skill:${x.dir}`}
								render={<button type="button" />}
								onClick={() => openThing({ kind: "skill", skill: x })}
								title={<>
										{x.name}
										<OnlyIn session={x.session} />
										{x.managed ? null : <Badge variant="secondary">{x.own ? "in a skill folder" : x.fromExtension ? `from ${x.fromExtension}` : x.standard ? "~/.agents/skills" : "in your own folder"}</Badge>}
										{x.scope === "global" && x.agents?.length ? <Badge variant="secondary">{x.agents.join(", ")}</Badge> : null}
									</>}
								description={short(x.description, 220)}
								actions={<ChevronRightIcon className="size-4 text-muted-foreground" />}
							/>
						)}
					</Listed>
				</>
			)}
		</Section>
	);
}

function Skills() {
	useModel(LISTS);
	const settings = useLoad(() => api.settings(), [LISTS.v]);
	const skills = useLoad(() => api.skills(), [LISTS.v]);
	const standardSetting = settings.data?.find((x) => x.key === "defaults.standardSkills");
	return (
		<Page title="Skills" lead="Reusable instructions and checklists your agents can follow again later. Tell an agent “make a skill of this”, or write one yourself here.">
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
								<AlertDescription>Extensions are real programs. They run inside Pine with your full computer permissions (outside the sandbox) in every chat for {edit.agent || "all agents"}. Only install extensions you trust.</AlertDescription>
							</Alert>
						</>
					) : null}
				</DialogFields>
				<DialogFooter>
					<DialogClose render={<Button variant="outline" disabled={busy} />}>Cancel</DialogClose>
					{found ? (
						<Button disabled={busy} onClick={() => void install()}>{busy ? <Spinner data-icon="inline-start" /> : null}{busy ? "Installing" : "Install"}</Button>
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
								<SettingsItem title="For" description={x.agent ?? "all agents"} />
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
			about={agent ? `Extensions loaded only for ${agent}.` : "Extensions loaded for every agent."}
			flush
			actions={<Button variant="outline" size="sm" onClick={() => openThing({ kind: "extension", agent })}><PlusIcon data-icon="inline-start" />Install extension</Button>}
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
							actions={<Button variant="outline" size="sm" onClick={() => openThing({ kind: "extension", source: x.source })}>Install</Button>}
						/>
					</Fragment>
				))}
			</ItemGroup>
		</Section>
	);
}

function Extensions() {
	useModel(LISTS);
	const all = useLoad(() => api.extensions(), [LISTS.v]);
	return (
		<Page title="Extensions" lead="Add-on programs (pi extensions and packages) that give your agents new tools or customize how they work. Extensions run inside Pine with your full computer permissions, outside the sandbox.">
			<ExtensionList />
			<AgentsOwn own={ownBy(all.data, (x) => x.agent, (x) => x.name)} find="extensions" about="Extensions loaded for just one agent. Click an agent to open its page." />
			<FromPi />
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
							<div><b>{f.name}</b> ({f.type}) for {f.agent || "all agents"} will:</div>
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
									<FieldDescription>{`Tell the agent what to do when something arrives. If you fill this in, ${f.agent || "all agents"} will start listening right away. Leave it blank if you want to connect listeners later.`}</FieldDescription>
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
			<DialogFooter>{plan ? <><Button variant="outline" onClick={() => setPlan(undefined)}>Back</Button><Button disabled={busy || plan.needs.some((n) => !values[n.name]?.trim())} data-action="submit" onClick={() => void add()}>Add source</Button></> : <><DialogClose render={<Button variant="outline" />}>Cancel</DialogClose><Button data-action="continue" disabled={busy || !f.name.trim() || !f.type} onClick={() => void check()}>Continue</Button></>}</DialogFooter>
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
		const who = agent ?? (await store.pick({ title: `Who listens to ${name}?`, items: [{ value: "*", label: "All agents", about: "each in its main conversation" }, ...s.agents.map((a) => ({ value: a.id, label: a.id, about: "in its main conversation" }))] }));
		if (!who) return;
		const note = await store.pick({ title: "What should happen when it reports something?", items: [{ value: "-", label: "Nothing in particular", about: "the agent decides from the event" }], free: true, placeholder: "A note sent with each event" });
		if (note === undefined) return;
		const details = note === "-" ? {} : { note };
		const done = await store.attempt(() => (who === "*" ? api.subscribeAll(name, details) : api.subscribe(who, name, details)));
		if (done) (store.flash(`${who === "*" ? "All agents now listen" : `${who} now listens`} to ${name}.`, "good"), changed());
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
			tocTitle={agent ? undefined : "For all agents"}
			data-find={agent ? "agent-sources" : "sources"}
			about={agent ? `Connections that wake ${agent} up when something happens.` : "Watch folders, web pages, chats, emails, or devices and let your agents know when something happens."}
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
					<DialogTrigger render={<Button variant="outline" size="sm" data-action="new-source" disabled={!types.data} />}><PlusIcon data-icon="inline-start" />New source</DialogTrigger>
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
								actions={agent && x.scope === "global" ? undefined : <>
									<Choose
										row
										id={`source-trust-${x.scope}-${x.name}`}
										items={[
											{ value: "untrusted", label: "Outside content" },
											{ value: "owner", label: "Trusted as you" },
										]}
										value={x.trust === "owner" ? "owner" : "untrusted"}
										onChange={(trust) => void store.attempt(() => api.setSourceTrust(x.name, trust as "owner" | "untrusted", x.scope === "global" ? undefined : x.scope)).then((r) => r && (store.flash(`Updated ${x.name}.`), changed()))}
									/>
									<RemoveButton what={`the source ${x.name}`} onRemove={() => store.attempt(() => api.removeSource(x.name, x.scope === "global" ? undefined : x.scope)).then((r) => r && (store.flash(`Removed the source ${x.name}.`), changed()))} />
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
									{agent && who.length ? null : <Button variant="outline" size="sm" onClick={() => void subscribe(x.name)}><PlusIcon data-icon="inline-start" />{agent ? "Listen" : "Add listener"}</Button>}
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
	const forItems = [{ value: "", label: "All agents, each in its main conversation" }, ...s.agents.map((a) => ({ value: a.id, label: was?.session && was.session !== "main" && was.scope === a.id ? `${a.id}, in “${was.session}”` : `${a.id}, in its main conversation` }))];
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
									{fixed ? null : <FieldDescription>{f.agent ? `This schedule will show up on ${f.agent}'s page.` : "Every agent gets this task, which is rarely what you want. Pick a single agent for most schedules."}</FieldDescription>}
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
				<Button disabled={busy || !f.name.trim() || (f.kind !== "start" && !f.when.trim()) || !f.task.trim()} data-action="submit" onClick={() => void save()}>{was ? "Save changes" : "Add schedule"}</Button>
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
			tocTitle={agent ? undefined : "For all agents"}
			data-find={agent ? "agent-schedules" : "schedules"}
			about={agent ? `Tasks ${agent} runs automatically on a timer or when Pine starts.` : "Scheduled tasks sent to every agent at once. Schedules for a single agent live on that agent's page."}
			flush
			actions={<Button variant="outline" size="sm" data-action="new-schedule" onClick={() => openThing({ kind: "schedule", agent })}><PlusIcon data-icon="inline-start" />New schedule</Button>}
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
									{x.next ? <Badge variant="secondary">next {new Date(x.next).toLocaleString("sv-SE").slice(0, 16)}</Badge> : null}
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
	const agentItems = s.agents.map((a) => ({ value: a.id, label: a.id }));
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
				<Button data-action="submit" disabled={busy || !ready} onClick={() => void add()}>{was ? "Save changes" : "Add route"}</Button>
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
			tocTitle={agent ? undefined : "For all agents"}
			data-find={agent ? "agent-routes" : "routes"}
			about={agent ? `Automatic rules that react to events for ${agent}.` : "Automatic rules that react to events right away, often without even waking an agent. Most setups don't need any."}
			flush
			actions={<Button variant="outline" size="sm" data-action="new-route" onClick={() => openThing({ kind: "route", agent })}><PlusIcon data-icon="inline-start" />New route</Button>}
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
		<Page title="Events" lead="Connections, timers, and automatic rules that let your agents react on their own." actions={<Button variant="outline" onClick={() => void store.openEvents()}><AudioLinesIcon data-icon="inline-start" />Event log</Button>}>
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
	const about =
		s.platform === "darwin"
			? "Frosted blur behind translucent window surfaces."
			: s.platform === "win32"
				? "Windows 11 backdrop behind translucent window surfaces (Mica tints from wallpaper; Acrylic blurs windows behind)."
				: "Alpha-capable window for compositors that blur behind windows (Hyprland, KWin, picom).";
	const items = options.map((m) => ({ value: m.value, label: m.label }));
	return (
		<Field orientation="responsive" data-find="window-backdrop">
			<FieldContent className="min-w-0">
				<FieldLabel htmlFor={id}>{label}</FieldLabel>
				<FieldDescription>{about}</FieldDescription>
				{s.appearanceNeedsReopen ? <FieldDescription>Reopen the window to apply transparency.</FieldDescription> : null}
			</FieldContent>
			<Control>
				<Select items={items} value={material} onValueChange={(v) => v && v !== material && void s.setAppearance({ material: v as WindowMaterial })}>
					<SelectTrigger id={id} className={CONTROL}>
						<SelectValue />
					</SelectTrigger>
					<SelectContent alignItemWithTrigger={false} align="end" className="min-w-60">
						{options.map((m) => (
							<SelectItem key={m.value} value={m.value} data-value={m.value}>
								{m.label}
							</SelectItem>
						))}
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
				<FieldDescription>{opaque ? "Turn on a window backdrop above to adjust panel and terminal opacity." : "How opaque panels and the terminal are over the window backdrop. Text and dialogs stay solid."}</FieldDescription>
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
					<span className="w-10 shrink-0 text-right font-mono text-xs text-muted-foreground tabular-nums">{pct}%</span>
				</div>
			</Control>
		</Field>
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
				<FieldContent className="min-w-0">
					<FieldLabel htmlFor={id}>Theme</FieldLabel>
					<FieldDescription className="wrap-anywhere">Want to add a custom VS Code color theme? Drop its .json file into {folder}. Your pick is saved in Pine, so every app connected to this Pine uses the same theme.</FieldDescription>
				</FieldContent>
				<Control>
					{s.themesRead ? <Select items={items} value={s.theme} onValueChange={(v) => v && v !== s.theme && void s.setTheme(v)} disabled={!usable.length}>
						<SelectTrigger id={id} className={CONTROL}>
							<SelectValue />
						</SelectTrigger>
						{/* Below the trigger, not over it: a long list next to the window's edge stays on screen. */}
						<SelectContent alignItemWithTrigger={false} align="end" className="min-w-60">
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
													{t.name}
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
export function MachineList({ gate = false }: { gate?: boolean }) {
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
	const row = (h: string | undefined) => (
		<SettingsItem
			key={h ?? ""}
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
					{h && isLocalHome(h) && state.host !== h && s.isLocalDaemonRunning(h) ? <Badge data-slot="local-running">running</Badge> : null}
					{h && s.otherWindowsOn(h) > 0 ? <Badge variant="secondary" data-slot="in-another-window">in another window</Badge> : null}
				</>}
			description={!gate && state.host === h && state.status === "error" ? state.message : h?.startsWith("wsl:") ? `Pine inside ${h.slice(4)} (a Windows Subsystem for Linux environment on this PC), which gives agents a full sandbox.` : h ? about(h) : "Pine running right on this computer, either one you already started or one this app starts for you."}
			actions={<>
				{key && key.host === h ? <Button size="sm" data-slot="trust-host-key" onClick={() => void s.trustHostKey(key)}>Trust this key</Button> : null}
				{h?.startsWith("wsl:") && state.host === h && state.status === "error" && /is not installed in/.test(state.message ?? "") && bridge.wslInstall ? (
					<Button size="sm" data-slot="wsl-install" disabled={installing === h.slice(4)} onClick={() => void install(h.slice(4))}>
						{installing === h.slice(4) ? <Pulse label="Installing" data-icon="inline-start" /> : null}Install pine
					</Button>
				) : null}
				{!gate && state.host === h && state.status === "error" ? <Button variant="outline" size="sm" onClick={() => void bridge.retry()}>Try again</Button> : null}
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
	// Each part is a block of the column it is drawn in, a FieldGroup (Settings > Environments, the Gate): one gap
	// between any two, which that FieldGroup says. A part with nothing to show is not drawn, so it takes no gap.
	const rows = [...(s.local ? [undefined] : []), ...s.prefs.hosts];
	const runningLocal = s.local ? s.runningLocalDaemons : [];
	const wsl = distros.filter((d) => !s.prefs.hosts.includes(`wsl:${d}`));
	return (
		<>
			{rows.length ? <div data-toc-title={shown.view === "pair" ? "Paired computers" : "Machines"} className="scroll-mt-6"><ItemGroup>{rows.map(row)}</ItemGroup></div> : null}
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
								<ItemActions><Button variant="outline" size="sm" onClick={() => void addWsl(d)}><PlusIcon data-icon="inline-start" />Add</Button></ItemActions>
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
			{shown.view === "ssh" ? <FieldSeparator /> : null}
			{shown.view === "ssh" ? (
				// Where a relay is in play (the web client), it is said under the section's title, plainly, so that nobody forgets it.
				<Section title="Add a machine" about={s.serviceHost ? <span data-slot="relay-line">{relayLine(s.serviceHost)}</span> : undefined} data-find="add-machine">
					<FieldGroup>
						<Field data-invalid={refused ? true : undefined}>
							<FieldLabel htmlFor={`${field}-host`}>Host</FieldLabel>
							<InputGroup>
								<InputGroupInput id={`${field}-host`} data-field="host" className="font-mono" placeholder="you@server" autoComplete="off" autoCapitalize="off" autoCorrect="off" spellCheck={false} aria-invalid={refused ? true : undefined} value={host} onChange={(e) => (setHost(e.target.value), setRefused(undefined))} onKeyDown={(e) => e.key === "Enter" && host.trim() && void add()} />
								<InputGroupAddon align="inline-end">
									<InputGroupButton data-action="add" disabled={!host.trim()} onClick={() => void add()}><PlusIcon data-icon="inline-start" />Add</InputGroupButton>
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
					<FieldDescription>If the Pine app is open on this computer with Browser access turned on, this starts pairing and sends the link straight to your browser.</FieldDescription>
					{/* A preview of the web client: the app pairs here only with Test services on, which the page cannot know. */}
					{isTestServiceHost(s.serviceHost) ? (
						<FieldDescription data-slot="open-app-preview">
							Turn on Test services in Pine's Browser access settings first.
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
					<Button variant="outline" size="sm" data-slot="get-the-app" onClick={() => void store.attempt(() => bridge.open(APP_DOWNLOAD))}><ExternalLinkIcon data-icon="inline-start" />Get the Pine app</Button>
				</CardFooter>
			</Card>
		</>
	);
}

function Environments() {
	const s = useModel(store);
	const pairing = s.machinesShown.view === "pair";
	const needs = s.local
		? [
				<>The other computer needs Pine installed and set up with <span className="font-mono">pine init</span>.</>,
				<>SSH must let you sign in without typing a password, using an SSH key in ssh-agent or Tailscale SSH. Connect once from a terminal (<span className="font-mono">ssh</span> and the computer's name) first so your computer trusts it.</>,
				<>Pine on that computer stays private and never opens a public port. This app connects over SSH and forwards a private local link to it.</>,
				<>Switching environments leaves both running, so active agents keep working. Any remote Pine started by this app stops when you quit the app.</>,
				<>When using a remote computer, project folders point to files on that computer. The built-in terminal and Run buttons are turned off since they only run on this computer.</>,
			]
		: [
				<>The remote computer needs Pine installed and set up with <span className="font-mono">pine init</span>.</>,
				<>Add this device's SSH key as a new line in <span className="font-mono">~/.ssh/authorized_keys</span> for the user you sign in as.</>,
				<>The first time you connect, Pine shows the computer's fingerprint (a unique ID). Check that it matches the computer, then tap Trust.</>,
			];
	return (
		<Page title="Environments" back={s.machinesShown.back ? { label: "Back to pairing", onClick: () => s.showMachines("pair") } : undefined} lead={s.local ? "Choose which computer runs Pine: this one, or another machine over SSH. You can switch anytime at the bottom of the sidebar." : pairing ? `This ${s.device} connects to Pine running on a paired computer. Switch between paired computers at the bottom of the sidebar.` : "Connect this app to Pine running on another computer over SSH. Switch between machines at the bottom of the sidebar."}>
			<MachineList />
			{/* In the pairing view, the list's how-to is all there is to say. */}
			{!pairing ? (
				<Disclosure
					title="Machine requirements"
					about="What needs to be set up on a remote computer before you connect over SSH."
					data-find="machine-needs"
					openWhen={matchesFind(s.settingsFind?.find, ["machine-needs"])}
				>
					<ul className="flex list-disc flex-col gap-1.5 ps-5 text-muted-foreground">
						{needs.map((line, i) => <li key={i}>{line}</li>)}
					</ul>
				</Disclosure>
			) : null}
		</Page>
	);
}

/** What Settings > General says of a newer app, by where its update stands (`Store.updatePhase`). */
const UPDATE_TEXT: Record<UpdatePhase["phase"], (u: UpdatePhase) => string> = {
	waiting: () => "The new version is downloaded. Pine will restart to install it as soon as your agents finish what they're doing. Cancel the wait to restart or quit on your own time. Your Pine data stays safe.",
	ready: () => "The new version is ready to install. Restart now, or it'll install automatically next time you quit Pine. Your Pine data stays safe.",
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
				{waiting && b.store ? <Button variant="outline" data-action="extension" onClick={() => void bridge.open(b.store!)}><ExternalLinkIcon data-icon="inline-start" />Get the extension</Button> : null}
				{waiting && !b.store && here ? <Button variant="outline" data-action="extension" onClick={() => void bridge.reveal(b.folder)}><FolderIcon data-icon="inline-start" />Show the folder</Button> : null}
				{b.set ? <Button variant="ghost" data-action="disconnect" disabled={busy} onClick={() => connect(false)}>Disconnect</Button> : <Button variant="outline" data-action="connect" disabled={busy} onClick={() => connect(true)}>Connect</Button>}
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
	return useMemo(
		() => entries({ local: s.local, updates: s.updates, selfUpdate: s.selfUpdate, access, windowAppearance: Boolean(s.windowAppearance) }, { ...lists, agents: s.agents, machines: s.prefs.hosts.map((host) => ({ host, name: s.nameOf(host) })) }),
		// eslint-disable-next-line react-hooks/exhaustive-deps
		[lists, s.agents, s.prefs.hosts, s.local, s.updates, s.selfUpdate, access, s.windowAppearance],
	);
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
									: section === "environments"
										? <Environments />
										: section === "access"
											? <Access />
											: <General />;
}

function SettingsSearch({ field, query, setQuery, keys, className }: { field: React.RefObject<HTMLInputElement | null>; query: string; setQuery: (q: string) => void; keys: (e: React.KeyboardEvent<HTMLInputElement>) => void; className?: string }) {
	return (
		<InputGroup className={className}>
			<InputGroupAddon>
				<SearchIcon />
			</InputGroupAddon>
			<InputGroupInput ref={field} type="search" className="[&::-webkit-search-cancel-button]:hidden" aria-label="Search Settings" placeholder="Search" data-slot="settings-search" value={query} onChange={(e) => setQuery(e.target.value)} onKeyDown={keys} />
			{query ? (
				<InputGroupAddon align="inline-end">
					<InputGroupButton size="icon-xs" aria-label="Clear search" onClick={() => (setQuery(""), field.current?.focus())}><XIcon /></InputGroupButton>
				</InputGroupAddon>
			) : null}
		</InputGroup>
	);
}

interface TocEntry {
	key: string;
	title: string;
	el: HTMLElement;
}

interface TocTab {
	id: string;
	label: string;
	active: boolean;
	el: HTMLElement;
}

export function Settings() {
	const s = useModel(store);
	useModel(SECTION_TABS);
	const sections = offeredSections(s);
	const offered = new Set(sections.map((x) => x.id));
	// A section chosen while it was offered (Browser access, before the app went to another machine's pine) opens General, which the navigation marks.
	// Legacy section names open where they live now: App → General, Instructions → Agents, Security/Limits → Safety & Limits, Cleanup → Storage.
	const current = s.settingsSection;
	const asked =
		current === "app"
			? "general"
			: current === "instructions"
				? "agents"
				: current === "security" || current === "limits"
					? "safety"
					: current === "cleanup"
						? "storage"
						: current;
	const section = offered.has(asked) ? asked : "general";
	const [query, setQuery] = useState("");
	const [visited, setVisited] = useState<string[]>([]);
	if (!visited.includes(section)) setVisited([...visited, section]);
	const [open, setOpen] = useState<Set<string>>(() => new Set([section]));
	useEffect(() => {
		setOpen((o) => (o.has(section) ? o : new Set(o).add(section)));
	}, [section]);
	const searching = query.trim() !== "";
	const index = useSettingsIndex(searching);
	const found = useMemo(() => search(index, query), [index, query]);
	const hits = new Set(found.map((e) => e.place.section));
	// Two search fields like Manual.tsx: left sidebar on wide screens, top bar on narrow/mobile screens.
	const wideField = useRef<HTMLInputElement>(null);
	const narrowField = useRef<HTMLInputElement>(null);
	const activeField = () => (wideField.current?.offsetParent ? wideField.current : narrowField.current);
	const root = useRef<HTMLDivElement>(null);
	const [toc, setToc] = useState<TocEntry[]>([]);
	const [tocTabs, setTocTabs] = useState<TocTab[]>([]);
	const [activeToc, setActiveToc] = useState<string>();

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

	// Keep the right-hand "On this page" TOC synced with the active page's tabs, visible cards/disclosures, and scroll position.
	// Runs in useLayoutEffect so switching sections updates before paint with zero stale-frame flicker.
	const activeTabKey = section === "agents" && s.settingsAgent ? SECTION_TABS.get(`agent:${s.settingsAgent}`, "overview") : SECTION_TABS.get(section, "");
	useLayoutEffect(() => {
		if (searching) {
			setToc([]);
			setTocTabs([]);
			setActiveToc(undefined);
			return;
		}
		const host = root.current?.querySelector<HTMLElement>('[data-active-page="true"]');
		const viewport = host?.querySelector<HTMLElement>("[data-slot=scroll-area-viewport]");
		if (!host || !viewport) return;

		let scanFrame = 0;
		let scrollFrame = 0;
		let latest: TocEntry[] = [];

		const updateActive = () => {
			scrollFrame = 0;
			if (!latest.length) return setActiveToc(undefined);
			if (viewport.scrollTop + viewport.clientHeight >= viewport.scrollHeight - 16) {
				return setActiveToc(latest[latest.length - 1].key);
			}
			const top = viewport.getBoundingClientRect().top + 48;
			let cur = latest[0].key;
			for (const item of latest) {
				if (item.el.getBoundingClientRect().top > top) break;
				cur = item.key;
			}
			setActiveToc(cur);
		};

		const scan = () => {
			scanFrame = 0;
			const tabs = [...host.querySelectorAll<HTMLElement>("[data-settings-tab]")]
				.filter((el) => !el.closest("[hidden]"))
				.map((el) => ({
					id: el.dataset.settingsTab ?? "",
					label: el.dataset.tocTabLabel || el.textContent?.trim() || "",
					active: el.getAttribute("aria-selected") === "true" || el.hasAttribute("data-active"),
					el,
				}))
				.filter((t) => t.id && t.label);
			setTocTabs(tabs);

			const nodes = [...host.querySelectorAll<HTMLElement>("[data-toc-title]")].filter(
				(el) => el.dataset.tocTitle && !el.closest("[hidden]") && !el.closest('[data-state="inactive"]'),
			);
			const seen = new Map<string, number>();
			latest = nodes.map((el) => {
				const title = el.dataset.tocTitle!;
				const n = (seen.get(title) ?? 0) + 1;
				seen.set(title, n);
				return { key: n === 1 ? title : `${title}#${n}`, title, el };
			});
			setToc(latest);
			updateActive();
		};

		const scheduleScan = () => (scanFrame ||= requestAnimationFrame(scan));
		const scheduleScroll = () => (scrollFrame ||= requestAnimationFrame(updateActive));

		scan();
		const observer = new MutationObserver(scheduleScan);
		observer.observe(host, { childList: true, subtree: true, attributes: true, attributeFilter: ["hidden", "data-toc-title", "data-state", "data-active", "aria-selected"] });
		viewport.addEventListener("scroll", scheduleScroll, { passive: true });
		return () => {
			observer.disconnect();
			viewport.removeEventListener("scroll", scheduleScroll);
			cancelAnimationFrame(scanFrame);
			cancelAnimationFrame(scrollFrame);
		};
	}, [searching, section, s.settingsAgent, activeTabKey]);

	const jumpToToc = (item: TocEntry) => {
		if (item.el.dataset.tocOpen === "false") {
			item.el.querySelector<HTMLElement>("[data-toc-trigger]")?.click();
		}
		item.el.scrollIntoView({ behavior: "smooth", block: "start" });
		setActiveToc(item.key);
	};

	const keys = (e: React.KeyboardEvent<HTMLInputElement>) => {
		if (e.key === "Enter" && found[0]) (e.preventDefault(), pick(found[0]));
		else if (e.key === "ArrowDown") (e.preventDefault(), root.current?.querySelector<HTMLElement>("[data-result]")?.focus());
		else if (e.key === "Escape" && query) (e.preventDefault(), e.stopPropagation(), setQuery(""));
	};

	const SUB_TABS: Record<string, Array<[id: string, label: string]>> = {
		models: [["providers", "Models & providers"], ["acp", "Coding agents"], ["decisions", "Decision models"]],
		events: [["sources", "Sources"], ["schedules", "Schedules"], ["routes", "Routes"]],
		storage: [["usage", "Disk usage"], ["trash", "Trash"], ["cleanup", "Cleanup rules"]],
	};
	type SubEntry = { id: string; label: string; active: boolean; onClick: () => void };
	const subEntries = (id: string): SubEntry[] => {
		const tabs = SUB_TABS[id];
		if (tabs) {
			const cur = SECTION_TABS.get(id, tabs[0][0]);
			return tabs.map(([tab, label]) => ({
				id: tab,
				label,
				active: section === id && cur === tab,
				onClick: () => (setQuery(""), SECTION_TABS.set(id, tab), s.setSettingsPlace(id, undefined)),
			}));
		}
		if (id === "agents") {
			const cur = SECTION_TABS.get("agents", "list");
			return [
				...s.agents.map((a) => ({
					id: `agent:${a.id}`,
					label: a.id,
					active: section === "agents" && s.settingsAgent === a.id,
					onClick: () => (setQuery(""), s.setSettingsPlace("agents", a.id)),
				})),
				{
					id: "shared",
					label: "Shared instructions",
					active: section === "agents" && !s.settingsAgent && cur === "shared",
					onClick: () => (setQuery(""), SECTION_TABS.set("agents", "shared"), s.setSettingsPlace("agents", undefined)),
				},
			];
		}
		return [];
	};

	const groups = NAV_GROUPS.map((g) => ({
		...g,
		items: g.sections.filter((id) => offered.has(id)).map((id) => ({ id, label: LABELS[id], icon: SECTION_ICONS[id], subs: subEntries(id) })),
	})).filter((g) => g.items.length > 0);

	// Three columns where there is room (matching Manual.tsx): grouped navigation tree on the left (@3xl),
	// centered settings page in the middle, and "On this page" outline on the right (@5xl).
	// On narrow/mobile widths (< @3xl), collapses to a top bar with search + grouped section Select.
	return (
		<div ref={root} className="@container/settings flex min-h-0 min-w-0 flex-1 overflow-hidden rounded-xl border bg-background text-sm **:data-found:rounded-md **:data-found:outline-2 **:data-found:outline-offset-4 **:data-found:outline-ring">
			{/* A provider of its own, as in Manual.tsx and shadcn's sidebar in a dialog: the page needs one where no app side bar is around it (Storybook).
			    Its ⌘B listener changes nothing here (open is fixed and the side bar cannot collapse); the app's provider still gets the key. */}
			<SidebarProvider open className="min-h-0 w-full min-w-0 flex-1">
				<SidebarRoot collapsible="none" className="hidden w-60 flex-none border-r bg-muted @3xl/settings:flex">
					<SidebarHeader className="px-2 pt-4 pb-1">
						<SettingsSearch field={wideField} query={query} setQuery={setQuery} keys={keys} />
					</SidebarHeader>
					<SidebarContent>
						<ScrollArea className="flex min-h-0 min-w-0 flex-1 flex-col *:data-[slot=scroll-area-viewport]:scroll-fade">
							<ScrollContent role="navigation" aria-label="Settings sections">
								{groups.map((g) => (
									<SidebarGroup key={g.id} className="py-1.5">
										<SidebarGroupLabel>{g.label}</SidebarGroupLabel>
										<SidebarGroupContent>
											<SidebarMenu className="gap-0.5">
												{g.items.map((x) => {
													const hasActiveSub = !searching && open.has(x.id) && x.subs.some((sub) => sub.active);
													const dimmed = searching && !hits.has(x.id);
													const openMain = () => {
														setQuery("");
														if (x.id === "agents") SECTION_TABS.set("agents", "list");
														s.setSettingsPlace(x.id, undefined);
													};
													if (!x.subs.length) {
														return (
															<SidebarMenuItem key={x.id}>
																{/* While searching, a section with nothing that fits fades; a click on one ends the search. */}
																<SidebarMenuButton data-section={x.id} data-dimmed={dimmed || undefined} isActive={!searching && section === x.id} aria-current={!searching && section === x.id ? "page" : undefined} className={cn(dimmed && "opacity-50")} onClick={openMain}>
																	<x.icon />
																	<span className="truncate">{x.label}</span>
																</SidebarMenuButton>
															</SidebarMenuItem>
														);
													}
													return (
														<Collapsible
															key={x.id}
															open={open.has(x.id)}
															onOpenChange={(now) => setOpen((o) => {
																const n = new Set(o);
																if (now) n.add(x.id);
																else n.delete(x.id);
																return n;
															})}
															render={<SidebarMenuItem />}
														>
															<SidebarMenuButton data-section={x.id} data-dimmed={dimmed || undefined} isActive={!searching && section === x.id && !hasActiveSub} aria-current={!searching && section === x.id && !hasActiveSub ? "page" : undefined} className={cn(dimmed && "opacity-50")} onClick={openMain}>
																<x.icon />
																<span className="truncate">{x.label}</span>
															</SidebarMenuButton>
															<CollapsibleTrigger render={<SidebarMenuAction className="data-panel-open:rotate-90" aria-label={`${open.has(x.id) ? "Hide" : "Show"} sections of ${x.label}`} />}>
																<ChevronRightIcon />
															</CollapsibleTrigger>
															<CollapsibleContent>
																<SidebarMenuSub>
																	{x.subs.map((sub) => (
																		<SidebarMenuSubItem key={sub.id}>
																			<SidebarMenuSubButton render={<button type="button" />} className="max-w-full" isActive={!searching && sub.active} aria-current={!searching && sub.active ? "page" : undefined} title={sub.label} onClick={sub.onClick}>
																				<span className="truncate">{sub.label}</span>
																			</SidebarMenuSubButton>
																		</SidebarMenuSubItem>
																	))}
																</SidebarMenuSub>
															</CollapsibleContent>
														</Collapsible>
													);
												})}
											</SidebarMenu>
										</SidebarGroupContent>
									</SidebarGroup>
								))}
							</ScrollContent>
						</ScrollArea>
					</SidebarContent>
				</SidebarRoot>

				<div className="flex min-h-0 min-w-0 flex-1 flex-col">
					{/* Narrower than desktop sidebar (mobile / narrow panel): search and grouped section picker above the page, matching Manual.tsx. */}
					<div className="flex flex-none flex-wrap items-center gap-2 border-b px-3 py-2.5 @3xl/settings:hidden">
						<SettingsSearch field={narrowField} query={query} setQuery={setQuery} keys={keys} className="max-w-72 min-w-40 flex-1" />
						<Select
							value={section}
							onValueChange={(v) => v && (setQuery(""), s.setSettingsPlace(v, undefined))}
							items={sections.map((x) => ({ value: x.id, label: x.label }))}
						>
							<SelectTrigger aria-label="Settings section" className="max-w-72 min-w-40 flex-1">
								<SelectValue />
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
					</div>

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

						{/* Right column: "On this page" outline always stays mounted beside the content (@5xl/settings), matching Manual.tsx. */}
						{!searching ? (
							<nav aria-label="On this page" data-slot="settings-toc" className="hidden w-52 flex-none flex-col border-l @5xl/settings:flex">
								<ScrollArea className="flex min-h-0 min-w-0 flex-1 flex-col *:data-[slot=scroll-area-viewport]:scroll-fade">
									<ScrollContent>
										<SidebarGroup className="pt-6">
											<SidebarGroupLabel>On this page</SidebarGroupLabel>
											<SidebarGroupContent>
												{tocTabs.length > 0 ? (
													<SidebarMenu>
														{tocTabs.map((t) => {
															const showSubs = t.active && toc.length > 0 && !(toc.length === 1 && toc[0].title.toLowerCase() === t.label.toLowerCase());
															return (
																<SidebarMenuItem key={t.id}>
																	<SidebarMenuButton
																		size="sm"
																		data-toc-tab={t.id}
																		isActive={t.active && !showSubs}
																		title={t.label}
																		onClick={() => t.el.click()}
																	>
																		<span className="truncate">{t.label}</span>
																	</SidebarMenuButton>
																	{showSubs ? (
																		<SidebarMenuSub>
																			{toc.map((item) => (
																				<SidebarMenuSubItem key={item.key}>
																					<SidebarMenuSubButton
																						render={<button type="button" />}
																						size="sm"
																						className="max-w-full"
																						data-toc-item={item.key}
																						isActive={activeToc === item.key}
																						title={item.title}
																						onClick={() => jumpToToc(item)}
																					>
																						<span className="truncate">{item.title}</span>
																					</SidebarMenuSubButton>
																				</SidebarMenuSubItem>
																			))}
																		</SidebarMenuSub>
																	) : null}
																</SidebarMenuItem>
															);
														})}
													</SidebarMenu>
												) : toc.length > 0 ? (
													<SidebarMenu>
														{toc.map((item) => (
															<SidebarMenuItem key={item.key}>
																<SidebarMenuButton
																	size="sm"
																	data-toc-item={item.key}
																	isActive={activeToc === item.key}
																	title={item.title}
																	onClick={() => jumpToToc(item)}
																>
																	<span className="truncate">{item.title}</span>
																</SidebarMenuButton>
															</SidebarMenuItem>
														))}
													</SidebarMenu>
												) : (
													<SidebarMenu>
														{Array.from({ length: 3 }, (_, i) => (
															<SidebarMenuItem key={i}>
																<SidebarMenuSkeleton />
															</SidebarMenuItem>
														))}
													</SidebarMenu>
												)}
											</SidebarGroupContent>
										</SidebarGroup>
									</ScrollContent>
								</ScrollArea>
							</nav>
						) : null}
					</div>
				</div>
			</SidebarProvider>
		</div>
	);
}
