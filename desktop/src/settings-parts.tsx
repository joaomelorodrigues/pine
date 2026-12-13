// The parts every page of Settings is made of, so that all of them look alike: Settings.tsx and
// BrowserAccess.tsx draw their pages with these and stock components, and nothing else frames a page.
import { ChevronDownIcon, ChevronLeftIcon, TriangleAlertIcon } from "lucide-react";
import { Children, Fragment, isValidElement, useEffect, useState, type ComponentProps, type ReactNode } from "react";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardAction, CardContent, CardDescription, CardFooter, CardHeader, CardTitle } from "@/components/ui/card";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import { DialogContent } from "@/components/ui/dialog";
import { FieldGroup, FieldSeparator } from "@/components/ui/field";
import { ScrollArea } from "@/components/ui/scroll-area";
import { ScrollContent } from "@/components/scroll-content";
import { Separator } from "@/components/ui/separator";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { useTabStrip } from "@/hooks/use-tab-strip";
import { cn } from "cn";

// One rhythm for every page:
// - Page: header (optional back button, title, concise lead, right-aligned actions), then a uniform vertical
//   stack of bounded blocks (Section cards, Disclosures, Alerts, or PageTabs).
// - Section: a stock Card with a bordered CardHeader (title, optional one-line description, optional right-aligned
//   CardAction) and CardContent. When there is no body content (e.g. a compact empty card), only CardHeader renders.
// - SettingsRows: a stock FieldGroup that separates consecutive settings rows with stock FieldSeparators, so
//   every setting has clear boundaries and aligns its text on the same left edge as the CardHeader.
// - Disclosure: a stock Collapsible inside a Card for secondary or expert settings, collapsed to one clean row
//   until opened (or auto-opened when Settings search targets something inside it).
// - PageTabs: stock line Tabs that keep multi-part pages (Models, Agents, Events, Storage) short and scannable.
//
// Button variants follow docs/dev/desktop.md:
// - default (filled): finishes what you are doing (submit, Save changes, Restart to update). At most one in view.
// - outline: opens, adds, changes or shows something (New…, Add…, Connect…, Sign in, Change…).
// - ghost: removes or backs out (Remove on a row, Sign out, Discard, back).
// - destructive: the last step of what cannot be undone (Remove… on an agent's page, confirmation buttons).

export function Page({ title, lead, children, actions, back }: { title: ReactNode; lead?: ReactNode; children: ReactNode; actions?: ReactNode; back?: { label: string; onClick: () => void } }) {
	return (
		<div data-slot="settings-page" className="mx-auto flex w-full max-w-3xl flex-col gap-6 px-4 pt-6 pb-16 text-sm select-text @lg/settings:px-8 @lg/settings:pt-8">
			<header className="flex flex-col gap-1">
				{back ? (
					<Button variant="ghost" size="sm" className="-ml-2.5 self-start" onClick={back.onClick}>
						<ChevronLeftIcon data-icon="inline-start" />
						{back.label}
					</Button>
				) : null}
				<div className="flex flex-wrap items-start gap-x-4 gap-y-3">
					<div className="flex min-w-0 grow basis-72 flex-col gap-1 wrap-anywhere">
						<h1 data-slot="settings-title" className="text-xl font-semibold tracking-tight">{title}</h1>
						{lead ? <p className="max-w-2xl text-muted-foreground">{lead}</p> : null}
					</div>
					{actions ? <div className="flex max-w-full flex-wrap items-center gap-2">{actions}</div> : null}
				</div>
			</header>
			<div className="flex flex-col gap-5">{children}</div>
		</div>
	);
}

/**
 * A bounded group on a Settings page: a stock Card with an optional bordered header (title, concise subtitle,
 * right-aligned actions), body content, and optional footer. When `children` is empty, only the header renders
 * so empty optional cards stay compact.
 */
export function Section({
	title,
	tocTitle,
	about,
	actions,
	footer,
	flush = false,
	children,
	className,
	contentClassName,
	...rest
}: {
	title?: ReactNode;
	tocTitle?: string;
	about?: ReactNode;
	actions?: ReactNode;
	footer?: ReactNode;
	/** Edge-to-edge divided list body: removes Card's internal gap and bottom padding so items sit flush under CardHeader's divider and align at 16px via px-4 on each row. */
	flush?: boolean;
	children?: ReactNode;
	contentClassName?: string;
} & Omit<ComponentProps<typeof Card>, "title" | "about">) {
	const hasHeader = Boolean(title || about || actions);
	const hasBody = children !== undefined && children !== null && children !== false;
	const label = tocTitle ?? (typeof title === "string" ? title : undefined);
	return (
		<Card
			data-toc-title={label}
			className={cn(
				"min-w-0 scroll-mt-6",
				flush && hasBody && (hasHeader ? "gap-0 pb-0" : "gap-0 py-0"),
				className,
			)}
			{...rest}
		>
			{hasHeader ? (
				<CardHeader className={cn("flex flex-wrap gap-2", hasBody && "border-b")}>
					{title || about ? (
						<div className="flex min-w-0 grow basis-48 flex-col gap-1 wrap-anywhere">
							{title ? <CardTitle>{title}</CardTitle> : null}
							{about ? <CardDescription>{about}</CardDescription> : null}
						</div>
					) : null}
					{actions ? <CardAction className="flex max-w-full flex-wrap items-center gap-2">{actions}</CardAction> : null}
				</CardHeader>
			) : null}
			{hasBody ? <CardContent className={cn(flush && "px-0", contentClassName)}>{children}</CardContent> : null}
			{footer ? <CardFooter>{footer}</CardFooter> : null}
		</Card>
	);
}

/** Flatten nested fragments/arrays and drop empty slots so dividers never double up or trail. */
function collectRows(node: ReactNode, out: ReactNode[] = []): ReactNode[] {
	for (const child of Children.toArray(node)) {
		if (isValidElement<{ children?: ReactNode }>(child) && child.type === Fragment) collectRows(child.props.children, out);
		else if (child !== "") out.push(child);
	}
	return out;
}

/**
 * A list of settings fields inside a Section: stock FieldGroup with stock FieldSeparators inserted cleanly
 * between every two rendered rows, so each setting has a clear boundary without manual separator bookkeeping.
 */
export function SettingsRows({ children, className }: { children: ReactNode; className?: string }) {
	const rows = collectRows(children);
	if (!rows.length) return null;
	return (
		<FieldGroup className={cn("gap-4", className)}>
			{rows.map((row, i) => (
				<Fragment key={isValidElement(row) && row.key !== null ? row.key : i}>
					{i > 0 ? <FieldSeparator /> : null}
					{row}
				</Fragment>
			))}
		</FieldGroup>
	);
}

/**
 * Secondary or expert settings tucked into one clean expandable Card: collapsed by default so everyday
 * pages stay short and scannable, and auto-opened whenever `openWhen` turns true (e.g. from Settings search).
 */
export function Disclosure({
	title,
	tocTitle,
	about,
	badge,
	defaultOpen = false,
	openWhen = false,
	children,
	className,
	...rest
}: {
	title: ReactNode;
	tocTitle?: string;
	about?: ReactNode;
	badge?: ReactNode;
	defaultOpen?: boolean;
	openWhen?: boolean;
	children: ReactNode;
} & Omit<ComponentProps<typeof Card>, "title" | "about">) {
	const [open, setOpen] = useState(defaultOpen || openWhen);
	useEffect(() => {
		if (openWhen) setOpen(true);
	}, [openWhen]);
	const label = tocTitle ?? (typeof title === "string" ? title : undefined);
	return (
		<Collapsible open={open} onOpenChange={setOpen}>
			<Card data-toc-title={label} data-toc-open={open ? "true" : "false"} className={cn("min-w-0 scroll-mt-6 gap-0 py-0", className)} {...rest}>
				<CollapsibleTrigger
					render={
						<Button
							data-toc-trigger=""
							variant="ghost"
							className={cn(
								"h-auto w-full items-center justify-between gap-3 rounded-xl px-4 py-3 text-left font-normal hover:bg-muted/50",
								open && "rounded-b-none",
							)}
						/>
					}
				>
					<span className="flex min-w-0 flex-1 flex-col gap-0.5">
						<span className="flex flex-wrap items-center gap-2 font-medium text-foreground">
							{title}
							{badge}
						</span>
						{about ? <span className="text-xs font-normal whitespace-normal text-muted-foreground">{about}</span> : null}
					</span>
					<ChevronDownIcon className={cn("shrink-0 text-muted-foreground transition-transform duration-150", open && "rotate-180")} />
				</CollapsibleTrigger>
				<CollapsibleContent>
					<Separator />
					<CardContent className="py-4">{children}</CardContent>
				</CollapsibleContent>
			</Card>
		</Collapsible>
	);
}

export interface PageTab {
	id: string;
	label: string;
	count?: number;
	dirty?: boolean;
}

/**
 * Stock line Tabs for pages with distinct sub-views (Models, Agents, Events, Storage), keeping each view
 * short instead of stacking unrelated sections vertically.
 */
export function PageTabs({ tabs, value, onChange, children }: { tabs: PageTab[]; value: string; onChange: (id: string) => void; children: ReactNode }) {
	const strip = useTabStrip(value);
	return (
		<Tabs value={value} onValueChange={(v) => v && onChange(v)} className="gap-5">
			<div ref={strip} className="flex overflow-x-auto border-b pb-1.5">
				<TabsList variant="line" className="shrink-0 justify-start px-0">
					{tabs.map((t) => (
						<TabsTrigger key={t.id} value={t.id} data-settings-tab={t.id} data-toc-tab-label={t.label} className="flex-none">
							{t.label}
							{t.count !== undefined && t.count > 0 ? <Badge variant="secondary" className="h-4 px-1.5 text-xs tabular-nums">{t.count}</Badge> : null}
							{t.dirty ? <span aria-label="unsaved changes" className="size-1.5 rounded-full bg-primary" /> : null}
						</TabsTrigger>
					))}
				</TabsList>
			</div>
			{children}
		</Tabs>
	);
}

/** Zero-gap ItemGroup modifier for flush divided lists inside Cards (overrides stock ItemGroup's has-data-[size=sm]:gap-2.5). */
export const FLUSH_LIST = "gap-0 has-data-[size=sm]:gap-0 has-data-[size=xs]:gap-0";

export function PageTabPanel({ className, ...props }: ComponentProps<typeof TabsContent>) {
	return <TabsContent className={cn("flex flex-col gap-5 [&[hidden]]:hidden", className)} {...props} />;
}

/** The width of a control in a row: one column for all of them, the whole row where it is narrow. */
export const CONTROL = "w-full @md/field-group:w-52";

/**
 * The width of a select's list: at least its control's, as wide as its longest option where there is room,
 * and never wider than the room. Stock draws the list as wide as the control, and a model's name
 * (`fireworks/accounts/<account>/routers/<model>`) is wider than a column, so it was cut in the list too and
 * could be read nowhere. An option that does not fit even so wraps (`Wrapped`).
 */
export const LIST = "w-auto min-w-(--anchor-width) max-w-(--available-width) [&_[data-slot=select-item]>span:first-child]:min-w-0";

/** An option's text that wraps where the list has no room for it, rather than being cut: stock keeps it on one line. */
export function Wrapped({ children }: { children: ReactNode }) {
	return <span className="min-w-0 whitespace-normal wrap-anywhere">{children}</span>;
}

/** Where a row's control goes: right-aligned, with whatever buttons go with it. */
export function Control({ children }: { children: ReactNode }) {
	return <div className="flex min-w-0 flex-wrap items-center justify-end gap-2">{children}</div>;
}

/** Reserve space for the dialog's own header and actions. If even those crowd out the field
 * viewport, let the whole dialog scroll rather than shrinking the viewport to nothing. */
export function SettingsDialog({ className, ...props }: Omit<ComponentProps<typeof DialogContent>, "className"> & { className?: string }) {
	return (
		<DialogContent
			showCloseButton={false}
			className={cn(
				"flex max-h-[calc(100dvh-2rem)] flex-col overflow-y-auto wrap-anywhere",
				"*:data-[slot=dialog-header]:shrink-0 *:data-[slot=dialog-footer]:shrink-0 *:data-[slot=scroll-area]:min-h-24",
				className,
			)}
			{...props}
		/>
	);
}

export function DialogFields({ className, ...props }: ComponentProps<typeof FieldGroup>) {
	return (
		<ScrollArea className="-mx-4 flex min-h-0 min-w-0 flex-col *:data-[slot=scroll-area-viewport]:scroll-fade">
			<ScrollContent>
				<FieldGroup className={cn("px-4", className)} {...props} />
			</ScrollContent>
		</ScrollArea>
	);
}

/** Why something did not load, in place of what it would show. */
export function Failed({ error }: { error: string }) {
	return <Alert variant="destructive"><TriangleAlertIcon /><AlertDescription className="min-w-0 wrap-anywhere">{error}</AlertDescription></Alert>;
}
