// Dictating with Cohere Transcribe 2, on a Mac and on Windows: a model that finds the language by
// itself and follows a speaker who mixes two in one sentence, which the systems' own recognisers do
// not. It runs on this computer with transcribe.cpp (the optional dependency transcribe-cpp). The
// owner puts the model into a folder; pine downloads nothing. Without the model, without a build of
// transcribe.cpp for this computer, or for a language the model does not know, the system's own
// recogniser is used as before (`voiceTools` in voice.ts).
//
// This file only says what is there. The helper that listens is voice-cohere-helper.ts.
import { createRequire } from "node:module";
import path from "node:path";
import { type Look, modelFolder, thisComputer } from "./voice-linux.ts";

/** What the model was trained on. Any other language comes out as words of one of these. */
const LANGUAGES = ["ar", "de", "el", "en", "es", "fr", "it", "ja", "ko", "nl", "pl", "pt", "vi", "zh"];

/** The model's name for a language like "pt-PT"; undefined: it does not know it. */
export function cohereLanguage(locale: string): string | undefined {
	const code = locale.toLowerCase().split(/[-_]/)[0];
	return LANGUAGES.includes(code) ? code : undefined;
}

/** The model the owner installed: cohere-transcribe-2.0-<size>.gguf, in the folder whisper.cpp's models go to on Linux. */
export function cohereModel(look: Look = thisComputer()): string | undefined {
	const folder = modelFolder(look);
	const name = look.list(folder).filter((n) => /^cohere-transcribe-2\.0-.+\.gguf$/.test(n)).sort()[0];
	return name && path.join(folder, name);
}

/** Whether transcribe.cpp is installed beside the helper, with its program for this computer (there is none for Windows on ARM). */
export function cohereRuns(helper: string, platform: string = process.platform, arch: string = process.arch): boolean {
	const native = ({ "darwin-arm64": "darwin-arm64-metal", "darwin-x64": "darwin-x64-cpu", "win32-x64": "win32-x64-cpu-vulkan" } as Record<string, string>)[`${platform}-${arch}`];
	if (!native) return false;
	try {
		createRequire(helper).resolve(`@transcribe-cpp/${native}/package.json`);
		return true;
	} catch {
		return false;
	}
}
