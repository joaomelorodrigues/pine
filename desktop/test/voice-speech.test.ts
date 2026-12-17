import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import {
	detectSpeechLanguage,
	isVoiceExitCommand,
	silenceDelayFor,
	SpeechChunker,
	stripForSpeech,
} from "../src/voice-speech.ts";
import { frenchToCodepoints } from "../electron/g2p.ts";
import { encodeWavPcm16 } from "../electron/speech.ts";
import {
	extractTarBz2SafelyInProcess,
	normalizeTarMemberPath,
	SafeTarExtractor,
} from "../electron/tar-bz2.ts";
import { VOICE_MODEL_CATALOG } from "../electron/voice-models.ts";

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

function makeTarHeader(name: string, size: number, typeFlag = "0"): Buffer {
	const header = Buffer.alloc(512);
	header.write(name, 0, Math.min(name.length, 100), "utf8");
	header.write("0000644\0", 100, "ascii");
	header.write("0000000\0", 108, "ascii");
	header.write("0000000\0", 116, "ascii");
	header.write(`${size.toString(8).padStart(11, "0")}\0`, 124, "ascii");
	header.write("00000000000\0", 136, "ascii");
	header.fill(0x20, 148, 156);
	header.write(typeFlag, 156, 1, "ascii");
	header.write("ustar\0", 257, "ascii");
	header.write("00", 263, "ascii");
	let sum = 0;
	for (let i = 0; i < 512; i++) sum += header[i];
	header.write(`${sum.toString(8).padStart(6, "0")}\0 `, 148, "ascii");
	return header;
}

function makeTarEntry(name: string, content: Buffer, typeFlag = "0"): Buffer {
	const header = makeTarHeader(name, content.length, typeFlag);
	const pad = (512 - (content.length % 512)) % 512;
	return Buffer.concat([header, content, Buffer.alloc(pad)]);
}

test("voice-models security boundary: catalog URLs are HTTPS with pinned SHA-256 and in-process tar extractor blocks traversal, symlinks, hardlinks, and oversized payloads", () => {
	assert.ok(VOICE_MODEL_CATALOG.length >= 4);
	for (const pack of VOICE_MODEL_CATALOG) {
		for (const artifact of pack.artifacts) {
			assert.ok(artifact.url.startsWith("https://"), `${pack.id} URL must be HTTPS`);
			assert.match(artifact.sha256, /^[0-9a-f]{64}$/, `${pack.id} sha256 must be 64-char hex`);
		}
	}

	assert.equal(normalizeTarMemberPath("vits-piper-fr_FR-siwis-medium-int8/tokens.txt"), "tokens.txt");
	assert.equal(normalizeTarMemberPath("vits-piper-fr_FR-siwis-medium-int8/"), undefined);
	assert.throws(() => normalizeTarMemberPath("pkg/../../etc/passwd"), /Unsafe archive path/);
	assert.throws(() => normalizeTarMemberPath("/etc/passwd"), /Unsafe archive path/);
	assert.throws(() => normalizeTarMemberPath("C:\\Windows\\evil.dll"), /Unsafe archive path/);

	const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "pine-tar-test-"));
	try {
		// 1. Valid archive: extracts only allowedFiles, skips espeak-ng-data and unrequested files.
		const out1 = path.join(tmpDir, "ok");
		const tarOk = Buffer.concat([
			makeTarEntry("pkg/tokens.txt", Buffer.from("a 1\nb 2\n")),
			makeTarEntry("pkg/espeak-ng-data/link", Buffer.alloc(0), "2"),
			makeTarEntry("pkg/README.md", Buffer.from("ignored")),
			Buffer.alloc(1024),
		]);
		const ex1 = new SafeTarExtractor({
			destDir: out1,
			allowedFiles: ["tokens.txt"],
			maxUnpackedBytes: 1024,
		});
		ex1.write(tarOk);
		const bytes1 = ex1.finish();
		assert.equal(bytes1, 8);
		assert.equal(fs.readFileSync(path.join(out1, "tokens.txt"), "utf8"), "a 1\nb 2\n");
		assert.equal(fs.existsSync(path.join(out1, "README.md")), false);

		// 2. Rejects symlinks and hardlinks outside espeak-ng-data.
		for (const linkFlag of ["1", "2"]) {
			const exLink = new SafeTarExtractor({
				destDir: path.join(tmpDir, `link-${linkFlag}`),
				allowedFiles: ["tokens.txt"],
				maxUnpackedBytes: 1024,
			});
			assert.throws(
				() => exLink.write(Buffer.concat([makeTarEntry("pkg/tokens.txt", Buffer.alloc(0), linkFlag), Buffer.alloc(1024)])),
				/symbolic or hard link/,
			);
			exLink.close();
		}

		// 3. Rejects oversized unpacked payloads.
		const exBig = new SafeTarExtractor({
			destDir: path.join(tmpDir, "big"),
			allowedFiles: ["tokens.txt"],
			maxUnpackedBytes: 4,
		});
		assert.throws(
			() => exBig.write(Buffer.concat([makeTarEntry("pkg/tokens.txt", Buffer.from("0123456789")), Buffer.alloc(1024)])),
			/maximum unpacked size/,
		);
		exBig.close();
	} finally {
		fs.rmSync(tmpDir, { recursive: true, force: true });
	}

	const wav = encodeWavPcm16(new Float32Array([0, 0.5, -0.5, 1.5]), 22050);
	assert.equal(wav.toString("ascii", 0, 4), "RIFF");
	assert.equal(wav.toString("ascii", 8, 12), "WAVE");
	assert.equal(wav.readUInt32LE(24), 22050);
	assert.equal(wav.readUInt32LE(40), 8);
});

test("extractTarBz2SafelyInProcess: decodes multi-stream bzip2 tar archives in-process", async () => {
	const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "pine-bz2-test-"));
	try {
		const payload = Buffer.from("bonjour pine neural voice\n".repeat(400));
		const tarData = Buffer.concat([
			makeTarEntry("vits-piper/tokens.txt", payload),
			makeTarEntry("vits-piper/extra.bin", Buffer.from("skip-me")),
			Buffer.alloc(1024),
		]);
		// Split into two concatenated bzip2 streams to verify multi-stream support.
		const half = Math.floor(tarData.length / 2);
		const bz1 = execFileSync("bzip2", ["-c"], { input: tarData.subarray(0, half) });
		const bz2 = execFileSync("bzip2", ["-c"], { input: tarData.subarray(half) });
		const archivePath = path.join(tmpDir, "multi.tar.bz2");
		fs.writeFileSync(archivePath, Buffer.concat([bz1, bz2]));

		const dest = path.join(tmpDir, "out");
		const unpacked = await extractTarBz2SafelyInProcess(archivePath, {
			destDir: dest,
			allowedFiles: ["tokens.txt"],
			maxUnpackedBytes: payload.length + 16,
		});
		assert.equal(unpacked, payload.length);
		assert.deepEqual(fs.readFileSync(path.join(dest, "tokens.txt")), payload);
		assert.equal(fs.existsSync(path.join(dest, "extra.bin")), false);
	} finally {
		fs.rmSync(tmpDir, { recursive: true, force: true });
	}
});

test("frenchToCodepoints: handles NFC normalization, punctuation-only input, and leading-zero decimals", () => {
	// NFD vs NFC produce identical phonemes.
	assert.deepEqual(frenchToCodepoints("e\u0301te\u0301"), frenchToCodepoints("\u00e9t\u00e9"));
	// Punctuation-only input produces no sentences.
	assert.deepEqual(frenchToCodepoints("... !!! ---"), []);
	// Leading-zero decimals read each leading zero ("3,05" == "trois virgule zéro cinq").
	assert.deepEqual(frenchToCodepoints("3,05"), frenchToCodepoints("trois virgule z\u00e9ro cinq"));
});
