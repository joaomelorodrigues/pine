// Settings pages share one header and one column of groups. The group heading and its
// actions sit outside the card, so a list, a field group and an empty group line up.
import { ChevronDownIcon, ChevronLeftIcon, TriangleAlertIcon } from "lucide-react";
import { Children, useEffect, useState, type ComponentProps, type ReactNode } from "react";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardFooter } from "@/components/ui/card";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import { DialogContent } from "@/components/ui/dialog";
import { FieldGroup } from "@/components/ui/field";
import { ScrollArea } from "@/components/ui/scroll-area";
import { ScrollContent } from "@/components/scroll-content";
import { Separator } from "@/components/ui/separator";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { cn } from "cn";

export interface PageTab {
	id: string;
	label: string;
	count?: number;
	dirty?: boolean;
}

type Navigation = { tabs: PageTab[]; value: string; onChange: (id: string) => void };

export function Page({ title, lead, children, actions, back, navigation }: {
	title: ReactNode;
	lead?: ReactNode;
	children: ReactNode;
	actions?: ReactNode;
	back?: { label: string; onClick: () => void };
	navigation?: Navigation;
}) {
	const heading = <h1 data-slot="settings-title" className="min-w-0 text-xl font-semibold tracking-tight wrap-anywhere">{title}</h1>;
	return (
		<div data-slot="settings-page" className="@container/page mx-auto flex w-full max-w-[51.5rem] flex-col gap-4.5 px-4 pb-6 text-sm select-text @lg/settings:px-8">
			{navigation ? (
				<PageTabs {...navigation} heading={heading}>{children}</PageTabs>
			) : (
				<>
					<header className="flex min-h-15.5 flex-col justify-center gap-1 border-b py-3">
						{back ? (
							<Button variant="ghost" size="sm" className="-ml-2.5 self-start" onClick={back.onClick}>
								<ChevronLeftIcon data-icon="inline-start" />{back.label}
							</Button>
						) : null}
						<div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
							{heading}
							{actions ? <div className="flex max-w-full flex-wrap items-center gap-2">{actions}</div> : null}
						</div>
						{lead ? <p className="text-muted-foreground wrap-anywhere">{lead}</p> : null}
					</header>
					{children}
				</>
			)}
		</div>
	);
}

export function Section({ title, about, actions, footer, flush, children, className, contentClassName, ...rest }: {
	title?: ReactNode;
	about?: ReactNode;
	actions?: ReactNode;
	footer?: ReactNode;
	/** Divided lists supply their own insets, including the first and last row. */
	flush?: boolean;
	contentClassName?: string;
} & Omit<ComponentProps<"section">, "title" | "about">) {
	const hasBody = Children.toArray(children).length > 0;
	return (
		<section className={cn("flex min-w-0 scroll-mt-4 flex-col gap-2", className)} {...rest}>
			{title || about || actions ? (
				<header className="flex flex-wrap items-center justify-between gap-x-3 gap-y-2">
					{title || about ? (
						<div className={cn("flex min-w-0 grow flex-col gap-0.5 wrap-anywhere", about && "basis-44")}>
							{title ? <h2 className="font-semibold">{title}</h2> : null}
							{about ? <div className="text-[13px] leading-5 text-muted-foreground">{about}</div> : null}
						</div>
					) : null}
					{actions ? <div className="flex max-w-full flex-wrap items-center gap-2">{actions}</div> : null}
				</header>
			) : null}
			{hasBody || footer ? (
				<Card size="sm" className={cn("min-w-0 has-[>[data-slot=card-content]>[data-settings-rows]:only-child]:py-0", flush && "gap-0 py-0")}>
					{hasBody ? <CardContent className={cn(flush ? "px-0" : "px-3.5", contentClassName)}>{children}</CardContent> : null}
					{footer ? <CardFooter className="px-3.5 py-2">{footer}</CardFooter> : null}
				</Card>
			) : null}
		</section>
	);
}

/** Divide actual fields rather than React children: a conditional row may render nothing. */
export function SettingsRows({ children, className }: { children: ReactNode; className?: string }) {
	return (
		<FieldGroup data-settings-rows="" className={cn("gap-0 divide-y *:min-h-11 *:py-1.5", className)}>
			{children}
		</FieldGroup>
	);
}

/** Settings search also opens a disclosure when it targets a field inside it. */
export function Disclosure({ title, about, badge, defaultOpen = false, openWhen = false, children, className, ...rest }: {
	title: ReactNode;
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
	return (
		<Collapsible open={open} onOpenChange={setOpen}>
			<Card size="sm" className={cn("min-w-0 scroll-mt-4 gap-0 py-0", className)} {...rest}>
				<CollapsibleTrigger render={<Button variant="ghost" className={cn("h-auto min-h-11 w-full justify-between gap-3 px-3.5 py-2 text-left whitespace-normal", open && "rounded-b-none")} />}>
					<span className="flex min-w-0 flex-1 flex-col gap-0.5 wrap-anywhere">
						<span className="flex flex-wrap items-center gap-2">{title}{badge}</span>
						{about ? <span className="text-xs font-normal text-muted-foreground">{about}</span> : null}
					</span>
					<ChevronDownIcon className={cn("transition-transform duration-150", open && "rotate-180")} />
				</CollapsibleTrigger>
				<CollapsibleContent>
					<Separator />
					<CardContent className="px-3.5 py-3 has-[>[data-settings-rows]:only-child]:py-0">{children}</CardContent>
				</CollapsibleContent>
			</Card>
		</Collapsible>
	);
}

/** In narrow panes the section picker already names the page. Keep each tab whole. */
export function PageTabs({ tabs, value, onChange, children, heading }: Navigation & { children: ReactNode; heading?: ReactNode }) {
	return (
		<Tabs value={value} onValueChange={(v) => v && onChange(v)} className="min-w-0 gap-4.5">
			<header className={cn("flex flex-wrap items-center justify-between gap-x-4 border-b", heading ? "min-h-12 @3xl/settings:min-h-15.5" : "pb-1.5")}>
				{heading ? <div className="sr-only @3xl/settings:not-sr-only">{heading}</div> : null}
				<TabsList variant="line" className={cn("flex max-w-full flex-wrap justify-start gap-y-2 px-0 group-data-horizontal/tabs:h-auto", heading && "@3xl/settings:gap-x-1 @3xl/settings:py-0")}>
					{tabs.map((t) => (
						<TabsTrigger key={t.id} value={t.id} data-settings-tab={t.id} className={cn("h-[25px] flex-none @max-sm/settings:px-1", heading && "@3xl/settings:h-7 @3xl/settings:px-2 @3xl/settings:before:absolute @3xl/settings:before:inset-x-0 @3xl/settings:before:-inset-y-[17px]")}>
							{t.label}
							{t.count !== undefined && t.count > 0 ? <Badge variant="secondary" className="h-4 px-1.5 text-xs tabular-nums">{t.count}</Badge> : null}
							{t.dirty ? <span aria-label="unsaved changes" className="size-1.5 rounded-full bg-primary" /> : null}
						</TabsTrigger>
					))}
				</TabsList>
			</header>
			{children}
		</Tabs>
	);
}

/** Zero-gap ItemGroup modifier for flush divided lists inside Cards. */
export const FLUSH_LIST = "gap-0 has-data-[size=sm]:gap-0 has-data-[size=xs]:gap-0";

export function PageTabPanel({ className, ...props }: ComponentProps<typeof TabsContent>) {
	return <TabsContent className={cn("flex min-w-0 flex-col gap-4.5 [&[hidden]]:hidden", className)} {...props} />;
}

// Lists and fields share one control column. A picker spans both button cells on narrow panes.
export const CONTROL = "w-full @md/field-group:w-48";
export const PICKER = cn(CONTROL, "gap-1 px-1.5 text-[13px]");
// 28rem of field space plus the card's two 14px insets.
export const ACTION_GRID = "grid w-full grid-cols-2 gap-2 @min-[29.75rem]/page:w-48 @min-[29.75rem]/page:shrink-0 [&>[data-slot=select-trigger]]:col-span-full";
// Rows pairing a 192px selector with a 92px action button sit on one aligned horizontal line on wide panes,
// and fold into the 2-column 192px grid below @min-[36rem]/page.
export const SELECT_ACTION_GRID =
	"grid w-full grid-cols-2 gap-2 @min-[29.75rem]/page:w-48 @min-[29.75rem]/page:shrink-0 [&>[data-slot=select-trigger]]:col-span-full @min-[36rem]/page:flex @min-[36rem]/page:w-auto @min-[36rem]/page:flex-nowrap @min-[36rem]/page:items-center @min-[36rem]/page:justify-end @min-[36rem]/page:[&>[data-slot=select-trigger]]:w-48 @min-[36rem]/page:[&>[data-slot=select-trigger]]:shrink-0";
// Shared column width for repeated section header create buttons so stacked headers line up cleanly.
export const SECTION_ACTION = "@min-[29.75rem]/page:w-40";

/** Model names can be longer than their trigger. Let options use the available width and wrap. */
export const LIST = "w-auto min-w-(--anchor-width) max-w-(--available-width) [&_[data-slot=select-item]>span:first-child]:min-w-0";

export function Wrapped({ children }: { children: ReactNode }) {
	return <span className="min-w-0 whitespace-normal wrap-anywhere">{children}</span>;
}

export function Control({ children }: { children: ReactNode }) {
	return <div data-slot="setting-control" className="flex min-w-0 flex-wrap items-center justify-end gap-2">{children}</div>;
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
