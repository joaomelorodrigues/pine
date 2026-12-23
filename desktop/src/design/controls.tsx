import { CheckIcon, ChevronRightIcon, MessageSquarePlusIcon, PlusIcon, SendIcon, VariableIcon, XIcon } from "lucide-react";
import { type CSSProperties, type KeyboardEvent, memo, type ReactNode, useCallback, useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import { HoverTooltip } from "@/components/hover-tooltip";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import { Input } from "@/components/ui/input";
import {
	InputGroup,
	InputGroupAddon,
	InputGroupButton,
	InputGroupInput,
	InputGroupText,
	InputGroupTextarea,
} from "@/components/ui/input-group";
import { Label } from "@/components/ui/label";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { ScrollArea } from "@/components/ui/scroll-area";
import { Select, SelectContent, SelectGroup, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Separator } from "@/components/ui/separator";
import { Slider } from "@/components/ui/slider";
import { Textarea } from "@/components/ui/textarea";
import { TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { cn } from "@/lib/utils";
import type { HtmlNode } from "../../../src/design.ts";
import { extractCssVarRef, formatHexInOriginalSpace, parseCssColor } from "../../../src/design-tokens.ts";
import { isHexColor, normalizeHex } from "./types.ts";

export interface BindableToken {
	name: string;
	value: string;
	resolvedValue: string;
	kind: "color" | "dimension" | "font" | "shadow" | "other";
}

const CHECKER_TILE = "color-mix(in srgb, var(--muted-foreground) 28%, transparent)";
const CHECKERBOARD_STYLE: CSSProperties = {
	backgroundColor: "var(--background)",
	backgroundImage: `linear-gradient(45deg, ${CHECKER_TILE} 25%, transparent 25%), linear-gradient(-45deg, ${CHECKER_TILE} 25%, transparent 25%), linear-gradient(45deg, transparent 75%, ${CHECKER_TILE} 75%), linear-gradient(-45deg, transparent 75%, ${CHECKER_TILE} 75%)`,
	backgroundSize: "6px 6px",
	backgroundPosition: "0 0, 0 3px, 3px -3px, -3px 0",
};

const MASONRY_ROW_PX = 2;
export const MASONRY_SECTION_CLASS =
	"py-2.5 first:pt-0 last:pb-0 @xl/inspector:py-0 @xl/inspector:[grid-row-end:span_var(--masonry-span,1)]";
export const SECTION_CARD_CLASS =
	"@xl/inspector:rounded-lg @xl/inspector:border @xl/inspector:border-line-soft @xl/inspector:bg-card @xl/inspector:p-2.5";

export const MasonryItem = memo(function MasonryItem({
	gap,
	className,
	children,
}: {
	gap: number;
	className?: string;
	children: ReactNode;
}) {
	const outerRef = useRef<HTMLDivElement>(null);
	const innerRef = useRef<HTMLDivElement>(null);

	useLayoutEffect(() => {
		const outer = outerRef.current;
		const inner = innerRef.current;
		if (!outer || !inner) return;
		let prev = 0;
		const sync = () => {
			const h = inner.getBoundingClientRect().height;
			const span = h > 0 ? Math.max(1, Math.ceil((h + gap) / MASONRY_ROW_PX)) : 1;
			if (span !== prev) {
				prev = span;
				outer.style.setProperty("--masonry-span", String(span));
			}
		};
		sync();
		if (typeof ResizeObserver === "undefined") return;
		const ro = new ResizeObserver(sync);
		ro.observe(inner);
		return () => ro.disconnect();
	}, [gap]);

	return (
		<div ref={outerRef} className={cn("min-w-0", className)}>
			<div ref={innerRef} className="min-w-0">
				{children}
			</div>
		</div>
	);
});

const TokenPicker = memo(function TokenPicker({
	label,
	value,
	tokens,
	fallbackValue,
	onSelect,
}: {
	label: string;
	value: string;
	tokens: readonly BindableToken[];
	fallbackValue?: string;
	onSelect: (value: string) => void;
}) {
	const [open, setOpen] = useState(false);
	const boundName = extractCssVarRef(value);
	const boundToken = boundName ? tokens.find((t) => t.name === boundName) : undefined;
	const detachValue = boundToken ? (boundToken.resolvedValue || boundToken.value) : (fallbackValue ?? "");

	const trigger = (
		<InputGroupButton
			size="icon-xs"
			data-slot="token-picker-trigger"
			data-bound={boundName ? "" : undefined}
			aria-label={boundName ? `${label}: bound to ${boundName}` : `Bind ${label.toLowerCase()} to token`}
			className={cn(
				boundName
					? "bg-selection-mark/15 text-selection-mark hover:bg-selection-mark/20 hover:text-selection-mark"
					: "text-muted-foreground hover:text-foreground",
			)}
		>
			<VariableIcon />
		</InputGroupButton>
	);

	const handleListKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
		if (!["ArrowDown", "ArrowUp", "Home", "End"].includes(e.key)) return;
		const items = [...e.currentTarget.querySelectorAll<HTMLButtonElement>('[role="option"]')];
		if (!items.length) return;
		e.preventDefault();
		const idx = items.indexOf(document.activeElement as HTMLButtonElement);
		if (e.key === "Home") items[0].focus();
		else if (e.key === "End") items[items.length - 1].focus();
		else if (e.key === "ArrowDown") items[idx < 0 || idx >= items.length - 1 ? 0 : idx + 1].focus();
		else items[idx <= 0 ? items.length - 1 : idx - 1].focus();
	};

	return (
		<Popover open={open} onOpenChange={setOpen}>
			<HoverTooltip disabled={open}>
				<TooltipTrigger render={<PopoverTrigger render={trigger} />} />
				<TooltipContent>{boundName ? `Bound: ${boundName}` : "Bind token"}</TooltipContent>
			</HoverTooltip>
			<PopoverContent
				align="end"
				className="w-64 gap-0 p-1.5"
				// Stop portal-bubbled clicks from hitting InputGroupAddon's focus-input handler.
				onClick={(e) => e.stopPropagation()}
			>
				<div className="flex items-center justify-between gap-2 px-1 py-1">
					<span
						className={cn(
							"min-w-0 truncate text-xs font-medium text-muted-foreground",
							boundName && "font-mono text-foreground",
						)}
						title={boundName ? `Bound: ${boundName}` : "Tokens"}
					>
						{boundName ? boundName : "Tokens"}
					</span>
					{boundName ? (
						<Button
							type="button"
							variant="ghost"
							size="xs"
							className="shrink-0"
							onClick={() => {
								onSelect(detachValue);
								setOpen(false);
							}}
						>
							Detach
						</Button>
					) : null}
				</div>
				<Separator className="-mx-1.5 my-1" />
				<ScrollArea className="flex min-w-0 flex-col *:data-[slot=scroll-area-viewport]:max-h-56">
					<div
						className="flex flex-col gap-0.5"
						role="listbox"
						aria-label="CSS tokens"
						onKeyDown={handleListKeyDown}
					>
						{tokens.map((tok) => {
							const active = tok.name === boundName;
							const preview = tok.resolvedValue || tok.value;
							const isTransparent = !preview || preview.toLowerCase() === "transparent";
							return (
								<button
									key={tok.name}
									type="button"
									role="option"
									aria-selected={active}
									data-action-row=""
									data-token-option={tok.name}
									title={`${tok.name}: ${preview}`}
									onClick={() => {
										onSelect(`var(${tok.name})`);
										setOpen(false);
									}}
									className={cn(
										"flex min-h-8 w-full items-center gap-2 rounded-md px-2 py-1.5 text-left transition-colors hover:bg-accent",
										active && "font-medium",
									)}
								>
									{tok.kind === "color" ? (
										<span aria-hidden className="size-4 shrink-0 overflow-hidden rounded-xs border border-border/80" style={CHECKERBOARD_STYLE}>
											{!isTransparent ? <span className="block size-full" style={{ backgroundColor: preview }} /> : null}
										</span>
									) : null}
									<span className="flex min-w-0 flex-1 flex-col">
										<span className="truncate font-mono text-xs text-foreground">{tok.name}</span>
										<span className="truncate font-mono text-xs text-muted-foreground">{preview}</span>
									</span>
									<span className="flex size-4 shrink-0 items-center justify-center" aria-hidden>
										{active ? <CheckIcon className="size-4 text-selection-mark" /> : null}
									</span>
								</button>
							);
						})}
					</div>
				</ScrollArea>
			</PopoverContent>
		</Popover>
	);
});

const TokenPickerAddon = memo(function TokenPickerAddon({
	label,
	value,
	tokens,
	fallbackValue,
	onSelect,
}: {
	label: string;
	value: string;
	tokens?: readonly BindableToken[];
	fallbackValue?: string;
	onSelect: (value: string) => void;
}) {
	if (!tokens || tokens.length === 0) return null;
	return (
		<InputGroupAddon align="inline-end" className="py-0 pr-0.5 pl-0 has-[>button]:mr-0">
			<TokenPicker label={label} value={value} tokens={tokens} fallbackValue={fallbackValue} onSelect={onSelect} />
		</InputGroupAddon>
	);
});

/** Color swatch + CSS color input. Debounces disk commits during color-picker drags while updating live at 0ms. */
export const ColorInput = memo(function ColorInput({
	label,
	labelActive,
	labelEnd,
	value,
	swatchValue,
	clearable,
	tokens,
	onLive,
	onCommit,
	className,
}: {
	label: string;
	labelActive?: boolean;
	labelEnd?: ReactNode;
	value: string;
	swatchValue?: string;
	clearable?: boolean;
	tokens?: BindableToken[];
	onLive?: (v: string) => void;
	onCommit: (v: string) => void;
	className?: string;
}) {
	const [draft, setDraft] = useState(value);
	const fieldId = useId();
	const pickerRef = useRef<HTMLInputElement>(null);
	const pickerOriginRef = useRef<string>("");
	const draftRef = useRef(value);
	const committedRef = useRef(value);
	const onCommitRef = useRef(onCommit);
	onCommitRef.current = onCommit;
	const timerRef = useRef<number | undefined>(undefined);

	useEffect(() => {
		setDraft(value);
		draftRef.current = value;
		committedRef.current = value;
	}, [value]);

	const flush = useCallback(() => {
		if (timerRef.current !== undefined) {
			window.clearTimeout(timerRef.current);
			timerRef.current = undefined;
		}
		const trimmed = draftRef.current.trim();
		if (trimmed !== committedRef.current) {
			committedRef.current = trimmed;
			onCommitRef.current(trimmed);
		}
	}, []);

	useEffect(() => () => flush(), [flush]);

	const applyValue = (next: string) => {
		if (timerRef.current !== undefined) {
			window.clearTimeout(timerRef.current);
			timerRef.current = undefined;
		}
		const trimmed = next.trim();
		setDraft(trimmed);
		draftRef.current = trimmed;
		onLive?.(trimmed);
		if (trimmed !== committedRef.current) {
			committedRef.current = trimmed;
			onCommit(trimmed);
		}
	};

	const boundName = extractCssVarRef(draft);
	const boundToken = boundName ? tokens?.find((t) => t.name === boundName) : undefined;
	const fallbackSwatch = swatchValue && draft.trim() === value.trim() ? swatchValue : undefined;
	const effectiveSwatch = (boundToken?.resolvedValue || fallbackSwatch || draft).trim();
	const isTransparent = !effectiveSwatch || effectiveSwatch.toLowerCase() === "transparent";
	const hasTokens = Boolean(tokens && tokens.length > 0);
	const showClear = Boolean(clearable && !isTransparent);

	return (
		<div className={cn("relative flex min-w-0 flex-col gap-1", className)}>
			<div className="flex items-center justify-between gap-1.5">
				<Label
					htmlFor={fieldId}
					className={cn(
						"min-w-0 text-xs wrap-anywhere",
						labelActive ? "font-medium text-foreground" : "font-normal text-muted-foreground",
					)}
				>
					{label}
				</Label>
				{labelEnd}
			</div>
			<InputGroup className="h-7 rounded-md">
				<InputGroupAddon align="inline-start" className="py-0 pr-0 pl-0.5 has-[>button]:ml-0">
					<InputGroupButton
						size="icon-xs"
						aria-label={`Pick ${label.toLowerCase()}`}
						onClick={() => {
							pickerOriginRef.current = draftRef.current;
							pickerRef.current?.click();
						}}
					>
						<span aria-hidden className="size-4 overflow-hidden rounded-xs border border-border/80" style={CHECKERBOARD_STYLE}>
							{!isTransparent ? <span className="block size-full" style={{ backgroundColor: effectiveSwatch }} /> : null}
						</span>
					</InputGroupButton>
				</InputGroupAddon>
				<InputGroupInput
					id={fieldId}
					aria-label={label}
					value={draft}
					placeholder="#000000"
					className="h-full min-w-0 px-1.5 py-0 font-mono md:text-xs"
					onChange={(e) => {
						const next = e.target.value;
						setDraft(next);
						draftRef.current = next;
						onLive?.(next.trim());
					}}
					onBlur={flush}
					onKeyDown={(e) => {
						if (e.key === "Enter") {
							e.preventDefault();
							e.currentTarget.blur();
						}
					}}
				/>
				{showClear || hasTokens ? (
					<InputGroupAddon align="inline-end" className="gap-0.5 py-0 pr-0.5 pl-0 has-[>button]:mr-0">
						{showClear ? (
							<HoverTooltip>
								<TooltipTrigger
									render={
										<InputGroupButton
											size="icon-xs"
											aria-label={`Clear ${label.toLowerCase()}`}
											onClick={() => applyValue("transparent")}
										/>
									}
								>
									<XIcon />
								</TooltipTrigger>
								<TooltipContent>Set transparent</TooltipContent>
							</HoverTooltip>
						) : null}
						{hasTokens && tokens ? (
							<TokenPicker
								label={label}
								value={draft}
								tokens={tokens}
								fallbackValue={fallbackSwatch}
								onSelect={applyValue}
							/>
						) : null}
					</InputGroupAddon>
				) : null}
			</InputGroup>
			<input
				ref={pickerRef}
				type="color"
				tabIndex={-1}
				aria-hidden="true"
				className="pointer-events-none absolute bottom-1.5 left-1.5 size-4 opacity-0"
				value={parseCssColor(effectiveSwatch)?.hex ?? (isHexColor(effectiveSwatch) ? normalizeHex(effectiveSwatch) : "#000000")}
				onChange={(e) => {
					const origin = pickerOriginRef.current || draftRef.current;
					const next = formatHexInOriginalSpace(e.target.value, origin);
					setDraft(next);
					draftRef.current = next;
					onLive?.(next);
					if (timerRef.current !== undefined) window.clearTimeout(timerRef.current);
					timerRef.current = window.setTimeout(flush, 180);
				}}
				onBlur={() => {
					pickerOriginRef.current = "";
					flush();
				}}
			/>
		</div>
	);
});

export const AffixInput = memo(function AffixInput({
	prefix,
	label,
	value,
	placeholder,
	tokens,
	onLive,
	onCommit,
	className,
}: {
	prefix: string;
	label: string;
	value: string;
	placeholder?: string;
	tokens?: BindableToken[];
	onLive?: (v: string) => void;
	onCommit: (v: string) => void;
	className?: string;
}) {
	const [draft, setDraft] = useState(value);
	useEffect(() => setDraft(value), [value]);
	const commit = () => {
		const trimmed = draft.trim();
		if (trimmed !== value) onCommit(trimmed);
	};
	const applyToken = (next: string) => {
		const trimmed = next.trim();
		setDraft(trimmed);
		onLive?.(trimmed);
		if (trimmed !== value) onCommit(trimmed);
	};
	return (
		<InputGroup className={cn("h-7 rounded-md", className)} title={label}>
			<InputGroupAddon align="inline-start" className="py-0 pr-0 pl-1.5">
				<InputGroupText><span className="font-mono text-xs font-normal">{prefix}</span></InputGroupText>
			</InputGroupAddon>
			<InputGroupInput
				aria-label={label}
				value={draft}
				placeholder={placeholder}
				className="h-full min-w-0 px-1.5 py-0 font-mono md:text-xs"
				onChange={(e) => {
					setDraft(e.target.value);
					onLive?.(e.target.value.trim());
				}}
				onBlur={commit}
				onKeyDown={(e) => {
					if (e.key === "Enter") {
						e.preventDefault();
						e.currentTarget.blur();
					}
				}}
			/>
			<TokenPickerAddon label={label} value={draft} tokens={tokens} onSelect={applyToken} />
		</InputGroup>
	);
});

export const PropInput = memo(function PropInput({
	label,
	labelActive,
	labelEnd,
	value,
	placeholder,
	tokens,
	onLive,
	onCommit,
	className,
}: {
	label: string;
	labelActive?: boolean;
	labelEnd?: ReactNode;
	value: string;
	placeholder?: string;
	tokens?: BindableToken[];
	onLive?: (v: string) => void;
	onCommit: (v: string) => void;
	className?: string;
}) {
	const [draft, setDraft] = useState(value);
	useEffect(() => setDraft(value), [value]);
	const commit = () => {
		const trimmed = draft.trim();
		if (trimmed !== value) onCommit(trimmed);
	};
	const applyToken = (next: string) => {
		const trimmed = next.trim();
		setDraft(trimmed);
		onLive?.(trimmed);
		if (trimmed !== value) onCommit(trimmed);
	};
	const fieldId = useId();
	return (
		<div className={cn("flex min-w-0 flex-col gap-1", className)}>
			<div className="flex items-center justify-between gap-1.5">
				<Label
					htmlFor={fieldId}
					className={cn(
						"min-w-0 text-xs wrap-anywhere",
						labelActive ? "font-medium text-foreground" : "font-normal text-muted-foreground",
					)}
				>
					{label}
				</Label>
				{labelEnd}
			</div>
			{tokens?.length ? (
				<InputGroup className="h-7 rounded-md">
					<InputGroupInput
						id={fieldId}
						aria-label={label}
						value={draft}
						placeholder={placeholder}
						className="h-full min-w-0 py-0 font-mono md:text-xs"
						onChange={(e) => {
							setDraft(e.target.value);
							onLive?.(e.target.value.trim());
						}}
						onBlur={commit}
						onKeyDown={(e) => {
							if (e.key === "Enter") {
								e.preventDefault();
								e.currentTarget.blur();
							}
						}}
					/>
					<TokenPickerAddon label={label} value={draft} tokens={tokens} onSelect={applyToken} />
				</InputGroup>
			) : (
				<Input
					id={fieldId}
					aria-label={label}
					value={draft}
					placeholder={placeholder}
					className="h-7 w-full rounded-md py-0 font-mono md:text-xs"
					onChange={(e) => {
						setDraft(e.target.value);
						onLive?.(e.target.value.trim());
					}}
					onBlur={commit}
					onKeyDown={(e) => {
						if (e.key === "Enter") {
							e.preventDefault();
							e.currentTarget.blur();
						}
					}}
				/>
			)}
		</div>
	);
});

export const SelectField = memo(function SelectField({
	label,
	items,
	value,
	minWidth = "min-w-44",
	onChange,
	className,
}: {
	label: string;
	items: ReadonlyArray<{ label: string; value: string }>;
	value: string;
	minWidth?: string;
	onChange: (value: string) => void;
	className?: string;
}) {
	const fieldId = useId();
	const matched = items.some((it) => it.value === value) ? value : (items[0]?.value ?? "");
	return (
		<div className={cn("flex min-w-0 flex-col gap-1", className)}>
			<Label htmlFor={fieldId} className="text-xs font-normal text-muted-foreground">{label}</Label>
			<Select
				items={items as Array<{ label: string; value: string }>}
				value={matched}
				onValueChange={(v) => v !== null && onChange(String(v))}
			>
				<SelectTrigger id={fieldId} aria-label={label} size="sm" className="w-full text-xs">
					<SelectValue className="block min-w-0 truncate" />
				</SelectTrigger>
				<SelectContent alignItemWithTrigger={false} align="start" className={cn("w-fit", minWidth)}>
					<SelectGroup>
						{items.map((it) => (
							<SelectItem key={it.value || "__def"} value={it.value}>{it.label}</SelectItem>
						))}
					</SelectGroup>
				</SelectContent>
			</Select>
		</div>
	);
});

export const InspectorSection = memo(function InspectorSection({
	title,
	summary,
	badge,
	active,
	defaultOpen = true,
	open: controlledOpen,
	onOpenChange,
	className,
	children,
}: {
	title: string;
	summary?: string;
	badge?: string | number;
	active?: boolean;
	defaultOpen?: boolean;
	open?: boolean;
	onOpenChange?: (open: boolean) => void;
	className?: string;
	children: ReactNode;
}) {
	const [uncontrolled, setUncontrolled] = useState(defaultOpen);
	const isOpen = controlledOpen ?? uncontrolled;
	const setIsOpen = (next: boolean) => {
		if (onOpenChange) onOpenChange(next);
		else setUncontrolled(next);
	};
	return (
		<Collapsible open={isOpen} onOpenChange={setIsOpen} className={cn("flex min-w-0 flex-col gap-2", className)}>
			<CollapsibleTrigger data-action-row="" className="flex min-h-6 w-full items-center gap-1.5 rounded-md text-left text-xs font-medium transition-colors">
				<ChevronRightIcon className={cn("size-3.5 shrink-0 text-muted-foreground transition-transform", isOpen && "rotate-90")} />
				<span className="shrink-0">{title}</span>
				{active ? <span className="size-1.5 shrink-0 rounded-full bg-foreground" aria-hidden /> : null}
				{badge !== undefined ? (
					<Badge variant="secondary" className="h-4 px-1 font-mono text-[10px]">{badge}</Badge>
				) : null}
				{summary && !isOpen ? (
					<span className="min-w-0 flex-1 truncate text-right font-mono text-[11px] font-normal text-muted-foreground">{summary}</span>
				) : null}
			</CollapsibleTrigger>
			<CollapsibleContent className="@container/sec flex w-full min-w-0 flex-col gap-2">
				{children}
			</CollapsibleContent>
		</Collapsible>
	);
});

export const OpacityInput = memo(function OpacityInput({
	value,
	onLive,
	onCommit,
	className,
}: {
	value: string;
	onLive: (v: string) => void;
	onCommit: (v: string) => void;
	className?: string;
}) {
	const parsed = Number.parseFloat(value);
	const pct = Number.isFinite(parsed) ? Math.round(Math.max(0, Math.min(1, parsed)) * 100) : 100;
	const [draftPct, setDraftPct] = useState(pct);
	useEffect(() => setDraftPct(pct), [pct]);
	const labelId = useId();
	const toCss = (p: number) => String(Math.round(Math.max(0, Math.min(100, p))) / 100);
	return (
		<div className={cn("flex min-w-0 flex-col gap-1", className)}>
			<div className="flex items-center justify-between gap-1">
				<Label id={labelId} className="text-xs font-normal text-muted-foreground">Opacity</Label>
				<span className="font-mono text-xs text-muted-foreground">{draftPct}%</span>
			</div>
			<div className="flex h-7 items-center px-0.5">
				<Slider
					aria-label="Opacity"
					aria-labelledby={labelId}
					min={0}
					max={100}
					step={1}
					value={[draftPct]}
					onValueChange={(v) => {
						const n = Array.isArray(v) ? v[0] : v;
						setDraftPct(n);
						onLive(toCss(n));
					}}
					onValueCommitted={(v) => {
						const n = Array.isArray(v) ? v[0] : v;
						onCommit(toCss(n));
					}}
				/>
			</div>
		</div>
	);
});

export const FourSideInput = memo(function FourSideInput({
	label,
	shorthand,
	sides,
	placeholder,
	tokens,
	onLive,
	onCommit,
	className,
}: {
	label: string;
	shorthand: string;
	sides: ReadonlyArray<{ key: string; prefix: string; short: string; value: string }>;
	placeholder: string;
	tokens?: BindableToken[];
	onLive: (prop: string, v: string) => void;
	onCommit: (styles: Record<string, string | null>) => void;
	className?: string;
}) {
	const [expanded, setExpanded] = useState(false);
	const propName = label.toLowerCase() === "radius" ? "border-radius" : label.toLowerCase();
	const [draft, setDraft] = useState(shorthand);
	useEffect(() => setDraft(shorthand), [shorthand]);
	const commit = () => {
		const trimmed = draft.trim();
		if (trimmed !== shorthand) onCommit({ [propName]: trimmed || null });
	};
	const applyToken = (next: string) => {
		const trimmed = next.trim();
		setDraft(trimmed);
		onLive(propName, trimmed);
		if (trimmed !== shorthand) onCommit({ [propName]: trimmed || null });
	};
	return (
		<div className={cn("flex min-w-0 flex-col gap-1", expanded && "col-span-full", className)}>
			<div className="flex items-center justify-between gap-1">
				<Label className="text-xs font-normal text-muted-foreground">{label}</Label>
				<Button variant="ghost" size="xs" aria-expanded={expanded} onClick={() => setExpanded((e) => !e)}>
					<span className="sr-only">{label}: </span>{expanded ? "All" : "4 sides"}
				</Button>
			</div>
			{!expanded ? (
				tokens?.length ? (
					<InputGroup className="h-7 rounded-md">
						<InputGroupInput
							aria-label={label}
							value={draft}
							placeholder={placeholder}
							className="h-full min-w-0 py-0 font-mono md:text-xs"
							onChange={(e) => {
								setDraft(e.target.value);
								onLive(propName, e.target.value.trim());
							}}
							onBlur={commit}
							onKeyDown={(e) => {
								if (e.key === "Enter") {
									e.preventDefault();
									e.currentTarget.blur();
								}
							}}
						/>
						<TokenPickerAddon label={label} value={draft} tokens={tokens} onSelect={applyToken} />
					</InputGroup>
				) : (
					<Input
						aria-label={label}
						value={draft}
						placeholder={placeholder}
						className="h-7 w-full rounded-md py-0 font-mono md:text-xs"
						onChange={(e) => {
							setDraft(e.target.value);
							onLive(propName, e.target.value.trim());
						}}
						onBlur={commit}
						onKeyDown={(e) => {
							if (e.key === "Enter") {
								e.preventDefault();
								e.currentTarget.blur();
							}
						}}
					/>
				)
			) : (
				<div className="grid grid-cols-2 gap-2 @sm/sec:grid-cols-4">
					{sides.map((s) => (
						<AffixInput
							key={s.key}
							prefix={s.prefix}
							label={`${label} ${s.short}`}
							value={s.value}
							placeholder={placeholder}
							tokens={tokens}
							onLive={(v) => onLive(s.key, v)}
							onCommit={(v) => onCommit({ [s.key]: v || null })}
						/>
					))}
				</div>
			)}
		</div>
	);
});

export const SizeBlock = memo(function SizeBlock({
	width,
	height,
	minWidth,
	maxWidth,
	minHeight,
	maxHeight,
	aspectRatio,
	onLive,
	onCommit,
}: {
	width: string;
	height: string;
	minWidth: string;
	maxWidth: string;
	minHeight: string;
	maxHeight: string;
	aspectRatio: string;
	onLive: (prop: string, v: string) => void;
	onCommit: (styles: Record<string, string | null>) => void;
}) {
	const hasConstraints = Boolean(minWidth || maxWidth || minHeight || maxHeight || aspectRatio);
	const [showConstraints, setShowConstraints] = useState(hasConstraints);
	useEffect(() => {
		if (hasConstraints) setShowConstraints(true);
	}, [hasConstraints]);
	return (
		<div className="flex min-w-0 flex-col gap-1.5">
			<div className="flex items-center justify-between gap-1">
				<Label className="text-xs font-normal text-muted-foreground">Size</Label>
				<Button variant="ghost" size="xs" aria-expanded={showConstraints} onClick={() => setShowConstraints((v) => !v)}>
					<span className="sr-only">Size: </span>{showConstraints ? "Hide min / max" : "Min / Max"}
				</Button>
			</div>
			<div className="grid grid-cols-2 gap-2">
				<AffixInput
					prefix="W"
					label="Width"
					value={width}
					placeholder="auto"
					onLive={(v) => onLive("width", v)}
					onCommit={(v) => onCommit({ width: v || null })}
				/>
				<AffixInput
					prefix="H"
					label="Height"
					value={height}
					placeholder="auto"
					onLive={(v) => onLive("height", v)}
					onCommit={(v) => onCommit({ height: v || null })}
				/>
			</div>
			{showConstraints ? (
				<div className="flex flex-col gap-1.5">
					<div className="grid grid-cols-1 gap-2 @[240px]/sec:grid-cols-2 @md/sec:grid-cols-4">
						<AffixInput
							prefix="Min W"
							label="Min width"
							value={minWidth}
							placeholder="auto"
							onLive={(v) => onLive("min-width", v)}
							onCommit={(v) => onCommit({ "min-width": v || null })}
						/>
						<AffixInput
							prefix="Max W"
							label="Max width"
							value={maxWidth}
							placeholder="none"
							onLive={(v) => onLive("max-width", v)}
							onCommit={(v) => onCommit({ "max-width": v || null })}
						/>
						<AffixInput
							prefix="Min H"
							label="Min height"
							value={minHeight}
							placeholder="auto"
							onLive={(v) => onLive("min-height", v)}
							onCommit={(v) => onCommit({ "min-height": v || null })}
						/>
						<AffixInput
							prefix="Max H"
							label="Max height"
							value={maxHeight}
							placeholder="none"
							onLive={(v) => onLive("max-height", v)}
							onCommit={(v) => onCommit({ "max-height": v || null })}
						/>
					</div>
					<div className="grid grid-cols-1 gap-2 @[240px]/sec:grid-cols-2">
						<AffixInput
							prefix="Ratio"
							label="Aspect ratio"
							value={aspectRatio}
							placeholder="16 / 9"
							onLive={(v) => onLive("aspect-ratio", v)}
							onCommit={(v) => onCommit({ "aspect-ratio": v || null })}
						/>
					</div>
				</div>
			) : null}
		</div>
	);
});

/** Isolated quick-note bar so typing feedback never re-renders the canvas or inspector siblings. */
export const QuickNoteBar = memo(function QuickNoteBar({
	placeholder,
	onAdd,
}: {
	placeholder: string;
	onAdd: (note: string, sendNow: boolean) => void;
}) {
	const [value, setValue] = useState("");
	const trimmed = value.trim();
	const empty = !trimmed;
	const submit = (sendNow: boolean) => {
		if (!trimmed) return;
		setValue("");
		onAdd(trimmed, sendNow);
	};
	return (
		<InputGroup className="max-w-2xl items-end">
			<InputGroupTextarea
				rows={1}
				aria-label="Point out to agent"
				value={value}
				onChange={(e) => setValue(e.target.value)}
				placeholder={placeholder}
				className="max-h-24 md:min-h-14"
				onKeyDown={(e) => {
					if ((e.metaKey || e.ctrlKey) && e.key === "Enter" && !empty) {
						e.preventDefault();
						submit(true);
					}
				}}
			/>
			<InputGroupAddon align="inline-end" className="gap-1 py-1 pr-1.5 pl-0 has-[>button]:mr-0">
				<HoverTooltip>
					<TooltipTrigger
						render={
							<InputGroupButton
								size="xs"
								variant="outline"
								aria-label="Pin note"
								disabled={empty}
								onClick={() => submit(false)}
							/>
						}
					>
						<MessageSquarePlusIcon data-icon="inline-start" />
						<span className="hidden @xs/inspector:inline">Pin</span>
					</TooltipTrigger>
					<TooltipContent>Pin note to this selection</TooltipContent>
				</HoverTooltip>
				<HoverTooltip>
					<TooltipTrigger
						render={
							<InputGroupButton
								size="xs"
								variant="default"
								data-action="send"
								aria-label="Send note to agent"
								disabled={empty}
								onClick={() => submit(true)}
							/>
						}
					>
						<SendIcon data-icon="inline-start" />
						<span className="hidden @xs/inspector:inline">Send</span>
					</TooltipTrigger>
					<TooltipContent>Pin &amp; send to agent</TooltipContent>
				</HoverTooltip>
			</InputGroupAddon>
		</InputGroup>
	);
});

const InlineStyleValue = memo(function InlineStyleValue({
	prop,
	value,
	onLive,
	onCommit,
}: {
	prop: string;
	value: string;
	onLive: (v: string) => void;
	onCommit: (v: string) => void;
}) {
	const [draft, setDraft] = useState(value);
	useEffect(() => setDraft(value), [value]);
	const commit = () => {
		const trimmed = draft.trim();
		if (trimmed !== value) onCommit(trimmed);
	};
	return (
		<Input
			aria-label={prop}
			value={draft}
			className="h-7 min-w-0 flex-1 rounded-md px-1.5 py-0 font-mono md:text-xs"
			onChange={(e) => {
				setDraft(e.target.value);
				onLive(e.target.value.trim());
			}}
			onBlur={commit}
			onKeyDown={(e) => {
				if (e.key === "Enter") {
					e.preventDefault();
					e.currentTarget.blur();
				}
			}}
		/>
	);
});

export const InlineStylesEditor = memo(function InlineStylesEditor({
	entries,
	onLive,
	onCommit,
	onClearAll,
}: {
	entries: Array<[string, string]>;
	onLive: (prop: string, value: string) => void;
	onCommit: (styles: Record<string, string | null>) => void;
	onClearAll: () => void;
}) {
	const [newProp, setNewProp] = useState("");
	const [newVal, setNewVal] = useState("");
	const addProp = () => {
		const k = newProp.trim().toLowerCase();
		const v = newVal.trim();
		if (!k || !v) return;
		onLive(k, v);
		onCommit({ [k]: v });
		setNewProp("");
		setNewVal("");
	};
	return (
		<div className="flex flex-col gap-2">
			{entries.length ? (
				<div className="flex flex-col gap-1.5">
					{entries.map(([k, v]) => (
						<div key={k} className="flex flex-wrap items-center gap-1.5">
							<span className="w-full font-mono text-xs wrap-anywhere text-muted-foreground @[240px]/sec:w-24">{k}</span>
							<InlineStyleValue
								prop={k}
								value={v}
								onLive={(next) => onLive(k, next)}
								onCommit={(next) => onCommit({ [k]: next || null })}
							/>
							<Button
								variant="ghost"
								size="icon-xs"
								className="size-6 shrink-0 text-muted-foreground hover:text-destructive"
								aria-label={`Remove ${k}`}
								onClick={() => {
									onLive(k, "");
									onCommit({ [k]: null });
								}}
							>
								<XIcon />
							</Button>
						</div>
					))}
				</div>
			) : (
				<p className="text-[11px] text-muted-foreground">No inline style overrides yet. Add any CSS property below.</p>
			)}
			<div className="flex flex-wrap items-center gap-2">
				<Input
					value={newProp}
					onChange={(e) => setNewProp(e.target.value)}
					aria-label="CSS property"
					placeholder="property"
					className="h-7 min-w-0 basis-full rounded-md py-0 font-mono md:text-xs @[240px]/sec:flex-1"
					onKeyDown={(e) => e.key === "Enter" && addProp()}
				/>
				<Input
					value={newVal}
					onChange={(e) => setNewVal(e.target.value)}
					aria-label="CSS value"
					placeholder="value"
					className="h-7 min-w-0 flex-1 rounded-md py-0 font-mono md:text-xs"
					onKeyDown={(e) => e.key === "Enter" && addProp()}
				/>
				<Button
					variant="outline"
					size="icon-xs"
					aria-label="Add CSS property"
					disabled={!newProp.trim() || !newVal.trim()}
					onClick={addProp}
				>
					<PlusIcon />
				</Button>
			</div>
			{entries.length > 1 ? (
				<Button variant="ghost" size="xs" className="self-end" onClick={onClearAll}>
					Reset inline styles
				</Button>
			) : null}
		</div>
	);
});

/** Live text editor: pushes every keystroke straight to the artboard at 0ms and debounces HTML saves. */
export const LiveTextInput = memo(function LiveTextInput({
	nodeId,
	value,
	onLive,
	onCommit,
}: {
	nodeId: string;
	value: string;
	onLive: (text: string) => void;
	onCommit: (text: string) => void;
}) {
	const [draft, setDraft] = useState(value);
	const fieldId = useId();
	const focusedRef = useRef(false);
	const draftRef = useRef(value);
	const committedRef = useRef(value);
	const onCommitRef = useRef(onCommit);
	onCommitRef.current = onCommit;
	const timerRef = useRef<number | undefined>(undefined);

	useEffect(() => {
		if (timerRef.current !== undefined) {
			window.clearTimeout(timerRef.current);
			timerRef.current = undefined;
		}
		setDraft(value);
		draftRef.current = value;
		committedRef.current = value;
	}, [nodeId]);

	useEffect(() => {
		if (!focusedRef.current && value !== draftRef.current) {
			setDraft(value);
			draftRef.current = value;
			committedRef.current = value;
		}
	}, [value]);

	const flush = useCallback(() => {
		if (timerRef.current !== undefined) {
			window.clearTimeout(timerRef.current);
			timerRef.current = undefined;
		}
		if (draftRef.current !== committedRef.current) {
			committedRef.current = draftRef.current;
			onCommitRef.current(draftRef.current);
		}
	}, []);

	useEffect(() => () => flush(), [flush]);

	return (
		<div className="flex flex-col gap-1">
			<Label htmlFor={fieldId} className="text-xs text-muted-foreground">Text</Label>
			<Textarea
				id={fieldId}
				data-slot="design-text-input"
				value={draft}
				rows={2}
				className="min-h-12 resize-y"
				onFocus={() => {
					focusedRef.current = true;
				}}
				onChange={(e) => {
					const next = e.target.value;
					setDraft(next);
					draftRef.current = next;
					onLive(next);
					if (timerRef.current !== undefined) window.clearTimeout(timerRef.current);
					timerRef.current = window.setTimeout(flush, 320);
				}}
				onBlur={() => {
					focusedRef.current = false;
					flush();
				}}
				onKeyDown={(e) => {
					if ((e.metaKey || e.ctrlKey) && e.key === "Enter") {
						e.preventDefault();
						flush();
					}
				}}
			/>
		</div>
	);
});

const SKIP_LAYER_TAGS = new Set(["head", "script", "style", "meta", "link", "title"]);

/** Recursive DOM layer row for the Layers tab. */
export const LayerRows = memo(function LayerRows({
	nodes,
	depth,
	selectedId,
	onPick,
}: {
	nodes: HtmlNode[];
	depth: number;
	selectedId?: string;
	onPick: (node: HtmlNode) => void;
}) {
	return (
		<>
			{nodes.map((node) => {
				if (SKIP_LAYER_TAGS.has(node.tag)) return null;
				if (node.tag === "html") return <LayerRows key={node.nodeId} nodes={node.children} depth={depth} selectedId={selectedId} onPick={onPick} />;
				const id = node.attrs.find((a) => a.name === "id")?.value;
				const cls = node.attrs.find((a) => a.name === "class")?.value.trim().split(/\s+/)[0];
				const active = node.nodeId === selectedId;
				const identifier = id ? `#${id}` : cls ? `.${cls}` : undefined;
				return (
					<div key={node.nodeId}>
						<button
							type="button"
							data-layer-id={node.nodeId}
							data-action-row=""
							aria-current={active || undefined}
							title={identifier}
							onClick={() => onPick(node)}
							style={{ paddingLeft: `min(${8 + depth * 12}px, 28%)` }}
							className={cn(
								"group/layer flex w-full items-center gap-1.5 rounded-md py-1 pr-2 text-left text-xs transition-colors hover:bg-accent",
								active && "font-medium",
							)}
						>
							<span className="max-w-1/2 shrink-0 truncate font-mono text-code-tag">&lt;{node.tag}&gt;</span>
							{identifier ? (
								<span className={cn("min-w-0 font-mono wrap-anywhere text-muted-foreground", !active && "truncate group-focus-visible/layer:whitespace-normal")}>
									{identifier}
								</span>
							) : null}
							<span className="min-w-0 flex-1 truncate text-muted-foreground">{node.textPreview}</span>
							<span className="shrink-0 font-mono text-[10px] text-muted-foreground">L{node.lineStart}</span>
						</button>
						{node.children.length ? <LayerRows nodes={node.children} depth={depth + 1} selectedId={selectedId} onPick={onPick} /> : null}
					</div>
				);
			})}
		</>
	);
});
