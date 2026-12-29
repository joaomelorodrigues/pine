// pine's ears on a Mac and on Windows when Cohere Transcribe 2 is installed (voice-cohere.ts). The
// UI starts it as it starts voice.swift and voice.cs, and it writes the same lines of JSON.
//   node voice-cohere-helper.ts --capture <the system's voice helper> --model <gguf> [--locale pt-PT] [--file <audio>]
//
// The system's helper hands over the microphone as raw samples (`--pcm`). The sound is cut where the
// speaker pauses, so that what is recognised again and again while they speak stays short however
// long they speak. The model is loaded while they speak and is gone from memory when this ends.
import { spawn } from "node:child_process";
import path from "node:path";
import { TranscribeModel } from "transcribe-cpp";
import { BANDS, Meter } from "./levels.ts";
import { cohereLanguage } from "./voice-cohere.ts";
import { Chunker } from "./voice-linux.ts";

const RATE = 16000;
/** A tenth of a second of 16-bit samples: one row of bars. */
const ROW = (RATE / 10) * 2;

const arg = (name: string) => {
	const i = process.argv.indexOf(name);
	return i >= 0 ? process.argv[i + 1] : undefined;
};
const say = (o: Record<string, unknown>) => process.stdout.write(`${JSON.stringify(o)}\n`);
// The line is written before the process ends: on Windows a pipe is written later than it is asked to.
const end = (o: Record<string, unknown>, code: number) => process.stdout.write(`${JSON.stringify(o)}\n`, () => process.exit(code));

const samples = (pcm: Buffer) => Float32Array.from({ length: pcm.length >> 1 }, (_, i) => pcm.readInt16LE(i * 2) / 32768);

const capture = arg("--capture");
const file = arg("--file");
const modelFile = arg("--model");
const locale = arg("--locale");

if (!capture || !path.isAbsolute(capture) || !modelFile || !path.isAbsolute(modelFile)) end({ type: "error", code: "start", message: "the voice helper was started without the programs it needs. Update pine." }, 1);
else listen(capture, modelFile);

function listen(capture: string, modelFile: string): void {
	let settled = "";
	let shown = "";
	let ready = false;
	let stopping = false;
	let recorded = false;
	let ended = false;
	const pieces: Buffer[] = [];
	// As long as the model takes (35 seconds): it hears a sentence worse without its end. Quieter than for
	// whisper.cpp: this model writes nothing for silence, and a laptop's microphone is quiet.
	const chunker = new Chunker((pcm) => pieces.push(pcm), { min: 25, max: 33, quiet: 150, speech: 100 });

	const meter = new Meter(RATE);
	// The bars are measured against the loudest row: a first one at speaking level keeps a silent room flat.
	for (let i = 0; i < RATE / 10; i++) meter.add(0.06 * Math.sin((2 * Math.PI * 440 * i) / RATE));
	let row = Buffer.alloc(0);

	const fail = (code: string, message: string) => {
		if (ended) return;
		ended = true;
		// What was heard before it went wrong is worth more than the reason.
		if (shown) end({ type: "final", text: shown }, 0);
		else end({ type: "error", code, message }, 1);
	};

	const loading = TranscribeModel.load(modelFile);
	const recognise = async (pcm: Buffer) => {
		const model = await loading;
		const language = locale && cohereLanguage(locale);
		const heard = await model.transcribe(samples(pcm), { transcriptStyle: "clean", ...(language ? { language } : {}) });
		// It puts a phrase of the other language into brackets now and then, which nobody said.
		return heard.text.replace(/[\[\]]/g, "").replace(/\s+/g, " ").trim();
	};
	const show = (text: string) => {
		if (text === shown) return;
		shown = text;
		say({ type: "partial", text });
	};

	// One piece at a time: what is settled first, then what is still being said, when there is more of it than last time.
	const work = async () => {
		let seen = 0;
		while (!ended) {
			const piece = pieces.shift();
			if (piece) {
				settled = `${settled} ${await recognise(piece)}`.trim();
				seen = 0;
				show(settled);
			} else if (recorded) {
				ended = true;
				return void end({ type: "final", text: settled }, 0);
			} else {
				const tail = stopping ? undefined : chunker.pending();
				if (tail && tail.length - seen >= RATE * 2) {
					seen = tail.length;
					const text = await recognise(tail);
					// Cut or ended meanwhile: the piece is recognised as a whole next.
					if (!pieces.length && !stopping) show(`${settled} ${text}`.trim());
				} else await new Promise((r) => setTimeout(r, 50));
			}
		}
	};
	work().catch((e) => fail("recognition", `Cohere Transcribe could not recognise what was said (${e instanceof Error ? e.message : String(e)}). Check that ${modelFile} is whole, or download it again.`));

	const recorder = spawn(capture, ["--pcm", ...(file ? ["--file", file] : [])], { stdio: ["pipe", "pipe", "pipe"], windowsHide: true });
	recorder.stdin.on("error", () => {});
	recorder.stdout.on("data", (d: Buffer) => {
		chunker.push(d);
		row = Buffer.concat([row, d]);
		for (; row.length >= ROW; row = row.subarray(ROW)) {
			for (const s of samples(row.subarray(0, ROW))) meter.add(s);
			const levels = meter.done();
			if (levels && !stopping) say({ type: "bars", bars: [...levels.data.subarray(-BANDS)] });
		}
	});
	let lines = "";
	recorder.stderr.setEncoding("utf8").on("data", (d: string) => {
		lines += d;
		for (let i = lines.indexOf("\n"); i >= 0; i = lines.indexOf("\n")) {
			const line = lines.slice(0, i);
			lines = lines.slice(i + 1);
			if (!line.startsWith("{")) continue;
			const m = JSON.parse(line);
			if (m.type === "ready" && !ready) {
				ready = true;
				say({ type: "ready" });
			}
			// Once it listens (another microphone was plugged in, say) it ends by itself, and what it recorded is recognised.
			if (m.type === "error" && !ready) fail(m.code, m.message);
		}
	});
	recorder.on("error", (e) => fail("microphone", `the sound could not be recorded (${e.message}).`));
	recorder.on("close", (code) => {
		if (!ready) return fail("microphone", `the sound could not be recorded (the voice helper ended with ${code}).`);
		stopping = true;
		chunker.end();
		recorded = true;
	});
	// The UI closes the input when the owner is done speaking.
	process.stdin.on("data", () => {});
	process.stdin.on("end", () => {
		if (file) return;
		stopping = true;
		recorder.stdin.end();
	});
}
