import assert from "node:assert/strict";
import { test } from "node:test";
import {
	approvalAlertSpeech,
	detectSpeechLanguage,
	downsampleBars,
	formatQuestionsSpeech,
	formatRemoteMessageSpeech,
	prepareBubbleSpeech,
	SpeechChunker,
	stripForSpeech,
} from "../src/voice-speech.ts";

test("stripForSpeech: removes code, markdown, URLs, tags, and NO_REPLY while keeping readable prose", () => {
	assert.equal(stripForSpeech("NO_REPLY"), "");
	assert.equal(stripForSpeech("   "), "");
	assert.equal(
		stripForSpeech(
			"## Title\n- See [the docs](https://example.com) and https://pine.dev/x\n![img](a.png)\n```ts\nconst x = 1;\n```\nUse `npm test` **now**.<pine-next>ok</pine-next>",
		),
		"Title See the docs and Use npm test now.",
	);
});

test("SpeechChunker: streams sentences, skips fenced code and directives across arbitrary splits", () => {
	const c = new SpeechChunker();
	const out: string[] = [];
	const parts = [
		"First sentence is long enough. ",
		"Second sentence starts ",
		"here.\n\n```",
		"ts\nconst hidden = true;\n``",
		"`\nAfter code comes ",
		"a reply.<pine-ne",
		"xt>continue</pine-next> Bye!",
	];
	for (const p of parts) out.push(...c.push(p));
	out.push(...c.flush());
	assert.deepEqual(out, [
		"First sentence is long enough.",
		"Second sentence starts here.",
		"After code comes a reply.",
		"Bye!",
	]);
});

test("SpeechChunker: splits overly long unpunctuated streams on word boundaries", () => {
	const c = new SpeechChunker();
	const chunk = c.push(`${"hello world ".repeat(25)}`);
	assert.ok(chunk.length >= 1);
	for (const part of chunk) assert.ok(part.length <= 240);
	const rest = c.flush();
	assert.ok(rest.join(" ").length > 0);
});

test("detectSpeechLanguage: identifies common Latin and non-Latin languages and ignores ambiguous text", () => {
	assert.equal(detectSpeechLanguage("Bonjour, je suis prêt pour la suite."), "fr-FR");
	assert.equal(detectSpeechLanguage("Sure, we can merge this pull request now."), "en-US");
	assert.equal(detectSpeechLanguage("こんにちは"), "ja-JP");
	assert.equal(detectSpeechLanguage("안녕하세요"), "ko-KR");
	assert.equal(detectSpeechLanguage("你好世界"), "zh-CN");
	assert.equal(detectSpeechLanguage("Привіт друже"), "uk-UA");
	assert.equal(detectSpeechLanguage("Привет друг"), "ru-RU");
	assert.equal(detectSpeechLanguage("ok"), undefined);
	assert.equal(detectSpeechLanguage("12345 67890"), undefined);
});

test("downsampleBars: maps 24-band spectrum into 6 bucket peaks and clamps values", () => {
	const spectrum = Array.from({ length: 24 }, (_, i) => (i === 2 ? 180 : i === 12 ? 300 : i === 23 ? -10 : 10));
	assert.deepEqual(downsampleBars(spectrum), [180, 10, 10, 255, 10, 10]);
	assert.deepEqual(downsampleBars([]), [0, 0, 0, 0, 0, 0]);
	assert.deepEqual(downsampleBars([40, 120], 4), [40, 40, 120, 120]);
	assert.deepEqual(downsampleBars([10, 20, 30], 0), []);
});

test("prepareBubbleSpeech: cleans full message bubbles and returns empty for non-speakable content", () => {
	assert.deepEqual(prepareBubbleSpeech(""), []);
	assert.deepEqual(prepareBubbleSpeech("NO_REPLY"), []);
	assert.deepEqual(prepareBubbleSpeech("```ts\nconst x = 1;\n```"), []);
	assert.deepEqual(prepareBubbleSpeech("Hello!"), ["Hello!"]);
	assert.deepEqual(
		prepareBubbleSpeech("First paragraph here.\n\n```sh\necho hi\n```\n\nSecond paragraph with **bold**."),
		["First paragraph here.", "Second paragraph with bold."],
	);
});

test("formatRemoteMessageSpeech: adds localized speaker prefix for remote owner and named peers", () => {
	assert.equal(formatRemoteMessageSpeech("Bonjour, peux-tu vérifier ?", undefined, "fr-FR"), "Toi : Bonjour, peux-tu vérifier ?");
	assert.equal(formatRemoteMessageSpeech("Can you check the build?", undefined, "en-US"), "You: Can you check the build?");
	assert.equal(formatRemoteMessageSpeech("Salut, j'arrive bientôt.", undefined), "Toi : Salut, j'arrive bientôt.");
	assert.equal(formatRemoteMessageSpeech("Deployment is green.", "alice", "en-US"), "alice: Deployment is green.");
	assert.equal(formatRemoteMessageSpeech("Tout est bon.", "alice", "fr-FR"), "alice : Tout est bon.");
	assert.equal(formatRemoteMessageSpeech("```js\n1+1\n```", "alice", "en-US"), "");
});

test("formatQuestionsSpeech: extracts clean ordered questions with non-redundant headers", () => {
	assert.equal(
		formatQuestionsSpeech([
			{ header: "Database", question: "Which database should we use?" },
			{ header: "Mode", question: "Mode: fast or safe" },
			{ question: "   " },
			{ question: "Should we deploy tonight?" },
		]),
		"Database: Which database should we use? Mode: fast or safe. Should we deploy tonight?",
	);
	assert.equal(formatQuestionsSpeech([]), "");
});

test("approvalAlertSpeech: returns localized short alert", () => {
	assert.equal(approvalAlertSpeech("fr-FR"), "Validation requise.");
	assert.equal(approvalAlertSpeech("fr"), "Validation requise.");
	assert.equal(approvalAlertSpeech("en-US"), "Approval needed.");
	assert.equal(approvalAlertSpeech(undefined), "Approval needed.");
});
