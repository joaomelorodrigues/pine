import assert from "node:assert/strict";
import { test } from "node:test";
import {
	detectSpeechLanguage,
	isVoiceExitCommand,
	silenceDelayFor,
	SpeechChunker,
	stripForSpeech,
} from "../src/voice-speech.ts";

test("stripForSpeech: removes code, markdown, URLs, tags, and NO_REPLY while keeping readable prose", () => {
	assert.equal(stripForSpeech("NO_REPLY"), "");
	assert.equal(stripForSpeech("   "), "");
	assert.equal(
		stripForSpeech(
			"## Title\n- See [the docs](https://example.com) and https://pine.dev/x\n![img](a.png)\n```ts\nconst x = 1;\n```\nUse `npm test` **now**.<pine-next>ok</pine-next><pine-voice-stop/>",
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
		"xt>continue</pine-next> Bye!<pine-voice-",
		"stop/>",
	];
	for (const p of parts) out.push(...c.push(p));
	assert.equal(c.voiceStopRequested, true);
	out.push(...c.flush());
	assert.equal(c.voiceStopRequested, true);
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

test("isVoiceExitCommand: matches explicit FR/EN exit phrases and ignores ordinary sentences", () => {
	assert.equal(isVoiceExitCommand("coupe le mode vocal"), true);
	assert.equal(isVoiceExitCommand("OK arrête le live voice s'il te plaît."), true);
	assert.equal(isVoiceExitCommand("exit voice mode please"), true);
	assert.equal(isVoiceExitCommand("turn off the life voice"), true);
	assert.equal(isVoiceExitCommand("can you explain how voice mode works in this app"), false);
	assert.equal(isVoiceExitCommand(""), false);
});

test("silenceDelayFor: adapts silence window to punctuation, connectors, and fragment length", () => {
	assert.equal(silenceDelayFor("All done."), 1600);
	assert.equal(silenceDelayFor("Wait,"), 3000);
	assert.equal(silenceDelayFor("Je voulais dire et"), 3000);
	assert.equal(silenceDelayFor("I think because"), 3000);
	assert.equal(silenceDelayFor("two words"), 2600);
	assert.equal(silenceDelayFor("three spoken words here"), 1900);
});
