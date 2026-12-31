import {
	AlertCircleIcon,
	AlignCenterIcon,
	AlignJustifyIcon,
	AlignLeftIcon,
	AlignRightIcon,
	ArrowDownIcon,
	ArrowUpIcon,
	ChevronDownIcon,
	CopyIcon,
	DownloadIcon,
	ItalicIcon,
	LayersIcon,
	MessageSquarePlusIcon,
	MousePointer2Icon,
	PaletteIcon,
	SendIcon,
	SlidersHorizontalIcon,
	StrikethroughIcon,
	Trash2Icon,
	UnderlineIcon,
	UploadIcon,
	XIcon,
} from "lucide-react";
import { memo, type ReactNode, useEffect, useMemo, useRef, useState } from "react";
import { useFileTabStrip } from "../AgentFiles.tsx";
import { HoverTooltip } from "@/components/hover-tooltip";
import { ScrollContent } from "@/components/scroll-content";
import { Alert, AlertAction, AlertDescription } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { ButtonGroup } from "@/components/ui/button-group";
import {
	DropdownMenu,
	DropdownMenuContent,
	DropdownMenuGroup,
	DropdownMenuItem,
	DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Empty, EmptyContent, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from "@/components/ui/empty";
import { Label } from "@/components/ui/label";
import { ScrollArea } from "@/components/ui/scroll-area";
import { Select, SelectContent, SelectGroup, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import {
	type DesignFrameLayout,
	type DesignPatchOp,
	type DesignPin,
	type DesignPreset,
	type DesignSelection,
	type DesignToken,
	type DesignTokenMode,
	type HtmlNode,
	type ParsedHtml,
	parseInlineStyle,
} from "../../../src/design.ts";
import { extractCssVarRef, isCssColor, resolveCssTokenValue } from "../../../src/design-tokens.ts";
import {
	AffixInput,
	type BindableToken,
	ColorInput,
	FourSideInput,
	InlineStylesEditor,
	InspectorSection,
	LayerRows,
	LiveTextInput,
	MASONRY_SECTION_CLASS,
	MasonryItem,
	OpacityInput,
	PropInput,
	QuickNoteBar,
	SECTION_CARD_CLASS,
	SelectField,
	SizeBlock,
} from "./controls.tsx";
import {
	ALIGN_ITEMS,
	BLEND_MODE_ITEMS,
	BORDER_STYLE_ITEMS,
	DISPLAY_ITEMS,
	FLEX_WRAP_ITEMS,
	IMAGE_NODE_ID,
	type InspectorTab,
	JUSTIFY_ITEMS,
	OBJECT_FIT_ITEMS,
	OVERFLOW_ITEMS,
	POSITION_ITEMS,
	PRESET_ITEMS,
	SHADOW_PRESETS,
	TEXT_TRANSFORM_ITEMS,
	WEIGHT_ITEMS,
	WHITE_SPACE_ITEMS,
} from "./types.ts";

const CSS_DIMENSION_RE =
	/^(?:0|[+-]?(?:\d+\.?\d*|\.\d+)(?:px|rem|em|%|vw|vh|dvh|svh|lvh|ch|ex|vmin|vmax|cqi|cqw|cqh|pt|cm|mm|in)|(?:calc|clamp|min|max)\(.+\))$/i;
const CSS_NUMBER_RE = /^[+-]?(?:\d+\.?\d*|\.\d+)$/;
const CSS_GRADIENT_RE = /^(?:(?:repeating-)?(?:linear|radial|conic)-gradient|url)\(/i;
const CSS_SHADOW_RE =
	/\b(?:inset\s+)?[+-]?(?:0|\d+(?:\.\d+)?(?:px|rem|em))\s+[+-]?(?:0|\d+(?:\.\d+)?(?:px|rem|em))(?:\s+[+-]?(?:0|\d+(?:\.\d+)?(?:px|rem|em))){0,2}/i;
const CSS_SHADOW_COLOR_RE =
	/(?:#[0-9a-f]{3,8}\b|(?:rgb|rgba|hsl|hsla|oklch|oklab|lch|lab|hwb|color|color-mix)\(|\binset\b)/i;
const SHADOW_NAME_RE = /(?:^|[-_])(shadow|elevation)(?:$|[-_])/i;
const FONT_NAME_RE = /(?:^|[-_])(font|family|sans|serif|mono|display|heading|body|typeface)(?:$|[-_])/i;
const FONT_NON_FAMILY_RE = /(?:^|[-_])(weight|size|line|leading|tracking|spacing|style)(?:$|[-_])/i;
const FONT_GENERIC_RE =
	/\b(?:sans-serif|serif|monospace|system-ui|ui-sans-serif|ui-serif|ui-monospace|cursive|fantasy)\b/i;
const FONT_KEYWORD_EXCLUDE_RE = /^(?:normal|bold|bolder|lighter|italic|oblique|none|auto|inherit|initial|unset)$/i;

export interface DesignInspectorProps {
	inspectorTab: InspectorTab;
	onTabChange: (tab: InspectorTab) => void;
	activeFile?: string;
	activeFrame?: DesignFrameLayout;
	frameMenu?: ReactNode;
	activeParsed?: ParsedHtml;
	activeTokens: DesignToken[];
	activeModes?: DesignTokenMode[];
	activeModeId?: string;
	overriddenTokenNames?: ReadonlySet<string>;
	onModeChange?: (file: string, modeId: string) => void;
	selection?: DesignSelection;
	selectedNode?: HtmlNode;
	workspacePins: DesignPin[];
	onUpdateFrameMeta: (file: string, patch: Partial<DesignFrameLayout>) => void;
	onApplyFramePreset: (file: string, preset: DesignPreset) => void;
	onClearSelection: () => void;
	onAddQuickNote: (note: string, sendNow: boolean) => void;
	onLiveText: (file: string, nodeId: string, text: string) => void;
	onLiveStyle: (prop: string, value: string) => void;
	onCommitStyles: (styles: Record<string, string | null>) => void;
	onApplyPatch: (file: string, op: DesignPatchOp) => void;
	onImportTokens: (file: string, rawJson: string, filename: string) => { ok: boolean; error?: string };
	onExportTokens: (file: string, format?: "tokens" | "resolver") => void;
	onSelectLayerNode: (node: HtmlNode) => void;
	onFocusPin: (file: string, nodeId?: string) => void;
	onRemovePin: (id: string) => void;
	onClearPins: () => void;
	onSendAllPins: () => void;
}

export const DesignInspector = memo(function DesignInspector({
	inspectorTab,
	onTabChange,
	activeFile,
	activeFrame,
	frameMenu,
	activeParsed,
	activeTokens,
	activeModes,
	activeModeId,
	overriddenTokenNames,
	onModeChange,
	selection,
	selectedNode,
	workspacePins,
	onUpdateFrameMeta,
	onApplyFramePreset,
	onClearSelection,
	onAddQuickNote,
	onLiveText,
	onLiveStyle,
	onCommitStyles,
	onApplyPatch,
	onImportTokens,
	onExportTokens,
	onSelectLayerNode,
	onFocusPin,
	onRemovePin,
	onClearPins,
	onSendAllPins,
}: DesignInspectorProps) {
	const strip = useFileTabStrip(inspectorTab, true);
	const tokenInputRef = useRef<HTMLInputElement>(null);
	const [tokenImportError, setTokenImportError] = useState<string | undefined>(undefined);
	useEffect(() => {
		setTokenImportError(undefined);
	}, [activeFile]);
	const canEditTokens = Boolean(activeFile && activeFrame?.kind === "html");
	const openTokenPicker = () => {
		if (!canEditTokens) return;
		tokenInputRef.current?.click();
	};
	const isImageSelection = selection?.nodeId === IMAGE_NODE_ID;
	const selectedDynamic = Boolean(!isImageSelection && selection?.nodeId && (selection.nodeId.startsWith("dyn") || !selectedNode));
	const selectedIdAttr = selectedNode?.attrs.find((a) => a.name === "id")?.value ?? selection?.id ?? "";
	const selectedClass = selectedNode?.attrs.find((a) => a.name === "class")?.value ?? selection?.classes.join(" ") ?? "";
	const selectedSrc = selectedNode?.attrs.find((a) => a.name === "src")?.value ?? selection?.attrs?.src ?? "";
	const selectedAlt = selectedNode?.attrs.find((a) => a.name === "alt")?.value ?? selection?.attrs?.alt ?? "";
	const selectedHref = selectedNode?.attrs.find((a) => a.name === "href")?.value ?? selection?.attrs?.href ?? "";
	const selectedTarget = selectedNode?.attrs.find((a) => a.name === "target")?.value ?? selection?.attrs?.target ?? "";
	const selectedPlaceholder = selectedNode?.attrs.find((a) => a.name === "placeholder")?.value ?? selection?.attrs?.placeholder ?? "";
	const selectedType = selectedNode?.attrs.find((a) => a.name === "type")?.value ?? selection?.attrs?.type ?? "";
	const selectedInlineStyleRaw = selectedNode?.attrs.find((a) => a.name === "style")?.value ?? selection?.attrs?.style ?? "";
	const inlineStyleEntries = useMemo(() => parseInlineStyle(selectedInlineStyleRaw), [selectedInlineStyleRaw]);
	const inlineStyles = useMemo(() => {
		const map: Record<string, string> = {};
		for (const [k, v] of inlineStyleEntries) map[k] = v;
		return map;
	}, [inlineStyleEntries]);
	const styleVal = (prop: string, computed?: string): string => {
		const raw = inlineStyles[prop];
		if (raw && extractCssVarRef(raw)) return raw;
		return computed ?? "";
	};

	const bindableTokens = useMemo(() => {
		const color: BindableToken[] = [];
		const font: BindableToken[] = [];
		const dimension: BindableToken[] = [];
		const lineHeight: BindableToken[] = [];
		const shadow: BindableToken[] = [];
		const gradient: BindableToken[] = [];

		for (const tok of activeTokens) {
			const { value: resolved } = resolveCssTokenValue(activeTokens, tok.value);
			const val = (resolved || tok.value).trim();
			if (!val) continue;

			if (isCssColor(tok.value) || isCssColor(val)) {
				color.push({ name: tok.name, value: tok.value, resolvedValue: val, kind: "color" });
			} else if (CSS_GRADIENT_RE.test(val)) {
				gradient.push({ name: tok.name, value: tok.value, resolvedValue: val, kind: "other" });
			} else if (
				(SHADOW_NAME_RE.test(tok.name) && !CSS_DIMENSION_RE.test(val) && !CSS_NUMBER_RE.test(val) && val.toLowerCase() !== "none") ||
				(CSS_SHADOW_RE.test(val) && CSS_SHADOW_COLOR_RE.test(val))
			) {
				shadow.push({ name: tok.name, value: tok.value, resolvedValue: val, kind: "shadow" });
			} else if (CSS_DIMENSION_RE.test(val)) {
				const item: BindableToken = { name: tok.name, value: tok.value, resolvedValue: val, kind: "dimension" };
				dimension.push(item);
				lineHeight.push(item);
			} else if (CSS_NUMBER_RE.test(val)) {
				lineHeight.push({ name: tok.name, value: tok.value, resolvedValue: val, kind: "dimension" });
			} else if (
				!FONT_KEYWORD_EXCLUDE_RE.test(val) &&
				(FONT_GENERIC_RE.test(val) ||
					(FONT_NAME_RE.test(tok.name) && !FONT_NON_FAMILY_RE.test(tok.name)) ||
					(val.includes(",") && /^['"]?[A-Za-z]/.test(val)))
			) {
				font.push({ name: tok.name, value: tok.value, resolvedValue: val, kind: "font" });
			}
		}

		return { color, font, dimension, lineHeight, shadow, gradient };
	}, [activeTokens]);

	const currentMode = activeModes?.find((m) => m.id === activeModeId) ?? activeModes?.[0];
	const isNonDefaultMode = Boolean(currentMode && currentMode.id !== "default");

	return (
		<div data-slot="design-inspector" className="@container/inspector flex min-h-0 flex-1 flex-col bg-background text-sm">
			<div className="flex-none border-b border-line-soft pt-1 @[256px]/inspector:px-2">
				<ScrollArea className="flex min-w-0 flex-col *:data-[slot=scroll-area-viewport]:scroll-fade-x">
					<ScrollContent className="min-w-fit pb-1.5">
						<Tabs value={inspectorTab} onValueChange={(v) => onTabChange(v as InspectorTab)} className="min-w-fit">
							<TabsList ref={strip} variant="line" className="w-full justify-start @sm/inspector:w-fit @max-[256px]/inspector:*:px-1">
								<TabsTrigger value="style" className="text-xs">
									<SlidersHorizontalIcon className="hidden size-3.5 @xs/inspector:block" />
									Style
								</TabsTrigger>
								<TabsTrigger value="layers" className="text-xs">
									<LayersIcon className="hidden size-3.5 @xs/inspector:block" />
									Layers
								</TabsTrigger>
								<TabsTrigger value="tokens" className="text-xs">
									<PaletteIcon className="hidden size-3.5 @xs/inspector:block" />
									Tokens
								</TabsTrigger>
								<TabsTrigger value="notes" className="gap-0.5 text-xs">
									Notes
									{workspacePins.length ? <Badge variant="secondary" className="h-4 px-1 text-[10px]">{workspacePins.length}</Badge> : null}
								</TabsTrigger>
							</TabsList>
						</Tabs>
					</ScrollContent>
				</ScrollArea>
			</div>

			<ScrollArea key={inspectorTab} className="flex min-h-0 flex-1 flex-col *:data-[slot=scroll-area-viewport]:relative">
				<ScrollContent className="flex flex-col gap-2.5 p-2.5 @sm/inspector:p-3">
					{inspectorTab === "style" ? (
						<>
							{/* Focused Frame Properties (collapses to 1-line summary when an element is selected) */}
							{activeFrame ? (
								<InspectorSection
									key={`frame:${activeFrame.file}:${selection ? "sel" : "none"}`}
									title="Frame"
									summary={`${activeFrame.label || activeFrame.file} · ${Math.round(activeFrame.width)}×${Math.round(activeFrame.height)}`}
									defaultOpen={!selection}
									className="border-b border-line-soft pb-2"
								>
									<div className="flex items-center justify-between gap-1.5">
										<span className="min-w-0 flex-1 font-mono text-xs wrap-anywhere text-muted-foreground">{activeFrame.file}</span>
										<Badge variant="outline" className="shrink-0 text-[10px] uppercase">{activeFrame.kind}</Badge>
										{frameMenu}
									</div>
									<div className="grid grid-cols-1 items-end gap-2 @[240px]/sec:grid-cols-2 @md/sec:grid-cols-4">
										<PropInput
											label="Label"
											value={activeFrame.label ?? ""}
											placeholder={activeFrame.file}
											className={activeFrame.kind !== "html" ? "@[240px]/sec:col-span-2" : undefined}
											onCommit={(v) => onUpdateFrameMeta(activeFrame.file, { label: v || undefined })}
										/>
										{activeFrame.kind === "html" ? (
											<SelectField
												label="Size preset"
												items={PRESET_ITEMS}
												value={activeFrame.preset ?? "auto"}
												minWidth="min-w-52"
												onChange={(v) => v && onApplyFramePreset(activeFrame.file, v as DesignPreset)}
											/>
										) : null}
										<AffixInput
											prefix="W"
											label="Frame width"
											value={String(Math.round(activeFrame.width))}
											placeholder="794"
											onCommit={(v) => {
												const n = Number.parseInt(v, 10);
												if (Number.isFinite(n) && n >= 40) onUpdateFrameMeta(activeFrame.file, { width: Math.min(8000, n) });
											}}
										/>
										<AffixInput
											prefix="H"
											label="Frame height"
											value={String(Math.round(activeFrame.height))}
											placeholder="1123"
											onCommit={(v) => {
												const n = Number.parseInt(v, 10);
												if (Number.isFinite(n) && n >= 40) onUpdateFrameMeta(activeFrame.file, { height: Math.min(8000, n) });
											}}
										/>
									</div>
								</InspectorSection>
							) : null}

							{/* Selection Inspector: HTML element OR image frame */}
							{selection && isImageSelection ? (
								<div className="flex flex-col gap-2">
									<div className="flex items-center justify-between gap-2">
										<div className="flex min-w-0 items-center gap-1.5">
											<Badge variant="secondary" className="shrink-0 font-mono text-xs">image</Badge>
											<span className="truncate font-mono text-xs text-muted-foreground">{selection.file}</span>
										</div>
										<Button variant="ghost" size="icon-xs" aria-label="Clear selection" onClick={onClearSelection}>
											<XIcon />
										</Button>
									</div>
									<QuickNoteBar
										placeholder="Note about this image…"
										onAdd={onAddQuickNote}
									/>
								</div>
							) : selection && selection.nodeId ? (
								(() => {
									const st = selection.styles ?? {};
									const isFlex = st.display === "flex" || st.display === "inline-flex";
									const isGrid = st.display === "grid" || st.display === "inline-grid";
									const isPositioned = Boolean(st.position && st.position !== "static");
									const hasEffects = Boolean(st.boxShadow || st.textShadow || st.filter || st.backdropFilter || st.transform);
									const isItalic = st.fontStyle === "italic" || st.fontStyle === "oblique";
									const hasUnderline = Boolean(st.textDecoration?.includes("underline"));
									const hasStrike = Boolean(st.textDecoration?.includes("line-through"));
									const textStyleValues: string[] = [];
									if (isItalic) textStyleValues.push("italic");
									if (hasUnderline) textStyleValues.push("underline");
									if (hasStrike) textStyleValues.push("line-through");
									const alignVal = ["left", "center", "right", "justify"].includes(st.textAlign ?? "")
										? st.textAlign!
										: st.textAlign === "start"
											? "left"
											: st.textAlign === "end"
												? "right"
												: "left";
									const flexDirVal = ["row", "column", "row-reverse", "column-reverse"].includes(st.flexDirection ?? "")
										? st.flexDirection!
										: "row";
									const matchedShadow = !st.boxShadow
										? "none"
										: (SHADOW_PRESETS.find((p) => p.value === st.boxShadow)?.value ?? "");
									return (
										<>
											<div className="flex flex-col gap-2 border-b border-line-soft pb-2.5">
												<div className="flex flex-col gap-1">
													<div className="flex flex-wrap items-center justify-between gap-x-2 gap-y-1">
														<div className="flex min-w-0 items-center gap-1.5">
															<Badge variant="secondary" className="shrink-0 font-mono text-xs">&lt;{selection.tag}&gt;</Badge>
															{selectedDynamic ? <Badge variant="outline" className="shrink-0 text-[10px]">JS</Badge> : null}
															{selection.lines ? <span className="shrink-0 font-mono text-xs text-muted-foreground">L{selection.lines.start}–{selection.lines.end}</span> : null}
														</div>
														<div className="ml-auto flex shrink-0 items-center gap-0.5">
															{!selectedDynamic ? (
																<>
																	<HoverTooltip>
																		<TooltipTrigger render={<Button variant="ghost" size="icon-xs" aria-label="Move element up" onClick={() => onApplyPatch(selection.file, { op: "move", nodeId: selection.nodeId!, direction: "up" })} />}><ArrowUpIcon /></TooltipTrigger>
																		<TooltipContent>Move earlier</TooltipContent>
																	</HoverTooltip>
																	<HoverTooltip>
																		<TooltipTrigger render={<Button variant="ghost" size="icon-xs" aria-label="Move element down" onClick={() => onApplyPatch(selection.file, { op: "move", nodeId: selection.nodeId!, direction: "down" })} />}><ArrowDownIcon /></TooltipTrigger>
																		<TooltipContent>Move later</TooltipContent>
																	</HoverTooltip>
																	<HoverTooltip>
																		<TooltipTrigger render={<Button variant="ghost" size="icon-xs" aria-label="Duplicate element" onClick={() => onApplyPatch(selection.file, { op: "duplicate", nodeId: selection.nodeId! })} />}><CopyIcon /></TooltipTrigger>
																		<TooltipContent>Duplicate</TooltipContent>
																	</HoverTooltip>
																	<HoverTooltip>
																		<TooltipTrigger render={<Button variant="ghost" size="icon-xs" aria-label="Delete element" className="text-destructive" onClick={() => onApplyPatch(selection.file, { op: "delete", nodeId: selection.nodeId! })} />}><Trash2Icon /></TooltipTrigger>
																		<TooltipContent>Delete element</TooltipContent>
																	</HoverTooltip>
																</>
															) : null}
															<HoverTooltip>
																<TooltipTrigger render={<Button variant="ghost" size="icon-xs" aria-label="Clear selection" onClick={onClearSelection} />}><XIcon /></TooltipTrigger>
																<TooltipContent>Clear selection</TooltipContent>
															</HoverTooltip>
														</div>
													</div>
													<p className="select-text font-mono text-xs wrap-anywhere text-muted-foreground">
														{selection.selector}
													</p>
												</div>

												<QuickNoteBar
													placeholder="What should change?"
													onAdd={onAddQuickNote}
												/>
											</div>

											{selectedDynamic ? (
												<p className="text-xs leading-relaxed text-muted-foreground">
													This element is rendered by JavaScript. Pin a note above or ask the agent in chat to change it in source.
												</p>
											) : (
												<div className="grid grid-cols-1 items-start divide-y divide-line-soft @xl/inspector:-mb-2.5 @xl/inspector:auto-rows-[2px] @xl/inspector:grid-cols-2 @xl/inspector:gap-x-2.5 @xl/inspector:gap-y-0 @xl/inspector:divide-y-0 @4xl/inspector:grid-cols-3">
													{/* Content & Attributes */}
													<MasonryItem gap={10} className={MASONRY_SECTION_CLASS}>
														<InspectorSection title="Content & Attributes" defaultOpen className={SECTION_CARD_CLASS}>
														{selectedNode && !selectedNode.void && !selectedNode.selfClosing && selectedNode.children.length === 0 ? (
															<LiveTextInput
																nodeId={`${selection.file}:${selection.nodeId}`}
																value={selection.text ?? ""}
																onLive={(text) => onLiveText(selection.file, selection.nodeId!, text)}
																onCommit={(text) => onApplyPatch(selection.file, { op: "setText", nodeId: selection.nodeId!, text })}
															/>
														) : null}

														<div className="grid grid-cols-2 gap-2">
															<AffixInput
																prefix="#"
																label="ID"
																value={selectedIdAttr}
																placeholder="hero"
																onCommit={(v) => onApplyPatch(selection.file, { op: "setAttr", nodeId: selection.nodeId!, name: "id", value: v || null })}
															/>
															<AffixInput
																prefix="."
																label="Classes"
																value={selectedClass}
																placeholder="title bold"
																onCommit={(v) => onApplyPatch(selection.file, { op: "setAttr", nodeId: selection.nodeId!, name: "class", value: v || null })}
															/>
														</div>

														{selection.tag === "img" ? (
															<div className="flex flex-col gap-2">
																<PropInput
																	label="Image src"
																	value={selectedSrc}
																	placeholder="./photo.png"
																	onCommit={(v) => onApplyPatch(selection.file, { op: "setAttr", nodeId: selection.nodeId!, name: "src", value: v || null })}
																/>
																<div className="grid grid-cols-1 items-end gap-2 @[240px]/sec:grid-cols-2">
																	<PropInput
																		label="Alt text"
																		value={selectedAlt}
																		placeholder="Description"
																		onCommit={(v) => onApplyPatch(selection.file, { op: "setAttr", nodeId: selection.nodeId!, name: "alt", value: v || null })}
																	/>
																	<SelectField
																		label="Object fit"
																		items={OBJECT_FIT_ITEMS}
																		value={st.objectFit ?? ""}
																		onChange={(v) => onCommitStyles({ "object-fit": v || null })}
																	/>
																</div>
															</div>
														) : null}

														{selection.tag === "a" ? (
															<div className="grid grid-cols-1 items-end gap-2 @[240px]/sec:grid-cols-2">
																<PropInput
																	label="Link href"
																	value={selectedHref}
																	placeholder="https://…"
																	onCommit={(v) => onApplyPatch(selection.file, { op: "setAttr", nodeId: selection.nodeId!, name: "href", value: v || null })}
																/>
																<PropInput
																	label="Target"
																	value={selectedTarget}
																	placeholder="_blank"
																	onCommit={(v) => onApplyPatch(selection.file, { op: "setAttr", nodeId: selection.nodeId!, name: "target", value: v || null })}
																/>
															</div>
														) : null}

														{selection.tag === "input" || selection.tag === "textarea" ? (
															<div className="grid grid-cols-1 items-end gap-2 @[240px]/sec:grid-cols-2">
																<PropInput
																	label="Placeholder"
																	value={selectedPlaceholder}
																	placeholder="Enter text…"
																	onCommit={(v) => onApplyPatch(selection.file, { op: "setAttr", nodeId: selection.nodeId!, name: "placeholder", value: v || null })}
																/>
																{selection.tag === "input" ? (
																	<PropInput
																		label="Type"
																		value={selectedType}
																		placeholder="text"
																		onCommit={(v) => onApplyPatch(selection.file, { op: "setAttr", nodeId: selection.nodeId!, name: "type", value: v || null })}
																	/>
																) : null}
															</div>
														) : null}
														</InspectorSection>
													</MasonryItem>

													{/* Layout & Spacing */}
													<MasonryItem gap={10} className={MASONRY_SECTION_CLASS}>
														<InspectorSection title="Layout & Spacing" defaultOpen className={SECTION_CARD_CLASS}>
														<div className="grid grid-cols-2 items-end gap-2">
															<SelectField
																label="Display"
																items={DISPLAY_ITEMS}
																value={st.display ?? ""}
																onChange={(v) => onCommitStyles({ display: v || null })}
															/>
															<SelectField
																label="Overflow"
																items={OVERFLOW_ITEMS}
																value={st.overflow ?? ""}
																onChange={(v) => onCommitStyles({ overflow: v || null })}
															/>
														</div>

														{isFlex ? (
															<div className="flex flex-col gap-2 rounded-md border border-line-soft bg-muted/25 p-2">
																<div className="flex flex-col gap-1">
																	<Label className="text-xs font-normal text-muted-foreground">Direction</Label>
																	<ToggleGroup
																		variant="outline"
																		size="sm"
																		spacing={0}
																		aria-label="Flex direction"
																		className="w-full"
																		value={[flexDirVal]}
																		onValueChange={(v) => {
																			const next = v[0];
																			if (!next) return;
																			onLiveStyle("flex-direction", next);
																			onCommitStyles({ "flex-direction": next });
																		}}
																	>
																		<ToggleGroupItem value="row" className="min-w-0 flex-1 text-xs group-data-[spacing=0]/toggle-group:px-1">Row</ToggleGroupItem>
																		<ToggleGroupItem value="column" className="min-w-0 flex-1 text-xs group-data-[spacing=0]/toggle-group:px-1">Col</ToggleGroupItem>
																		<ToggleGroupItem value="row-reverse" className="min-w-0 flex-1 text-xs group-data-[spacing=0]/toggle-group:px-1">Row ←</ToggleGroupItem>
																		<ToggleGroupItem value="column-reverse" className="min-w-0 flex-1 text-xs group-data-[spacing=0]/toggle-group:px-1">Col ↑</ToggleGroupItem>
																	</ToggleGroup>
																</div>
																<div className="grid grid-cols-2 items-end gap-2 @sm/sec:grid-cols-4">
																	<SelectField
																		label="Justify"
																		items={JUSTIFY_ITEMS}
																		value={st.justifyContent ?? ""}
																		onChange={(v) => onCommitStyles({ "justify-content": v || null })}
																	/>
																	<SelectField
																		label="Align"
																		items={ALIGN_ITEMS}
																		value={st.alignItems ?? ""}
																		onChange={(v) => onCommitStyles({ "align-items": v || null })}
																	/>
																	<SelectField
																		label="Wrap"
																		items={FLEX_WRAP_ITEMS}
																		value={st.flexWrap ?? ""}
																		onChange={(v) => onCommitStyles({ "flex-wrap": v || null })}
																	/>
																	<PropInput
																		label="Gap"
																		value={styleVal("gap", st.gap === "normal" ? "" : st.gap)}
																		placeholder="12px"
																		tokens={bindableTokens.dimension}
																		onLive={(v) => onLiveStyle("gap", v)}
																		onCommit={(v) => onCommitStyles({ gap: v || null })}
																	/>
																</div>
															</div>
														) : null}

														{isGrid ? (
															<div className="flex flex-col gap-2 rounded-md border border-line-soft bg-muted/25 p-2">
																<div className="grid grid-cols-1 gap-2 @[240px]/sec:grid-cols-2">
																	<PropInput
																		label="Grid columns"
																		value={st.gridTemplateColumns ?? ""}
																		placeholder="repeat(3, 1fr)"
																		onLive={(v) => onLiveStyle("grid-template-columns", v)}
																		onCommit={(v) => onCommitStyles({ "grid-template-columns": v || null })}
																	/>
																	<PropInput
																		label="Grid rows"
																		value={st.gridTemplateRows ?? ""}
																		placeholder="auto"
																		onLive={(v) => onLiveStyle("grid-template-rows", v)}
																		onCommit={(v) => onCommitStyles({ "grid-template-rows": v || null })}
																	/>
																</div>
																<div className="grid grid-cols-2 items-end gap-2">
																	<PropInput
																		label="Gap"
																		value={styleVal("gap", st.gap === "normal" ? "" : st.gap)}
																		placeholder="12px"
																		tokens={bindableTokens.dimension}
																		onLive={(v) => onLiveStyle("gap", v)}
																		onCommit={(v) => onCommitStyles({ gap: v || null })}
																	/>
																	<SelectField
																		label="Align"
																		items={ALIGN_ITEMS}
																		value={st.alignItems ?? ""}
																		onChange={(v) => onCommitStyles({ "align-items": v || null })}
																	/>
																</div>
															</div>
														) : null}

														<SizeBlock
															key={`size:${selection.file}:${selection.nodeId}`}
															width={st.width ?? ""}
															height={st.height ?? ""}
															minWidth={st.minWidth === "0px" || st.minWidth === "auto" ? "" : (st.minWidth ?? "")}
															maxWidth={st.maxWidth === "none" ? "" : (st.maxWidth ?? "")}
															minHeight={st.minHeight === "0px" || st.minHeight === "auto" ? "" : (st.minHeight ?? "")}
															maxHeight={st.maxHeight === "none" ? "" : (st.maxHeight ?? "")}
															aspectRatio={st.aspectRatio === "auto" ? "" : (st.aspectRatio ?? "")}
															onLive={onLiveStyle}
															onCommit={onCommitStyles}
														/>

														<div className="grid grid-cols-1 gap-2 @[240px]/sec:grid-cols-2">
															<FourSideInput
																label="Padding"
																shorthand={styleVal("padding", st.padding)}
																placeholder="0px"
																tokens={bindableTokens.dimension}
																sides={[
																	{ key: "padding-top", prefix: "T", short: "Top", value: styleVal("padding-top", st.paddingTop) },
																	{ key: "padding-right", prefix: "R", short: "Right", value: styleVal("padding-right", st.paddingRight) },
																	{ key: "padding-bottom", prefix: "B", short: "Bottom", value: styleVal("padding-bottom", st.paddingBottom) },
																	{ key: "padding-left", prefix: "L", short: "Left", value: styleVal("padding-left", st.paddingLeft) },
																]}
																onLive={onLiveStyle}
																onCommit={onCommitStyles}
															/>

															<FourSideInput
																label="Margin"
																shorthand={styleVal("margin", st.margin)}
																placeholder="0px"
																tokens={bindableTokens.dimension}
																sides={[
																	{ key: "margin-top", prefix: "T", short: "Top", value: styleVal("margin-top", st.marginTop) },
																	{ key: "margin-right", prefix: "R", short: "Right", value: styleVal("margin-right", st.marginRight) },
																	{ key: "margin-bottom", prefix: "B", short: "Bottom", value: styleVal("margin-bottom", st.marginBottom) },
																	{ key: "margin-left", prefix: "L", short: "Left", value: styleVal("margin-left", st.marginLeft) },
																]}
																onLive={onLiveStyle}
																onCommit={onCommitStyles}
															/>
														</div>

														{!isFlex && !isGrid ? (
															<div className="grid grid-cols-1 gap-2 @[240px]/sec:grid-cols-2">
																<AffixInput
																	prefix="Gap"
																	label="Gap"
																	value={styleVal("gap", st.gap === "normal" ? "" : st.gap)}
																	placeholder="0px"
																	tokens={bindableTokens.dimension}
																	onLive={(v) => onLiveStyle("gap", v)}
																	onCommit={(v) => onCommitStyles({ gap: v || null })}
																/>
															</div>
														) : null}
														</InspectorSection>
													</MasonryItem>

													{/* Typography */}
													<MasonryItem gap={10} className={MASONRY_SECTION_CLASS}>
														<InspectorSection title="Typography" defaultOpen className={SECTION_CARD_CLASS}>
														<div className="grid grid-cols-1 items-end gap-2 @xs/sec:grid-cols-2">
															<PropInput
																label="Font family"
																value={styleVal("font-family", st.fontFamily)}
																placeholder="Inter, system-ui, sans-serif"
																tokens={bindableTokens.font}
																onLive={(v) => onLiveStyle("font-family", v)}
																onCommit={(v) => onCommitStyles({ "font-family": v || null })}
															/>
															<ColorInput
																label="Text color"
																value={styleVal("color", st.color)}
																swatchValue={st.color || undefined}
																tokens={bindableTokens.color}
																onLive={(v) => onLiveStyle("color", v)}
																onCommit={(v) => onCommitStyles({ color: v || null })}
															/>
														</div>
														<div className="grid grid-cols-2 items-end gap-2 @sm/sec:grid-cols-4">
															<PropInput
																label="Size"
																value={styleVal("font-size", st.fontSize)}
																placeholder="16px"
																tokens={bindableTokens.dimension}
																onLive={(v) => onLiveStyle("font-size", v)}
																onCommit={(v) => onCommitStyles({ "font-size": v || null })}
															/>
															<SelectField
																label="Weight"
																items={WEIGHT_ITEMS}
																value={st.fontWeight ?? ""}
																onChange={(v) => onCommitStyles({ "font-weight": v || null })}
															/>
															<PropInput
																label="Line"
																value={styleVal("line-height", st.lineHeight)}
																placeholder="1.4"
																tokens={bindableTokens.lineHeight}
																onLive={(v) => onLiveStyle("line-height", v)}
																onCommit={(v) => onCommitStyles({ "line-height": v || null })}
															/>
															<PropInput
																label="Tracking"
																value={styleVal("letter-spacing", st.letterSpacing === "normal" ? "" : st.letterSpacing)}
																placeholder="0px"
																tokens={bindableTokens.dimension}
																onLive={(v) => onLiveStyle("letter-spacing", v)}
																onCommit={(v) => onCommitStyles({ "letter-spacing": v || null })}
															/>
														</div>
														<div className="grid grid-cols-1 items-end gap-2 @[240px]/sec:grid-cols-2 @sm/sec:grid-cols-4">
															<div className="flex min-w-0 flex-col gap-1">
																<Label className="text-xs font-normal text-muted-foreground">Align</Label>
																<ToggleGroup
																	variant="outline"
																	size="sm"
																	spacing={0}
																	aria-label="Text align"
																	className="w-full"
																	value={[alignVal]}
																	onValueChange={(v) => {
																		const next = v[0];
																		if (!next) return;
																		onLiveStyle("text-align", next);
																		onCommitStyles({ "text-align": next });
																	}}
																>
																	<ToggleGroupItem value="left" aria-label="Align left" className="min-w-0 flex-1 group-data-[spacing=0]/toggle-group:px-0"><AlignLeftIcon /></ToggleGroupItem>
																	<ToggleGroupItem value="center" aria-label="Align center" className="min-w-0 flex-1 group-data-[spacing=0]/toggle-group:px-0"><AlignCenterIcon /></ToggleGroupItem>
																	<ToggleGroupItem value="right" aria-label="Align right" className="min-w-0 flex-1 group-data-[spacing=0]/toggle-group:px-0"><AlignRightIcon /></ToggleGroupItem>
																	<ToggleGroupItem value="justify" aria-label="Justify" className="min-w-0 flex-1 group-data-[spacing=0]/toggle-group:px-0"><AlignJustifyIcon /></ToggleGroupItem>
																</ToggleGroup>
															</div>
															<div className="flex min-w-0 flex-col gap-1">
																<Label className="text-xs font-normal text-muted-foreground">Style</Label>
																<ToggleGroup
																	multiple
																	variant="outline"
																	size="sm"
																	spacing={0}
																	aria-label="Text style"
																	className="w-full"
																	value={textStyleValues}
																	onValueChange={(next) => {
																		const set = new Set(next);
																		const nextItalic = set.has("italic");
																		const nextUnder = set.has("underline");
																		const nextStrike = set.has("line-through");
																		const patch: Record<string, string | null> = {};
																		if (nextItalic !== isItalic) {
																			const v = nextItalic ? "italic" : "normal";
																			onLiveStyle("font-style", v);
																			patch["font-style"] = v;
																		}
																		if (nextUnder !== hasUnderline || nextStrike !== hasStrike) {
																			const dec = [nextUnder && "underline", nextStrike && "line-through"].filter(Boolean).join(" ") || "none";
																			onLiveStyle("text-decoration", dec);
																			patch["text-decoration"] = dec;
																		}
																		if (Object.keys(patch).length) onCommitStyles(patch);
																	}}
																>
																	<ToggleGroupItem value="italic" aria-label="Italic" className="min-w-0 flex-1 group-data-[spacing=0]/toggle-group:px-0"><ItalicIcon /></ToggleGroupItem>
																	<ToggleGroupItem value="underline" aria-label="Underline" className="min-w-0 flex-1 group-data-[spacing=0]/toggle-group:px-0"><UnderlineIcon /></ToggleGroupItem>
																	<ToggleGroupItem value="line-through" aria-label="Strikethrough" className="min-w-0 flex-1 group-data-[spacing=0]/toggle-group:px-0"><StrikethroughIcon /></ToggleGroupItem>
																</ToggleGroup>
															</div>
															<SelectField
																label="Transform"
																items={TEXT_TRANSFORM_ITEMS}
																value={st.textTransform ?? "none"}
																onChange={(v) => onCommitStyles({ "text-transform": v === "none" ? null : v })}
															/>
															<SelectField
																label="White space"
																items={WHITE_SPACE_ITEMS}
																value={st.whiteSpace ?? ""}
																onChange={(v) => onCommitStyles({ "white-space": v || null })}
															/>
														</div>
														</InspectorSection>
													</MasonryItem>

													{/* Fill & Background */}
													<MasonryItem gap={10} className={MASONRY_SECTION_CLASS}>
														<InspectorSection title="Fill & Background" defaultOpen className={SECTION_CARD_CLASS}>
														<div className="grid grid-cols-1 items-end gap-2 @[240px]/sec:grid-cols-2 @xl/sec:grid-cols-3">
															<ColorInput
																label="Background"
																value={styleVal("background-color", st.backgroundColor)}
																swatchValue={st.backgroundColor || undefined}
																clearable
																tokens={bindableTokens.color}
																className="@[240px]/sec:col-span-2 @xl/sec:col-span-1"
																onLive={(v) => onLiveStyle("background-color", v)}
																onCommit={(v) => onCommitStyles({ "background-color": v || null })}
															/>
															<OpacityInput
																value={st.opacity ?? "1"}
																onLive={(v) => onLiveStyle("opacity", v)}
																onCommit={(v) => onCommitStyles({ opacity: v === "1" ? null : v })}
															/>
															<SelectField
																label="Blend mode"
																items={BLEND_MODE_ITEMS}
																value={st.mixBlendMode ?? "normal"}
																onChange={(v) => onCommitStyles({ "mix-blend-mode": v === "normal" ? null : v })}
															/>
														</div>
														<PropInput
															label="Gradient / Image"
															value={styleVal("background-image", st.backgroundImage)}
															placeholder="linear-gradient(135deg, #111, #333)"
															tokens={bindableTokens.gradient}
															onLive={(v) => onLiveStyle("background-image", v)}
															onCommit={(v) => onCommitStyles({ "background-image": v || null })}
														/>
														</InspectorSection>
													</MasonryItem>

													{/* Border & Radius */}
													<MasonryItem gap={10} className={MASONRY_SECTION_CLASS}>
														<InspectorSection title="Border & Radius" defaultOpen className={SECTION_CARD_CLASS}>
														<div className="grid grid-cols-2 items-end gap-2 @md/sec:grid-cols-4">
															<PropInput
																label="Width"
																value={styleVal("border-width", st.borderWidth ?? "0px")}
																placeholder="1px"
																tokens={bindableTokens.dimension}
																onLive={(v) => {
																	onLiveStyle("border-width", v);
																	if (v && v !== "0" && v !== "0px" && (!st.borderStyle || st.borderStyle === "none")) {
																		onLiveStyle("border-style", "solid");
																	}
																}}
																onCommit={(v) => {
																	const patch: Record<string, string | null> = { "border-width": v || null };
																	if (v && v !== "0" && v !== "0px" && (!st.borderStyle || st.borderStyle === "none")) {
																		patch["border-style"] = "solid";
																	}
																	onCommitStyles(patch);
																}}
															/>
															<SelectField
																label="Style"
																items={BORDER_STYLE_ITEMS}
																value={st.borderStyle ?? "none"}
																onChange={(v) => {
																	const patch: Record<string, string | null> = { "border-style": v === "none" ? "none" : v };
																	if (v !== "none" && (!st.borderWidth || st.borderWidth === "0px")) {
																		patch["border-width"] = "1px";
																	}
																	onCommitStyles(patch);
																}}
															/>
															<ColorInput
																label="Color"
																value={styleVal("border-color", st.borderColor)}
																swatchValue={st.borderColor || undefined}
																tokens={bindableTokens.color}
																className="col-span-2 @md/sec:col-span-1"
																onLive={(v) => onLiveStyle("border-color", v)}
																onCommit={(v) => onCommitStyles({ "border-color": v || null })}
															/>
															<FourSideInput
																label="Radius"
																shorthand={styleVal("border-radius", st.borderRadius)}
																placeholder="8px"
																tokens={bindableTokens.dimension}
																className="col-span-2 @md/sec:col-span-1"
																sides={[
																	{ key: "border-top-left-radius", prefix: "TL", short: "Top-Left", value: styleVal("border-top-left-radius", st.borderTopLeftRadius) },
																	{ key: "border-top-right-radius", prefix: "TR", short: "Top-Right", value: styleVal("border-top-right-radius", st.borderTopRightRadius) },
																	{ key: "border-bottom-right-radius", prefix: "BR", short: "Bottom-Right", value: styleVal("border-bottom-right-radius", st.borderBottomRightRadius) },
																	{ key: "border-bottom-left-radius", prefix: "BL", short: "Bottom-Left", value: styleVal("border-bottom-left-radius", st.borderBottomLeftRadius) },
																]}
																onLive={onLiveStyle}
																onCommit={onCommitStyles}
															/>
														</div>
														</InspectorSection>
													</MasonryItem>

													{/* Effects & Transform */}
													<MasonryItem gap={10} className={MASONRY_SECTION_CLASS}>
														<InspectorSection
															key={`fx:${selection.file}:${selection.nodeId}`}
															title="Effects & Transform"
															active={hasEffects}
															defaultOpen={hasEffects}
															className={SECTION_CARD_CLASS}
														>
														<div className="flex flex-col gap-1">
															<Label className="text-xs font-normal text-muted-foreground">Shadow presets</Label>
															<ToggleGroup
																variant="outline"
																size="sm"
																spacing={0}
																aria-label="Shadow presets"
																className="w-full"
																value={matchedShadow ? [matchedShadow] : []}
																onValueChange={(v) => {
																	const next = v[0];
																	if (!next) return;
																	onLiveStyle("box-shadow", next);
																	onCommitStyles({ "box-shadow": next === "none" ? null : next });
																}}
															>
																{SHADOW_PRESETS.map((preset) => (
																	<ToggleGroupItem
																		key={preset.label}
																		value={preset.value}
																		className="min-w-0 flex-1 text-xs group-data-[spacing=0]/toggle-group:px-1"
																	>
																		{preset.label}
																	</ToggleGroupItem>
																))}
															</ToggleGroup>
														</div>
														<div className="grid grid-cols-1 gap-2 @xs/sec:grid-cols-2">
															<PropInput
																label="Box shadow"
																value={styleVal("box-shadow", st.boxShadow)}
																placeholder="0 8px 24px rgba(0,0,0,0.12)"
																tokens={bindableTokens.shadow}
																onLive={(v) => onLiveStyle("box-shadow", v)}
																onCommit={(v) => onCommitStyles({ "box-shadow": v || null })}
															/>
															<PropInput
																label="Text shadow"
																value={st.textShadow ?? ""}
																placeholder="0 2px 6px rgba(0,0,0,0.2)"
																onLive={(v) => onLiveStyle("text-shadow", v)}
																onCommit={(v) => onCommitStyles({ "text-shadow": v || null })}
															/>
														</div>
														<div className="grid grid-cols-2 items-end gap-2">
															<PropInput
																label="Filter"
																value={st.filter ?? ""}
																placeholder="blur(4px)"
																onLive={(v) => onLiveStyle("filter", v)}
																onCommit={(v) => onCommitStyles({ filter: v || null })}
															/>
															<PropInput
																label="Backdrop"
																value={st.backdropFilter ?? ""}
																placeholder="blur(12px)"
																onLive={(v) => onLiveStyle("backdrop-filter", v)}
																onCommit={(v) => onCommitStyles({ "backdrop-filter": v || null })}
															/>
														</div>
														<PropInput
															label="Transform"
															value={st.transform ?? ""}
															placeholder="rotate(-2deg) scale(1.02)"
															onLive={(v) => onLiveStyle("transform", v)}
															onCommit={(v) => onCommitStyles({ transform: v || null })}
														/>
														</InspectorSection>
													</MasonryItem>

													{/* Position */}
													<MasonryItem gap={10} className={MASONRY_SECTION_CLASS}>
														<InspectorSection
															key={`pos:${selection.file}:${selection.nodeId}`}
															title="Position"
															active={isPositioned}
															defaultOpen={isPositioned}
															className={SECTION_CARD_CLASS}
														>
														<div className="grid grid-cols-2 items-end gap-2">
															<SelectField
																label="Position"
																items={POSITION_ITEMS}
																value={st.position ?? "static"}
																onChange={(v) => onCommitStyles({ position: v === "static" ? null : v })}
															/>
															<AffixInput
																prefix="Z"
																label="Z-index"
																value={st.zIndex === "auto" ? "" : (st.zIndex ?? "")}
																placeholder="auto"
																onLive={(v) => onLiveStyle("z-index", v)}
																onCommit={(v) => onCommitStyles({ "z-index": v || null })}
															/>
														</div>
														<div className="grid grid-cols-2 gap-2 @xs/sec:grid-cols-4">
															<AffixInput
																prefix="T"
																label="Top"
																value={st.top === "auto" ? "" : (st.top ?? "")}
																placeholder="auto"
																onLive={(v) => onLiveStyle("top", v)}
																onCommit={(v) => onCommitStyles({ top: v || null })}
															/>
															<AffixInput
																prefix="R"
																label="Right"
																value={st.right === "auto" ? "" : (st.right ?? "")}
																placeholder="auto"
																onLive={(v) => onLiveStyle("right", v)}
																onCommit={(v) => onCommitStyles({ right: v || null })}
															/>
															<AffixInput
																prefix="B"
																label="Bottom"
																value={st.bottom === "auto" ? "" : (st.bottom ?? "")}
																placeholder="auto"
																onLive={(v) => onLiveStyle("bottom", v)}
																onCommit={(v) => onCommitStyles({ bottom: v || null })}
															/>
															<AffixInput
																prefix="L"
																label="Left"
																value={st.left === "auto" ? "" : (st.left ?? "")}
																placeholder="auto"
																onLive={(v) => onLiveStyle("left", v)}
																onCommit={(v) => onCommitStyles({ left: v || null })}
															/>
														</div>
														</InspectorSection>
													</MasonryItem>

													{/* Custom Inline CSS (any arbitrary CSS property) */}
													<MasonryItem gap={10} className={MASONRY_SECTION_CLASS}>
														<InspectorSection
															title="Custom CSS"
															badge={inlineStyleEntries.length || undefined}
															defaultOpen={false}
															className={SECTION_CARD_CLASS}
														>
															<InlineStylesEditor
																entries={inlineStyleEntries}
																onLive={onLiveStyle}
																onCommit={onCommitStyles}
																onClearAll={() => {
																	const clearMap: Record<string, string | null> = {};
																	for (const [k] of inlineStyleEntries) {
																		onLiveStyle(k, "");
																		clearMap[k] = null;
																	}
																	onCommitStyles(clearMap);
																}}
															/>
														</InspectorSection>
													</MasonryItem>
												</div>
											)}
										</>
									);
								})()
							) : (
								<Empty className="py-8">
									<EmptyHeader>
										<EmptyMedia variant="icon"><MousePointer2Icon /></EmptyMedia>
										<EmptyTitle>No element selected</EmptyTitle>
										<EmptyDescription>Click any element on an HTML artboard or click an image frame to inspect, edit, or pin feedback.</EmptyDescription>
									</EmptyHeader>
								</Empty>
							)}
						</>
					) : inspectorTab === "layers" ? (
						activeParsed?.roots.length ? (
							<div className="flex max-w-xl flex-col gap-0.5">
								<span className="font-mono text-xs wrap-anywhere text-muted-foreground">{activeFile}</span>
								<LayerRows
									nodes={activeParsed.roots}
									depth={0}
									selectedId={activeFile && selection?.file === activeFile ? selection.nodeId : undefined}
									onPick={onSelectLayerNode}
								/>
							</div>
						) : (
							<Empty className="py-10">
								<EmptyHeader>
									<EmptyMedia variant="icon"><LayersIcon /></EmptyMedia>
									<EmptyTitle>No layers</EmptyTitle>
									<EmptyDescription>Click an HTML artboard on the canvas to browse its element tree.</EmptyDescription>
								</EmptyHeader>
							</Empty>
						)
					) : inspectorTab === "tokens" ? (
						<div className="flex flex-col gap-3">
							<input
								ref={tokenInputRef}
								type="file"
								accept=".tokens.json,.resolver.json,.json,application/json"
								className="hidden"
								onChange={(e) => {
									const picked = e.currentTarget.files?.[0];
									e.currentTarget.value = "";
									if (!picked || !activeFile) return;
									void picked
										.text()
										.then((raw) => {
											const res = onImportTokens(activeFile, raw, picked.name);
											setTokenImportError(res.ok ? undefined : (res.error ?? "Could not import tokens."));
										})
										.catch((err) => {
											setTokenImportError(err instanceof Error ? err.message : "Could not read tokens file.");
										});
								}}
							/>
							{tokenImportError ? (
								<Alert variant="destructive">
									<AlertCircleIcon />
									<AlertDescription className="text-xs wrap-anywhere">{tokenImportError}</AlertDescription>
									<AlertAction>
										<Button
											variant="ghost"
											size="icon-xs"
											aria-label="Dismiss token import error"
											onClick={() => setTokenImportError(undefined)}
										>
											<XIcon />
										</Button>
									</AlertAction>
								</Alert>
							) : null}
							{activeTokens.length && activeFile ? (
								(() => {
									const resolvedTokens = activeTokens.map((tok) => ({
										tok,
										resolved: resolveCssTokenValue(activeTokens, tok.value),
									}));
									const colorTokens = resolvedTokens.filter(
										({ tok, resolved }) => isCssColor(tok.value) || isCssColor(resolved.value),
									);
									const otherTokens = resolvedTokens.filter(
										({ tok, resolved }) => !isCssColor(tok.value) && !isCssColor(resolved.value),
									);
									const sourceFiles = [...new Set(activeTokens.map((t) => t.file ?? activeFile))];
									const sourceLabel = sourceFiles.join(", ");
									const modePatchFields = isNonDefaultMode && currentMode
										? { mode: currentMode.id, modeSelector: currentMode.selector }
										: {};
									const renderOverrideMark = (isOverridden: boolean) =>
										isOverridden && currentMode ? (
											<HoverTooltip>
												<TooltipTrigger
													render={
														<span
															data-slot="token-override-mark"
															className="inline-flex size-4 shrink-0 items-center justify-center"
														/>
													}
												>
													<span className="size-1.5 rounded-full bg-selection-mark" aria-hidden />
													<span className="sr-only">Overridden in {currentMode.label}</span>
												</TooltipTrigger>
												<TooltipContent>Overridden in {currentMode.label}</TooltipContent>
											</HoverTooltip>
										) : null;
									const exportMenu = (
										<DropdownMenu>
											<DropdownMenuTrigger
												render={
													<Button
														size="xs"
														variant="outline"
														data-action="tokens-export"
														title="Export W3C DTCG tokens or multi-mode resolver"
													/>
												}
											>
												<DownloadIcon data-icon="inline-start" />
												Export
												<ChevronDownIcon data-icon="inline-end" />
											</DropdownMenuTrigger>
											<DropdownMenuContent align="end" className="w-fit min-w-56">
												<DropdownMenuGroup>
													<DropdownMenuItem
														data-action="tokens-export-tokens"
														className="whitespace-nowrap"
														onClick={() => onExportTokens(activeFile, "tokens")}
													>
														<DownloadIcon />
														<span className="flex flex-1 items-center justify-between gap-3">
															<code className="font-mono text-xs">.tokens.json</code>
															<span className="text-xs text-muted-foreground">
																{isNonDefaultMode && currentMode ? currentMode.label : "Active mode"}
															</span>
														</span>
													</DropdownMenuItem>
													<DropdownMenuItem
														data-action="tokens-export-resolver"
														className="whitespace-nowrap"
														onClick={() => onExportTokens(activeFile, "resolver")}
													>
														<DownloadIcon />
														<span className="flex flex-1 items-center justify-between gap-3">
															<code className="font-mono text-xs">.resolver.json</code>
															<span className="text-xs text-muted-foreground">
																{activeModes && activeModes.length > 1 ? `${activeModes.length} modes` : "All modes"}
															</span>
														</span>
													</DropdownMenuItem>
												</DropdownMenuGroup>
											</DropdownMenuContent>
										</DropdownMenu>
									);
									return (
										<>
											<div
												data-slot="design-tokens-header"
												className="flex flex-wrap items-center justify-between gap-x-2 gap-y-1.5 border-b border-line-soft pb-2.5"
											>
												<span
													className="min-w-20 flex-1 truncate font-mono text-xs text-muted-foreground"
													title={sourceLabel}
												>
													{sourceLabel}
												</span>
												{canEditTokens ? (
													<ButtonGroup className="shrink-0">
														<Button
															size="xs"
															variant="outline"
															data-action="tokens-import"
															title="Import W3C DTCG .tokens.json or .resolver.json"
															onClick={openTokenPicker}
														>
															<UploadIcon data-icon="inline-start" />
															Import
														</Button>
														{exportMenu}
													</ButtonGroup>
												) : (
													<div className="shrink-0">{exportMenu}</div>
												)}
											</div>
											{activeModes && activeModes.length > 1 ? (
												<div
													data-slot="design-token-modes"
													className="flex flex-col gap-1.5 border-b border-line-soft pb-2.5"
												>
													<div className="flex items-center justify-between gap-2">
														<span className="shrink-0 text-xs font-medium text-muted-foreground">Mode</span>
														{currentMode ? (
															<code
																className="min-w-0 truncate font-mono text-xs text-muted-foreground"
																title={currentMode.selector}
															>
																{currentMode.selector}
															</code>
														) : null}
													</div>
													{activeModes.length <= 4 ? (
														<ToggleGroup
															variant="outline"
															size="sm"
															spacing={0}
															aria-label="Theme mode"
															className="w-full"
															value={currentMode ? [currentMode.id] : []}
															onValueChange={(v) => {
																const next = v[0];
																if (next && onModeChange) onModeChange(activeFile, next);
															}}
														>
															{activeModes.map((m) => (
																<ToggleGroupItem
																	key={m.id}
																	value={m.id}
																	data-mode-id={m.id}
																	title={`${m.label} (${m.selector})`}
																	className="min-w-0 flex-1 truncate text-xs"
																>
																	{m.label}
																</ToggleGroupItem>
															))}
														</ToggleGroup>
													) : (
														<Select
															items={activeModes.map((m) => ({ label: m.label, value: m.id }))}
															value={currentMode?.id ?? "default"}
															onValueChange={(v) => {
																if (v && onModeChange) onModeChange(activeFile, String(v));
															}}
														>
															<SelectTrigger size="sm" aria-label="Theme mode" className="w-full text-xs">
																<SelectValue className="block min-w-0 truncate" />
															</SelectTrigger>
															<SelectContent alignItemWithTrigger={false} align="start" className="w-fit min-w-44">
																<SelectGroup>
																	{activeModes.map((m) => (
																		<SelectItem key={m.id} value={m.id}>{m.label}</SelectItem>
																	))}
																</SelectGroup>
															</SelectContent>
														</Select>
													)}
												</div>
											) : null}
											{colorTokens.length ? (
												<InspectorSection
													title="Colors"
													badge={colorTokens.length}
													defaultOpen
													className={otherTokens.length ? "border-b border-line-soft pb-2.5" : undefined}
												>
													<div className="grid grid-cols-1 gap-2 @sm/inspector:grid-cols-2 @xl/inspector:grid-cols-3">
														{colorTokens.map(({ tok, resolved }) => {
															const isOverridden = Boolean(isNonDefaultMode && overriddenTokenNames?.has(tok.name));
															return (
																<div
																	key={`${tok.file ?? ""}:${tok.name}`}
																	data-token-overridden={isOverridden ? "" : undefined}
																	className="min-w-0"
																>
																	<ColorInput
																		label={tok.name}
																		labelActive={isOverridden}
																		labelEnd={renderOverrideMark(isOverridden)}
																		value={tok.value}
																		swatchValue={
																			resolved.resolvedFrom || resolved.value !== tok.value.trim()
																				? resolved.value
																				: undefined
																		}
																		onCommit={(v) =>
																			v &&
																			onApplyPatch(activeFile, {
																				op: "setToken",
																				name: tok.name,
																				value: v,
																				...(tok.file ? { file: tok.file } : {}),
																				...modePatchFields,
																			})
																		}
																	/>
																</div>
															);
														})}
													</div>
												</InspectorSection>
											) : null}
											{otherTokens.length ? (
												<InspectorSection
													title="Values"
													badge={otherTokens.length}
													defaultOpen
												>
													<div className="grid grid-cols-1 gap-2 @sm/inspector:grid-cols-2 @xl/inspector:grid-cols-3">
														{otherTokens.map(({ tok }) => {
															const isOverridden = Boolean(isNonDefaultMode && overriddenTokenNames?.has(tok.name));
															return (
																<div
																	key={`${tok.file ?? ""}:${tok.name}`}
																	data-token-overridden={isOverridden ? "" : undefined}
																	className="min-w-0"
																>
																	<PropInput
																		label={tok.name}
																		labelActive={isOverridden}
																		labelEnd={renderOverrideMark(isOverridden)}
																		value={tok.value}
																		onCommit={(v) =>
																			v &&
																			onApplyPatch(activeFile, {
																				op: "setToken",
																				name: tok.name,
																				value: v,
																				...(tok.file ? { file: tok.file } : {}),
																				...modePatchFields,
																			})
																		}
																	/>
																</div>
															);
														})}
													</div>
												</InspectorSection>
											) : null}
										</>
									);
								})()
							) : (
								<Empty className="py-10">
									<EmptyHeader>
										<EmptyMedia variant="icon"><PaletteIcon /></EmptyMedia>
										<EmptyTitle>No CSS tokens</EmptyTitle>
										<EmptyDescription>
											Define custom properties inside <code className="font-mono">:root {"{ --accent: ... }"}</code> or import a W3C DTCG <code className="font-mono">.tokens.json</code> / <code className="font-mono">.resolver.json</code> file.
										</EmptyDescription>
									</EmptyHeader>
									{canEditTokens ? (
										<EmptyContent>
											<Button
												size="sm"
												variant="outline"
												data-action="tokens-import"
												onClick={openTokenPicker}
											>
												<UploadIcon data-icon="inline-start" />
												Import tokens
											</Button>
										</EmptyContent>
									) : null}
								</Empty>
							)}
						</div>
					) : workspacePins.length ? (
						<div className="flex flex-col gap-2.5">
							<div className="flex flex-wrap items-center justify-between gap-2">
								<span className="text-xs text-muted-foreground">
									{workspacePins.length} {workspacePins.length === 1 ? "annotation" : "annotations"}
								</span>
								<div className="flex items-center gap-1.5">
									<Button size="xs" variant="outline" onClick={() => onClearPins()}>
										Clear
									</Button>
									<Button
										size="xs"
										data-action="send"
										onClick={() => onSendAllPins()}
									>
										<SendIcon data-icon="inline-start" />
										Send all ({workspacePins.length})
									</Button>
								</div>
							</div>
							<div className="grid grid-cols-1 items-start gap-y-2 @md/inspector:-mb-2 @md/inspector:auto-rows-[2px] @md/inspector:grid-cols-2 @md/inspector:gap-x-2 @md/inspector:gap-y-0 @2xl/inspector:grid-cols-3">
								{workspacePins.map((pin: DesignPin, idx: number) => (
									<MasonryItem key={pin.id} gap={8} className="@md/inspector:[grid-row-end:span_var(--masonry-span,1)]">
										<div className="flex min-w-0 flex-col gap-1 rounded-lg border border-line-soft bg-muted/30 p-2.5">
											<div className="flex items-center justify-between gap-1.5">
												<button
													type="button"
													data-action-row=""
													className="flex min-h-6 min-w-0 flex-1 items-center gap-1.5 rounded-md text-left"
													onClick={() => onFocusPin(pin.file, pin.nodeId)}
												>
													<Badge variant="secondary" className="shrink-0 px-1.5 py-0 text-[10px]">#{idx + 1}</Badge>
													{pin.author ? (
														<Badge
															variant="outline"
															className="shrink-0 px-1.5 py-0 text-[10px]"
															style={pin.authorColor ? { borderColor: pin.authorColor, color: pin.authorColor } : undefined}
														>
															{pin.author}
														</Badge>
													) : null}
													<span className="truncate font-mono text-xs">&lt;{pin.tag}&gt; {pin.selector}</span>
												</button>
												<Button
													variant="ghost"
													size="icon-xs"
													aria-label="Remove pin"
													onClick={() => onRemovePin(pin.id)}
												>
													<XIcon />
												</Button>
											</div>
											<p className="select-text text-xs wrap-anywhere">{pin.note}</p>
											<span className="font-mono text-[11px] wrap-anywhere text-muted-foreground">
												{pin.file}{pin.lines ? ` · L${pin.lines.start}–${pin.lines.end}` : ""}
											</span>
										</div>
									</MasonryItem>
								))}
							</div>
						</div>
					) : (
						<Empty className="py-10">
							<EmptyHeader>
								<EmptyMedia variant="icon"><MessageSquarePlusIcon /></EmptyMedia>
								<EmptyTitle>No annotations yet</EmptyTitle>
								<EmptyDescription>Switch to Annotate mode and click anywhere on an artboard or image to pin notes for the agent.</EmptyDescription>
							</EmptyHeader>
						</Empty>
					)}
				</ScrollContent>
			</ScrollArea>
		</div>
	);
});
