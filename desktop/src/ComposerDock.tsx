import { cn } from "cn";
import { type RefObject, useLayoutEffect, useRef, useState } from "react";
import {
	ChevronDownIcon,
	ChevronRightIcon,
	ChevronUpIcon,
	KeyRoundIcon,
	MessageCircleQuestionIcon,
	TriangleAlertIcon,
} from "lucide-react";
import { ComposerDockShell } from "@/components/composer-dock-shell";
import { HoverTooltip } from "@/components/hover-tooltip";
import {
	COMPOSER_QUESTION_CARD_SCROLL,
	DockedCardScroll,
	FoldedQuestionBar,
	QuestionCard,
	QuestionsCard,
	useHostedCard,
} from "@/components/question-card";
import { ScrollContent } from "@/components/scroll-content";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Item, ItemActions, ItemContent, ItemDescription, ItemMedia, ItemTitle } from "@/components/ui/item";
import { ScrollArea } from "@/components/ui/scroll-area";
import { Separator } from "@/components/ui/separator";
import { TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { type Approval, type AskedQuestion, media } from "./api.ts";
import { APPROVAL_HOSTED, ApprovalInlineContent, type ApprovalDecisionHandler, keyboardFree } from "./ApprovalDialog.tsx";
import { approvalAsk, approvalLine, resolveApprovalDetails } from "./approval-view.ts";
import { type ComposerDockItem, type Tab, store, useModel } from "./model.ts";
import { questionAnswerSummary, questionNumbers } from "./questions.ts";
import { oneLine, plural } from "./text.ts";
import { agentName } from "./agent-names.ts";

/** Maximum rows shown at once in a multi-item Accordion Rail before folding extras behind "+N more waiting". */
const MAX_VISIBLE_ROWS = 3;

/** Scroll cap for an expanded choice or questionnaire inside a multi-item Accordion Rail row. */
const RAIL_QUESTION_SCROLL = "flex max-h-[min(18rem,30dvh)] min-h-0 min-w-0 flex-1 flex-col *:data-[slot=scroll-area-viewport]:scroll-fade-y";

/** The fold chevron button in the top-right corner of a single docked card. */
export function FoldButton({ label, onClick }: { label: string; onClick: () => void }) {
	return (
		<HoverTooltip>
			<TooltipTrigger
				render={
					<Button
						data-question-toggle
						variant="ghost"
						size="icon-xs"
						aria-expanded
						aria-label={label}
						onClick={onClick}
					/>
				}
			>
				<ChevronDownIcon />
			</TooltipTrigger>
			<TooltipContent>{label}</TooltipContent>
		</HoverTooltip>
	);
}

/** Short label for an approval's row. Open, the agent's sentence stands below it, so the row only says whose it is. */
function approvalRowLabel(req: Approval, open = false): string {
	if (req.inputs?.length) {
		const names = req.inputs.map((f) => f.name).join(", ");
		return `Secret needed: ${names}`;
	}
	return open ? oneLine(approvalAsk(req)) : approvalLine(req);
}

/** The one mark that stays on the heading: the request may come from what the agent read. The tool and "critical" are under "Technical details". */
function ApprovalMarks({ req }: { req: Approval }) {
	return req.tainted ? <Badge variant="destructive" data-mark="tainted">after outside content</Badge> : null;
}

/** Short muted preview shown on a collapsed rail row when the row is not expanded. */
function approvalRowPreview(req: Approval): string {
	const details = resolveApprovalDetails(req);
	if (req.inputs?.length) return oneLine(details.headline);
	if (details.code) return oneLine(details.code);
	if (details.facts?.length) return details.facts.map((f) => `${f.label}: ${f.value}`).join(" · ");
	return "";
}

/** How many questions in `questions` have a drafted answer in `draft`. */
function draftedCount(
	questions: ReadonlyArray<AskedQuestion>,
	draft?: { picked: number[][]; typed: (string | undefined)[] },
): number {
	if (!draft) return 0;
	let n = 0;
	for (let i = 0; i < questions.length; i++) {
		if (questionAnswerSummary(questions[i], draft.picked[i], draft.typed[i])) n++;
	}
	return n;
}

/** Collapsed preview text for a questionnaire row in the Accordion Rail. */
function questionsPreview(questions: ReadonlyArray<AskedQuestion>): string {
	const first = questions[0];
	if (!first) return "";
	const head = first.header || oneLine(first.question);
	return questions.length > 1 ? `${head} + ${questions.length - 1} more` : oneLine(first.question);
}

/** Status dot colored by item kind. */
function KindDot({ kind }: { kind: ComposerDockItem["kind"] }) {
	return (
		<span
			className={cn(
				"size-1.5 shrink-0 rounded-full",
				kind === "token" ? "bg-destructive" : kind === "approval" ? "bg-warn" : "bg-primary",
			)}
		/>
	);
}

/**
 * Pure presentational Variant B Accordion Rail + single-item dock card.
 * Used directly by `ComposerDock` (wired to `store`) and by Storybook stories.
 */
export interface RailEntry {
	id: string;
	kind: "approval" | "token" | "choice" | "questions";
	req?: Approval;
	questions?: {
		task: number;
		agent: string;
		session?: string;
		asked: AskedQuestion[];
		numbers: number[];
		outside?: boolean;
		resolveMedia?: (path: string) => string | undefined;
		draft?: { picked: number[][]; typed: (string | undefined)[]; item: number; focusCard?: boolean; nonce: number };
	};
}

export function ComposerRailView({
	items,
	expandedId,
	folded,
	showAll,
	isActive = true,
	hideFold = false,
	onToggleRow,
	onFold,
	onShowAll,
	onDecide,
	onAnswerChoice,
	onDraftChange,
	onSendQuestions,
}: {
	items: ReadonlyArray<RailEntry>;
	expandedId?: string;
	folded: boolean;
	showAll: boolean;
	isActive?: boolean;
	/** Hide per-card internal fold buttons when an outer `ComposerDockShell` provides the external toggle. */
	hideFold?: boolean;
	onToggleRow: (id: string) => void;
	onFold: (fold: boolean) => void;
	onShowAll: (showAll: boolean) => void;
	onDecide?: ApprovalDecisionHandler;
	onAnswerChoice?: (req: Approval, picked: number[]) => void;
	onDraftChange?: (task: number, picked: number[][], typed: (string | undefined)[], step: number) => void;
	onSendQuestions?: (text: string) => void;
}) {
	const list = useRef<HTMLDivElement>(null);
	const hasBlockingApproval = items.some((i) => i.kind === "approval" || i.kind === "token");
	useHostedCard(hasBlockingApproval && (folded || (items.length > 1 && !expandedId)) ? APPROVAL_HOSTED : undefined);
	// Reveal a newly expanded request without moving the transcript or taking focus from its fields.
	useLayoutEffect(() => {
		const rail = list.current?.closest<HTMLElement>("[data-slot=scroll-area-viewport]");
		const row = list.current?.querySelector("[data-rail-item][data-open]");
		if (!rail || !row) return;
		const bounds = rail.getBoundingClientRect();
		const { top, bottom } = row.getBoundingClientRect();
		if (top < bounds.top) rail.scrollTop += top - bounds.top;
		else if (bottom > bounds.bottom) rail.scrollTop += Math.min(top - bounds.top, bottom - bounds.bottom);
	}, [expandedId, folded, items.length, showAll]);

	if (!items.length) return null;

	// ---- 1. Folded into a single compact summary bar ------------------------------------------------
	if (folded) {
		if (items.length === 1 && items[0].kind === "questions" && items[0].questions) {
			const q = items[0].questions;
			return (
				<FoldedQuestionBar
					from={`${agentName(q.agent)} asks`}
					questions={q.asked}
					onExpand={() => onFold(false)}
				/>
			);
		}
		if (items.length === 1 && items[0].kind === "choice" && items[0].req) {
			const req = items[0].req;
			return (
				<FoldedQuestionBar
					from={`${agentName(req.agent)} asks`}
					questions={[{ question: req.summary, options: (req.choices ?? []).map((label) => ({ label })) }]}
					onExpand={() => onFold(false)}
				/>
			);
		}
		const first = items[0];
		const isToken = first.kind === "token";
		const title = items.length === 1 && first.req ? approvalRowLabel(first.req) : `${plural(items.length, "item")} waiting for you`;
		const sub =
			items.length === 1 && first.req
				? [first.req.tool, approvalRowPreview(first.req)].filter(Boolean).join(" · ")
				: items
						.slice(0, 3)
						.map((it) => (it.kind === "questions" ? "Questions" : it.req ? approvalRowLabel(it.req) : ""))
						.filter(Boolean)
						.join(" · ");
		return (
			<Item
				variant="outline"
				size="xs"
				data-slot="composer-rail-folded"
				aria-expanded={false}
				className="shrink-0 flex-nowrap cursor-pointer bg-card text-left"
				render={<button type="button" onClick={() => onFold(false)} />}
			>
				<ItemMedia variant="icon" className={isToken ? "text-destructive" : "text-warn"}>
					{isToken ? <KeyRoundIcon /> : <TriangleAlertIcon />}
				</ItemMedia>
				<ItemContent className="min-w-0">
					<ItemTitle className="line-clamp-none flex w-full min-w-0 items-center gap-2">
						{items.length > 1 ? (
							<Badge variant="secondary" className="shrink-0 tabular-nums">
								{items.length}
							</Badge>
						) : first.req ? (
							<Badge variant="secondary" className="max-w-1/2"><span className="truncate">{first.req.tool}</span></Badge>
						) : null}
						<span className="min-w-0 truncate">{title}</span>
					</ItemTitle>
					{sub ? <ItemDescription className="line-clamp-1">{sub}</ItemDescription> : null}
				</ItemContent>
				<ItemActions className="shrink-0 text-xs text-muted-foreground">
					<span>Show</span>
					<ChevronUpIcon className="size-4 shrink-0" />
				</ItemActions>
			</Item>
		);
	}

	// ---- 2. Single item waiting: crisp standalone card without outer rail header --------------------
	if (items.length === 1) {
		const only = items[0];
		if (only.kind === "questions" && only.questions) {
			const q = only.questions;
			const start = q.draft && q.draft.item >= 0 && q.draft.item < q.asked.length ? q.draft.item : 0;
			return (
				<Card size="sm" data-slot="composer-question" className="min-h-0 shrink gap-0 py-0">
					<DockedCardScroll.Provider value={COMPOSER_QUESTION_CARD_SCROLL}>
						<QuestionsCard
							key={`${q.task}:${q.draft?.nonce ?? 0}`}
							questions={q.asked}
							numbers={q.numbers}
							from={`${agentName(q.agent)} asks`}
							outside={q.outside}
							autoFocus={
								isActive &&
								(q.draft?.focusCard !== undefined ? q.draft.focusCard : keyboardFree()) &&
								Boolean(q.asked[start]?.options?.length || q.asked.length > 1)
							}
							initialPicked={q.draft?.picked}
							initialTyped={q.draft?.typed}
							initialItem={q.draft?.item}
							resolveMedia={q.resolveMedia ?? ((file) => media.workspace(q.agent, file, q.session))}
							fold={
								hideFold ? undefined : (
									<FoldButton
										label={`Hide ${agentName(q.agent)}'s ${q.asked.length > 1 ? "questions" : "question"}`}
										onClick={() => onFold(true)}
									/>
								)
							}
							onDraftChange={(picked, typed, step) => onDraftChange?.(q.task, picked, typed, step)}
							onSend={(text) => onSendQuestions?.(text)}
						/>
					</DockedCardScroll.Provider>
				</Card>
			);
		}
		if (only.kind === "choice" && only.req) {
			const req = only.req;
			const options = (req.choices ?? []).map((label) => ({ label }));
			return (
				<Card size="sm" data-slot="composer-question" className="min-h-0 shrink gap-0 py-0">
					<DockedCardScroll.Provider value={COMPOSER_QUESTION_CARD_SCROLL}>
						<QuestionCard
							key={req.id}
							question={req.summary}
							from={`${agentName(req.agent)} asks`}
							options={options}
							autoFocus={isActive && keyboardFree() && options.length > 0}
							fold={hideFold ? undefined : <FoldButton label={`Hide ${agentName(req.agent)}'s question`} onClick={() => onFold(true)} />}
							onAnswer={(picked) => onAnswerChoice?.(req, picked)}
							onNoAnswer={() => onDecide?.(req.id, false)}
						/>
					</DockedCardScroll.Provider>
				</Card>
			);
		}
		if (only.req) {
			const req = only.req;
			const isToken = only.kind === "token";
			return (
				<Card size="sm" data-slot="composer-approval" data-tool={req.tool} className="min-h-0 shrink gap-0 py-0 select-text">
					<div className="flex shrink-0 items-center gap-2 px-3 py-2">
						{isToken ? (
							<KeyRoundIcon className="size-3.5 shrink-0 text-destructive" />
						) : (
							<TriangleAlertIcon className="size-3.5 shrink-0 text-warn" />
						)}
						<div className="flex min-w-0 flex-1 flex-wrap items-center gap-x-2 gap-y-1">
							<span className="min-w-0 flex-[1_1_10rem] truncate text-xs font-medium text-foreground">
								{approvalRowLabel(req, true)}
							</span>
							<ApprovalMarks req={req} />
						</div>
						{hideFold ? null : (
							<FoldButton label={isToken ? "Hide secret input" : "Hide approval"} onClick={() => onFold(true)} />
						)}
					</div>
					<Separator className="shrink-0" />
					<ApprovalInlineContent key={req.id} req={req} autoFocus={isActive} onDecide={onDecide} />
				</Card>
			);
		}
	}

	// ---- 3. Multi-item mode (2+ waiting): Variant B Accordion Rail ----------------------------------
	const maxVisible = showAll ? items.length : MAX_VISIBLE_ROWS;
	let visible = items.slice(0, maxVisible);
	if (expandedId && !visible.some((i) => i.id === expandedId)) {
		const active = items.find((i) => i.id === expandedId);
		if (active) visible = [active, ...items.filter((i) => i.id !== expandedId).slice(0, maxVisible - 1)];
	}
	const hiddenCount = items.length - visible.length;

	return (
		<Card size="sm" data-slot="composer-rail" className="max-h-[clamp(10rem,100dvh-16rem,36rem)] min-h-0 shrink gap-0 py-0 select-text">
			<div className="flex shrink-0 items-center justify-between gap-2 border-b bg-muted/40 px-3 py-1.5">
				<div className="flex min-w-0 items-center gap-2 text-xs font-medium text-foreground">
					<TriangleAlertIcon className="size-3.5 shrink-0 text-warn" />
					<span className="truncate">Needs your input</span>
					<Badge variant="secondary" className="shrink-0 tabular-nums">
						{items.length}
					</Badge>
				</div>
				{hideFold ? null : (
					<Button variant="ghost" size="xs" data-action="hide-all" onClick={() => onFold(true)}>
						Hide all
						<ChevronDownIcon data-icon="inline-end" />
					</Button>
				)}
			</div>

			<ScrollArea className="flex min-h-0 flex-1 flex-col">
				<ScrollContent ref={list} role="list" className="divide-y">{visible.map((entry) => {
					const isOpen = expandedId === entry.id;
					const isQ = entry.kind === "questions" && entry.questions;
					const isChoice = entry.kind === "choice" && entry.req;
					const req = entry.req;
					const q = entry.questions;
					const qDrafted = q ? draftedCount(q.asked, q.draft) : 0;

					const label = isQ
						? "Questions"
						: isChoice && req
							? oneLine(req.summary)
							: req
								? approvalRowLabel(req, isOpen)
								: "";

					const preview = isQ && q
						? questionsPreview(q.asked)
						: isChoice && req
							? (req.choices ?? []).join(" · ")
							: req
								? approvalRowPreview(req)
								: "";

					return (
						<div
							key={entry.id}
							role="listitem"
							data-rail-item={entry.id}
							data-rail-kind={entry.kind}
							data-open={isOpen || undefined}
							className="flex min-w-0 flex-col"
						>
							<button
								type="button"
								aria-expanded={isOpen}
								onClick={() => onToggleRow(entry.id)}
								data-action-row
								className={cn(
									"flex w-full items-center gap-2 px-3 py-2 text-left text-xs transition-colors",
									isOpen && "bg-active-fill font-medium",
								)}
							>
								<KindDot kind={entry.kind} />
								<span className="flex min-w-0 flex-1 flex-wrap items-center gap-x-2 gap-y-1">
									<span className={cn("min-w-0 truncate text-foreground", isOpen ? "flex-[1_1_8rem]" : "max-w-1/2")}>
										{label}
									</span>
									{isQ && q ? (
										<Badge variant="secondary" className="max-w-full tabular-nums">
											<span className="truncate">
												{qDrafted > 0 ? `${qDrafted}/${q.asked.length} drafted` : q.asked.length === 1 ? q.asked[0]?.header || "1 question" : `${q.asked.length} questions`}
											</span>
										</Badge>
									) : isChoice ? (
										<Badge variant="secondary">choice</Badge>
									) : req ? <ApprovalMarks req={req} /> : null}
									{!isOpen && preview ? (
										<span className="@container/preview min-w-0 flex-1">
											<span className={cn("block truncate text-muted-foreground @max-[4rem]/preview:hidden", entry.kind === "approval" && "font-mono text-[11px]")}>
												{preview}
											</span>
										</span>
									) : null}
								</span>
								{isOpen ? (
									<ChevronDownIcon className="ms-auto size-3.5 shrink-0 text-muted-foreground" />
								) : (
									<ChevronRightIcon className="ms-auto size-3.5 shrink-0 text-muted-foreground" />
								)}
							</button>

							{isOpen ? (
								<>
									<Separator />
									{isQ && q ? (
										<DockedCardScroll.Provider value={RAIL_QUESTION_SCROLL}>
											<QuestionsCard
												key={`${q.task}:${q.draft?.nonce ?? 0}`}
												questions={q.asked}
												numbers={q.numbers}
												from={`${agentName(q.agent)} asks`}
												outside={q.outside}
												autoFocus={
													isActive &&
													(q.draft?.focusCard !== undefined ? q.draft.focusCard : keyboardFree()) &&
													Boolean(q.asked[q.draft?.item ?? 0]?.options?.length || q.asked.length > 1)
												}
												initialPicked={q.draft?.picked}
												initialTyped={q.draft?.typed}
												initialItem={q.draft?.item}
												resolveMedia={q.resolveMedia ?? ((file) => media.workspace(q.agent, file, q.session))}
												onDraftChange={(picked, typed, step) => onDraftChange?.(q.task, picked, typed, step)}
												onSend={(text) => onSendQuestions?.(text)}
											/>
										</DockedCardScroll.Provider>
									) : isChoice && req ? (
										<DockedCardScroll.Provider value={RAIL_QUESTION_SCROLL}>
											<QuestionCard
												key={req.id}
												question={req.summary}
												from={`${agentName(req.agent)} asks`}
												options={(req.choices ?? []).map((l) => ({ label: l }))}
												autoFocus={isActive && keyboardFree() && Boolean(req.choices?.length)}
												onAnswer={(picked) => onAnswerChoice?.(req, picked)}
												onNoAnswer={() => onDecide?.(req.id, false)}
											/>
										</DockedCardScroll.Provider>
									) : req ? (
										<ApprovalInlineContent key={req.id} req={req} autoFocus={isActive} onDecide={onDecide} />
									) : null}
								</>
							) : null}
						</div>
					);
				})}</ScrollContent>
			</ScrollArea>

			{items.length > MAX_VISIBLE_ROWS ? (
				<button
					type="button"
					data-action="toggle-overflow"
					data-action-row
					aria-expanded={showAll}
					onClick={() => onShowAll(!showAll)}
					className="flex w-full shrink-0 items-center justify-between border-t bg-muted/30 px-3 py-1.5 text-xs text-muted-foreground transition-colors hover:text-foreground"
				>
					<span>
						{hiddenCount > 0
							? `+${hiddenCount} more waiting`
							: `Showing all ${items.length} waiting`}
					</span>
					<span className="font-medium">{hiddenCount > 0 ? "Show all" : "Show fewer"}</span>
				</button>
			) : null}
		</Card>
	);
}

/** Builds the quiet chrome label, dense 1-line summary, and accessible toggle text for `ComposerDockShell`. */
function dockShellMeta(items: ReadonlyArray<RailEntry>): {
	label: string;
	summary: React.ReactNode;
	toggleLabel: { collapse: string; expand: string };
	stackCount: number;
} {
	const first = items[0];
	let icon: React.ReactNode;
	let badge: string | undefined;
	let title = "";
	let label = "";
	let toggleLabel = { collapse: "Hide pending item", expand: "Show pending item" };

	if (items.length === 1 && first?.kind === "questions" && first.questions) {
		const { asked, draft, agent } = first.questions;
		const idx = draft && draft.item >= 0 && draft.item < asked.length ? draft.item : 0;
		const active = asked[idx] ?? asked[0];
		icon = <MessageCircleQuestionIcon className="size-3.5 shrink-0 text-primary" />;
		badge =
			asked.length > 1
				? `${idx + 1}/${asked.length}${active?.header ? ` · ${active.header}` : ""}`
				: active?.header;
		title = active ? oneLine(active.question) : `${agentName(agent)} asks`;
		label = asked.length > 1 ? `${agentName(agent)} asks · ${idx + 1}/${asked.length}` : `${agentName(agent)} asks`;
		toggleLabel = {
			collapse: `Hide ${agentName(agent)}'s ${asked.length > 1 ? "questions" : "question"}`,
			expand: `Show ${agentName(agent)}'s ${asked.length > 1 ? "questions" : "question"}`,
		};
	} else if (items.length === 1 && first?.kind === "choice" && first.req) {
		icon = <MessageCircleQuestionIcon className="size-3.5 shrink-0 text-primary" />;
		badge = "choice";
		title = oneLine(first.req.summary);
		label = `${agentName(first.req.agent)} asks`;
		toggleLabel = {
			collapse: `Hide ${agentName(first.req.agent)}'s question`,
			expand: `Show ${agentName(first.req.agent)}'s question`,
		};
	} else if (items.length === 1 && first?.req) {
		const isToken = first.kind === "token";
		icon = isToken ? (
			<KeyRoundIcon className="size-3.5 shrink-0 text-destructive" />
		) : (
			<TriangleAlertIcon className="size-3.5 shrink-0 text-warn" />
		);
		badge = first.req.tool;
		title = approvalRowLabel(first.req);
		label = isToken ? `${agentName(first.req.agent)} · secret` : `${agentName(first.req.agent)} · approval`;
		toggleLabel = isToken
			? { collapse: "Hide secret input", expand: "Show secret input" }
			: { collapse: "Hide approval", expand: "Show approval" };
	} else {
		icon = <TriangleAlertIcon className="size-3.5 shrink-0 text-warn" />;
		badge = String(items.length);
		const names = items
			.slice(0, 3)
			.map((it) => (it.kind === "questions" ? "Questions" : it.req ? approvalRowLabel(it.req) : ""))
			.filter(Boolean)
			.join(" · ");
		title = names ? names : `${plural(items.length, "item")} waiting for you`;
		label = `${plural(items.length, "item")} waiting`;
		toggleLabel = {
			collapse: `Hide ${plural(items.length, "waiting item")}`,
			expand: `Show ${plural(items.length, "waiting item")}`,
		};
	}

	const summary = (
		<>
			{icon}
			{badge ? (
				<Badge variant="secondary" className="max-w-1/2 shrink-0 tabular-nums">
					<span className="truncate">{badge}</span>
				</Badge>
			) : null}
			<span className="min-w-0 flex-1 truncate font-medium text-foreground">{title}</span>
		</>
	);

	return {
		label,
		summary,
		toggleLabel,
		stackCount: items.length,
	};
}

/**
 * Store-connected dock anchored above a conversation's composer.
 * Handles approvals, secret/token inputs, sign-in choices, and open questionnaires inside the
 * generic 100% GPU `ComposerDockShell` when `scroller` is available.
 */
export function ComposerDock({ tab, scroller }: { tab: Tab; scroller?: RefObject<HTMLDivElement | null> }) {
	const s = useModel(store);
	useModel(tab);
	useModel(tab.draftModel);
	const [shellDense, setShellDense] = useState(false);

	const raw = s.dockItems(tab);
	if (!raw.length) return null;

	const expandedId = s.expandedDockId(tab);
	const isActive = s.active === tab;

	const entries: RailEntry[] = raw.map((d) => {
		if (d.kind === "questions") {
			const asked = d.item.asked.filter(Boolean);
			const turn = tab.items.findLast((it) => it.t === "questions" && it.task === d.item.task);
			const draft = tab.questionDraft?.task === d.item.task ? tab.questionDraft : undefined;
			return {
				id: d.id,
				kind: "questions",
				questions: {
					task: d.item.task,
					agent: d.item.agent,
					session: tab.session,
					asked,
					numbers: questionNumbers(turn?.t === "questions" ? turn.asked : d.item.asked, asked),
					outside: s.taints.has(`${tab.agent}:${tab.session}`),
					draft,
				},
			};
		}
		return { id: d.id, kind: d.kind, req: d.item.req };
	});

	if (!scroller) {
		return (
			<ComposerRailView
				items={entries}
				expandedId={expandedId}
				folded={tab.dockFolded}
				showAll={tab.dockShowAll}
				isActive={isActive}
				onToggleRow={(id) => s.toggleDockItem(tab, id)}
				onFold={(fold) => s.foldDock(tab, fold)}
				onShowAll={(show) => s.setDockShowAll(tab, show)}
				onDecide={(id, allow, always, values, persist) => void s.decide(id, allow, always, values, false, persist)}
				onAnswerChoice={(req, picked) => void s.answer(req, picked)}
				onDraftChange={(task, picked, typed, step) => s.setQuestionDraft(tab, task, picked, typed, step)}
				onSendQuestions={(text) => void s.answerQuestions(tab, text)}
			/>
		);
	}

	const meta = dockShellMeta(entries);
	const itemKey = entries.map((e) => e.id).join(",");
	return (
		<ComposerDockShell
			scroller={scroller}
			resetKey={tab.key}
			itemKey={itemKey}
			label={meta.label}
			summary={meta.summary}
			toggleLabel={meta.toggleLabel}
			stackCount={meta.stackCount}
			externalFolded={tab.dockFolded}
			onDenseChange={setShellDense}
			onManualToggle={(collapsed) => s.foldDock(tab, collapsed)}
		>
			<ComposerRailView
				items={entries}
				expandedId={expandedId}
				folded={false}
				showAll={tab.dockShowAll}
				isActive={isActive && !shellDense}
				hideFold
				onToggleRow={(id) => s.toggleDockItem(tab, id)}
				onFold={(fold) => s.foldDock(tab, fold)}
				onShowAll={(show) => s.setDockShowAll(tab, show)}
				onDecide={(id, allow, always, values, persist) => void s.decide(id, allow, always, values, false, persist)}
				onAnswerChoice={(req, picked) => void s.answer(req, picked)}
				onDraftChange={(task, picked, typed, step) => s.setQuestionDraft(tab, task, picked, typed, step)}
				onSendQuestions={(text) => void s.answerQuestions(tab, text)}
			/>
		</ComposerDockShell>
	);
}
