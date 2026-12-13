import { ChevronDownIcon } from "lucide-react";
import type { Meta, StoryObj } from "@storybook/react-vite";
import { Button } from "@/components/ui/button";
import type { AskedQuestion } from "../api.ts";
import { AnsweredQuestions, AskedInFull, AskedLines, FoldedQuestionBar, QuestionCard, QuestionsCard, QuestionTrace } from "./question-card.tsx";

// A question put to the owner, and the line it folds into once answered:
// pine's own (QuestionCard: its setup steps, a sign-in's choice above the composer) and an agent's (QuestionsCard, collapsible above the composer).
const meta = {
	title: "Components/QuestionCard",
	component: QuestionCard,
	decorators: [(Story) => <div className="mx-auto max-w-3xl p-7 text-sm"><Story /></div>],
	args: {
		question: "Which database?",
		from: "main asks",
		options: [{ label: "the old one" }, { label: "the new one" }],
		onAnswer: () => {},
		onNoAnswer: () => {},
	},
	parameters: { layout: "padded" },
} satisfies Meta<typeof QuestionCard>;
export default meta;
type Story = StoryObj<typeof meta>;

/** One answer, from plain labels. */
export const Single: Story = {};

/** A few words said with who asks, a line under each option that says what it means, and the first marked as the one the asker would pick. */
export const WithDescriptions: Story = {
	args: {
		header: "Model",
		recommended: true,
		question: "How should your agents run?",
		options: [
			{ label: "A subscription", description: "Claude, ChatGPT or Copilot, signed in through your browser" },
			{ label: "An API key", description: "Pay for what you use, at a provider you choose" },
			{ label: "A model on this computer", description: "Free and private; needs a model server running here" },
		],
	},
};

const database: AskedQuestion = { question: "Which database?", header: "Database", options: [{ label: "the old one", description: "Nothing to move" }, { label: "the new one", description: "Faster, after a migration" }] };
const colors: AskedQuestion = { question: "Which colors should the theme use?", header: "Theme", multiSelect: true, options: [{ label: "green" }, { label: "blue" }, { label: "red" }] };
const name: AskedQuestion = { question: "What should the new project be called?" };

const fold = <Button variant="ghost" size="icon-xs" aria-label="Hide question"><ChevronDownIcon /></Button>;

/** An agent's question, as its turn asked it: the options, the first the one it would pick, fold chevron, and Send. Send posts the label as the owner's message. */
export const AgentAsks: Story = {
	render: () => <QuestionsCard questions={[database]} from="main asks" fold={fold} onSend={() => {}} />,
};

/** Several questions of one turn: one at a time, "1 / 3" at the top right beside the fold chevron, Previous, Skip and Next, Send on the last. A question without options says to answer by typing. Send posts one line per question answered, by its number ("Q1: the old one"). */
export const AgentAsksSeveral: Story = {
	render: () => <QuestionsCard questions={[database, colors, name]} from="main asks" fold={fold} onSend={() => {}} />,
};

/** In a conversation that has read outside content: a quiet line says so. */
export const AgentAsksAfterOutsideContent: Story = {
	render: () => <QuestionsCard questions={[database]} from="main asks" outside fold={fold} onSend={() => {}} />,
};

/** Undo reopens Q2 with both choices checked. Move focus to the third option to compare selection with keyboard focus. */
export const AgentAsksPreFilled: Story = {
	render: () => <QuestionsCard questions={[database, colors, name]} from="main asks" initialPicked={[[2], [1, 2], []]} initialTyped={[undefined, undefined, "pine-v2"]} initialItem={1} fold={fold} onSend={() => {}} />,
};

/** Settled agent questions inline in the thread: every offered option stays visible as a compact chip, with chosen options marked and Change rewinding to reopen the card pre-filled. */
export const AgentAnsweredInline: Story = {
	render: () => (
		<div className="flex flex-col gap-4">
			<AnsweredQuestions questions={[database, colors]} from="main asks" picked={[[2], [1, 2]]} exact onEdit={() => {}} />
			<AnsweredQuestions questions={[database]} from="main asks" picked={[[2]]} exact onEdit={() => {}} />
			<AnsweredQuestions questions={[colors]} from="main asks" picked={[[1, 2]]} exact onEdit={() => {}} />
			<AnsweredQuestions questions={[name]} from="main asks" picked={[[]]} onEdit={() => {}} />
			<AnsweredQuestions questions={[database, colors, name]} from="main asks" picked={[[2], [], []]} typed={[undefined, "amber", "pine-v2"]} exact onEdit={() => {}} />
		</div>
	),
};

/** Folded above the composer: shows the question, topic/count badge, who asks, and the choices or remaining topics so the owner can read the chat without losing sight of what is waiting. */
export const Folded: Story = {
	render: () => (
		<div className="flex flex-col gap-3">
			<FoldedQuestionBar from="main asks" questions={[database]} onExpand={() => {}} />
			<FoldedQuestionBar from="main asks" questions={[database, colors, name]} onExpand={() => {}} />
			<FoldedQuestionBar from="main asks" questions={[name]} onExpand={() => {}} />
		</div>
	),
};

/** An agent's questions in the thread, numbered in their turn ("Q1 · ..."): one line each while their card is open, and in full while the card is folded or turned off. Here a message steered into the turn answered the first, and the two asked after it keep their numbers. */
export const AgentAskedInThread: Story = {
	render: () => (
		<div className="flex flex-col gap-4">
			<AskedLines questions={[database]} />
			<AskedInFull questions={[colors, name]} numbers={[2, 3]} from="main asks" />
		</div>
	),
};

/** One of pine's own steps: a way back at the start of the actions row, before Later and No answer. */
export const WithBack: Story = {
	args: {
		header: "API key",
		from: "pine asks",
		question: "Which provider is your key for?",
		options: [{ label: "Anthropic" }, { label: "OpenAI" }, { label: "OpenRouter" }],
		actions: <Button size="sm" variant="ghost">Back</Button>,
	},
};

/** pine's card for the default model in Onboarding: its choice first and recommended, a few others of the provider, and a search of all. */
export const DefaultModel: Story = {
	args: {
		header: "Default model",
		from: "pine asks",
		recommended: true,
		onNoAnswer: undefined,
		question: "Which default model should your agents run on?",
		options: [
			{ label: "anthropic/claude-sonnet-4-5", description: "pine's choice. Keep it and go on." },
			{ label: "anthropic/claude-opus-4-1" },
			{ label: "anthropic/claude-haiku-4-5" },
			{ label: "Another…", description: "Search every model your agents can use now." },
		],
	},
};

const server = `https://models.example.org/${"workspace".repeat(11)}`;
const model: AskedQuestion = {
	question: "Which server?",
	options: [{ label: server, description: "Use the original address" }, { label: "Another address" }],
};

export const LongAnswers: Story = {
	render: () => (
		<div className="flex flex-col gap-4">
			<QuestionTrace question={model.question} answer={server} answered by="you" />
			<AskedInFull questions={[model]} from="main asks" />
			<AnsweredQuestions questions={[model, name]} from="main asks" picked={[[1], []]} typed={[undefined, "survey_station_".repeat(6)]} exact onEdit={() => {}} />
			<QuestionsCard questions={[model, name]} from="main asks" fold={fold} onSend={() => {}} />
		</div>
	),
};

/** Several may be ticked, and are sent together. */
export const Multiple: Story = {
	args: {
		header: "Set up",
		question: "What do you want to set up now?",
		multiple: true,
		options: [{ label: "The mode", description: "How much your agents ask before they act" }, { label: "A working folder" }, { label: "Telegram", description: "Talk to your agents from your phone" }, { label: "A first agent" }],
	},
};

/** Once answered: one line in the conversation that says what was answered. */
export const Answered: Story = {
	render: () => (
		<div className="flex flex-col gap-2">
			<QuestionTrace question="Which database?" answer="the new one" answered by="you" />
			<QuestionTrace question="What do you want to set up now?" answer="The mode, Telegram" answered by="you" />
			<QuestionTrace question="Which font?" answered={false} by="you" />
		</div>
	),
};
