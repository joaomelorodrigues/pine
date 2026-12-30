// Unified model + reasoning effort picker for the composer: one stock Popover holding a searchable
// Command list of models above a segmented ToggleGroup of reasoning levels, so switching model and
// effort takes one gesture without leaving the composer.
import { type ComponentProps, type MouseEvent, type ReactNode, type RefObject, createContext, useContext, useEffect, useMemo, useRef, useState } from "react";
import { useMediaQuery } from "usehooks-ts";
import { cn } from "cn";
import { ChevronDownIcon, RotateCcwIcon, TriangleAlertIcon } from "lucide-react";
import { ModelIcon } from "@/components/model-icon";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Command, CommandEmpty, CommandGroup, CommandInput, CommandItem, CommandList } from "@/components/ui/command";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { ScrollArea } from "@/components/ui/scroll-area";
import { Separator } from "@/components/ui/separator";
import { Skeleton } from "@/components/ui/skeleton";
import { Switch } from "@/components/ui/switch";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { HoverTooltip } from "@/components/hover-tooltip";
import { SCROLL_LIST_CLASS, ScrollContent } from "@/components/scroll-content";
import { useNamedLine } from "../lists.tsx";
import { REASONING_ABOUT } from "../model.ts";
import { EFFORT_SHORT, groupPickerModels, providerHeading, type ProviderVisibility, resolveModelPick, resolveThinkingPick } from "../model-effort.ts";
import { agentName } from "../agent-names.ts";

export const FooterTipOffset = createContext<ComponentProps<typeof TooltipContent>["sideOffset"]>(4);

export function FooterTooltip({ menuOpen, tip, children }: { menuOpen: boolean; tip: ReactNode; children: ReactNode }) {
	const offset = useContext(FooterTipOffset);
	const returning = useRef(false);
	useEffect(() => {
		if (menuOpen) returning.current = true;
	}, [menuOpen]);
	return (
		<HoverTooltip disabled={menuOpen} onOpenChange={(open, details) => {
			if (!open) return;
			// Escape returns focus from a menu that has unmounted. Don't open a tip over the next action.
			if (returning.current && details.reason === "trigger-focus" && !details.event.relatedTarget) details.cancel();
			returning.current = false;
		}}>
			{children}
			<TooltipContent side="top" sideOffset={offset}>{tip}</TooltipContent>
		</HoverTooltip>
	);
}

export interface ModelEffortPickerProps {
	agent: string;
	model?: string;
	defaultModel?: string;
	/** Pine's default model (`defaults.model`), when known. */
	pineDefault?: string;
	modelOverride?: boolean;
	/** Why the active model cannot answer or is hidden (`modelProblem`). */
	modelProblem?: string;
	thinking: string;
	defaultThinking?: string;
	thinkingOverride?: boolean;
	/** Preloaded usable list (for Storybook or callers that already hold the models). */
	models?: string[];
	/** Preloaded full catalog (for Storybook when "Show all providers" is toggled). */
	allModels?: string[];
	/** Preloaded provider status map (for Storybook when "Show all providers" is toggled). */
	providers?: ProviderVisibility[];
	/** Preloaded hidden model ids (for Storybook when "Show all providers" is toggled). */
	hiddenModels?: string[];
	/** Fetched on open when `models` is not provided; refreshes in the background on subsequent opens. */
	loadModels?: () => Promise<string[] | undefined>;
	/** Fetched when the user toggles "Show all providers" to browse signed-out or hidden providers. */
	loadAllModels?: () => Promise<{ models: string[]; providers: ProviderVisibility[]; hiddenModels?: string[] } | undefined>;
	onPickModel: (model: string | null) => void;
	onPickThinking: (level: string | null) => void;
	/** Makes this conversation's model Pine's default (`defaults.model`). */
	onMakeDefault?: (model: string) => void;
	onConnectModel?: () => void;
	/** Opens Settings > Models focused on a signed-out or hidden provider. */
	onManageProvider?: (provider: string) => void;
	/** Stops click events inside the portalled popover from reaching an outer container. */
	onClickContent?: (e: MouseEvent) => void;
	align?: "start" | "center" | "end";
	open?: boolean;
	onOpenChange?: (open: boolean) => void;
	/** Read-only display (e.g. remote peer agent whose model and reasoning are controlled on the peer). */
	disabled?: boolean;
	disabledTip?: ReactNode;
}

export function ModelEffortPicker({
	agent,
	model,
	defaultModel,
	pineDefault,
	modelOverride,
	modelProblem,
	thinking,
	defaultThinking,
	thinkingOverride,
	models: providedModels,
	allModels: providedAllModels,
	providers: providedProviders,
	hiddenModels: providedHiddenModels,
	loadModels,
	loadAllModels,
	onPickModel,
	onPickThinking,
	onMakeDefault,
	onConnectModel,
	onManageProvider,
	onClickContent,
	align = "end",
	open,
	onOpenChange,
	disabled,
	disabledTip,
}: ModelEffortPickerProps) {
	const [ownOpen, setOwnOpen] = useState(false);
	const shown = open ?? ownOpen;
	const setShown = (next: boolean) => (onOpenChange ? onOpenChange(next) : setOwnOpen(next));

	const [fetched, setFetched] = useState<string[] | undefined>(undefined);
	const [loading, setLoading] = useState(false);
	const seq = useRef(0);
	const loadRef = useRef(loadModels);
	loadRef.current = loadModels;
	const needsLoad = providedModels === undefined;

	useEffect(() => {
		if (!shown || !needsLoad || !loadRef.current) return;
		const id = ++seq.current;
		setLoading((prev) => (fetched === undefined ? true : prev));
		void loadRef.current().then((list) => {
			if (seq.current !== id) return;
			if (list) setFetched(list);
			setLoading(false);
		});
	}, [shown, needsLoad]);

	const models = providedModels ?? fetched ?? [];
	const waiting = providedModels === undefined && loading && fetched === undefined;

	const displayModel = model ?? "none";
	const shortModel = model?.split("/").pop() ?? "model";
	const hasOverride = Boolean(modelOverride || thinkingOverride);

	const tip = [
		`Model: ${displayModel}${modelOverride ? ` (for this conversation; ${agentName(agent)}'s default is ${defaultModel ?? "none"})` : ""}`,
		...(modelProblem ? [modelProblem] : []),
		`Reasoning: ${thinking}${thinkingOverride ? ` (for this conversation; ${agentName(agent)}'s default is ${defaultThinking ?? "medium"})` : ""}`,
	].join(" · ");

	// On a touch screen, focus the popup rather than the search field so opening the picker does not
	// raise the on-screen keyboard over the list.
	const touch = useMediaQuery("(pointer: coarse)");
	const find = useRef<HTMLInputElement>(null);
	const popup = useRef<HTMLDivElement>(null);

	if (disabled) {
		return (
			<FooterTooltip menuOpen={false} tip={disabledTip ?? tip}>
				<TooltipTrigger
					render={
						<Button
							variant="ghost"
							size="xs"
							disabled
							className="min-w-0 shrink max-w-56 text-muted-foreground hover:bg-transparent! hover:text-muted-foreground! disabled:pointer-events-auto disabled:cursor-default @max-[240px]/footer:size-6 @max-[240px]/footer:shrink-0 @max-[240px]/footer:px-0!"
							data-control="model"
							data-value={displayModel}
							data-reasoning={thinking}
							aria-label={`Model: ${displayModel}, reasoning: ${thinking} (read-only)`}
						/>
					}
				>
					<ModelIcon model={model} data-icon="inline-start" />
					<span className="min-w-0 truncate font-medium text-foreground @max-[240px]/footer:hidden">{shortModel}</span>
					<span className="shrink-0 text-muted-foreground @max-md/footer:hidden">{thinking}</span>
				</TooltipTrigger>
			</FooterTooltip>
		);
	}

	return (
		// Modal so Base UI's portal backdrop covers window drag regions and iframes, letting any click outside close it.
		<Popover modal open={shown} onOpenChange={setShown}>
			<FooterTooltip menuOpen={shown} tip={tip}>
				<TooltipTrigger
					render={
						<PopoverTrigger
							render={
								<Button
									variant="ghost"
									size="xs"
									className="min-w-0 shrink max-w-56 text-muted-foreground hover:text-foreground @max-[240px]/footer:size-6 @max-[240px]/footer:shrink-0 @max-[240px]/footer:px-0!"
									data-control="model"
									data-value={displayModel}
									data-reasoning={thinking}
									aria-label={`Model: ${displayModel}, reasoning: ${thinking}`}
								/>
							}
						/>
					}
				>
					{modelProblem ? <TriangleAlertIcon data-icon="inline-start" className="text-warn!" /> : <ModelIcon model={model} data-icon="inline-start" />}
					<span className="min-w-0 truncate font-medium text-foreground @max-[240px]/footer:hidden">{shortModel}</span>
					<span className="shrink-0 text-muted-foreground @max-md/footer:hidden">{thinking}</span>
					<ChevronDownIcon data-icon="inline-end" className="@max-[240px]/footer:hidden" />
				</TooltipTrigger>
			</FooterTooltip>
			<PopoverContent
				ref={popup}
				side="top"
				align={align}
				initialFocus={touch ? popup : find}
				className="max-h-(--available-height) w-96 max-w-[calc(100vw-2rem)] gap-0 overflow-y-auto p-0"
				onClick={onClickContent}
			>
				<ModelEffortBody
					agent={agent}
					model={model}
					defaultModel={defaultModel}
					pineDefault={pineDefault}
					modelOverride={modelOverride}
					modelProblem={modelProblem}
					thinking={thinking}
					defaultThinking={defaultThinking}
					thinkingOverride={thinkingOverride}
					hasOverride={hasOverride}
					models={models}
					allModels={providedAllModels}
					providers={providedProviders}
					hiddenModels={providedHiddenModels}
					loadAllModels={loadAllModels}
					loading={waiting}
					findRef={find}
					onPickModel={onPickModel}
					onPickThinking={onPickThinking}
					onMakeDefault={onMakeDefault ? (next) => (setShown(false), onMakeDefault(next)) : undefined}
					onConnectModel={onConnectModel ? () => (setShown(false), onConnectModel()) : undefined}
					onManageProvider={onManageProvider ? (provider) => (setShown(false), onManageProvider(provider)) : onConnectModel ? () => (setShown(false), onConnectModel()) : undefined}
				/>
			</PopoverContent>
		</Popover>
	);
}

function ModelEffortBody({
	agent,
	model,
	defaultModel,
	pineDefault,
	modelOverride,
	modelProblem,
	thinking,
	defaultThinking,
	thinkingOverride,
	hasOverride,
	models,
	allModels: providedAllModels,
	providers: providedProviders,
	hiddenModels: providedHiddenModels,
	loadAllModels,
	loading,
	findRef,
	onPickModel,
	onPickThinking,
	onMakeDefault,
	onConnectModel,
	onManageProvider,
}: {
	agent: string;
	model?: string;
	defaultModel?: string;
	pineDefault?: string;
	modelOverride?: boolean;
	modelProblem?: string;
	thinking: string;
	defaultThinking?: string;
	thinkingOverride?: boolean;
	hasOverride: boolean;
	models: string[];
	allModels?: string[];
	providers?: ProviderVisibility[];
	hiddenModels?: string[];
	loadAllModels?: () => Promise<{ models: string[]; providers: ProviderVisibility[]; hiddenModels?: string[] } | undefined>;
	loading: boolean;
	findRef: RefObject<HTMLInputElement | null>;
	onPickModel: (model: string | null) => void;
	onPickThinking: (level: string | null) => void;
	onMakeDefault?: (model: string) => void;
	onConnectModel?: () => void;
	onManageProvider?: (provider: string) => void;
}) {
	const [query, setQuery] = useState("");
	const [showAll, setShowAll] = useState(false);
	const [fetchedAll, setFetchedAll] = useState<{ models: string[]; providers: ProviderVisibility[]; hiddenModels?: string[] } | undefined>(undefined);
	const [loadingAll, setLoadingAll] = useState(false);
	const allSeq = useRef(0);
	const loadAllRef = useRef(loadAllModels);
	loadAllRef.current = loadAllModels;
	const canBrowseAll = Boolean(loadAllModels || providedAllModels);

	const toggleShowAll = (next: boolean) => {
		setShowAll(next);
		if (!next || providedAllModels !== undefined || !loadAllRef.current) return;
		const id = ++allSeq.current;
		setLoadingAll(fetchedAll === undefined);
		void loadAllRef.current().then((res) => {
			if (allSeq.current !== id) return;
			if (res) setFetchedAll(res);
			setLoadingAll(false);
		});
	};

	const allModels = providedAllModels ?? fetchedAll?.models;
	const providers = providedProviders ?? fetchedAll?.providers;
	const hiddenModels = providedHiddenModels ?? fetchedAll?.hiddenModels;
	const waiting = loading || (showAll && loadingAll && allModels === undefined);
	const groups = useMemo(
		() => groupPickerModels({ models, allModels, providers, hiddenModels, showAll, current: model, modelProblem, query }),
		[models, allModels, providers, hiddenModels, showAll, model, modelProblem, query],
	);
	const line = useNamedLine(query, model, !waiting);

	const pickModel = (value: string) => {
		const res = resolveModelPick(value, model, defaultModel, modelOverride);
		if (res.changed) onPickModel(res.next);
	};

	const reset = () => {
		if (modelOverride) onPickModel(null);
		if (thinkingOverride) onPickThinking(null);
	};

	const canMakeDefault = Boolean(model && onMakeDefault && pineDefault && model !== pineDefault);

	return (
		<>
			<Command {...line} shouldFilter={false} loop className="h-auto min-h-28">
				<CommandInput ref={findRef} placeholder="Search models…" aria-label="Search models" value={query} onValueChange={setQuery} />
				{/* Let cmdk's list sizer shrink with the viewport, not the reasoning controls. */}
				<CommandList className="flex max-h-56 min-h-0 flex-col overflow-hidden *:flex *:min-h-0 *:flex-col" aria-busy={waiting || undefined}>
					<ScrollArea className={cn(SCROLL_LIST_CLASS, "flex min-h-0 flex-col")}>
						<ScrollContent>
							{waiting ? (
								<CommandGroup heading="Models">
									{["w-1/2", "w-2/3", "w-2/5"].map((w) => (
										<div key={w} className="flex h-8 items-center px-2.5">
											<Skeleton className={cn("h-4", w)} />
										</div>
									))}
								</CommandGroup>
							) : groups.length ? (
								groups.map((g) => {
									const heading = g.status === "hidden" ? `${providerHeading(g.provider)} · hidden` : g.status === "signed-out" ? (g.provider.startsWith("peer-") ? `${providerHeading(g.provider)} · not shared now` : `${g.provider} · not signed in`) : providerHeading(g.provider);
									return (
										<CommandGroup key={g.provider} heading={heading} className="wrap-anywhere">
											{g.items.map((item) => {
												const unavailable = item.status !== "usable";
												return (
													<CommandItem
														key={item.value}
														value={item.value}
														data-checked={item.value === model}
														data-status={item.status}
														onSelect={() => (unavailable ? onManageProvider?.(item.provider) : pickModel(item.value))}
													>
														<ModelIcon model={item.value} className={unavailable ? "opacity-60" : undefined} />
														<span className={cn("min-w-0 flex-1", unavailable && "text-muted-foreground")}>{item.label}</span>
														{item.status === "hidden" ? (
															<Badge variant="secondary" className="shrink-0">hidden</Badge>
														) : item.status === "signed-out" ? (
															<Badge variant="secondary" className="shrink-0">not signed in</Badge>
														) : item.value === defaultModel ? (
															<Badge variant="secondary">default</Badge>
														) : null}
													</CommandItem>
												);
											})}
										</CommandGroup>
									);
								})
							) : models.length || (showAll && allModels?.length) ? (
								<CommandEmpty>No matching models.</CommandEmpty>
							) : (
								<CommandEmpty className="flex flex-col items-center gap-1.5 py-5">
									<span className="text-muted-foreground">No models connected.</span>
									{onConnectModel ? (
										<Button type="button" variant="link" size="xs" onClick={onConnectModel}>
											Connect a model…
										</Button>
									) : null}
								</CommandEmpty>
							)}
						</ScrollContent>
					</ScrollArea>
				</CommandList>
			</Command>
			{canBrowseAll ? (
				<>
					<Separator />
					<label className="flex shrink-0 cursor-pointer items-center justify-between gap-2 px-3 py-2 text-xs text-muted-foreground hover:text-foreground" data-control="show-all-providers">
						<span>Show all providers</span>
						<Switch size="sm" checked={showAll} onCheckedChange={toggleShowAll} aria-label="Show all providers" />
					</label>
				</>
			) : null}
			<Separator />
			{/* Same inset as Command above: p-2 aligns the ToggleGroup box with CommandInput (8px), and px-2 aligns the heading text with CommandGroup headings (16px). */}
			<div className="flex shrink-0 flex-col gap-1.5 p-2">
				<div className="flex items-baseline justify-between gap-2 px-2 py-0.5">
					<span className="text-xs font-medium text-muted-foreground">Reasoning</span>
					<span className="truncate text-xs text-muted-foreground">
						{thinking}
						{REASONING_ABOUT[thinking] ? ` — ${REASONING_ABOUT[thinking]}` : ""}
					</span>
				</div>
				<ToggleGroup
					aria-label="Reasoning for this conversation"
					variant="outline"
					size="sm"
					spacing={0}
					className="w-full"
					value={[thinking]}
					onValueChange={(v) => {
						const res = resolveThinkingPick(v[0], thinking, defaultThinking, thinkingOverride);
						if (res.changed) onPickThinking(res.next);
					}}
				>
					{Object.entries(REASONING_ABOUT).map(([level, about]) => (
						<ToggleGroupItem
							key={level}
							value={level}
							data-level={level}
							aria-label={`${level}: ${about}`}
							title={`${level} — ${about}`}
							className="min-w-0 flex-1"
						>
							{EFFORT_SHORT[level] ?? level}
						</ToggleGroupItem>
					))}
				</ToggleGroup>
			</div>
			{hasOverride || canMakeDefault ? (
				<>
					<Separator />
					<div className="flex flex-col gap-0.5 p-1.5">
						{canMakeDefault ? (
							<Button type="button" variant="ghost" size="sm" className="w-full justify-start" data-action="make-default-model" onClick={() => model && onMakeDefault?.(model)}>
								<ModelIcon model={model} data-icon="inline-start" />
								<span className="min-w-0 truncate">Make this Pine&apos;s default</span>
							</Button>
						) : null}
						{hasOverride ? (
							<Button type="button" variant="ghost" size="sm" className="w-full justify-start" data-action="reset-model-effort" onClick={reset}>
								<RotateCcwIcon data-icon="inline-start" />
								<span className="min-w-0 truncate">Reset to {agentName(agent)}&apos;s default</span>
							</Button>
						) : null}
					</div>
				</>
			) : null}
		</>
	);
}
