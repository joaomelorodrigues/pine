import {
	ArrowRightIcon,
	BellIcon,
	ChevronDownIcon,
	ChevronUpIcon,
	ShieldAlertIcon,
	XIcon,
} from "lucide-react";
import { type CSSProperties, type PointerEvent as ReactPointerEvent, useCallback, useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import { cn } from "cn";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Empty, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from "@/components/ui/empty";
import { Field, FieldDescription, FieldGroup, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Kbd } from "@/components/ui/kbd";
import { Questionnaire, QuestionnaireChoice, QuestionnaireChoiceDescription, QuestionnaireChoices, QuestionnaireItem } from "@/components/ui/questionnaire";
import { Separator } from "@/components/ui/separator";
import { TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { AgentAvatar } from "@/components/agent-avatar";
import { HoverTooltip } from "@/components/hover-tooltip";
import { Pulse } from "@/components/pulse";
import { StatusMark } from "@/components/status-mark";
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
import type { Standing } from "./standing.ts";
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
		<div className="pointer-events-auto relative z-10 mt-2 flex flex-col gap-2.5 select-text">
			<Separator />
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
				<Button size="xs" variant="destructive" data-action="deny" disabled={sending} onClick={() => void store.decide(req.id, false)}>
					Deny
				</Button>
				<Button size="xs" data-action="allow" disabled={sending} onClick={() => void submit()}>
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
		<div className="pointer-events-auto relative z-10 mt-2 flex flex-col gap-2.5 select-text">
			<Separator />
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
				<Button size="xs" variant="ghost" data-action="deny" disabled={sending} onClick={() => void store.decide(req.id, false)}>
					Cancel
				</Button>
				<Button size="xs" data-action="allow" disabled={sending} onClick={() => void send()}>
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
		<div className="pointer-events-auto relative z-10 mt-2 flex flex-col gap-2 select-text">
			<Separator />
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
					<Button size="xs" variant="ghost" onClick={() => setStep(idx - 1)}>Back</Button>
				) : null}
				<Button size="xs" variant="ghost" data-action="dismiss-question" disabled={sending} onClick={() => void store.dismissAttentionQuestion(turn)}>
					No answer
				</Button>
				<span className="flex-1" />
				{!isLast ? (
					<Button size="xs" onClick={() => setStep(idx + 1)}>Next</Button>
				) : (
					<Button size="xs" data-action="send-answer" disabled={sending || !combined} onClick={() => void send()}>
						Send
					</Button>
				)}
			</div>
		</div>
	);
}

// ---- Top-bar trigger -------------------------------------------------------------------------

/**
 * Unified top-bar bell trigger (`⇧⌘N`): always mounted so clicking toggles the Notification
 * Center popover open/closed. Empty state is an icon-only ghost button; active items show
 * destructive urgent count and/or ready indicator.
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
						variant={empty ? "ghost" : "outline"}
						size={empty ? "icon-sm" : "sm"}
						data-slot="attention-trigger"
						data-count={summary.total}
						data-urgent={summary.urgentCount}
						data-ready={summary.readyCount}
						data-open={s.attentionOpen || undefined}
						aria-label={label}
						aria-haspopup="dialog"
						aria-expanded={s.attentionOpen}
						className={cn("shrink-0", !empty && "gap-1.5", noDrag && "[-webkit-app-region:no-drag]")}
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
							<Badge variant="destructive" className="h-4 px-1.5 text-[11px] tabular-nums">
								{summary.urgentCount}
							</Badge>
						) : null}
						{summary.readyCount > 0 ? (
							<span className="inline-flex items-center gap-1 text-xs font-medium text-foreground">
								<StatusMark standing="unread" className="size-2.5" />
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

// ---- Swipe-right to dismiss (mirrors Base UI Toast / Sonner pointer physics) -----------------

const SWIPE_START_PX = 6;
const SWIPE_DISMISS_PX = 84;
const SWIPE_VELOCITY_PX_MS = 0.45;
const SWIPE_OUT_MS = 220;

function useSwipeRightDismiss(onDismiss?: () => void) {
	const elRef = useRef<HTMLDivElement>(null);
	const [swiping, setSwiping] = useState(false);
	const [swipingOut, setSwipingOut] = useState(false);
	const suppressClickRef = useRef(false);
	const outTimerRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
	const dragRef = useRef<{
		pointerId: number;
		startX: number;
		startY: number;
		startTime: number;
		lastX: number;
		engaged: boolean;
		aborted: boolean;
	} | null>(null);

	useEffect(() => () => {
		if (outTimerRef.current) clearTimeout(outTimerRef.current);
	}, []);

	const resetStyle = useCallback(() => {
		const el = elRef.current;
		if (!el) return;
		el.style.removeProperty("--swipe-x");
		el.style.removeProperty("opacity");
	}, []);

	const onPointerDown = useCallback(
		(e: ReactPointerEvent<HTMLDivElement>) => {
			if (!onDismiss || swipingOut) return;
			if (e.pointerType === "mouse" && e.button !== 0) return;
			const target = e.target instanceof Element ? e.target : null;
			// Allow starting a swipe from anywhere on the card body, including its backdrop click button,
			// but never hijack nested controls (Allow/Deny buttons, inputs, links, dismiss ×).
			if (target?.closest('button:not([data-slot="card-open-hit"]), input, textarea, select, a, [contenteditable="true"]')) {
				return;
			}
			dragRef.current = {
				pointerId: e.pointerId,
				startX: e.clientX,
				startY: e.clientY,
				startTime: e.timeStamp || performance.now(),
				lastX: e.clientX,
				engaged: false,
				aborted: false,
			};
		},
		[onDismiss, swipingOut],
	);

	const onPointerMove = useCallback((e: ReactPointerEvent<HTMLDivElement>) => {
		const d = dragRef.current;
		if (!d || d.pointerId !== e.pointerId || d.aborted) return;
		const dx = e.clientX - d.startX;
		const dy = e.clientY - d.startY;
		if (!d.engaged) {
			if (Math.abs(dx) < SWIPE_START_PX && Math.abs(dy) < SWIPE_START_PX) return;
			if (Math.abs(dy) >= Math.abs(dx)) {
				d.aborted = true;
				return;
			}
			d.engaged = true;
			setSwiping(true);
			try {
				e.currentTarget.setPointerCapture(e.pointerId);
			} catch {}
		}
		d.lastX = e.clientX;
		const el = elRef.current;
		if (!el) return;
		// 1:1 follow to the right; gentle damped resistance to the left (matching Base UI Toast).
		const offset = dx >= 0 ? dx : dx * 0.14;
		el.style.setProperty("--swipe-x", `${offset.toFixed(1)}px`);
		el.style.opacity = dx > 0 ? String(Math.max(0.22, 1 - dx / 260)) : "1";
	}, []);

	const finish = useCallback(
		(e: ReactPointerEvent<HTMLDivElement>, cancelled: boolean) => {
			const d = dragRef.current;
			if (!d || d.pointerId !== e.pointerId) return;
			dragRef.current = null;
			if (!d.engaged) return;
			setSwiping(false);
			try {
				if (e.currentTarget.hasPointerCapture(e.pointerId)) e.currentTarget.releasePointerCapture(e.pointerId);
			} catch {}
			// Suppress the trailing click fired right after releasing a pointer drag.
			suppressClickRef.current = true;
			queueMicrotask(() => {
				suppressClickRef.current = false;
			});

			const dx = e.clientX - d.startX;
			const elapsed = Math.max(1, (e.timeStamp || performance.now()) - d.startTime);
			const vx = dx / elapsed;
			const shouldDismiss = !cancelled && Boolean(onDismiss) && (dx >= SWIPE_DISMISS_PX || (vx >= SWIPE_VELOCITY_PX_MS && dx > 24));

			if (shouldDismiss && onDismiss) {
				const reduced = typeof window !== "undefined" && window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
				if (reduced) {
					resetStyle();
					onDismiss();
					return;
				}
				const el = elRef.current;
				if (el) el.style.removeProperty("opacity");
				setSwipingOut(true);
				outTimerRef.current = setTimeout(() => {
					outTimerRef.current = undefined;
					onDismiss();
				}, SWIPE_OUT_MS);
				return;
			}
			resetStyle();
		},
		[onDismiss, resetStyle],
	);

	const onPointerUp = useCallback((e: ReactPointerEvent<HTMLDivElement>) => finish(e, false), [finish]);
	const onPointerCancel = useCallback((e: ReactPointerEvent<HTMLDivElement>) => finish(e, true), [finish]);

	return {
		ref: elRef,
		swiping,
		swipingOut,
		swipeable: Boolean(onDismiss),
		suppressClickRef,
		handlers: onDismiss
			? { onPointerDown, onPointerMove, onPointerUp, onPointerCancel }
			: undefined,
	};
}

// ---- Notification Card -----------------------------------------------------------------------

function standingFor(item: AttentionItem): Standing {
	if (item.kind === "done") return "unread";
	if (item.kind === "failed") return "failed";
	return "waits";
}

function NotificationCard({
	item,
	variant,
	surface = "panel",
	now,
	stacked = false,
	fillHeight = false,
	contentRef,
	moreLabel,
	dismissLabel,
	onCardClick,
	onDismiss,
	defaultExpanded = false,
}: {
	item: AttentionItem;
	/** `"stacked"` shows agent as title + session subtitle; `"expanded"` shows session as title; `"standalone"` shows `agent · session`. */
	variant: "stacked" | "expanded" | "standalone";
	/** `"panel"` sits inside the Notification Center popover; `"floating"` is a standalone toast-grade overlay when the center is closed. */
	surface?: "panel" | "floating";
	now: number;
	stacked?: boolean;
	/** Stretches card shell to fill its stack slot when clamped to frontmost height while collapsed. */
	fillHeight?: boolean;
	/** Ref attached to the natural-height inner content wrapper for stack height measurement. */
	contentRef?: (el: HTMLDivElement | null) => void;
	moreLabel?: string;
	/** When set, shows an inline header `×` button and enables pointer/touch swipe-right calling `onDismiss`. */
	dismissLabel?: string;
	onCardClick: () => void;
	onDismiss?: () => void;
	defaultExpanded?: boolean;
}) {
	const s = useModel(store);
	const agentInfo = s.agent(item.avatarAgent);
	const [detailsOpen, setDetailsOpen] = useState(defaultExpanded);
	const [busy, setBusy] = useState(false);
	const swipe = useSwipeRightDismiss(onDismiss);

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
		!stacked &&
		(item.kind === "token" ||
			item.kind === "perm" ||
			(item.kind === "choice" && !quickSignInChoices) ||
			(item.kind === "question" && !quickChoices));

	const handleClick = () => {
		if (swipe.suppressClickRef.current) return;
		if (stacked) {
			onCardClick();
			return;
		}
		if (canInlineExpand && !detailsOpen && !item.session) {
			setDetailsOpen(true);
			return;
		}
		onCardClick();
	};

	const cardAriaLabel = stacked
		? `Expand ${item.agent} notifications`
		: `Open ${title}`;
	const radiusClass = surface === "floating" ? "rounded-xl" : "rounded-lg";

	return (
		<div
			ref={swipe.ref}
			data-slot="notification-swipe"
			data-attention-item={item.key}
			data-kind={item.kind}
			data-swipeable={swipe.swipeable ? "" : undefined}
			data-swiping={swipe.swiping ? "" : undefined}
			data-swiping-out={swipe.swipingOut ? "" : undefined}
			className={cn("group/notif relative", fillHeight && "h-full")}
			{...swipe.handlers}
		>
			<div
				className={cn(
					"relative border border-border text-left transition-colors",
					radiusClass,
					surface === "floating"
						? "bg-popover text-popover-foreground shadow-lg"
						: "bg-card text-card-foreground shadow-xs hover:bg-accent/40",
					fillHeight && "h-full",
					item.guarded && "border-destructive/50",
				)}
			>
				{/* Stretched accessible card action layer (sibling to inline controls — avoids nested interactive elements). */}
				<button
					type="button"
					data-slot="card-open-hit"
					aria-label={cardAriaLabel}
					onClick={handleClick}
					className={cn(
						"absolute inset-0 cursor-pointer outline-none focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/50",
						radiusClass,
					)}
				/>

				<div ref={contentRef} data-slot="notification-card-body" className="pointer-events-none relative flex items-start gap-2.5 p-3">
					<AgentAvatar
						agent={{
							id: item.avatarAgent,
							color: agentInfo?.color,
							initials: agentInfo?.initials,
							main: agentInfo?.main,
						}}
						size="sm"
						className="mt-0.5 shrink-0"
					/>

					<div className="flex min-w-0 flex-1 flex-col gap-1">
						<div className="flex items-center justify-between gap-2">
							<div className="flex min-w-0 items-center gap-1.5">
								<span className="truncate text-sm font-medium leading-snug text-foreground">{title}</span>
								<StatusMark standing={standingFor(item)} />
							</div>
							<div className="relative flex shrink-0 items-center justify-end">
								{time ? (
									<span
										className={cn(
											"text-xs text-muted-foreground tabular-nums",
											onDismiss && dismissLabel && "transition-opacity group-hover/notif:opacity-0 group-focus-within/notif:opacity-0 [@media(hover:none)]:hidden",
										)}
									>
										{time}
									</span>
								) : null}
								{onDismiss && dismissLabel ? (
									<Button
										size="icon-xs"
										variant="ghost"
										aria-label={dismissLabel}
										title={dismissLabel}
										data-action="dismiss-notification"
										onClick={onDismiss}
										className={cn(
											"pointer-events-auto z-10 text-muted-foreground opacity-0 transition-opacity hover:text-foreground focus-visible:opacity-100 group-hover/notif:opacity-100 group-focus-within/notif:opacity-100 [@media(hover:none)]:opacity-100",
											time
												? "absolute right-0 top-1/2 -mr-1 -translate-y-1/2 [@media(hover:none)]:static [@media(hover:none)]:translate-y-0"
												: "relative -my-1 -mr-1",
										)}
									>
										<XIcon />
									</Button>
								) : null}
							</div>
						</div>

						{subtitle ? (
							<div className="truncate text-xs text-muted-foreground">{subtitle}</div>
						) : null}

						{req && (req.critical || req.tainted) ? (
							<div className="flex flex-wrap items-center gap-1">
								{req.critical ? <Badge variant="destructive" data-mark="critical">critical</Badge> : null}
								{req.tainted ? <Badge variant="destructive" data-mark="tainted">external origin</Badge> : null}
							</div>
						) : null}

						{(item.kind === "perm" || item.kind === "token") && headline ? (
							<div className="truncate rounded-md bg-muted px-2 py-1 font-mono text-xs text-foreground">
								{headline}
							</div>
						) : null}

						{item.kind === "question" && firstQ ? (
							<p className="line-clamp-2 text-xs leading-normal text-muted-foreground">
								{firstQ.question}
							</p>
						) : null}

						{item.kind === "choice" && req ? (
							<p className="line-clamp-2 text-xs leading-normal text-muted-foreground">
								{req.summary}
							</p>
						) : null}

						{(item.kind === "done" || item.kind === "failed") && item.body ? (
							<p className={cn("line-clamp-2 text-xs leading-normal", item.kind === "failed" ? "text-destructive" : "text-muted-foreground")}>
								{item.body}
							</p>
						) : null}

						{/* Inline actions (only when directly actionable — never a redundant Open button) */}
						<div className="pointer-events-auto relative z-10 mt-1 flex flex-wrap items-center gap-1.5 empty:hidden">
							{item.kind === "perm" && req && !item.guarded ? (
								<>
									<Button size="xs" variant="default" data-action="allow" disabled={busy} onClick={() => void decide(true)}>
										Allow
									</Button>
									<Button size="xs" variant="destructive" data-action="deny" disabled={busy} onClick={() => void decide(false)}>
										Deny
									</Button>
									{!stacked ? (
										<Button
											size="xs"
											variant="ghost"
											data-action="toggle-details"
											aria-expanded={detailsOpen}
											onClick={() => setDetailsOpen((v) => !v)}
										>
											{detailsOpen ? "Hide" : "Details"}
											{detailsOpen ? <ChevronUpIcon data-icon="inline-end" /> : <ChevronDownIcon data-icon="inline-end" />}
										</Button>
									) : null}
								</>
							) : null}

							{item.kind === "perm" && req && item.guarded ? (
								<Button size="xs" variant="outline" data-action="review-guarded" onClick={() => setDetailsOpen((v) => !v)}>
									{detailsOpen ? "Hide details" : "Review"}
								</Button>
							) : null}

							{item.kind === "token" && req ? (
								<Button size="xs" variant="outline" data-action="review-token" onClick={() => setDetailsOpen((v) => !v)}>
									{detailsOpen ? "Hide form" : "Enter secret"}
								</Button>
							) : null}

							{quickSignInChoices
								? quickSignInChoices.map((label, i) => (
										<Button key={`${i}:${label}`} size="xs" variant="outline" disabled={busy} onClick={() => void pickSignInChoice(i + 1)}>
											{label}
										</Button>
									))
								: item.kind === "choice" && req ? (
										<Button size="xs" variant="outline" onClick={() => setDetailsOpen((v) => !v)}>
											{detailsOpen ? "Hide choices" : "Choose"}
										</Button>
									) : null}

							{quickChoices
								? quickChoices.map((opt, i) => (
										<Button key={`${i}:${opt.label}`} size="xs" variant="outline" disabled={busy} onClick={() => void pickQuestionOption(opt.label)}>
											{opt.label}
										</Button>
									))
								: item.kind === "question" && turn && !quickChoices ? (
										<Button size="xs" variant="outline" onClick={() => setDetailsOpen((v) => !v)}>
											{detailsOpen ? "Hide question" : "Answer"}
										</Button>
									) : null}

							{moreLabel ? (
								<Badge variant="secondary" className="pointer-events-none ml-auto tabular-nums">{moreLabel}</Badge>
							) : null}
						</div>

						{/* Inline expanded forms for permissions, secret tokens, multi-question turns, or long choice sets */}
						{detailsOpen && item.kind === "perm" && req ? (
							<div className="pointer-events-auto relative z-10 mt-2 flex flex-col gap-2 select-text">
								<Separator />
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
									{left ? <span className="mr-auto text-xs text-muted-foreground tabular-nums">{left}</span> : null}
									<Button size="xs" variant="destructive" data-action="deny" disabled={busy} onClick={() => void decide(false)}>
										Deny
									</Button>
									{req.remember ? (
										<Button size="xs" variant="outline" data-action="always" disabled={busy} onClick={() => void decide(true, true)}>
											Always here
										</Button>
									) : null}
									{req.persist ? (
										<Button size="xs" variant="outline" data-action="persist" disabled={busy} onClick={() => void decide(true, false, true)}>
											Always allow
										</Button>
									) : null}
									<Button size="xs" data-action="allow" disabled={busy} onClick={() => void decide(true)}>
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
	);
}

// ---- Notification Center Popover & Closed-Center Toast Overlay -------------------------------

const STACK_GAP_PX = 8;
const STACK_PEEK_PX = 7;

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
	const s = useModel(store);
	const agentInfo = s.agent(group.avatarAgent);
	const itemRefs = useRef<Map<string, HTMLDivElement>>(new Map());
	const [heights, setHeights] = useState<Record<string, number>>({});
	const [ready, setReady] = useState(false);

	const keysSig = group.items.map((it) => it.key).join("\0");

	const measureAll = useCallback(() => {
		setHeights((prev) => {
			let changed = false;
			const next: Record<string, number> = { ...prev };
			for (const [key, el] of itemRefs.current) {
				// Use unscaled offsetHeight (+ 2px outer border) because collapsed behind items are CSS-scaled.
				const h = el.offsetHeight + 2;
				if (h > 2 && next[key] !== h) {
					next[key] = h;
					changed = true;
				}
			}
			return changed ? next : prev;
		});
	}, []);

	useLayoutEffect(() => {
		if (group.items.length <= 1) return;
		measureAll();
		const ro = typeof ResizeObserver !== "undefined" ? new ResizeObserver(measureAll) : undefined;
		for (const el of itemRefs.current.values()) ro?.observe(el);
		return () => ro?.disconnect();
	}, [group.items.length, keysSig, measureAll]);

	// Enable transitions only after first measured paint so initial mount never animates from 0.
	useEffect(() => {
		if (group.items.length <= 1) {
			setReady(false);
			return;
		}
		const raf = requestAnimationFrame(() => setReady(true));
		return () => cancelAnimationFrame(raf);
	}, [group.items.length]);

	if (group.items.length === 1) {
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

	const groupSafePermIds = group.items
		.filter((it) => it.kind === "perm" && !it.guarded && it.req)
		.map((it) => it.req!.id);
	const allDismissible = group.dismissibleKeys.length === group.items.length;
	const moreCount = group.items.length - 1;

	const frontKey = group.items[0]!.key;
	const frontH = heights[frontKey] ?? 0;
	const measured = frontH > 0;
	const offsets: number[] = [];
	let acc = 0;
	for (const it of group.items) {
		offsets.push(acc);
		const h = heights[it.key] ?? frontH;
		acc += h + STACK_GAP_PX;
	}
	const expandedH = Math.max(0, acc - STACK_GAP_PX);
	const collapsedH = frontH + Math.min(2, moreCount) * STACK_PEEK_PX;

	return (
		<div
			data-slot="notification-stack"
			data-agent={group.avatarAgent}
			data-expanded={expanded ? "" : undefined}
			data-stack-ready={ready && measured ? "" : undefined}
			className="flex flex-col"
		>
			{/* Collapsible group header: agent identity + count on the left, bulk Allow / Show less / clear on the right. */}
			<div data-slot="notification-stack-header" aria-hidden={!expanded || undefined}>
				<div className="overflow-hidden">
					<div className="flex items-center justify-between gap-2 px-0.5 py-0.5">
						<div className="flex min-w-0 items-center gap-1.5">
							<AgentAvatar
								agent={{
									id: group.avatarAgent,
									color: agentInfo?.color,
									initials: agentInfo?.initials,
									main: agentInfo?.main,
								}}
								size="xs"
								className="shrink-0"
							/>
							<span className="truncate text-xs font-medium text-foreground">{group.agent}</span>
							<Badge variant="secondary" className="tabular-nums">{group.items.length}</Badge>
						</div>
						<div className="flex shrink-0 items-center gap-1">
							{groupSafePermIds.length >= 2 ? (
								<Button
									size="xs"
									variant="default"
									tabIndex={expanded ? 0 : -1}
									data-action="bulk-allow"
									onClick={() => void store.decideMany(groupSafePermIds, true)}
								>
									Allow {groupSafePermIds.length}
								</Button>
							) : null}
							<Button
								size="xs"
								variant="ghost"
								tabIndex={expanded ? 0 : -1}
								onClick={onCollapse}
							>
								<ChevronUpIcon data-icon="inline-start" />
								Show less
							</Button>
							{group.dismissibleKeys.length > 0 ? (
								<Button
									size="icon-xs"
									variant="ghost"
									tabIndex={expanded ? 0 : -1}
									aria-label={`Clear ${group.agent} notifications`}
									title={`Clear ${group.agent} notifications`}
									onClick={() => store.clearDismissibleNotifications(group.avatarAgent)}
								>
									<XIcon />
								</Button>
							) : null}
						</div>
					</div>
				</div>
			</div>

			{/* Real cards stay mounted in one stage so expand fans them out and collapse folds them back (Base UI Toast / Sonner physics). */}
			<div
				data-slot="notification-stack-stage"
				data-expanded={expanded ? "" : undefined}
				style={measured ? { height: expanded ? expandedH : collapsedH } : undefined}
			>
				{group.items.map((item, idx) => {
					const isLead = idx === 0;
					const dismissible = isDismissibleKind(item.kind);
					const behind = !isLead && !expanded;
					const itemH = heights[item.key] ?? frontH;
					const style = {
						"--toast-index": idx,
						"--toast-height": itemH > 0 ? `${itemH}px` : undefined,
						"--toast-frontmost-height": frontH > 0 ? `${frontH}px` : undefined,
						"--toast-offset-y": `${offsets[idx]}px`,
					} as CSSProperties;

					return (
						<div
							key={item.key}
							data-slot="notification-stack-item"
							data-stack-pos={idx <= 2 ? idx : undefined}
							data-limited={idx > 2 ? "" : undefined}
							data-behind={idx > 0 ? "" : undefined}
							aria-hidden={behind || undefined}
							inert={behind || undefined}
							style={measured ? style : isLead ? { position: "relative" } : { position: "absolute", top: 0, left: 0, right: 0, opacity: 0, pointerEvents: "none" }}
						>
							<NotificationCard
								item={item}
								variant={!expanded && isLead ? "stacked" : "expanded"}
								stacked={!expanded && isLead}
								fillHeight={!expanded && !isLead}
								contentRef={(el) => {
									if (el) itemRefs.current.set(item.key, el);
									else itemRefs.current.delete(item.key);
								}}
								now={now}
								moreLabel={!expanded && isLead ? `+${moreCount} more` : undefined}
								defaultExpanded={expanded && item.key === focusKey}
								dismissLabel={
									expanded
										? dismissible
											? "Dismiss notification"
											: undefined
										: isLead && allDismissible
											? `Clear ${group.agent} notifications`
											: undefined
								}
								onDismiss={
									expanded
										? dismissible
											? () => store.dismissNotification(item)
											: undefined
										: isLead && allDismissible
											? () => store.clearDismissibleNotifications(group.avatarAgent)
											: undefined
								}
								onCardClick={expanded ? () => void store.openNotification(item) : onExpand}
							/>
						</div>
					);
				})}
			</div>
		</div>
	);
}

/**
 * Anchored shadcn Notification Center popover + closed-center Toast-grade Alert/Banner host.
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
					"pointer-events-auto fixed z-40 flex flex-col gap-1.5 text-sm animate-in fade-in-0 slide-in-from-top-2 duration-150",
					mobile ? "inset-x-3 top-12" : "top-12 right-3 w-[23rem] max-w-[calc(100vw-1.5rem)]",
				)}
				onMouseEnter={!isAlert ? () => s.pauseLiveBanner(true) : undefined}
				onMouseLeave={!isAlert ? () => s.pauseLiveBanner(false) : undefined}
			>
				<NotificationCard
					item={closed.item}
					variant="standalone"
					surface="floating"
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
							className="bg-popover shadow-sm"
						>
							Next waiting
							{!mobile ? <Kbd>{shortcut("⌥⌘N")}</Kbd> : <ArrowRightIcon data-icon="inline-end" />}
						</Button>
						<Button
							size="xs"
							variant="outline"
							data-action="open-more-notifications"
							onClick={() => s.openAttention()}
							className="bg-popover text-muted-foreground shadow-sm tabular-nums hover:text-foreground"
						>
							+{closed.moreCount} more
						</Button>
					</div>
				) : null}
			</div>
		);
	}

	// ---- Open Notification Center: anchored shadcn popover with fixed header, scroll-fade body, fixed footer ----
	const working = summary.total === 0 ? s.workingAgents() : [];
	const showFooter = summary.urgentCount > 0 || summary.safePermIds.length >= 2;

	return (
		<div
			ref={dialogRef}
			tabIndex={-1}
			role="dialog"
			aria-label="Notifications"
			data-slot="attention-drawer"
			className={cn(
				"pointer-events-auto fixed z-40 flex flex-col overflow-hidden rounded-xl bg-popover text-sm text-popover-foreground shadow-lg ring-1 ring-foreground/10 outline-none animate-in fade-in-0 zoom-in-95 slide-in-from-top-2 duration-150",
				mobile
					? "inset-x-3 top-12 max-h-[calc(100dvh-4.5rem)]"
					: "top-12 right-3 w-[23rem] max-w-[calc(100vw-1.5rem)] max-h-[min(36rem,calc(100dvh-4.5rem))]",
			)}
		>
			<div className="flex shrink-0 items-center justify-between gap-2 px-3.5 py-2.5">
				<div className="flex min-w-0 items-center gap-2">
					<span className="truncate font-medium text-foreground">Notifications</span>
					{summary.total > 0 ? (
						<Badge variant="secondary" className="tabular-nums">{summary.total}</Badge>
					) : null}
				</div>
				<div className="flex shrink-0 items-center gap-1">
					{summary.dismissibleKeys.length > 0 ? (
						<Button
							size="xs"
							variant="ghost"
							data-action="clear-notifications"
							onClick={() => s.clearDismissibleNotifications()}
						>
							Clear
						</Button>
					) : null}
					<Button
						size="icon-xs"
						variant="ghost"
						aria-label="Close notifications"
						onClick={() => s.closeAttention()}
					>
						<XIcon />
					</Button>
				</div>
			</div>

			<Separator />

			{summary.total === 0 ? (
				<Empty className="border-0 py-8" data-slot="notifications-empty">
					<EmptyHeader>
						<EmptyMedia variant="icon">
							<BellIcon />
						</EmptyMedia>
						<EmptyTitle>All caught up</EmptyTitle>
						<EmptyDescription>
							{working.length > 0 ? (
								<span className="inline-flex items-center gap-1.5">
									<Pulse label="Working" />
									<span>
										{working.length} agent{working.length === 1 ? "" : "s"} working ({working.slice(0, 3).join(", ")}
										{working.length > 3 ? ` +${working.length - 3}` : ""})
									</span>
								</span>
							) : (
								"Approvals, questions, and finished runs show up here."
							)}
						</EmptyDescription>
					</EmptyHeader>
				</Empty>
			) : (
				<div className="flex min-h-0 flex-1 flex-col bg-muted/30">
					<div data-slot="notifications-scroll" className="min-h-0 flex-1 overflow-x-hidden overflow-y-auto scroll-fade p-2.5">
						<div className="flex flex-col gap-2">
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
						</div>
					</div>
				</div>
			)}

			{showFooter ? (
				<>
					<Separator />
					<div className="flex shrink-0 items-center justify-between gap-2 px-3 py-2">
						<div>
							{summary.urgentCount > 0 ? (
								<Button
									size="xs"
									variant="outline"
									data-action="next-waiting"
									onClick={() => void s.nextWaiting()}
								>
									Next waiting
									{!mobile ? <Kbd>{shortcut("⌥⌘N")}</Kbd> : <ArrowRightIcon data-icon="inline-end" />}
								</Button>
							) : null}
						</div>
						{summary.safePermIds.length >= 2 ? (
							<Button
								size="xs"
								variant="default"
								data-action="bulk-allow"
								onClick={() => void s.decideMany(summary.safePermIds, true)}
							>
								Allow {summary.safePermIds.length}
							</Button>
						) : null}
					</div>
				</>
			) : null}
		</div>
	);
}
