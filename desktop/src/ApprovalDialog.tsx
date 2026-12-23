import { cn } from "cn";
import { ChevronDownIcon } from "lucide-react";
import { Fragment, type ReactNode, useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardFooter, CardHeader, CardTitle } from "@/components/ui/card";
import { CodeBlock, CodeBlockActions, CodeBlockContent, CodeBlockCopyButton, CodeBlockFooter, CodeBlockLine } from "@/components/ui/code-block";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import { Field, FieldDescription, FieldGroup, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { ScrollArea } from "@/components/ui/scroll-area";
import { Separator } from "@/components/ui/separator";
import { ScrollContent } from "@/components/scroll-content";
import { type HostedCard, useHostedCard } from "@/components/question-card";
import type { Approval } from "./api.ts";
import { moreCountLabel, resolveApprovalDetails } from "./approval-view.ts";
import { store } from "./model.ts";

/** A label that reads "name: what it is" or "NAME (what it is)" is its name and, under it, the rest. */
export const labelParts = (label: string): [string, string] => {
	const m = label.match(/^([\w.-]+): ([\s\S]+)$/) ?? label.match(/^([\w.-]+) \(([\s\S]+)\)$/);
	return m ? [m[1], m[2]] : [label, ""];
};

/** Registered on the composer host while a secret approval input is expanded, so pasting into the composer never leaks a key. */
const SECRET_HOSTED: HostedCard = { secret: true, placeholder: "Paste the key in the field above, not here" };
/** Registered on the composer host while a non-secret approval input is expanded. */
const INPUT_HOSTED: HostedCard = { placeholder: "Fill in the field above, not here" };
/** Registered on the composer host while a blocking approval waits above the composer. */
export const APPROVAL_HOSTED: HostedCard = { placeholder: "Approve or deny above, or queue a message…" };

/** Scroll cap for an expanded inline approval or secret form inside the composer rail. */
export const RAIL_APPROVAL_SCROLL = "flex max-h-[min(20rem,34dvh)] min-h-0 min-w-0 flex-col *:data-[slot=scroll-area-viewport]:scroll-fade-y [@media(max-height:48rem)]:in-[[data-rail-item]]:max-h-none";
const MIN_APPROVAL_CONTEXT = 144;

/**
 * Whether the keyboard is free to auto-focus a docked question card or secret input: nothing
 * focused, or the composer focused with nothing typed, and no modal dialog open on top.
 */
export function keyboardFree(): boolean {
	if (document.querySelector("[role=dialog], [role=alertdialog]")) return false;
	const field = document.activeElement;
	if (!field || field === document.body) return true;
	if (field instanceof HTMLTextAreaElement && Boolean(field.closest("[data-slot=composer]")) && !field.value.trim()) return true;
	return false;
}

/**
 * Static code/command block inside an approval card. Follows shadcn's `CodeBlock` Show More
 * pattern (`overflow-y-hidden scroll-fade-y` while collapsed, full height when expanded) so
 * commands read from line 1 and never nest a second vertical scrollbar inside the approval's
 * own `ScrollArea`.
 */
function ApprovalCodeBlock({ text, collapsible = true }: { text: string; collapsible?: boolean }) {
	const [expanded, setExpanded] = useState(false);
	const [overflows, setOverflows] = useState(false);
	const id = useId();
	const contentRef = useRef<HTMLPreElement>(null);
	const lines = text.split("\n");

	useEffect(() => {
		setExpanded(false);
	}, [text]);

	useLayoutEffect(() => {
		if (!collapsible || expanded) return;
		const el = contentRef.current;
		if (!el) return;
		el.scrollTop = 0;
		// Hysteresis (4px to enter, 1px to leave) avoids oscillating when `CodeBlockFooter`
		// mounts and trims 2px of bottom padding (`pb-2.5` -> `pb-2`).
		const measure = () => setOverflows((prev) => el.scrollHeight > el.clientHeight + (prev ? 1 : 4));
		measure();
		if (typeof ResizeObserver === "undefined") return;
		const observer = new ResizeObserver(measure);
		observer.observe(el);
		return () => observer.disconnect();
	}, [collapsible, expanded, text]);

	const capped = collapsible && !expanded;
	const showToggle = collapsible && (overflows || expanded);
	return (
		<CodeBlock size="sm" className="select-text">
			<CodeBlockActions>
				<CodeBlockCopyButton value={text} />
			</CodeBlockActions>
			<CodeBlockContent
				id={id}
				ref={contentRef}
				wrap
				tabIndex={-1}
				className={cn(
					"[&_[data-slot=code-block-line]]:min-w-0 overflow-y-hidden",
					capped && "max-h-36",
					capped && overflows && "scroll-fade-y",
				)}
			>
				{lines.map((line, i) => (
					<CodeBlockLine key={i}>{line}</CodeBlockLine>
				))}
			</CodeBlockContent>
			{showToggle ? (
				<CodeBlockFooter className="justify-center">
					<Button
						variant="ghost"
						size="xs"
						aria-expanded={expanded}
						aria-controls={id}
						onClick={() => setExpanded((v) => !v)}
					>
						{expanded ? "Show less" : "Show more"}
					</Button>
				</CodeBlockFooter>
			) : null}
		</CodeBlock>
	);
}

/** Why pine asks, and what each yes would cover. */
export function Why({ req }: { req: Approval }) {
	return (
		<div className="contents wrap-anywhere">
			<div>Why pine is asking: {req.why}</div>
			{req.holds ? <div>“Allow” covers {req.holds}, so pine will not ask about it again there.</div> : null}
			{req.remember ? <div>“Always here” stops asking about {req.remember} in this conversation.</div> : null}
			{req.persist ? <div>“Always allow” saves a persistent rule for {req.persist.label}.</div> : null}
			{!req.remember && !req.holds && !req.persist && !req.inputs?.length ? <div>pine asks about this each time. It has no “always” option.</div> : null}
		</div>
	);
}

/**
 * The structured sections of an approval inside a stock `Card` (`size="sm"`): headline, compact
 * label/value facts, optional command/code block, and a collapsible secondary block (wake-up note,
 * skill instructions, arguments), divided by stock `Separator`s so every band shares one border and
 * one inset. Callers that already own the outer `Card` render this directly so borders never double-nest.
 */
export function ApprovalSections({
	req,
	asHeader = false,
	flushBottom = true,
	hideHeadline = false,
	meta,
}: {
	req: Approval;
	asHeader?: boolean;
	flushBottom?: boolean;
	/** Omit the top headline band when the enclosing header or accordion row already displays it (unless there are no other detail sections). */
	hideHeadline?: boolean;
	meta?: ReactNode;
}) {
	const details = resolveApprovalDetails(req);
	const hasBody = Boolean(details.facts?.length || details.code || details.more);
	/** A command says what it is for in plain words, which take the place of the headline. */
	const plain = Boolean(details.said || details.does);
	const showHeadline = !plain && (!hideHeadline || !hasBody || Boolean(meta));
	let firstBand = !showHeadline && !plain;
	const leadSeparator = () => {
		if (firstBand) {
			firstBand = false;
			return null;
		}
		return <Separator />;
	};
	return (
		<>
			{showHeadline ? (
				asHeader ? (
					<CardHeader className="py-3">
						<CardTitle className="wrap-anywhere">{details.headline}</CardTitle>
					</CardHeader>
				) : (
					<CardContent className="flex flex-col gap-1 py-2.5">
						<div className="font-medium text-foreground wrap-anywhere">{details.headline}</div>
						{meta}
					</CardContent>
				)
			) : null}
			{plain ? (
				<CardContent className="flex flex-col gap-1 py-2.5" data-slot="approval-plain">
					{details.said ? <div className="text-sm font-medium wrap-anywhere text-foreground">{details.said}</div> : null}
					<div className="text-xs text-muted-foreground wrap-anywhere">
						{[details.said ? `In ${req.agent}'s own words.` : "", details.does ? `Pine sees that it ${details.does}.` : ""].filter(Boolean).join(" ")}
					</div>
				</CardContent>
			) : null}
			{details.facts?.length ? (
				<>
					{leadSeparator()}
					<CardContent className="py-2.5">
						<dl className="grid grid-cols-[fit-content(40%)_1fr] items-baseline gap-x-4 gap-y-1.5 text-xs wrap-anywhere">
							{details.facts.map((f, i) => (
								<Fragment key={`${f.label}-${i}`}>
									<dt className="text-muted-foreground">{f.label}</dt>
									<dd className="min-w-0 wrap-anywhere text-foreground">
										{f.mono ? <code className="font-mono">{f.value}</code> : f.value}
									</dd>
								</Fragment>
							))}
						</dl>
					</CardContent>
				</>
			) : null}
			{details.code ? (
				<>
					{leadSeparator()}
					<CardContent className="py-2.5">
						{/* A dangerous one is never folded: the owner sees all of it. */}
						<ApprovalCodeBlock text={details.code} collapsible={!req.critical} />
					</CardContent>
				</>
			) : null}
			{details.more ? (
				<>
					{leadSeparator()}
					<Collapsible>
						<CollapsibleTrigger
							render={
								<Button
									variant="ghost"
									className={cn(
										"group/more h-auto w-full items-center justify-between gap-2 rounded-none px-3 py-2 text-left font-normal hover:bg-muted/50 aria-expanded:bg-transparent aria-expanded:hover:bg-muted/50",
										flushBottom && "rounded-b-xl data-panel-open:rounded-b-none",
									)}
								/>
							}
						>
							<span className="flex min-w-0 flex-wrap items-baseline gap-x-2 gap-y-1">
								<span className="font-medium whitespace-normal wrap-anywhere text-foreground">{details.more.label}</span>
								<span className="text-muted-foreground tabular-nums">{moreCountLabel(details.more.text)}</span>
							</span>
							<ChevronDownIcon className="text-muted-foreground transition-transform duration-150 group-data-panel-open/more:rotate-180" />
						</CollapsibleTrigger>
						<CollapsibleContent>
							<Separator />
							<CardContent className="py-2.5">
								{details.more.mono ? (
									<ApprovalCodeBlock text={details.more.text} collapsible={false} />
								) : (
									<div className="leading-relaxed whitespace-pre-wrap wrap-anywhere text-foreground select-text">
										{details.more.text}
									</div>
								)}
							</CardContent>
						</CollapsibleContent>
					</Collapsible>
				</>
			) : null}
		</>
	);
}

/** Structured approval content framed in one unified `Card`. */
export function ApprovalBody({ req }: { req: Approval }) {
	return (
		<Card size="sm" className="min-w-0 gap-0 py-0 select-text">
			<ApprovalSections req={req} asHeader />
		</Card>
	);
}

export interface ApprovalDecisionHandler {
	(id: string, allow: boolean, always?: boolean, values?: Record<string, string>, persist?: boolean): void;
}

/**
 * Inline approval & secret-input body rendered inside the composer dock (both single-card mode and
 * an expanded Variant B Accordion Rail row). Never blocks the window with a centered modal.
 */
export function ApprovalInlineContent({
	req,
	autoFocus = false,
	hideHeadline = true,
	onDecide,
}: {
	req: Approval;
	/** Auto-focus the first secret/text input when the tab is active and the keyboard is free. */
	autoFocus?: boolean;
	hideHeadline?: boolean;
	/** Override decision handler (for Storybook/previews); defaults to `store.decide`. */
	onDecide?: ApprovalDecisionHandler;
}) {
	const fields = req.inputs ?? [];
	const hasSecret = fields.some((f) => f.secret !== false);
	useHostedCard(hasSecret ? SECRET_HOSTED : fields.length ? INPUT_HOSTED : APPROVAL_HOSTED);

	const [values, setValues] = useState<Record<string, string>>({});
	const [tried, setTried] = useState(false);
	const first = useRef<HTMLInputElement>(null);
	const missing = (name: string) => tried && !values[name]?.trim();

	const send: ApprovalDecisionHandler = onDecide ?? ((id, allow, always, vals, persist) => void store.decide(id, allow, always, vals, false, persist));

	const allow = (always = false, persist = false) => {
		if (fields.length) {
			setTried(true);
			const empty = fields.find((f) => !values[f.name]?.trim());
			if (empty) {
				document.getElementById(`ap-${req.id}-${empty.name}`)?.focus();
				return;
			}
			send(req.id, true, false, Object.fromEntries(fields.map((f) => [f.name, values[f.name].trim()])), false);
			return;
		}
		send(req.id, true, always, undefined, persist);
	};

	// Auto-focus first secret/text input only if the owner isn't typing in the composer.
	useEffect(() => {
		if (!fields.length || !autoFocus) return;
		if (keyboardFree() && first.current) {
			first.current.focus({ preventScroll: true });
			first.current.scrollIntoView({ block: "nearest" });
		}
		// eslint-disable-next-line react-hooks/exhaustive-deps
	}, [req.id]);

	// Reserve the full footer, including wrapped rows. If the dock or rail can't also show
	// the heading and a command, let it scroll the request and its decisions together.
	const approval = useRef<HTMLDivElement>(null);
	const footer = useRef<HTMLDivElement>(null);
	useLayoutEffect(() => {
		const card = approval.current;
		const row = card?.parentElement;
		const actions = footer.current;
		if (!card || !row || !actions) return;
		const viewport = "[data-slot=scroll-area-viewport]";
		const host = row.closest<HTMLElement>(viewport);
		const dock = host?.parentElement?.closest(viewport);
		const fit = () => {
			if (host) {
				const header = card.getBoundingClientRect().top - row.getBoundingClientRect().top;
				const room = host.clientHeight - header;
				card.style.maxHeight = room - actions.offsetHeight >= MIN_APPROVAL_CONTEXT ? `${room}px` : "";
			}
			const focused = document.activeElement;
			if (focused instanceof HTMLElement && card.contains(focused)) {
				if (card.style.maxHeight) row.scrollIntoView({ block: "nearest" });
				focused.scrollIntoView({ block: "nearest" });
			}
		};
		fit();
		let frame = 0;
		const observer = new ResizeObserver(() => {
			cancelAnimationFrame(frame);
			frame = requestAnimationFrame(fit);
		});
		observer.observe(host ?? card);
		if (dock) observer.observe(dock);
		if (row.firstElementChild) observer.observe(row.firstElementChild);
		observer.observe(actions);
		return () => {
			observer.disconnect();
			cancelAnimationFrame(frame);
		};
	}, []);

	const decisions = (
		<CardFooter ref={footer} className="shrink-0 flex-wrap justify-end gap-2 py-2 [&_button]:scroll-my-2">
			<Button className="me-auto" size="sm" variant={fields.length ? "ghost" : "destructive"} data-action="deny" onClick={() => send(req.id, false)}>
				{fields.length ? "Cancel" : "Deny"}
			</Button>
			{req.remember && !fields.length ? (
				<Button size="sm" variant="outline" data-action="always" onClick={() => allow(true)}>
					Always here
				</Button>
			) : null}
			<div className="flex flex-wrap justify-end gap-2">
				{req.persist && !fields.length ? (
					<Button size="sm" variant="outline" data-action="persist" onClick={() => allow(false, true)}>
						Always allow
					</Button>
				) : null}
				<Button size="sm" data-action="allow" onClick={() => allow()}>
					{fields.length ? "Save and allow" : req.holds ? "Allow" : "Allow once"}
				</Button>
			</div>
		</CardFooter>
	);
	return (
		<div ref={approval} className="flex min-h-0 flex-col" data-approval={req.id} data-tool={req.tool} data-inputs={fields.length || undefined}>
			<ScrollArea className={RAIL_APPROVAL_SCROLL}>
				<ScrollContent className="flex flex-col">
					<ApprovalSections
						req={req}
						flushBottom={false}
						hideHeadline={hideHeadline}
						meta={req.task ? <div className="text-xs text-muted-foreground wrap-anywhere">{req.agent}, task #{req.task}</div> : undefined}
					/>
					<Separator />
					<CardContent className="flex flex-col gap-1 py-2.5 text-xs text-muted-foreground">
						<Why req={req} />
					</CardContent>
					{fields.length ? (
						<>
							<Separator />
							<CardContent className="py-2.5">
								<FieldGroup className="gap-3 wrap-anywhere">
									{fields.map((f, i) => {
										const [name, about] = labelParts(f.label ?? f.name);
										const inputId = `ap-${req.id}-${f.name}`;
										return (
											<Field key={f.name} data-invalid={missing(f.name) || undefined}>
												<FieldLabel htmlFor={inputId} className="max-w-full flex-wrap gap-y-1 text-xs">
													<span className="min-w-0 font-mono">{name}</span>
													{fields.length > 1 ? <span className="whitespace-nowrap text-muted-foreground"> · {i + 1} of {fields.length}</span> : null}
												</FieldLabel>
												{about ? <FieldDescription className="text-xs">{about}</FieldDescription> : null}
												<Input
													id={inputId}
													ref={i === 0 ? first : undefined}
													className="scroll-mt-20 scroll-mb-4"
													aria-invalid={missing(f.name) || undefined}
													type={f.secret !== false ? "password" : "text"}
													autoComplete="off"
													spellCheck={false}
													placeholder={`Paste ${name}…`}
													value={values[f.name] ?? ""}
													onChange={(e) => setValues({ ...values, [f.name]: e.target.value })}
													onKeyDown={(e) => e.key === "Enter" && allow()}
												/>
												{i === fields.length - 1 ? (
													<FieldDescription className="text-xs">
														{hasSecret
															? "Saved in pine's .env file only. Never reaches the agent or the model."
															: "pine cannot allow this without it."}
													</FieldDescription>
												) : null}
											</Field>
										);
									})}
								</FieldGroup>
							</CardContent>
						</>
					) : null}
				</ScrollContent>
			</ScrollArea>
			{decisions}
		</div>
	);
}
