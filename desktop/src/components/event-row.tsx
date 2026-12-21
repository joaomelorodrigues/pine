import { useMemo, useState } from "react";
import { InfoIcon, ZapIcon } from "lucide-react";
import { cn } from "cn";
import { CodeBlock, CodeBlockActions, CodeBlockContent, CodeBlockCopyButton } from "@/components/ui/code-block";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { Trace, TraceCollapsible, TraceCollapsibleContent, TraceCollapsibleTrigger, TraceDescription, TraceIcon, TraceLine, TraceTitle } from "@/components/ui/trace";
import { formatEvent, type EventGroup } from "../event-format.ts";

const clockTime = (ms: number | undefined): string => {
	if (!ms) return "";
	const d = new Date(ms);
	return Number.isNaN(d.getTime()) ? "" : d.toLocaleTimeString("sv-SE");
};

function FieldGroups({ groups }: { groups: EventGroup[] }) {
	return (
		<div className="flex flex-col gap-2">
			{groups.map((group, gi) => (
				<div key={gi} className="flex flex-col gap-1.5 rounded-lg border border-border bg-muted/30 px-3 py-2.5">
					{group.title ? <div className="text-xs font-medium text-muted-foreground">{group.title}</div> : null}
					<dl className="grid grid-cols-[minmax(4.5rem,auto)_1fr] gap-x-3 gap-y-1 text-xs leading-relaxed">
						{group.fields.map((f) => (
							<div key={f.key} className="contents">
								<dt className="text-muted-foreground">{f.label}</dt>
								<dd className={cn("min-w-0 wrap-anywhere text-foreground", f.mono && "font-mono")}>{f.value}</dd>
							</div>
						))}
					</dl>
				</div>
			))}
		</div>
	);
}

/**
 * An incoming event or pine system note in the conversation stream: rendered as a quiet `Trace` line
 * (matching tool calls and compaction), collapsed by default and expandable into structured fields + raw JSON/text.
 */
export function EventRow({ label, body, meta: extraMeta, pine, steered, at }: { label: string; body: string; meta?: string[]; pine?: boolean; steered?: boolean; at?: number }) {
	const [open, setOpen] = useState(false);
	const [view, setView] = useState<"details" | "raw">("details");
	const formatted = useMemo(() => formatEvent(label, body, steered), [label, body, steered]);
	const hasGroups = Boolean(formatted.groups?.length);
	const headline = formatted.summary ? `${formatted.title} · ${formatted.summary}` : formatted.title;
	const meta = [...formatted.meta, ...(extraMeta ?? [])].filter(Boolean).join(" · ");
	const time = clockTime(at);
	const subtitle = [formatted.topic, time].filter(Boolean).join(" · ");

	const line = (
		<TraceLine>
			<TraceIcon>{pine ? <InfoIcon /> : <ZapIcon />}</TraceIcon>
			<TraceTitle title={headline}>
				<span className="font-medium text-foreground">{formatted.title}</span>
				{formatted.summary ? <> · {formatted.summary}</> : null}
			</TraceTitle>
			{meta ? <TraceDescription>{meta}</TraceDescription> : null}
		</TraceLine>
	);

	if (!formatted.expandable) {
		return (
			<Trace data-item="event" data-pine={pine ? "" : undefined} className="select-text">
				{line}
			</Trace>
		);
	}

	return (
		<Trace data-item="event" data-pine={pine ? "" : undefined} className="select-text">
			<TraceCollapsible open={open} onOpenChange={setOpen}>
				<TraceCollapsibleTrigger>{line}</TraceCollapsibleTrigger>
				<TraceCollapsibleContent>
					<div className="flex flex-col gap-2">
						{(subtitle || (hasGroups && formatted.isJson)) ? (
							<div className="flex flex-wrap items-center justify-between gap-2">
								{subtitle ? <span className="min-w-0 truncate font-mono text-xs text-muted-foreground">{subtitle}</span> : <span />}
								{hasGroups && formatted.isJson ? (
									<ToggleGroup
										aria-label="Event payload view"
										variant="outline"
										size="sm"
										spacing={0}
										value={[view]}
										onValueChange={(v) => v[0] && setView(v[0] as "details" | "raw")}
									>
										<ToggleGroupItem value="details">Details</ToggleGroupItem>
										<ToggleGroupItem value="raw">JSON</ToggleGroupItem>
									</ToggleGroup>
								) : null}
							</div>
						) : null}
						{hasGroups && view === "details" ? (
							<FieldGroups groups={formatted.groups!} />
						) : (
							<CodeBlock size="sm">
								<CodeBlockActions>
									<CodeBlockCopyButton value={formatted.raw} />
								</CodeBlockActions>
								<CodeBlockContent wrap>{formatted.raw}</CodeBlockContent>
							</CodeBlock>
						)}
					</div>
				</TraceCollapsibleContent>
			</TraceCollapsible>
		</Trace>
	);
}
