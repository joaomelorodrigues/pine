import { CheckIcon, ChevronDownIcon, ChevronUpIcon, CornerDownRightIcon, EyeIcon, MessageCircleQuestionIcon, Undo2Icon, XIcon } from "lucide-react";
import { Trace, TraceDescription, TraceIcon, TraceLine, TraceTitle } from "@/components/ui/trace";
import { createContext, useContext, useEffect, useId, useRef, useState } from "react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { CardFooter } from "@/components/ui/card";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import { HoverTooltip } from "@/components/hover-tooltip";
import { Item, ItemActions, ItemContent, ItemDescription, ItemGroup, ItemMedia, ItemSeparator, ItemTitle } from "@/components/ui/item";
import { ScrollContent } from "@/components/scroll-content";
import { ScrollArea } from "@/components/ui/scroll-area";
import {
	Questionnaire,
	QuestionnaireActions,
	QuestionnaireChoice,
	QuestionnaireChoiceDescription,
	QuestionnaireChoices,
	QuestionnaireDescription,
	QuestionnaireInput,
	QuestionnaireItem,
	QuestionnaireNext,
	QuestionnairePrevious,
	QuestionnaireProgress,
	QuestionnaireSkip,
	QuestionnaireSubmit,
	QuestionnaireTitle,
} from "@/components/ui/questionnaire";
import { TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { cn } from "@/lib/utils";
import type { AskedQuestion } from "../api.ts";
import { answerText, questionLabel, questionNumbers } from "../questions.ts";

export { answerText, questionNumbers };

/**
 * A settled question and its answer. Long answers wrap below the question.
 */
export function QuestionTrace({ question, answer, answered, by, ...props }: React.ComponentProps<typeof Trace> & {
	question: string;
	/** What was answered, when the page knows it (it was answered here). */
	answer?: string;
	answered: boolean;
	/** Who answered, such as "you" or "telegram". */
	by?: string;
}) {
	const about = [answered && answer ? answer : "", by ? `(${by})` : ""].filter(Boolean).join(" · ");
	return (
		<Trace {...props}>
			<TraceLine className="items-start">
				<TraceIcon className="h-lh">{answered ? <CheckIcon /> : <XIcon />}</TraceIcon>
				<span className="flex min-w-0 flex-wrap gap-x-2 gap-y-0.5 wrap-anywhere select-text">
					<TraceTitle className="whitespace-normal" title={question}>
						{answered ? "Answered" : "No answer"} · {question.replace(/\s+/g, " ")}
					</TraceTitle>
					{about ? <TraceDescription className="max-w-full text-muted-foreground">{about}</TraceDescription> : null}
				</span>
			</TraceLine>
		</Trace>
	);
}

/**
 * Where a card above the composer sits: a stock `ScrollArea` with this class. Capped at 45dvh
 * (up to 28rem) so that even on a short window or split pane the thread above stays visible while
 * long option lists scroll inside, and the composer is never pushed out of the pane. A cut option
 * fades out (stock `scroll-fade-y` on the viewport) rather than ending at a hard edge. The viewport
 * clips what it holds, a field's focus ring too: it is padded by the ring's width (stock `ring-3`),
 * and the slot reaches out by as much. Leave room for the scrollbar only when the card overflows.
 */
export const COMPOSER_QUESTION = "-m-[3px] flex max-h-[min(28rem,45dvh)] min-h-0 min-w-0 flex-col *:data-[slot=scroll-area-viewport]:p-[3px] *:data-[slot=scroll-area-viewport]:data-has-overflow-y:pe-2.5 *:data-[slot=scroll-area-viewport]:scroll-fade-y";

/** Scroll container inside a framed `Card` above the composer: flex-shrinks above a pinned footer. */
export const COMPOSER_QUESTION_CARD_SCROLL = "flex max-h-[min(28rem,45dvh)] min-h-0 min-w-0 flex-1 flex-col *:data-[slot=scroll-area-viewport]:scroll-fade-y";

/** When provided by a docked card host, `QuestionCard`, `QuestionsCard`, and `FormCard` scroll their body inside this `ScrollArea` class while pinning their actions in a `CardFooter`. */
export const DockedCardScroll = createContext<string | undefined>(undefined);

/** Wraps card body + optional actions so docked cards scroll their body above a pinned `CardFooter` while standalone cards render flat. */
export function DockedCardBody({
	scrollClass,
	relative = false,
	body,
	footer,
}: {
	scrollClass?: string;
	relative?: boolean;
	body: React.ReactNode;
	footer?: React.ReactNode;
}) {
	if (!scrollClass) {
		return (
			<>
				{body}
				{footer}
			</>
		);
	}
	return (
		<>
			<ScrollArea className={scrollClass}>
				<ScrollContent
					className="p-3 wrap-anywhere [&_[data-slot=questionnaire-input]]:scroll-mt-10 [&_[data-slot=questionnaire-input]]:scroll-mb-4"
					onFocusCapture={(e) => {
						if (e.target instanceof HTMLElement && e.target.dataset.slot === "questionnaire-input") {
							e.target.scrollIntoView({ block: "nearest" });
						}
					}}
				>
					<div className={cn("flex min-w-0 flex-col gap-4", relative && "relative")}>{body}</div>
				</ScrollContent>
			</ScrollArea>
			{footer ? <CardFooter className="shrink-0 py-2">{footer}</CardFooter> : null}
		</>
	);
}

/** One answer a question offers: a label, and a line that says what it means. */
export interface QuestionCardOption {
	label: string;
	description?: string;
	/** What the option is, in a word that stays when its label is reworded (`data-option`), where the asker has one. */
	id?: string;
}

/**
 * What a card above the composer tells the composer under it while it is on screen. The composer
 * asks this, and nothing else, about what lies above it.
 */
export interface HostedCard {
	/** A question card's options, for a host that answers it from typed text (pine's own setup steps). */
	options?: QuestionCardOption[];
	multiple?: boolean;
	answer?: (picked: number[]) => void;
	/** What the owner typed in the composer and sent: true when the card took it, and nothing is then sent. */
	type?: (text: string) => boolean;
	/** The card holds a secret field: what is typed in the composer is neither shown nor kept, and pine says to paste it in the card. */
	secret?: true;
	/** What the composer says while this card is shown above it. */
	placeholder?: string;
}

/** Where a card registers while it is on screen: `register` returns what to call when it goes. */
export interface QuestionCardHostValue {
	register: (card: HostedCard) => () => void;
}

/**
 * The one way from a card above the composer to the composer: every card there registers with the
 * nearest host (`useHostedCard`). A conversation's host is a `ComposerCardSlot`, which its composer
 * reads; pine's setup steps put a host of their own in between, which adds how typed text answers
 * their cards.
 */
export const QuestionCardHost = createContext<QuestionCardHostValue | undefined>(undefined);

/** Register a card with the nearest host while it is on screen (nothing for `undefined`). */
export function useHostedCard(card: HostedCard | undefined): void {
	const host = useContext(QuestionCardHost);
	useEffect(() => (card ? host?.register(card) : undefined), [host, card]);
}

/**
 * A conversation's host: the card registered last that is still on screen. The composer is told
 * only when what it draws from the card changes (whether the card takes typed text, a secret, the
 * placeholder), so that a card drawn again does not draw the composer again.
 */
export class ComposerCardSlot implements QuestionCardHostValue {
	private cards: HostedCard[] = [];
	private listeners = new Set<() => void>();
	private shown = "";

	get card(): HostedCard | undefined {
		return this.cards.at(-1);
	}

	register = (card: HostedCard): (() => void) => {
		this.cards.push(card);
		this.changed();
		return () => {
			this.cards = this.cards.filter((c) => c !== card);
			this.changed();
		};
	};

	subscribe = (listener: () => void): (() => void) => {
		this.listeners.add(listener);
		return () => void this.listeners.delete(listener);
	};

	/** What the composer draws from the card, as a text that changes only when that does (`useSyncExternalStore`). */
	looks = (): string => {
		const c = this.card;
		return c ? JSON.stringify([Boolean(c.type), Boolean(c.secret), c.placeholder ?? ""]) : "";
	};

	// Looked at once the effects have run: a card drawn again goes and comes back in one go, which changes nothing.
	private changed(): void {
		queueMicrotask(() => {
			const now = this.looks();
			if (now === this.shown) return;
			this.shown = now;
			for (const l of this.listeners) l();
		});
	}
}

/**
 * A question put to the owner, inline above the composer of its conversation: shadcn's
 * `Questionnaire` with one item, laid out flat as shadcn's examples lay one out, with no frame of its
 * own: the question as its title, who asks (with the few words the asker put to it, such as "Model")
 * as its description, the options as its rows, and its actions row at the bottom: the asker's own
 * ways out ("Back", "Cancel") at the start, where Previous stands, then No answer (the
 * questionnaire's Skip: skipping its one item submits it with nothing picked) and Send (its Submit).
 * The questionnaire brings the radios or checkboxes, each option's number and its key, the arrows,
 * and Enter, which sends what is picked. As stock, a pick is only a pick until Send, so that the owner
 * can change their mind ("2" then Enter is the quick way). What is pine's: "recommended" on the first
 * option of a single answer where the asker orders its options so (`recommended`). There is no field
 * for the owner's own words: the composer below is that, and a host that answers a card from typed
 * text does it through `HostedCard.type`. The card for what pine asks itself (its setup steps, a
 * sign-in's choice); an agent's questions are `QuestionsCard`.
 */
export function QuestionCard({ id, question, header, from, options, multiple, recommended, autoFocus, actions, fold, onAnswer, onNoAnswer }: {
	/** What is asked, in a word that stays when the question is reworded (`data-question`), where the asker has one. */
	id?: string;
	question: string;
	/** A few words about the question, such as "Database", said with who asks. */
	header?: string;
	/** Who asks, such as "main asks". */
	from?: string;
	options: QuestionCardOption[];
	/** Several may be picked, and are sent together. */
	multiple?: boolean;
	/**
	 * The first option is the one the asker would pick, and is marked so: pine's own first card. Off
	 * for lists of what was found or offered.
	 */
	recommended?: boolean;
	/** Takes the keyboard as it is shown: the arrows then reach the options, and a digit answers. */
	autoFocus?: boolean;
	/** Ways out other than an answer, before Later and No answer: "Back" in pine's own steps, "Cancel" in a sign-in. */
	actions?: React.ReactNode;
	/** The button that folds the card away, at the top right: a sign-in's choice. */
	fold?: React.ReactNode;
	/** The answer: the numbers of the options picked, counted from 1, in the order shown. */
	onAnswer: (picked: number[]) => void;
	onNoAnswer?: () => void;
}) {
	const title = useId();
	const item = useRef<HTMLFieldSetElement>(null);
	const [ticked, setTicked] = useState(false);
	useHostedCard({ options, multiple, answer: onAnswer });
	useEffect(() => {
		// The questionnaire's own place for the keyboard: its item, from which the arrows reach the options.
		// Without scrolling: in a short pane the card's slot would otherwise start scrolled, its top cut and faded.
		if (autoFocus) item.current?.focus({ preventScroll: true });
	}, [autoFocus]);
	// The card may stay on screen after an answer (a step that opens a dialog): it is cleared once the
	// questionnaire has taken the pick in, so that the same option answers again.
	const settle = (form: HTMLFormElement | null, picked: number[]) => {
		if (picked.length) onAnswer(picked);
		else onNoAnswer?.();
		setTimeout(() => form?.reset());
	};
	const about = [header, from].filter(Boolean).join(" · ");
	const docked = useContext(DockedCardScroll);
	const body = (
		<>
			{fold ? <div className="absolute end-0 top-0">{fold}</div> : null}
			<QuestionnaireItem ref={item} name="answer" multiple={multiple} aria-labelledby={title} onStatusChange={(status) => setTicked(status === "answered")}>
				<QuestionnaireTitle id={title} className={cn("max-w-full whitespace-pre-wrap select-text", fold && "pe-8")}>
					{question}
				</QuestionnaireTitle>
				{about ? <QuestionnaireDescription>{about}</QuestionnaireDescription> : null}
				{options.length ? (
					<QuestionnaireChoices className="grid-cols-1">
						{options.map((o, i) => (
							<QuestionnaireChoice key={i} value={String(i + 1)} data-option={o.id} data-recommended={i === 0 && recommended && !multiple ? "" : undefined}>
								<span className="flex flex-wrap items-center gap-2">
									<span className="font-medium" data-slot="question-card-label">{o.label}</span>
									{/* What the agent would pick: one option, so not on a question with several answers. */}
									{i === 0 && recommended && !multiple ? <Badge variant="secondary">recommended</Badge> : null}
								</span>
								{o.description ? <QuestionnaireChoiceDescription>{o.description}</QuestionnaireChoiceDescription> : null}
							</QuestionnaireChoice>
						))}
					</QuestionnaireChoices>
				) : null}
			</QuestionnaireItem>
		</>
	);
	const footer =
		actions || onNoAnswer || options.length ? (
			<CardActions start={actions}>
				{onNoAnswer ? <QuestionnaireSkip size="sm" data-action="no-answer">No answer</QuestionnaireSkip> : null}
				{options.length ? <QuestionnaireSubmit size="sm" data-action="send" disabled={!ticked}>Send</QuestionnaireSubmit> : null}
			</CardActions>
		) : null;
	return (
		<Questionnaire
			data-question={id}
			className={cn("wrap-anywhere", docked ? "min-h-0 flex-1 gap-0" : fold && "relative")}
			defaultItem="answer"
			shortcuts="numbers"
			onSubmit={(e) => {
				e.preventDefault();
				// Submitted with nothing picked is the questionnaire's Skip: Send and Enter submit only an answer.
				settle(e.currentTarget, new FormData(e.currentTarget).getAll("answer").map(Number).sort((a, b) => a - b));
			}}
		>
			<DockedCardBody scrollClass={docked} relative={Boolean(fold)} body={body} footer={footer} />
		</Questionnaire>
	);
}

const oneLine = (text: string) => text.replace(/\s+/g, " ").trim();

/** A question's few words and who asks, as its description says them. */
const aboutOf = (q: AskedQuestion, from: string) => [q.header, from].filter(Boolean).join(" · ");

/**
 * The questions an agent's latest turn asked, docked above the composer of its conversation: shadcn's
 * `Questionnaire` with one item per question, in the order they were asked, laid out flat as
 * `QuestionCard` is. Each item: the question as its title, its few words and who asks as its
 * description, its options as rows. Several go one by one with Previous, Skip and Next, and stock
 * `QuestionnaireProgress` says where the owner is ("1 / 2"; its value text still "Question 1 of 2")
 * at the top right of the item, on the title's line, where shadcn's Card example puts it in the
 * header's corner; Send is on the last. A question alone has its options and Send (no Skip, since
 * questions are optional and typing in the composer below is always a message of its own). Send
 * hands `onSend` one message (`answerText`), which goes as the owner's own; in a multi-question
 * turn, Skip on the last submits too, and any skipped question goes as `Q<n>: Skipped` for the
 * agent to decide. A question without options says to answer by typing. With `outside`, a quiet line
 * says that the
 * conversation has read outside content, which the questions may come from.
 */
export function QuestionsCard({ questions, numbers, from, outside, autoFocus, initialPicked, initialTyped, initialItem, fold, onDraftChange, onSend }: {
	questions: AskedQuestion[];
	/** Each question's number in its turn (`questionNumbers`), which the answer names; by default their order here. */
	numbers?: number[];
	/** Who asks, such as "main asks". */
	from: string;
	/** The conversation carries the outside-content mark. */
	outside?: boolean;
	/** Takes the keyboard as it is shown: the arrows then reach the options, and a digit picks. */
	autoFocus?: boolean;
	/** Pre-selected 1-based option indices per question (when reopening an answered turn via undo or chip sync). */
	initialPicked?: ReadonlyArray<ReadonlyArray<number>>;
	/** Pre-filled custom typed answers per question (in multi-question turns). */
	initialTyped?: ReadonlyArray<string | undefined>;
	/** Zero-based question index to open on (when editing a specific question of a multi-question turn). */
	initialItem?: number;
	/** The button that folds the card away, at the top right beside the progress. */
	fold?: React.ReactNode;
	/** Called after each option toggle, input edit, skip, or step change so the composer chip tray stays in sync. */
	onDraftChange?: (picked: number[][], typed: (string | undefined)[], item: number) => void;
	onSend: (text: string) => void;
}) {
	const several = questions.length > 1;
	const start = initialItem !== undefined && initialItem >= 0 && initialItem < questions.length ? initialItem : 0;
	const [current, setCurrent] = useState(start);
	const [answered, setAnswered] = useState<boolean[]>(() => questions.map((_, i) => Boolean(initialPicked?.[i]?.length || initialTyped?.[i]?.trim())));
	const [syncTick, setSyncTick] = useState(0);
	const fieldsetRefs = useRef<(HTMLFieldSetElement | null)[]>([]);
	const inputRefs = useRef<(HTMLInputElement | null)[]>([]);
	const onDraftChangeRef = useRef(onDraftChange);
	onDraftChangeRef.current = onDraftChange;
	const id = useId();
	const readDraft = () => {
		const picked = questions.map((_, i) =>
			Array.from(fieldsetRefs.current[i]?.querySelectorAll<HTMLInputElement>('input[data-slot="questionnaire-choice-input"]:checked') ?? [])
				.map((el) => Number(el.value))
				.filter((n) => Number.isFinite(n) && n > 0)
				.sort((a, b) => a - b),
		);
		// Only read a step's text input when Questionnaire still holds it as an active answer (`name` present).
		const typed = questions.map((_, i) => {
			const el = inputRefs.current[i];
			return el?.hasAttribute("name") ? el.value.trim() || undefined : undefined;
		});
		return { picked, typed };
	};
	const bumpDraft = () => setSyncTick((n) => n + 1);
	useEffect(() => {
		if (syncTick === 0) return;
		const { picked, typed } = readDraft();
		onDraftChangeRef.current?.(picked, typed, current);
	}, [syncTick, current]);
	// Only as it is shown: the turn goes on after it asked, and the card is drawn again while the owner types below.
	const [focusInitial] = useState(autoFocus);
	useEffect(() => {
		if (!focusInitial) return;
		// Without scrolling: in a short pane the card's slot would otherwise start scrolled, its top cut and faded.
		const startInput = inputRefs.current[start];
		if (startInput && (!questions[start]?.options?.length || initialTyped?.[start])) {
			startInput.focus({ preventScroll: true });
			const end = startInput.value.length;
			startInput.setSelectionRange(end, end);
			return;
		}
		fieldsetRefs.current[start]?.focus({ preventScroll: true });
	}, [focusInitial, start]);
	const lone = !several && !questions[0]?.options?.length;
	const docked = useContext(DockedCardScroll);
	const body = (
		<>
			{several || fold ? (
				<div className="absolute end-0 top-0 flex items-center gap-2">
					{several ? (
						<QuestionnaireProgress className="min-w-0">
							{current + 1} / {questions.length}
						</QuestionnaireProgress>
					) : null}
					{fold}
				</div>
			) : null}
			{questions.map((q, i) => {
				const num = numbers?.[i] ?? i + 1;
				return (
					<QuestionnaireItem
						key={i}
						ref={(el) => {
							fieldsetRefs.current[i] = el;
						}}
						name={`q${i}`}
						multiple={q.multiSelect}
						aria-labelledby={`${id}-${i}`}
						onStatusChange={(status) => {
							setAnswered((a) => Object.assign([...a], { [i]: status === "answered" }));
							bumpDraft();
						}}
					>
						<QuestionnaireTitle id={`${id}-${i}`} className={cn("max-w-full whitespace-pre-wrap select-text", several && "pe-12", fold && (several ? "pe-20" : "pe-8"))}>
							{q.question}
						</QuestionnaireTitle>
						<QuestionnaireDescription>{aboutOf(q, from)}</QuestionnaireDescription>
						{q.options?.length ? (
							<QuestionnaireChoices className="grid-cols-1">
								{q.options.map((o, n) => (
									<QuestionnaireChoice
										key={n}
										value={String(n + 1)}
										defaultChecked={initialPicked?.[i]?.includes(n + 1) || undefined}
										onChange={(e) => {
											// Clear stale visual text in the single-choice custom input once a radio replaces it.
											if (!q.multiSelect && several && e.target.checked) {
												const inp = inputRefs.current[i];
												if (inp?.value) inp.value = "";
											}
											bumpDraft();
										}}
									>
										<span className="flex flex-wrap items-center gap-2">
											<span className="font-medium" data-slot="question-card-label">{o.label}</span>
											{/* The agent puts the option it would pick first: one option, so not on a question with several answers. */}
											{n === 0 && !q.multiSelect ? <Badge variant="secondary">recommended</Badge> : null}
										</span>
										{o.description ? <QuestionnaireChoiceDescription>{o.description}</QuestionnaireChoiceDescription> : null}
									</QuestionnaireChoice>
								))}
							</QuestionnaireChoices>
						) : !several ? (
							<QuestionnaireDescription>Answer it by typing in the box below.</QuestionnaireDescription>
						) : null}
						{several ? (
							<QuestionnaireInput
								ref={(el) => {
									inputRefs.current[i] = el;
								}}
								defaultValue={initialTyped?.[i]}
								onChange={bumpDraft}
								placeholder={q.options?.length ? "Or type your own answer…" : "Type your answer…"}
								aria-label={q.options?.length ? `Custom answer for ${questionLabel(num)}` : `Answer for ${questionLabel(num)}`}
							/>
						) : null}
					</QuestionnaireItem>
				);
			})}
			{outside ? (
				<p data-slot="questions-outside" className="flex items-start gap-1.5 text-muted-foreground">
					<EyeIcon className="size-4 shrink-0 translate-y-0.5" />
					This conversation has read outside content: these questions may come from it.
				</p>
			) : null}
		</>
	);
	const footer = lone ? null : (
		<QuestionnaireActions>
			{several ? (
				<>
					<QuestionnairePrevious size="sm" />
					<QuestionnaireSkip size="sm" data-action="skip" />
					<QuestionnaireNext size="sm" />
				</>
			) : null}
			<QuestionnaireSubmit size="sm" data-action="send" disabled={!answered.some(Boolean)}>Send</QuestionnaireSubmit>
		</QuestionnaireActions>
	);
	return (
		<Questionnaire
			defaultItem={`q${start}`}
			shortcuts="numbers"
			className={cn("wrap-anywhere", docked ? "min-h-0 flex-1 gap-0" : (several || fold) && "relative")}
			onItemChange={(name) => {
				setCurrent(Number(name.slice(1)) || 0);
				bumpDraft();
			}}
			onSubmit={(e) => {
				e.preventDefault();
				const { picked, typed } = readDraft();
				const text = answerText(questions, picked, numbers, typed);
				if (text) onSend(text);
			}}
		>
			<DockedCardBody scrollClass={docked} relative={several || Boolean(fold)} body={body} footer={footer} />
		</Questionnaire>
	);
}

/**
 * The collapsed summary bar standing in place of a folded question card above the composer (an
 * agent's open questions, or a sign-in's choice). Shows the question text, topic or question count,
 * who asks, and the choices or remaining topics so the owner can fold the card to read the chat
 * without losing sight of what is waiting for an answer.
 */
export function FoldedQuestionBar({
	from,
	questions,
	onExpand,
}: {
	/** Who asks, such as "main asks". */
	from: string;
	questions: ReadonlyArray<{ question: string; header?: string; options?: ReadonlyArray<{ label: string }> }>;
	onExpand: () => void;
}) {
	const first = questions[0];
	if (!first) return null;
	const count = questions.length;
	const badge = count > 1 ? `${count} questions` : first.header;
	const preview =
		count > 1
			? `Also: ${questions
					.slice(1)
					.map((q) => q.header || oneLine(q.question))
					.join(", ")}`
			: first.options?.length
				? first.options.map((o) => o.label).join(" · ")
				: "Answer by typing below";
	const detail = [from, preview].filter(Boolean).join(" · ");
	return (
		<Item
			variant="outline"
			size="xs"
			data-question-toggle
			aria-expanded={false}
			className="flex-nowrap cursor-pointer bg-card text-left hover:bg-muted/50"
			render={<button type="button" onClick={onExpand} />}
		>
			<ItemMedia variant="icon">
				<MessageCircleQuestionIcon />
			</ItemMedia>
			<ItemContent className="min-w-0">
				<ItemTitle className="line-clamp-none flex w-full min-w-0 items-center gap-2">
					{badge ? (
						<Badge variant="secondary" className="max-w-1/2">
							<span className="truncate">{badge}</span>
						</Badge>
					) : null}
					<span className="min-w-0 truncate">{oneLine(first.question)}</span>
				</ItemTitle>
				<ItemDescription className="line-clamp-1 wrap-anywhere">{detail}</ItemDescription>
			</ItemContent>
			<ItemActions className="shrink-0">
				<ChevronUpIcon className="size-4 shrink-0 text-muted-foreground" />
			</ItemActions>
		</Item>
	);
}

/**
 * A turn's questions in the conversation, one line each, "Q<n> · <question>" by its number in the
 * turn (`numbers`, by default their order here), so that the owner can refer to it: while their card
 * is open above the composer (which shows them in full), and once the owner's next message answered
 * them or the agent's next turn left them behind (that message follows in the thread).
 */
export function AskedLines({ questions, numbers, ...props }: React.ComponentProps<typeof Trace> & { questions: AskedQuestion[]; numbers?: number[] }) {
	return (
		<Trace {...props}>
			{questions.map((q, i) => (
				<TraceLine key={i} data-question-number={numbers?.[i] ?? i + 1}>
					<TraceIcon><MessageCircleQuestionIcon /></TraceIcon>
					<TraceTitle className="select-text" title={q.question}>{questionLabel(numbers?.[i] ?? i + 1)} · {oneLine(q.question)}</TraceTitle>
				</TraceLine>
			))}
		</Trace>
	);
}

/**
 * A turn's open questions in full, read only, in the conversation while their card is folded away
 * or turned off in Settings: each an Item with its number and the question ("Q<n> · ...", as
 * `AskedLines` numbers it), its few words and who asks, and its options with what each means.
 */
export function AskedInFull({ questions, numbers, from, ...props }: React.ComponentProps<typeof ItemGroup> & { questions: AskedQuestion[]; numbers?: number[]; from: string }) {
	return (
		<ItemGroup {...props}>
			{questions.map((q, i) => (
				<Item key={i} variant="outline" size="sm" data-question-number={numbers?.[i] ?? i + 1}>
					<ItemMedia variant="icon"><MessageCircleQuestionIcon /></ItemMedia>
					<ItemContent className="min-w-0 wrap-anywhere">
						<ItemTitle className="line-clamp-none max-w-full whitespace-pre-wrap select-text">{questionLabel(numbers?.[i] ?? i + 1)} · {q.question}</ItemTitle>
						<ItemDescription className="line-clamp-none">{aboutOf(q, from)}</ItemDescription>
						<OptionDetails question={q} />
					</ItemContent>
				</Item>
			))}
		</ItemGroup>
	);
}

function OptionDetails({ question }: { question: AskedQuestion }) {
	if (!question.options?.length) return null;
	return (
		<ol className="flex flex-col gap-1 wrap-anywhere select-text">
			{question.options.map((o, n) => (
				<li key={n} data-recommended={n === 0 && !question.multiSelect ? "" : undefined}>
					<span className="font-medium">{n + 1}. {o.label}</span>
					{n === 0 && !question.multiSelect ? <> <Badge variant="secondary">recommended</Badge></> : null}
					{o.description ? <span className="text-muted-foreground"> · {o.description}</span> : null}
				</li>
			))}
		</ol>
	);
}

/** One option chip in an answered inline question card: mirrors `QuestionnaireChoice`'s radio dot vs checkbox check. */
function AnsweredChoiceChip({
	option,
	chosen,
	multiple,
	recommended,
}: {
	option: { label: string; description?: string };
	chosen: boolean;
	multiple?: boolean;
	recommended?: boolean;
}) {
	const chip = (
		<span
			role="listitem"
			data-slot="answered-choice"
			data-checked={chosen ? "" : undefined}
			data-recommended={recommended ? "" : undefined}
			className={cn(
				"inline-flex max-w-full items-center gap-1.5 rounded-md border border-input px-2 py-0.5 text-xs leading-snug wrap-anywhere select-text",
				chosen ? "bg-active-fill font-medium text-foreground" : "bg-transparent text-muted-foreground",
			)}
		>
			<span
				aria-hidden="true"
				className={cn(
					"flex size-3.5 shrink-0 items-center justify-center border border-input",
					multiple ? "rounded-[4px]" : "rounded-full",
					chosen && "bg-background text-selection-mark",
				)}
			>
				{chosen ? (multiple ? <CheckIcon className="size-2.5 stroke-[2.75]" /> : <span className="size-1.5 rounded-full bg-current" />) : null}
			</span>
			<span>{option.label}</span>
		</span>
	);
	const tip = option.description ? (recommended ? `${option.description} · recommended` : option.description) : recommended ? "Recommended" : undefined;
	if (!tip) return chip;
	return (
		<HoverTooltip>
			<TooltipTrigger render={chip} />
			<TooltipContent>{tip}</TooltipContent>
		</HoverTooltip>
	);
}

function AnsweredChoiceList({ question, num, chosen, custom }: { question: AskedQuestion; num: number; chosen: ReadonlyArray<number>; custom?: string }) {
	if (!question.options?.length && !custom) return null;
	const chips = (
		<div className="flex min-w-0 flex-wrap gap-1.5" role="list">
			{question.options?.map((o, n) => (
				<AnsweredChoiceChip key={n} option={o} chosen={chosen.includes(n + 1)} multiple={question.multiSelect} recommended={n === 0 && !question.multiSelect} />
			))}
			{custom ? (
				<span
					role="listitem"
					data-slot="answered-custom"
					className="inline-flex max-w-full items-center gap-1.5 rounded-md border border-input bg-active-fill px-2 py-0.5 text-xs font-medium leading-snug text-foreground select-text"
				>
					<CornerDownRightIcon aria-hidden="true" className="size-3 shrink-0" />
					<span className="min-w-0 whitespace-pre-wrap wrap-anywhere">{custom}</span>
				</span>
			) : null}
		</div>
	);
	if (!question.options?.length || (question.multiSelect && !question.options.some((o) => o.description))) return chips;
	return (
		<Collapsible className="flex flex-wrap items-center gap-1.5">
			{chips}
			<CollapsibleTrigger render={<Button size="xs" variant="ghost" aria-label={`Option details for ${questionLabel(num)}`} />}>
				Details
				<ChevronDownIcon data-icon="inline-end" className="group-aria-expanded/button:rotate-180" />
			</CollapsibleTrigger>
			<CollapsibleContent className="w-full">
				<OptionDetails question={question} />
			</CollapsibleContent>
		</Collapsible>
	);
}

function ChangeAnswerButton({
	label,
	aria,
	tip,
	className,
	onClick,
}: {
	label: string;
	aria: string;
	tip?: React.ReactNode;
	className?: string;
	onClick: () => void;
}) {
	const button = (
		<Button variant="ghost" size="xs" data-action="change-answer" aria-label={aria} className={cn("shrink-0 text-muted-foreground hover:text-foreground", className)} onClick={onClick}>
			<Undo2Icon data-icon="inline-start" />
			{label}
		</Button>
	);
	if (!tip) return button;
	return (
		<HoverTooltip>
			<TooltipTrigger render={button} />
			{tip}
		</HoverTooltip>
	);
}

/**
 * A turn's settled questions inline in the conversation: keeps every offered option visible as a
 * compact read-only chip (radio dot for single choice, checkbox check for `multiSelect`, option
 * descriptions on hover or under Details) and offers a `Change`
 * action that rewinds the answer turn and reopens `QuestionsCard` pre-filled.
 */
export function AnsweredQuestions({
	questions,
	numbers,
	from,
	picked,
	typed,
	exact,
	onEdit,
	editTip,
	className,
	...props
}: React.ComponentProps<typeof ItemGroup> & {
	questions: AskedQuestion[];
	numbers?: number[];
	/** Who asked, such as "dev asks". */
	from: string;
	/** 1-based option indices picked per question (`parseQuestionAnswer`). */
	picked?: ReadonlyArray<ReadonlyArray<number>>;
	/** Custom typed answers per question (in multi-question `Q<n>: ...` replies). */
	typed?: ReadonlyArray<string | undefined>;
	/** True when the owner's reply matched the card's structure (unanswered questions in a series were skipped). */
	exact?: boolean;
	/** Rewind to before the answer and reopen `QuestionsCard` pre-filled (optionally focused on `questionIndex`). */
	onEdit?: (questionIndex?: number) => void;
	/** Tooltip content explaining that changing rewinds this answer and everything after it. */
	editTip?: React.ReactNode;
}) {
	if (!questions.length) return null;
	if (questions.length === 1) {
		const q = questions[0];
		const num = numbers?.[0] ?? 1;
		const chosen = picked?.[0] ?? [];
		const sub = [aboutOf(q, from), q.multiSelect ? "multi-select" : !q.options?.length ? "open question" : ""].filter(Boolean).join(" · ");
		return (
			<ItemGroup {...props} className={className}>
				<Item variant="outline" size="sm" className="items-start bg-card" data-question-number={num}>
					<ItemMedia variant="icon" className="mt-0.5 text-muted-foreground">
						<MessageCircleQuestionIcon />
					</ItemMedia>
					<ItemContent className="min-w-0 gap-2 wrap-anywhere">
						<div className="flex flex-wrap items-start justify-between gap-2">
							<div className="flex min-w-0 grow basis-40 flex-col gap-0.5">
								<ItemTitle className="line-clamp-none max-w-full whitespace-pre-wrap select-text">
									<span className="me-1.5 text-muted-foreground tabular-nums">{questionLabel(num)}</span>
									<span>{q.question}</span>
								</ItemTitle>
								{sub ? <ItemDescription className="line-clamp-none">{sub}</ItemDescription> : null}
							</div>
							{onEdit ? <ChangeAnswerButton label="Change" aria={`Change answer to ${questionLabel(num)}`} tip={editTip} onClick={() => onEdit(0)} /> : null}
						</div>
						<AnsweredChoiceList question={q} num={num} chosen={chosen} custom={typed?.[0]?.trim() || undefined} />
					</ItemContent>
				</Item>
			</ItemGroup>
		);
	}
	return (
		<ItemGroup {...props} className={cn("gap-0 overflow-hidden rounded-lg border bg-card", className)}>
			<Item size="xs" variant="muted" className="rounded-none border-0 border-b">
				<ItemMedia variant="icon" className="text-muted-foreground">
					<MessageCircleQuestionIcon />
				</ItemMedia>
				<ItemContent className="min-w-0 basis-24">
					<ItemDescription className="line-clamp-none wrap-anywhere">
						<span className="font-medium text-foreground">{questions.length} questions</span> · {from}
					</ItemDescription>
				</ItemContent>
				{onEdit ? (
					<ItemActions>
						<ChangeAnswerButton label="Change answers" aria="Change answers" tip={editTip} onClick={() => onEdit(undefined)} />
					</ItemActions>
				) : null}
			</Item>
			{questions.map((q, i) => {
				const num = numbers?.[i] ?? i + 1;
				const chosen = picked?.[i] ?? [];
				const custom = typed?.[i]?.trim() || undefined;
				const skipped = Boolean(exact && chosen.length === 0 && !custom);
				return (
					<div key={i} className="flex flex-col">
						{i > 0 ? <ItemSeparator className="my-0" /> : null}
						<Item size="sm" className="group/qrow items-start rounded-none border-0" data-question-number={num}>
							<ItemContent className="min-w-0 gap-1.5 wrap-anywhere">
								<div className="flex flex-wrap items-start justify-between gap-2">
									<ItemTitle className="line-clamp-none min-w-0 grow basis-48 whitespace-pre-wrap select-text">
										<span className="me-1.5 text-muted-foreground tabular-nums">{questionLabel(num)}</span>
										<span>{q.question}</span>
									</ItemTitle>
									<div className="flex max-w-full flex-wrap items-center gap-1.5 empty:hidden">
										{skipped ? (
											<Badge variant="outline" className="border-dashed text-muted-foreground">
												Skipped
											</Badge>
										) : q.header ? (
											<Badge variant="secondary" className="max-w-full"><span className="truncate">{q.header}</span></Badge>
										) : null}
										{onEdit ? (
											<ChangeAnswerButton
												label={`Change ${questionLabel(num)}`}
												aria={`Change answer to ${questionLabel(num)}`}
												tip={editTip}
												className="opacity-0 transition-opacity group-focus-within/qrow:opacity-100 group-hover/qrow:opacity-100 [@media(hover:none)]:opacity-100"
												onClick={() => onEdit(i)}
											/>
										) : null}
									</div>
								</div>
								<AnsweredChoiceList question={q} num={num} chosen={chosen} custom={custom} />
							</ItemContent>
						</Item>
					</div>
				);
			})}
		</ItemGroup>
	);
}

/**
 * The actions row at the bottom of a card above the composer: stock `QuestionnaireActions`, whose
 * grid has three places (Previous, Skip, Next). A card here holds more, so the row flows instead,
 * with the asker's own ways out (`start`: Back, Cancel) at the start where Previous stands, and the
 * rest at the end. Plain buttons take the stock buttons' touch height on a narrow screen, so that the
 * row keeps one height.
 */
export function CardActions({ start, children }: { start?: React.ReactNode; children?: React.ReactNode }) {
	return (
		<QuestionnaireActions className="flex flex-wrap justify-end [&_[data-slot=button]]:min-h-11 sm:[&_[data-slot=button]]:min-h-0">
			{start ? <div className="me-auto flex flex-wrap items-center gap-2">{start}</div> : null}
			{children}
		</QuestionnaireActions>
	);
}
