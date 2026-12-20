import {
	ArrowRightIcon,
	BellIcon,
	CheckIcon,
	ChevronDownIcon,
	ChevronUpIcon,
	ShieldAlertIcon,
	XIcon,
} from "lucide-react";
import { useEffect, useId, useRef, useState } from "react";
import { cn } from "cn";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Field, FieldDescription, FieldGroup, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Kbd } from "@/components/ui/kbd";
import { Questionnaire, QuestionnaireChoice, QuestionnaireChoiceDescription, QuestionnaireChoices, QuestionnaireItem } from "@/components/ui/questionnaire";
import { Separator } from "@/components/ui/separator";
import { TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { AgentAvatar } from "@/components/agent-avatar";
import { HoverTooltip } from "@/components/hover-tooltip";
import { useIsMobile } from "@/hooks/use-mobile";
import type { Approval, KeptQuestion } from "./api.ts";
import { ApprovalBody, labelParts, Why } from "./ApprovalDialog.tsx";
import { approvalHeadline } from "./approval-view.ts";
import {
	type AttentionGroup,
	type AttentionItem,
	groupAttentionByAgent,
	isDismissibleKind,
	summarizeAttention,
} from "./attention.ts";
import { store, useModel } from "./model.ts";
import { oneLine, shortcut } from "./text.ts";

/** Compact relative timestamp matching macOS Notification Center (`now`, `2m ago`, `3h ago`). */
function relativeTime(ts: number, now: number): string {
	if (!ts || ts <= 0) return "";
	const secs = Math.max(0, Math.floor((now - ts) / 1000));
	if (secs < 45) return "now";
	const mins = Math.floor(secs / 60);
	if (mins < 60) return `${mins}m ago`;
	const hours = Math.floor(mins / 60);
	if (hours < 24) return `${hours}h ago`;
	return `${Math.floor(hours / 24)}d ago`;
}

/** Remaining minutes/seconds before an unanswered approval times out. */
function expiresText(expires: number | undefined, now: number): string | undefined {
	if (!expires || expires <= 0) return undefined;
	const secs = Math.max(0, Math.round((expires - now) / 1000));
	if (secs < 60) return `${secs}s left`;
	const mins = Math.ceil(secs / 60);
	return `${mins}m left`;
}

/** Ticks every 30 s while a notification surface is visible so relative timestamps and expiries stay fresh. */
function useNowTick(active: boolean): number {
	const [now, setNow] = useState(() => Date.now());
	useEffect(() => {
		if (!active) return;
		setNow(Date.now());
		const id = setInterval(() => setNow(Date.now()), 30_000);
		return () => clearInterval(id);
	}, [active]);
	return now;
}

/** Inline secret/token input form used inside expanded notification cards. */
function TokenBody({ req, onDone }: { req: Approval; onDone?: () => void }) {
	const fields = req.inputs ?? [];
	const [values, setValues] = useState<Record<string, string>>({});
	const [tried, setTried] = useState(false);
	const [sending, setSending] = useState(false);
	const prefix = useId();
	const missing = (name: string) => tried && !values[name]?.trim();

	const submit = async () => {
		if (sending) return;
		setTried(true);
		const empty = fields.find((f) => !values[f.name]?.trim());
		if (empty) {
			document.getElementById(`${prefix}-${empty.name}`)?.focus();
			return;
		}
		setSending(true);
		try {
			await store.decide(req.id, true, false, Object.fromEntries(fields.map((f) => [f.name, values[f.name].trim()])));
			onDone?.();
		} finally {
			setSending(false);
		}
	};

	return (
		<div className="pointer-events-auto relative z-10 mt-2.5 flex flex-col gap-2.5 select-text">
			<Separator className="bg-border/60" />
			<ApprovalBody req={req} />
			{req.why ? <div className="text-xs text-muted-foreground">{req.why}</div> : null}
			<FieldGroup className="gap-2.5">
				{fields.map((f, i) => {
					const [name, about] = labelParts(f.label ?? f.name);
					const id = `${prefix}-${f.name}`;
					return (
						<Field key={f.name} data-invalid={missing(f.name) || undefined}>
							<FieldLabel htmlFor={id} className="flex-wrap text-xs">
								<span className="min-w-0 wrap-anywhere">{name}</span>
								{fields.length > 1 ? <span className="shrink-0 text-muted-foreground">{i + 1} of {fields.length}</span> : null}
							</FieldLabel>
							{about ? <FieldDescription>{about}</FieldDescription> : null}
							<Input
								id={id}
								aria-invalid={missing(f.name) || undefined}
								type={f.secret !== false ? "password" : "text"}
								autoComplete="off"
								spellCheck={false}
								value={values[f.name] ?? ""}
								onChange={(e) => setValues((prev) => ({ ...prev, [f.name]: e.target.value }))}
								onKeyDown={(e) => e.key === "Enter" && void submit()}
							/>
							{i === fields.length - 1 ? (
								<FieldDescription>
									{fields.some((x) => x.secret !== false)
										? "Saved in pine's .env file and never reaches the agent or the model."
										: "pine cannot allow this without it."}
								</FieldDescription>
							) : null}
						</Field>
					);
				})}
			</FieldGroup>
			<div className="flex flex-wrap items-center justify-end gap-1.5">
				<Button size="xs" variant="ghost" className="rounded-full text-destructive" data-action="deny" disabled={sending} onClick={() => void store.decide(req.id, false)}>
					Deny
				</Button>
				<Button size="xs" className="rounded-full" data-action="allow" disabled={sending} onClick={() => void submit()}>
					Save and allow
				</Button>
			</div>
		</div>
	);
}

/** Inline sign-in choice form (`Approval.choices`) when there are > 3 choices or expanded. */
function ChoiceBody({ req }: { req: Approval }) {
	const choices = req.choices ?? [];
	const [picked, setPicked] = useState<number>(1);
	const [sending, setSending] = useState(false);

	const send = async () => {
		if (sending || !choices.length) return;
		setSending(true);
		try {
			await store.answer(req, [picked]);
		} finally {
			setSending(false);
		}
	};

	return (
		<div className="pointer-events-auto relative z-10 mt-2.5 flex flex-col gap-2.5 select-text">
			<Separator className="bg-border/60" />
			{req.why ? <div className="text-xs text-muted-foreground">{req.why}</div> : null}
			<Questionnaire onSubmit={(e) => e.preventDefault()}>
				<QuestionnaireItem name="choice" aria-label={req.summary}>
					<QuestionnaireChoices>
						{choices.map((label, i) => (
							<QuestionnaireChoice key={i} value={String(i + 1)} checked={picked === i + 1} onChange={() => setPicked(i + 1)}>
								{label}
							</QuestionnaireChoice>
						))}
					</QuestionnaireChoices>
				</QuestionnaireItem>
			</Questionnaire>
			<div className="flex flex-wrap items-center justify-end gap-1.5">
				<Button size="xs" variant="ghost" className="rounded-full" data-action="deny" disabled={sending} onClick={() => void store.decide(req.id, false)}>
					Cancel
				</Button>
				<Button size="xs" className="rounded-full" data-action="allow" disabled={sending} onClick={() => void send()}>
					Continue
				</Button>
			</div>
		</div>
	);
}

function formatTurnAnswers(questions: KeptQuestion[], answers: string[]): string {
	if (questions.length === 1) return answers[0]?.trim() ?? "";
	return questions
		.map((q, i) => {
			const a = answers[i]?.trim();
			return a ? `Q${q.at + 1}: ${a}` : "";
		})
		.filter(Boolean)
		.join("\n");
}

/** Inline questionnaire form for multi-question turns or custom answers. */
function QuestionTurnBody({ turn }: { turn: { agent: string; session: string; task: number; questions: KeptQuestion[] } }) {
	const { questions } = turn;
	const questionId = useId();
	const [step, setStep] = useState(0);
	const [picked, setPicked] = useState<number[][]>(() => questions.map((q) => (q.options?.length && !q.multiSelect ? [0] : [])));
	const [typed, setTyped] = useState<string[]>(() => questions.map(() => ""));
	const [sending, setSending] = useState(false);

	// Keep selection arrays aligned if additional questions arrive for the same turn while open.
	useEffect(() => {
		setPicked((prev) =>
			questions.length === prev.length
				? prev
				: questions.map((item, i) => prev[i] ?? (item.options?.length && !item.multiSelect ? [0] : [])),
		);
		setTyped((prev) =>
			questions.length === prev.length ? prev : questions.map((_, i) => prev[i] ?? ""),
		);
	}, [questions.length]);

	const idx = Math.min(step, Math.max(0, questions.length - 1));
	const q = questions[idx];
	if (!q) return null;

	const sel = picked[idx] ?? [];
	const custom = typed[idx] ?? "";
	const toggleOption = (optIdx: number) => {
		setPicked((prev) => {
			const next = [...prev];
			const cur = next[idx] ?? [];
			if (q.multiSelect) {
				next[idx] = cur.includes(optIdx) ? cur.filter((x) => x !== optIdx) : [...cur, optIdx].sort((a, b) => a - b);
			} else {
				next[idx] = [optIdx];
			}
			return next;
		});
		if (!q.multiSelect) {
			setTyped((prev) => {
				const next = [...prev];
				next[idx] = "";
				return next;
			});
		}
	};

	const setCustomText = (value: string) => {
		setTyped((prev) => {
			const next = [...prev];
			next[idx] = value;
			return next;
		});
		if (value.trim() && !q.multiSelect) {
			setPicked((prev) => {
				const next = [...prev];
				next[idx] = [];
				return next;
			});
		}
	};

	const resolvedPerQuestion = questions.map((item, i) => {
		const own = typed[i]?.trim();
		const labels = (picked[i] ?? []).map((o) => item.options?.[o]?.label).filter((x): x is string => Boolean(x));
		if (item.multiSelect) return [...labels, ...(own ? [own] : [])].join(", ");
		return own || labels[0] || "";
	});
	const combined = formatTurnAnswers(questions, resolvedPerQuestion);
	const isLast = idx >= questions.length - 1;

	const send = async () => {
		if (sending || !combined) return;
		setSending(true);
		try {
			await store.answerAttentionQuestion(turn, combined);
		} finally {
			setSending(false);
		}
	};

	return (
		<div className="pointer-events-auto relative z-10 mt-2.5 flex flex-col gap-2 select-text">
			<Separator className="bg-border/60" />
			{q.header || questions.length > 1 || q.multiSelect ? (
				<div className="flex flex-wrap items-center gap-1.5 text-xs text-muted-foreground">
					{q.header ? <Badge variant="secondary" className="h-auto max-w-full rounded-lg whitespace-normal">{q.header}</Badge> : null}
					{questions.length > 1 ? <span className="tabular-nums">Question {idx + 1} of {questions.length}</span> : null}
					{q.multiSelect ? <span>Pick any</span> : null}
				</div>
			) : null}
			<div id={questionId} className="text-xs font-medium text-foreground">{q.question}</div>
			{q.options?.length ? (
				<Questionnaire key={idx} onSubmit={(e) => e.preventDefault()}>
					<QuestionnaireItem name="answer" multiple={q.multiSelect} aria-labelledby={questionId}>
						<QuestionnaireChoices>
							{q.options.map((opt, i) => (
								<QuestionnaireChoice key={i} value={String(i)} checked={sel.includes(i)} onChange={() => toggleOption(i)}>
									<span className="flex flex-wrap items-center justify-between gap-2">
										<span className="min-w-0 font-medium">{opt.label}</span>
										{i === 0 && !q.multiSelect ? <Badge variant="secondary">Recommended</Badge> : null}
									</span>
									{opt.description ? <QuestionnaireChoiceDescription>{opt.description}</QuestionnaireChoiceDescription> : null}
								</QuestionnaireChoice>
							))}
						</QuestionnaireChoices>
					</QuestionnaireItem>
				</Questionnaire>
			) : null}
			<Input
				aria-labelledby={questionId}
				placeholder={q.options?.length ? "Or type your own answer…" : "Type your answer…"}
				value={custom}
				onChange={(e) => setCustomText(e.target.value)}
				onKeyDown={(e) => {
					if (e.key !== "Enter") return;
					e.preventDefault();
					if (!isLast) setStep(idx + 1);
					else void send();
				}}
			/>
			<div className="flex flex-wrap items-center gap-1.5">
				{questions.length > 1 && idx > 0 ? (
					<Button size="xs" variant="ghost" className="rounded-full" onClick={() => setStep(idx - 1)}>Back</Button>
				) : null}
				<Button size="xs" variant="ghost" className="rounded-full" data-action="dismiss-question" disabled={sending} onClick={() => void store.dismissAttentionQuestion(turn)}>
					No answer
				</Button>
				<span className="flex-1" />
				{!isLast ? (
					<Button size="xs" className="rounded-full" onClick={() => setStep(idx + 1)}>Next</Button>
				) : (
					<Button size="xs" className="rounded-full" data-action="send-answer" disabled={sending || !combined} onClick={() => void send()}>
						Send
					</Button>
				)}
			</div>
		</div>
	);
}

/**
 * Equal-distance 2D progressive frosted halo hugging the floating Notification Center column.
 * Uses `var(--bg)` via `color-mix()` so translucent windows do not double-thin the tint, and
 * every Pine light and dark theme renders with identical fade radius (`76 / 52 / 30 px`) on left and bottom.
 */
function UniformFrostedHalo({ mobile }: { mobile: boolean }) {
	const layers = [
		{ spread: 76, blur: "blur(5px)", mix: 18 },
		{ spread: 52, blur: "blur(12px)", mix: 26 },
		{ spread: 30, blur: "blur(22px)", mix: 38 },
	] as const;

	return (
		<>
			{layers.map((l) => {
				const s = l.spread;
				const tint = `color-mix(in srgb, var(--bg) ${l.mix}%, transparent)`;
				const style: React.CSSProperties = mobile
					? {
							position: "absolute",
							top: -10,
							left: -12,
							right: -12,
							bottom: -s,
							backdropFilter: l.blur,
							WebkitBackdropFilter: l.blur,
							backgroundColor: tint,
							maskImage: `linear-gradient(to bottom, black calc(100% - ${s}px), transparent 100%)`,
							WebkitMaskImage: `linear-gradient(to bottom, black calc(100% - ${s}px), transparent 100%)`,
							pointerEvents: "none",
						}
					: {
							position: "absolute",
							top: -10,
							right: -16,
							left: -s,
							bottom: -s,
							backdropFilter: l.blur,
							WebkitBackdropFilter: l.blur,
							backgroundColor: tint,
							maskImage: `linear-gradient(to left, black calc(100% - ${s}px), transparent 100%), linear-gradient(to bottom, black calc(100% - ${s}px), transparent 100%)`,
							WebkitMaskImage: `linear-gradient(to left, black calc(100% - ${s}px), transparent 100%), linear-gradient(to bottom, black calc(100% - ${s}px), transparent 100%)`,
							maskComposite: "intersect",
							WebkitMaskComposite: "source-in",
							pointerEvents: "none",
						};
				return <div key={l.spread} aria-hidden style={style} />;
			})}
		</>
	);
}

// ---- Top-bar trigger -------------------------------------------------------------------------

/**
 * Unified top-bar bell trigger (`⇧⌘N`): always mounted so clicking toggles the floating
 * Notification Center open/closed. Empty state is an icon-only ghost button; active items show
 * destructive urgent count and/or primary ready count.
 */
export function AttentionTrigger({ noDrag }: { noDrag?: boolean }) {
	const s = useModel(store);
	const mobile = useIsMobile();
	const items = s.attentionItems();
	const summary = summarizeAttention(items);
	const empty = summary.total === 0;
	const label =
		empty
			? "Notifications"
			: summary.urgentCount > 0 && summary.readyCount > 0
				? `Notifications (${summary.urgentCount} urgent, ${summary.readyCount} ready)`
				: summary.urgentCount > 0
					? `Notifications (${summary.urgentCount} waiting)`
					: `Notifications (${summary.readyCount} ready)`;

	return (
		<HoverTooltip>
			<TooltipTrigger
				render={
					<Button
						variant={s.attentionOpen ? "secondary" : empty ? "ghost" : "outline"}
						size={empty ? "icon-sm" : "sm"}
						data-slot="attention-trigger"
						data-count={summary.total}
						data-urgent={summary.urgentCount}
						data-ready={summary.readyCount}
						data-open={s.attentionOpen || undefined}
						aria-label={label}
						aria-expanded={s.attentionOpen}
						className={cn(
							"shrink-0",
							!empty && "h-7 gap-1.5 px-2 text-xs",
							s.attentionOpen && "border-primary/45 bg-accent",
							noDrag && "[-webkit-app-region:no-drag]",
						)}
						onClick={() => s.toggleAttention()}
					/>
				}
			>
				<BellIcon
					data-icon={!empty ? "inline-start" : undefined}
					className={cn(
						summary.urgentCount > 0
							? "text-destructive"
							: summary.readyCount > 0
								? "text-primary"
								: "text-muted-foreground",
					)}
				/>
				{!empty ? (
					<span className="inline-flex items-center gap-1.5 tabular-nums">
						{summary.urgentCount > 0 ? (
							<Badge variant="destructive" className="h-4 px-1.5 text-[10px] tabular-nums">
								{summary.urgentCount}
							</Badge>
						) : null}
						{summary.readyCount > 0 ? (
							<span className="inline-flex items-center gap-1 font-medium text-foreground">
								<span className="size-1.5 shrink-0 rounded-full bg-primary" />
								<span>{mobile ? summary.readyCount : `${summary.readyCount} ready`}</span>
							</span>
						) : null}
					</span>
				) : null}
			</TooltipTrigger>
			<TooltipContent side="bottom">
				{s.attentionOpen ? "Close Notifications" : "Notifications"}
				<Kbd>{shortcut("⇧⌘N")}</Kbd>
			</TooltipContent>
		</HoverTooltip>
	);
}

// ---- Notification Card -----------------------------------------------------------------------

function NotificationCard({
	item,
	variant,
	now,
	stackDepth = 0,
	moreLabel,
	dismissLabel,
	onCardClick,
	onDismiss,
	defaultExpanded = false,
}: {
	item: AttentionItem;
	/** `"stacked"` shows agent as title + session subtitle; `"expanded"` shows session as title; `"standalone"` shows `agent · session`. */
	variant: "stacked" | "expanded" | "standalone";
	now: number;
	stackDepth?: number;
	moreLabel?: string;
	/** When set, shows the macOS top-left hover/focus `×` button and mobile swipe-left calling `onDismiss`. */
	dismissLabel?: string;
	onCardClick: () => void;
	onDismiss?: () => void;
	defaultExpanded?: boolean;
}) {
	const s = useModel(store);
	const agentInfo = s.agent(item.avatarAgent);
	const [detailsOpen, setDetailsOpen] = useState(defaultExpanded);
	const [busy, setBusy] = useState(false);
	const touchStart = useRef<{ x: number; y: number } | undefined>(undefined);

	useEffect(() => {
		if (defaultExpanded) setDetailsOpen(true);
	}, [defaultExpanded]);

	const req = item.req;
	const turn = item.turn;
	const time = relativeTime(item.created, now);
	const sessionLabel = item.sessionTitle && item.sessionTitle !== item.agent ? item.sessionTitle : undefined;

	const title =
		variant === "stacked"
			? item.agent
			: variant === "expanded"
				? sessionLabel ?? item.agent
				: sessionLabel
					? `${item.agent} · ${sessionLabel}`
					: item.agent;
	const subtitle = variant === "stacked" ? sessionLabel : undefined;

	const headline = req ? oneLine(approvalHeadline(req)) : undefined;
	const firstQ = turn?.questions[0];
	const quickChoices =
		item.kind === "question" &&
		turn &&
		turn.questions.length === 1 &&
		firstQ &&
		!firstQ.multiSelect &&
		firstQ.options &&
		firstQ.options.length > 0 &&
		firstQ.options.length <= 3 &&
		firstQ.options.every((o) => o.label.length <= 24)
			? firstQ.options
			: undefined;
	const quickSignInChoices =
		item.kind === "choice" && req?.choices && req.choices.length > 0 && req.choices.length <= 3 && req.choices.every((c) => c.length <= 24)
			? req.choices
			: undefined;

	const decide = async (allow: boolean, always = false, persist = false) => {
		if (!req || busy) return;
		setBusy(true);
		try {
			await store.decide(req.id, allow, always, undefined, false, persist);
		} finally {
			setBusy(false);
		}
	};

	const pickQuestionOption = async (label: string) => {
		if (!turn || busy) return;
		setBusy(true);
		try {
			await store.answerAttentionQuestion(turn, label);
		} finally {
			setBusy(false);
		}
	};

	const pickSignInChoice = async (index1: number) => {
		if (!req || busy) return;
		setBusy(true);
		try {
			await store.answer(req, [index1]);
		} finally {
			setBusy(false);
		}
	};

	const left = expiresText(req?.expires, now);
	const canInlineExpand =
		stackDepth === 0 &&
		(item.kind === "token" ||
			item.kind === "perm" ||
			(item.kind === "choice" && !quickSignInChoices) ||
			(item.kind === "question" && !quickChoices));

	const handleClick = () => {
		if (stackDepth > 0) {
			onCardClick();
			return;
		}
		if (canInlineExpand && !detailsOpen && !item.session) {
			setDetailsOpen(true);
			return;
		}
		onCardClick();
	};

	const cardAriaLabel = stackDepth > 0
		? `Expand ${item.agent} notifications`
		: `Open ${title}`;

	return (
		<div
			data-attention-item={item.key}
			data-kind={item.kind}
			className={cn("group/notif relative", stackDepth > 0 && (stackDepth > 1 ? "pb-3" : "pb-1.5"))}
			onTouchStart={onDismiss ? (e) => {
				const t = e.touches[0];
				if (t) touchStart.current = { x: t.clientX, y: t.clientY };
			} : undefined}
			onTouchEnd={onDismiss ? (e) => {
				const start = touchStart.current;
				touchStart.current = undefined;
				const t = e.changedTouches[0];
				if (!start || !t) return;
				const dx = t.clientX - start.x;
				const dy = Math.abs(t.clientY - start.y);
				if (dx < -56 && Math.abs(dx) > dy * 1.5) onDismiss();
			} : undefined}
		>
			<div className="relative">
				{stackDepth > 1 ? (
					<div
						aria-hidden
						data-slot="notification-stack-peek"
						data-peek-index="2"
						className="pointer-events-none absolute inset-x-0 bottom-0 h-10 rounded-[20px] border border-foreground/10 bg-popover/90 dark:[--popover:var(--raised)] shadow-md backdrop-blur-xl"
					/>
				) : null}
				{stackDepth > 0 ? (
					<div
						aria-hidden
						data-slot="notification-stack-peek"
						data-peek-index="1"
						className="pointer-events-none absolute inset-x-0 bottom-0 h-10 rounded-[20px] border border-foreground/10 bg-popover/90 dark:[--popover:var(--raised)] shadow-lg backdrop-blur-xl"
					/>
				) : null}
				<div
					className={cn(
						"relative z-10 rounded-[20px] border bg-popover/88 dark:[--popover:var(--raised)] px-3.5 py-3 text-left text-popover-foreground shadow-xl backdrop-blur-2xl backdrop-saturate-140 transition-colors hover:bg-popover/96",
						item.guarded ? "border-destructive/55" : "border-border/75",
					)}
				>
				{/* Stretched accessible card action layer (sibling to inline controls — avoids nested interactive elements). */}
				<button
					type="button"
					aria-label={cardAriaLabel}
					onClick={handleClick}
					className="absolute inset-0 cursor-pointer rounded-[20px] outline-none focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/50"
				/>

				{onDismiss && dismissLabel ? (
					<button
						type="button"
						aria-label={dismissLabel}
						title={dismissLabel}
						data-action="dismiss-notification"
						onClick={onDismiss}
						className="pointer-events-auto absolute -top-2 -left-2 z-20 flex size-5 items-center justify-center rounded-full border border-border bg-popover dark:[--popover:var(--raised)] text-muted-foreground opacity-0 shadow-md transition-opacity outline-none hover:text-foreground focus-visible:opacity-100 focus-visible:ring-2 focus-visible:ring-ring group-hover/notif:opacity-100 group-focus-within/notif:opacity-100 [@media(hover:none)]:opacity-100"
					>
						<XIcon className="size-3" />
					</button>
				) : null}

				<div className="pointer-events-none relative flex items-start gap-3">
					<div className="relative mt-0.5 shrink-0">
						<AgentAvatar
							agent={{
								id: item.avatarAgent,
								color: agentInfo?.color,
								initials: agentInfo?.initials,
								main: agentInfo?.main,
							}}
							size="default"
							className="size-9"
						/>
						<span
							aria-hidden
							className={cn(
								"absolute -right-0.5 -bottom-0.5 flex size-4 items-center justify-center rounded-full text-[9px] font-bold ring-2 ring-popover",
								item.kind === "done"
									? "bg-primary text-primary-foreground"
									: "bg-destructive text-primary-foreground",
							)}
						>
							{item.kind === "done" ? <CheckIcon className="size-2.5 stroke-[3]" /> : item.kind === "failed" ? "×" : "!"}
						</span>
					</div>

					<div className="min-w-0 flex-1">
						<div className="flex items-baseline justify-between gap-2">
							<span className="truncate text-[13px] font-semibold leading-tight text-foreground">{title}</span>
							{time ? <span className="shrink-0 text-[11px] text-muted-foreground tabular-nums">{time}</span> : null}
						</div>

						{subtitle ? (
							<div className="truncate text-[12px] font-medium leading-snug text-foreground/85">{subtitle}</div>
						) : null}

						{req && (req.critical || req.tainted) ? (
							<div className="mt-1 flex flex-wrap items-center gap-1">
								{req.critical ? <Badge variant="destructive" data-mark="critical" className="h-4 px-1.5 text-[10px]">critical</Badge> : null}
								{req.tainted ? <Badge variant="destructive" data-mark="tainted" className="h-4 px-1.5 text-[10px]">external origin</Badge> : null}
							</div>
						) : null}

						{(item.kind === "perm" || item.kind === "token") && headline ? (
							<div className="mt-1 truncate rounded-md bg-muted/75 px-2 py-1 font-mono text-[11px] text-foreground">
								{headline}
							</div>
						) : null}

						{item.kind === "question" && firstQ ? (
							<p className="mt-0.5 line-clamp-2 text-[12px] leading-snug text-muted-foreground">
								{firstQ.question}
							</p>
						) : null}

						{item.kind === "choice" && req ? (
							<p className="mt-0.5 line-clamp-2 text-[12px] leading-snug text-muted-foreground">
								{req.summary}
							</p>
						) : null}

						{(item.kind === "done" || item.kind === "failed") && item.body ? (
							<p className={cn("mt-0.5 line-clamp-2 text-[12px] leading-snug", item.kind === "failed" ? "text-destructive" : "text-muted-foreground")}>
								{item.body}
							</p>
						) : null}

						{/* Inline actions (only when directly actionable — never a redundant Open button) */}
						<div className="pointer-events-auto relative z-10 mt-2 flex flex-wrap items-center gap-1.5 empty:hidden">
							{item.kind === "perm" && req && !item.guarded ? (
								<>
									<Button size="xs" variant="default" className="h-6 rounded-full px-2.5 text-[11px]" data-action="allow" disabled={busy} onClick={() => void decide(true)}>
										Allow
									</Button>
									<Button size="xs" variant="ghost" className="h-6 rounded-full px-2 text-[11px] text-destructive" data-action="deny" disabled={busy} onClick={() => void decide(false)}>
										Deny
									</Button>
									{stackDepth === 0 ? (
										<Button
											size="xs"
											variant="ghost"
											className="h-6 rounded-full px-2 text-[11px] text-muted-foreground"
											data-action="toggle-details"
											aria-expanded={detailsOpen}
											onClick={() => setDetailsOpen((v) => !v)}
										>
											{detailsOpen ? "Hide" : "Details"}
											{detailsOpen ? <ChevronUpIcon className="size-3" /> : <ChevronDownIcon className="size-3" />}
										</Button>
									) : null}
								</>
							) : null}

							{item.kind === "perm" && req && item.guarded ? (
								<Button size="xs" variant="outline" className="h-6 rounded-full px-2.5 text-[11px]" data-action="review-guarded" onClick={() => setDetailsOpen((v) => !v)}>
									{detailsOpen ? "Hide details" : "Review"}
								</Button>
							) : null}

							{item.kind === "token" && req ? (
								<Button size="xs" variant="outline" className="h-6 rounded-full px-2.5 text-[11px]" data-action="review-token" onClick={() => setDetailsOpen((v) => !v)}>
									{detailsOpen ? "Hide form" : "Enter secret"}
								</Button>
							) : null}

							{quickSignInChoices
								? quickSignInChoices.map((label, i) => (
										<Button key={`${i}:${label}`} size="xs" variant="outline" className="h-6 rounded-full px-2.5 text-[11px]" disabled={busy} onClick={() => void pickSignInChoice(i + 1)}>
											{label}
										</Button>
									))
								: item.kind === "choice" && req ? (
										<Button size="xs" variant="outline" className="h-6 rounded-full px-2.5 text-[11px]" onClick={() => setDetailsOpen((v) => !v)}>
											{detailsOpen ? "Hide choices" : "Choose"}
										</Button>
									) : null}

							{quickChoices
								? quickChoices.map((opt, i) => (
										<Button key={`${i}:${opt.label}`} size="xs" variant="outline" className="h-6 rounded-full px-2.5 text-[11px]" disabled={busy} onClick={() => void pickQuestionOption(opt.label)}>
											{opt.label}
										</Button>
									))
								: item.kind === "question" && turn && !quickChoices ? (
										<Button size="xs" variant="outline" className="h-6 rounded-full px-2.5 text-[11px]" onClick={() => setDetailsOpen((v) => !v)}>
											{detailsOpen ? "Hide question" : "Answer"}
										</Button>
									) : null}

							{moreLabel ? (
								<span className="pointer-events-none ml-auto text-[11px] font-medium text-muted-foreground">{moreLabel}</span>
							) : null}
						</div>

						{/* Inline expanded forms for permissions, secret tokens, multi-question turns, or long choice sets */}
						{detailsOpen && item.kind === "perm" && req ? (
							<div className="pointer-events-auto relative z-10 mt-2.5 flex flex-col gap-2 select-text">
								<Separator className="bg-border/60" />
								<ApprovalBody req={req} />
								{item.guarded ? (
									<Alert variant="destructive">
										<ShieldAlertIcon />
										<AlertDescription>
											Confirm carefully before allowing.
										</AlertDescription>
									</Alert>
								) : null}
								<div className="flex flex-col gap-1 text-xs text-muted-foreground">
									<Why req={req} />
								</div>
								<div className="flex flex-wrap items-center justify-end gap-1.5">
									{left ? <span className="mr-auto text-[11px] text-muted-foreground tabular-nums">{left}</span> : null}
									<Button size="xs" variant="destructive" className="rounded-full" data-action="deny" disabled={busy} onClick={() => void decide(false)}>
										Deny
									</Button>
									{req.remember ? (
										<Button size="xs" variant="outline" className="rounded-full" data-action="always" disabled={busy} onClick={() => void decide(true, true)}>
											Always here
										</Button>
									) : null}
									{req.persist ? (
										<Button size="xs" variant="outline" className="rounded-full" data-action="persist" disabled={busy} onClick={() => void decide(true, false, true)}>
											Always allow
										</Button>
									) : null}
									<Button size="xs" className="rounded-full" data-action="allow" disabled={busy} onClick={() => void decide(true)}>
										{req.holds ? "Allow" : "Allow once"}
									</Button>
								</div>
							</div>
						) : null}
						{detailsOpen && item.kind === "token" && req ? <TokenBody req={req} /> : null}
						{detailsOpen && item.kind === "choice" && req ? <ChoiceBody req={req} /> : null}
						{detailsOpen && item.kind === "question" && turn ? <QuestionTurnBody turn={turn} /> : null}
					</div>
				</div>
				</div>
			</div>
		</div>
	);
}

// ---- Floating Notification Center & Closed-Center Alert/Banner --------------------------------

const PILL_CLASS =
	"rounded-full border-border/75 bg-popover/85 dark:[--popover:var(--raised)] text-foreground shadow-lg backdrop-blur-xl hover:bg-popover";

function AgentStack({
	group,
	now,
	expanded,
	focusKey,
	onExpand,
	onCollapse,
}: {
	group: AttentionGroup;
	now: number;
	expanded: boolean;
	focusKey?: string;
	onExpand: () => void;
	onCollapse: () => void;
}) {
	const isSingle = group.items.length === 1;
	if (isSingle) {
		const item = group.lead;
		const dismissible = isDismissibleKind(item.kind);
		return (
			<NotificationCard
				item={item}
				variant="standalone"
				now={now}
				defaultExpanded={item.key === focusKey}
				dismissLabel={dismissible ? "Dismiss notification" : undefined}
				onDismiss={dismissible ? () => store.dismissNotification(item) : undefined}
				onCardClick={() => void store.openNotification(item)}
			/>
		);
	}

	if (!expanded) {
		const moreCount = group.items.length - 1;
		return (
			<NotificationCard
				item={group.lead}
				variant="stacked"
				now={now}
				stackDepth={Math.min(2, moreCount)}
				moreLabel={`${moreCount} more in ${group.agent}`}
				onCardClick={onExpand}
			/>
		);
	}

	const groupSafePermIds = group.items
		.filter((it) => it.kind === "perm" && !it.guarded && it.req)
		.map((it) => it.req!.id);

	return (
		<div className="flex flex-col gap-2" data-slot="notification-group-expanded" data-agent={group.avatarAgent}>
			{/* Pure macOS right-aligned header: Show less + optional group bulk-allow / clear (×) */}
			<div className="flex items-center justify-end gap-1.5 px-0.5 pb-0.5">
				{groupSafePermIds.length >= 2 ? (
					<Button
						size="xs"
						variant="outline"
						data-action="allow-group-safe"
						onClick={() => void store.decideMany(groupSafePermIds, true)}
						className={cn(PILL_CLASS, "h-6 px-2.5 text-[11px] font-medium")}
					>
						Allow {groupSafePermIds.length}
					</Button>
				) : null}
				<Button
					size="xs"
					variant="outline"
					onClick={onCollapse}
					className={cn(PILL_CLASS, "h-6 gap-1 px-2.5 text-[11px] font-medium")}
				>
					<ChevronUpIcon className="size-3" />
					Show less
				</Button>
				{group.dismissibleKeys.length > 0 ? (
					<Button
						size="icon-xs"
						variant="outline"
						aria-label={`Clear ${group.agent} notifications`}
						title={`Clear ${group.agent} notifications`}
						onClick={() => store.clearDismissibleNotifications(group.avatarAgent)}
						className={cn(PILL_CLASS, "size-6 text-muted-foreground hover:text-foreground")}
					>
						<XIcon className="size-3" />
					</Button>
				) : null}
			</div>

			{group.items.map((item) => {
				const dismissible = isDismissibleKind(item.kind);
				return (
					<NotificationCard
						key={item.key}
						item={item}
						variant="expanded"
						now={now}
						defaultExpanded={item.key === focusKey}
						dismissLabel={dismissible ? "Dismiss notification" : undefined}
						onDismiss={dismissible ? () => store.dismissNotification(item) : undefined}
						onCardClick={() => void store.openNotification(item)}
					/>
				);
			})}
		</div>
	);
}

/**
 * Floating macOS-style Notification Center overlay + closed-center Alert/Banner host.
 * Kept exported as `AttentionDrawer` for compatibility with App and stories.
 */
export function AttentionDrawer({ sheet: _sheet }: { sheet?: boolean } = {}) {
	const s = useModel(store);
	const mobile = useIsMobile();
	const items = s.attentionItems();
	const summary = summarizeAttention(items);
	const groups = groupAttentionByAgent(items);
	const [expandedAgent, setExpandedAgent] = useState<string | undefined>(undefined);
	const dialogRef = useRef<HTMLDivElement>(null);

	const closed = !s.attentionOpen ? s.visibleClosedNotification() : undefined;
	const now = useNowTick(s.attentionOpen || Boolean(closed));

	const expandedGroupCount = expandedAgent
		? groups.find((x) => x.avatarAgent === expandedAgent)?.items.length ?? 0
		: 0;

	// Auto-expand the focused item's agent stack when opened with a specific focus key, and move focus in.
	useEffect(() => {
		if (!s.attentionOpen) {
			setExpandedAgent(undefined);
			return;
		}
		if (s.attentionFocus) {
			const hit = store.attentionItems().find((it) => it.key === s.attentionFocus);
			if (hit) setExpandedAgent(hit.avatarAgent);
		}
		dialogRef.current?.focus({ preventScroll: true });
	}, [s.attentionOpen, s.attentionFocus]);

	// Collapse expanded agent if it drops to <= 1 notification.
	useEffect(() => {
		if (expandedAgent && expandedGroupCount <= 1) setExpandedAgent(undefined);
	}, [expandedAgent, expandedGroupCount]);

	// Click-outside catcher (keeps top bar & bell trigger fully interactive without a blocking full-screen layer).
	useEffect(() => {
		if (!s.attentionOpen) return;
		const onPointerDown = (e: PointerEvent) => {
			const target = e.target instanceof Element ? e.target : undefined;
			if (!target) return;
			if (target.closest('[data-slot="attention-drawer"], [data-slot="attention-trigger"], [data-slot="tooltip-content"], [role="listbox"], [role="menu"]')) return;
			s.closeAttention();
		};
		document.addEventListener("pointerdown", onPointerDown, true);
		return () => document.removeEventListener("pointerdown", onPointerDown, true);
	}, [s, s.attentionOpen]);

	// Escape: blur inline form input first; otherwise collapse expanded stack, then close and restore focus to trigger.
	useEffect(() => {
		if (!s.attentionOpen) return;
		const onKey = (e: KeyboardEvent) => {
			if (e.key !== "Escape" || e.defaultPrevented) return;
			const active = document.activeElement;
			if (
				active instanceof HTMLElement &&
				(active.tagName === "INPUT" || active.tagName === "TEXTAREA" || active.tagName === "SELECT" || active.isContentEditable) &&
				dialogRef.current?.contains(active)
			) {
				e.preventDefault();
				active.blur();
				return;
			}
			e.preventDefault();
			if (expandedAgent) {
				setExpandedAgent(undefined);
			} else {
				s.closeAttention();
				const trigger = document.querySelector<HTMLElement>('[data-slot="attention-trigger"]');
				trigger?.focus();
			}
		};
		window.addEventListener("keydown", onKey);
		return () => window.removeEventListener("keydown", onKey);
	}, [s, s.attentionOpen, expandedAgent]);

	// ---- Closed center: persistent urgent "Next" alert card OR transient 6s `done` banner ----
	if (!s.attentionOpen) {
		if (!closed) return null;
		const isAlert = closed.mode === "alert";
		const dismissLabel = isAlert ? "Tuck into Notifications" : "Dismiss banner";

		return (
			<div
				role={isAlert ? "alert" : "status"}
				aria-live="polite"
				data-slot={isAlert ? "notification-alert-next" : "notification-live-banner"}
				className={cn(
					"pointer-events-auto fixed z-40 flex flex-col gap-2",
					mobile ? "inset-x-3 top-[60px]" : "top-[60px] right-4 w-[22.5rem]",
				)}
				onMouseEnter={!isAlert ? () => s.pauseLiveBanner(true) : undefined}
				onMouseLeave={!isAlert ? () => s.pauseLiveBanner(false) : undefined}
			>
				<NotificationCard
					item={closed.item}
					variant="standalone"
					now={now}
					dismissLabel={dismissLabel}
					onDismiss={() => {
						if (isAlert) s.tuckClosedAlerts();
						else s.dismissLiveBanner();
					}}
					onCardClick={() => void s.openNotification(closed.item)}
				/>

				{isAlert && closed.totalCount > 1 ? (
					<div className="flex items-center justify-end gap-1.5">
						<Button
							size="xs"
							variant="outline"
							data-action="next-waiting"
							onClick={() => void s.nextWaiting()}
							className={cn(PILL_CLASS, "h-7 gap-1.5 px-3 text-xs font-medium")}
						>
							<span>Next waiting</span>
							{!mobile ? <Kbd className="h-4 bg-muted/80 px-1 text-[10px]">{shortcut("⌥⌘N")}</Kbd> : <ArrowRightIcon className="size-3" />}
						</Button>
						<Button
							size="xs"
							variant="outline"
							data-action="open-more-notifications"
							onClick={() => s.openAttention()}
							className={cn(PILL_CLASS, "h-7 px-2.5 text-xs font-medium text-muted-foreground hover:text-foreground tabular-nums")}
						>
							+{closed.moreCount} more
						</Button>
					</div>
				) : null}
			</div>
		);
	}

	// ---- Open Notification Center: floating stacks on uniform 2D frosted halo ----
	const working = summary.total === 0 ? s.workingAgents() : [];
	const hideCenterTitle = Boolean(expandedAgent && groups[0]?.avatarAgent === expandedAgent);

	return (
		<div
			ref={dialogRef}
			tabIndex={-1}
			role="dialog"
			aria-label="Notifications"
			data-slot="attention-drawer"
			className={cn(
				"pointer-events-auto fixed z-40 outline-none",
				mobile ? "inset-x-3 top-[60px]" : "top-[60px] right-4 w-[22.5rem]",
			)}
		>
			<UniformFrostedHalo mobile={mobile} />

			{summary.total === 0 ? (
				<div className="relative z-10 flex flex-col items-center justify-center px-6 py-12 text-center" data-slot="notifications-empty">
					<div className="text-[15px] font-semibold tracking-tight text-foreground drop-shadow-sm">
						No recent notifications
					</div>
					{working.length > 0 ? (
						<div className="mt-2.5 inline-flex max-w-full items-center gap-1.5 text-[11.5px] text-muted-foreground">
							<span className="size-1.5 shrink-0 rounded-full bg-primary" />
							<span className="truncate">
								{working.length} agent{working.length === 1 ? "" : "s"} working · {working.slice(0, 3).join(", ")}
								{working.length > 3 ? ` +${working.length - 3}` : ""}
							</span>
						</div>
					) : null}
				</div>
			) : (
				<div className="relative z-10 -mx-3 -mt-3 max-h-[calc(100dvh-76px)] overflow-y-auto px-3 pt-3 pb-2 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
					<div className="flex flex-col gap-2.5">
						{!hideCenterTitle ? (
							<div className="px-1 pb-0.5">
								<span className="text-[17px] font-semibold tracking-tight text-foreground drop-shadow-sm">
									Notifications
								</span>
							</div>
						) : null}

						{groups.map((group) => (
							<AgentStack
								key={group.avatarAgent}
								group={group}
								now={now}
								expanded={expandedAgent === group.avatarAgent}
								focusKey={s.attentionFocus}
								onExpand={() => setExpandedAgent(group.avatarAgent)}
								onCollapse={() => setExpandedAgent(undefined)}
							/>
						))}

						<div className="mt-0.5 flex flex-wrap items-center justify-center gap-2">
							<Button
								size="xs"
								variant="outline"
								data-action="next-waiting"
								onClick={() => void s.nextWaiting()}
								className={cn(PILL_CLASS, "h-7 gap-1.5 px-3 text-xs font-medium")}
							>
								<span>Next waiting</span>
								{!mobile ? <Kbd className="h-4 bg-muted/80 px-1 text-[10px]">{shortcut("⌥⌘N")}</Kbd> : <ArrowRightIcon className="size-3" />}
							</Button>
							{summary.safePermIds.length >= 2 ? (
								<Button
									size="xs"
									variant="outline"
									data-action="allow-all-safe"
									onClick={() => void s.decideMany(summary.safePermIds, true)}
									className={cn(PILL_CLASS, "h-7 px-3 text-xs font-medium")}
								>
									Allow {summary.safePermIds.length}
								</Button>
							) : null}
							{summary.dismissibleKeys.length > 0 ? (
								<HoverTooltip>
									<TooltipTrigger
										render={
											<Button
												size="icon-xs"
												variant="outline"
												data-action="clear-notifications"
												aria-label="Clear notifications"
												onClick={() => s.clearDismissibleNotifications()}
												className={cn(PILL_CLASS, "size-7 text-muted-foreground hover:text-foreground")}
											/>
										}
									>
										<XIcon className="size-3.5" />
									</TooltipTrigger>
									<TooltipContent side="bottom">Clear notifications</TooltipContent>
								</HoverTooltip>
							) : null}
						</div>
					</div>
				</div>
			)}
		</div>
	);
}
