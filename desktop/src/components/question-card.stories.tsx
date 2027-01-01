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

const swatch = (bg: string, fg: string, title: string) =>
	`data:image/svg+xml,${encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 320 240"><rect width="320" height="240" fill="${bg}"/><circle cx="240" cy="70" r="64" fill="${fg}" opacity="0.22"/><rect x="28" y="162" width="150" height="14" rx="7" fill="${fg}" opacity="0.85"/><rect x="28" y="186" width="96" height="10" rx="5" fill="${fg}" opacity="0.45"/><text x="28" y="64" font-family="system-ui,sans-serif" font-size="22" font-weight="600" fill="${fg}">${title}</text></svg>`)}`;

const STORY_MEDIA: Record<string, string> = {
	"hero-editorial.png": swatch("#f5f0e8", "#1f1d1a", "Editorial"),
	"hero-kinetic.png": swatch("#18181b", "#f4f4f5", "Kinetic"),
	"hero-mineral.png": swatch("#e6ece8", "#1c2d25", "Mineral"),
	"hero-warm.png": swatch("#fdf1e7", "#7c2d12", "Warm"),
	"shot-01.png": swatch("#1e293b", "#e2e8f0", "Shot 01"),
	"shot-02.png": swatch("#312e81", "#e0e7ff", "Shot 02"),
	"shot-03.png": swatch("#14532d", "#dcfce7", "Shot 03"),
	"shot-04.png": swatch("#7c2d12", "#ffedd5", "Shot 04"),
	"shot-05.png": swatch("#4c1d95", "#ede9fe", "Shot 05"),
	"shot-06.png": swatch("#0f172a", "#38bdf8", "Shot 06"),
	"shot-07.png": swatch("#3f3f46", "#fafafa", "Shot 07"),
	"shot-08.png": swatch("#164e63", "#cffafe", "Shot 08"),
	"shot-09.png": swatch("#701a75", "#fae8ff", "Shot 09"),
	"shot-10.png": swatch("#451a03", "#fef3c7", "Shot 10"),
	"voice-warm.wav": "data:audio/wav;base64,UklGRigAAABXQVZFZm10IBIAAAABAAEARKwAAIhYAQACABAAAABkYXRhAgAAAAEA",
	"voice-crisp.wav": "data:audio/wav;base64,UklGRigAAABXQVZFZm10IBIAAAABAAEARKwAAIhYAQACABAAAABkYXRhAgAAAAEA",
	"voice-calm.wav": "data:audio/wav;base64,UklGRigAAABXQVZFZm10IBIAAAABAAEARKwAAIhYAQACABAAAABkYXRhAgAAAAEA",
};

const resolveStoryMedia = (file: string) => STORY_MEDIA[file];

const heroDirection: AskedQuestion = {
	question: "Which visual direction should we lock for the hero card?",
	header: "Direction",
	options: [
		{ label: "Editorial", description: "Warm paper grain, crisp serif display", media: "hero-editorial.png" },
		{ label: "Kinetic", description: "Dark high-contrast studio lighting", media: "hero-kinetic.png" },
		{ label: "Mineral", description: "Muted sage surface, calm hierarchy", media: "hero-mineral.png" },
		{ label: "Warm", description: "Amber accent wash, soft cards", media: "hero-warm.png" },
	],
};

const tenShots: AskedQuestion = {
	question: "Pick the keyframes to include in the release reel.",
	header: "Keyframes",
	multiSelect: true,
	options: Array.from({ length: 10 }, (_, i) => ({
		label: `Frame ${String(i + 1).padStart(2, "0")}`,
		description: i % 2 === 0 ? "Wide hero angle" : "Close-up detail pass",
		media: `shot-${String(i + 1).padStart(2, "0")}.png`,
	})),
};

const voiceTakes: AskedQuestion = {
	question: "Which narration voice take fits the demo best?",
	header: "Voice",
	options: [
		{ label: "Warm studio", description: "Close mic, measured pace", media: "voice-warm.wav" },
		{ label: "Crisp neutral", description: "Clear broadcast delivery", media: "voice-crisp.wav" },
		{ label: "Calm narrative", description: "Lower cadence, gentle tone", media: "voice-calm.wav" },
	],
};

const referenceConfirm: AskedQuestion = {
	question: "Are these reference shots the right person before downloading the archive?",
	header: "Confirm",
	media: ["shot-01.png", "shot-02.png", "shot-03.png", "shot-04.png"],
	options: [
		{ label: "Yes, download", description: "Matches the source clip" },
		{ label: "No, keep searching", description: "Try other candidates" },
	],
};

/** Shared reference media attached to a question itself (`question.media`), shown above text choices and as compact thumbnails once answered or folded. */
export const MediaReference: Story = {
	render: () => (
		<div className="flex flex-col gap-6">
			<QuestionsCard questions={[referenceConfirm]} from="dev asks" fold={fold} resolveMedia={resolveStoryMedia} onSend={() => {}} />
			<AnsweredQuestions questions={[referenceConfirm]} from="dev asks" picked={[[1]]} exact resolveMedia={resolveStoryMedia} onEdit={() => {}} />
			<AskedInFull questions={[referenceConfirm]} from="dev asks" resolveMedia={resolveStoryMedia} />
		</div>
	),
};

/** Media choice questions: horizontal scroll-area strip with number badges, fullscreen image/video preview, inline audio playback, and click-footer selection. */
export const MediaChoices: Story = {
	render: () => (
		<div className="flex flex-col gap-6">
			<QuestionsCard questions={[heroDirection]} from="dev asks" fold={fold} resolveMedia={resolveStoryMedia} onSend={() => {}} />
			<QuestionsCard questions={[voiceTakes]} from="dev asks" fold={fold} resolveMedia={resolveStoryMedia} onSend={() => {}} />
			<QuestionsCard questions={[tenShots]} from="dev asks" fold={fold} resolveMedia={resolveStoryMedia} onSend={() => {}} />
			<AnsweredQuestions questions={[heroDirection, voiceTakes, tenShots]} from="dev asks" picked={[[2], [1], [1, 4, 8]]} exact resolveMedia={resolveStoryMedia} onEdit={() => {}} />
			<AskedInFull questions={[heroDirection, voiceTakes]} from="dev asks" resolveMedia={resolveStoryMedia} />
		</div>
	),
};
