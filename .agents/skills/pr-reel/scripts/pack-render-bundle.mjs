#!/usr/bin/env node
/**
 * Packs a Pine PR reel directory into a self-contained render bundle for a remote
 * Pine `reel-render` peer node, audits and rewrites all Blender external paths into
 * bundle-relative paths, and optionally stages the bundle to Cloudflare R2 with
 * short-lived AWS SigV4 presigned GET/PUT URLs.
 *
 * Usage:
 *   node .agents/skills/pr-reel/scripts/pack-render-bundle.mjs --reel reel/pr-652
 *   node .agents/skills/pr-reel/scripts/pack-render-bundle.mjs --reel reel/pr-652 --stage-r2
 *   node .agents/skills/pr-reel/scripts/pack-render-bundle.mjs --verify-output reel/pr-652/pr-652.mp4 \
 *     --spec render-spec.json [--expected-sha256 <hex>]
 */

import { execFileSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

import {
	DEFAULT_PRESIGN_EXPIRES_SEC,
	DEFAULT_R2_ACCOUNT_ID,
	DEFAULT_R2_BUCKET,
	loadR2S3Credentials,
	presignS3Url,
	uploadFileToR2,
} from "./upload-r2.mjs";

const AUDIO_CANDIDATES = [
	"audio.m4a",
	"audio.wav",
	"audio.aac",
	"audio/mix.m4a",
	"audio/mix.wav",
	"audio/reel.m4a",
	"audio/reel.wav",
];

const BLENDER_AUDIT_PY = `
import hashlib
import json
import os
import shutil
import sys
import bpy

argv = sys.argv[sys.argv.index("--") + 1 :]
stage_dir = os.path.realpath(os.path.abspath(argv[0]))
orig_reel_dir = os.path.realpath(os.path.abspath(argv[1]))
shot_name = argv[2]
report_path = os.path.abspath(argv[3])
orig_blend_dir = os.path.join(orig_reel_dir, "shots", shot_name)
stage_blend_dir = os.path.join(stage_dir, "shots", shot_name)
stage_blend_path = os.path.join(stage_blend_dir, "shot.blend")
assets_dir = os.path.join(stage_dir, "assets")
os.makedirs(assets_dir, exist_ok=True)

copied_files = {}
copied_dirs = {}
rewritten = []
missing = []

def resolve_source(raw_path):
    if not raw_path:
        return None
    if raw_path.startswith("//"):
        rel = raw_path[2:]
        cand = os.path.normpath(os.path.join(orig_blend_dir, rel))
        if os.path.exists(cand):
            return os.path.realpath(cand)
        cand2 = os.path.normpath(os.path.join(stage_blend_dir, rel))
        if os.path.exists(cand2):
            return os.path.realpath(cand2)
        return cand
    return os.path.realpath(os.path.abspath(raw_path))

def is_within(child, parent):
    try:
        return os.path.commonpath([os.path.realpath(child), os.path.realpath(parent)]) == os.path.realpath(parent)
    except ValueError:
        return False

def stage_single_file(src_abs):
    if is_within(src_abs, stage_dir):
        return src_abs
    # If file lives inside orig_reel_dir/shots/<shot>/edit/, it is already copied into stage_dir.
    orig_edit = os.path.join(orig_reel_dir, "shots", shot_name, "edit")
    if os.path.isdir(orig_edit) and is_within(src_abs, orig_edit):
        rel = os.path.relpath(src_abs, orig_edit)
        target = os.path.join(stage_blend_dir, "edit", rel)
        if os.path.exists(target):
            return target
    if src_abs in copied_files:
        return copied_files[src_abs]
    h = hashlib.sha256(src_abs.encode("utf-8")).hexdigest()[:10]
    dst = os.path.join(assets_dir, f"{h}-{os.path.basename(src_abs)}")
    shutil.copy2(src_abs, dst)
    copied_files[src_abs] = dst
    return dst

def stage_sequence_file(src_abs):
    if is_within(src_abs, stage_dir):
        return src_abs
    orig_edit = os.path.join(orig_reel_dir, "shots", shot_name, "edit")
    if os.path.isdir(orig_edit) and is_within(src_abs, orig_edit):
        rel = os.path.relpath(src_abs, orig_edit)
        target = os.path.join(stage_blend_dir, "edit", rel)
        if os.path.exists(target):
            return target
    src_dir = os.path.dirname(src_abs)
    if src_dir not in copied_dirs:
        h = hashlib.sha256(src_dir.encode("utf-8")).hexdigest()[:10]
        dst_dir = os.path.join(assets_dir, f"seq-{h}")
        os.makedirs(dst_dir, exist_ok=True)
        for entry in os.listdir(src_dir):
            full = os.path.join(src_dir, entry)
            if os.path.isfile(full):
                shutil.copy2(full, os.path.join(dst_dir, entry))
        copied_dirs[src_dir] = dst_dir
    return os.path.join(copied_dirs[src_dir], os.path.basename(src_abs))

def rewrite_datablock(kind, block, is_sequence=False):
    raw = getattr(block, "filepath", "") or ""
    if not raw or raw == "<builtin>":
        return
    if getattr(block, "packed_file", None) is not None:
        return
    if kind == "image" and getattr(block, "source", "") in ("GENERATED", "VIEWER"):
        return
    src_abs = resolve_source(raw)
    if not src_abs or not os.path.exists(src_abs):
        missing.append({"kind": kind, "name": block.name, "filepath": raw, "resolved": src_abs})
        return
    staged = stage_sequence_file(src_abs) if is_sequence else stage_single_file(src_abs)
    rel = "//" + os.path.relpath(os.path.realpath(staged), stage_blend_dir).replace(os.sep, "/")
    block.filepath = rel
    rewritten.append({"kind": kind, "name": block.name, "from": raw, "to": rel})

for img in bpy.data.images:
    rewrite_datablock("image", img, is_sequence=(img.source == "SEQUENCE"))
for lib in bpy.data.libraries:
    rewrite_datablock("library", lib)
for font in bpy.data.fonts:
    rewrite_datablock("font", font)
for clip in bpy.data.movieclips:
    rewrite_datablock("movieclip", clip)
for snd in bpy.data.sounds:
    rewrite_datablock("sound", snd)
for cache in bpy.data.cache_files:
    rewrite_datablock("cache_file", cache)

# Strict post-audit check: zero non-packed paths may escape stage_dir.
escaped = []
def audit_block(kind, block):
    raw = getattr(block, "filepath", "") or ""
    if not raw or raw == "<builtin>":
        return
    if getattr(block, "packed_file", None) is not None:
        return
    if kind == "image" and getattr(block, "source", "") in ("GENERATED", "VIEWER"):
        return
    if not raw.startswith("//"):
        escaped.append({"kind": kind, "name": block.name, "filepath": raw, "reason": "not-relative"})
        return
    resolved = os.path.normpath(os.path.join(stage_blend_dir, raw[2:]))
    if not is_within(resolved, stage_dir):
        escaped.append({"kind": kind, "name": block.name, "filepath": raw, "reason": "escapes-bundle"})
    elif not os.path.exists(resolved):
        escaped.append({"kind": kind, "name": block.name, "filepath": raw, "reason": "missing-in-bundle"})

for img in bpy.data.images:
    audit_block("image", img)
for lib in bpy.data.libraries:
    audit_block("library", lib)
for font in bpy.data.fonts:
    audit_block("font", font)
for clip in bpy.data.movieclips:
    audit_block("movieclip", clip)
for snd in bpy.data.sounds:
    audit_block("sound", snd)
for cache in bpy.data.cache_files:
    audit_block("cache_file", cache)

if not missing and not escaped:
    bpy.ops.wm.save_as_mainfile(filepath=stage_blend_path, compress=True, relative_remap=False)

report = {
    "shot": shot_name,
    "rewrittenCount": len(rewritten),
    "copiedAssetCount": len(copied_files) + len(copied_dirs),
    "missing": missing,
    "escaped": escaped,
    "rewritten": rewritten,
}
with open(report_path, "w", encoding="utf-8") as fh:
    json.dump(report, fh, indent=2)

if missing or escaped:
    sys.stderr.write(json.dumps(report, indent=2) + "\\n")
    sys.exit(2)
`;

/**
 * Resolves the Blender binary on macOS/Linux.
 * @param {string | null} [explicit]
 */
export function resolveBlenderBin(explicit = null) {
	if (explicit) return explicit;
	if (process.env.BLENDER) return process.env.BLENDER;
	const macApp = "/Applications/Blender.app/Contents/MacOS/Blender";
	if (fs.existsSync(macApp)) return macApp;
	return "blender";
}

/**
 * Generates a unique, filesystem-safe job id for a remote render job.
 * @param {string} slug
 * @param {Date} [now]
 */
export function makeJobId(slug, now = new Date()) {
	const safeSlug = String(slug || "reel")
		.toLowerCase()
		.replace(/[^a-z0-9-]+/g, "-")
		.replace(/^-+|-+$/g, "") || "reel";
	const stamp = now.toISOString().replace(/[-:]/g, "").replace(/\.\d+Z$/, "Z");
	const rand = crypto.randomBytes(3).toString("hex");
	return `${safeSlug}-${stamp}-${rand}`;
}

/**
 * Extracts the camera optical profile slug from brief.json.
 * @param {Record<string, unknown>} brief
 */
export function resolveCameraFromBrief(brief) {
	if (!brief || typeof brief !== "object") return "none";
	const cam = brief.camera ?? brief.cameraProfile;
	if (typeof cam === "string" && cam.trim()) return cam.trim();
	if (cam && typeof cam === "object" && typeof cam.profile === "string" && cam.profile.trim()) {
		return cam.profile.trim();
	}
	return "none";
}

/**
 * Builds the `render-spec.json` contract consumed by `reel-render` and output verification.
 */
export function buildRenderSpec({
	jobId,
	slug,
	cuts,
	brief = {},
	engine = "cycles",
	samples = 32,
	percent = 100,
	step = 1,
	camera = null,
	codec = "hevc",
	crf = null,
	audio = null,
	now = new Date(),
}) {
	if (!cuts || !Array.isArray(cuts.shots) || cuts.shots.length === 0) {
		throw new Error("cuts.json must contain a non-empty shots array");
	}
	const fps = Number(cuts.fps);
	if (!Number.isFinite(fps) || fps <= 0) {
		throw new Error(`Invalid cuts.fps: ${cuts.fps}`);
	}
	const cleanStep = Math.floor(Number(step));
	if (!Number.isFinite(cleanStep) || cleanStep < 1) {
		throw new Error(`Invalid step: ${step}`);
	}
	const cleanCodec = codec === "h264" ? "h264" : "hevc";
	const cleanCrf = crf !== null && crf !== undefined ? Number(crf) : cleanCodec === "h264" ? 14 : 8;
	const resolvedCamera = camera || resolveCameraFromBrief(brief);

	const shots = cuts.shots.map((s) => ({
		name: String(s.name),
		frames: Number(s.frames),
		expectedRenderedFrames: Math.floor((Number(s.frames) - 1) / cleanStep) + 1,
		blend: `shots/${s.name}/shot.blend`,
	}));
	const totalFrames = shots.reduce((acc, s) => acc + s.frames, 0);
	const expectedRenderedFrames = shots.reduce((acc, s) => acc + s.expectedRenderedFrames, 0);

	return {
		schemaVersion: 1,
		jobId,
		slug,
		fps,
		step: cleanStep,
		outputFps: fps / cleanStep,
		engine: engine === "eevee" ? "eevee" : "cycles",
		samples: Math.floor(Number(samples)),
		percent: Math.floor(Number(percent)),
		camera: resolvedCamera,
		codec: cleanCodec,
		crf: cleanCrf,
		audio: audio || null,
		shots,
		totalFrames,
		expectedRenderedFrames,
		createdAt: now.toISOString(),
	};
}

/**
 * Builds the self-contained task message sent to `reel-render@<peer>` via `delegate`.
 */
export function buildDelegateTask({ jobId, bundleFilename, bundleGetUrl, outputPutUrl, renderSpec }) {
	const extractFlag = bundleFilename.endsWith(".tar.zst")
		? '--use-compress-program="zstd -d" -xf'
		: bundleFilename.endsWith(".tar.gz")
			? "-xzf"
			: "-xf";

	const renderCmds = renderSpec.shots.map(
		(s) =>
			`reel-render-shot --shot "shots/${s.name}" --blend "${s.blend}" --frames ${s.frames} --engine ${renderSpec.engine} --samples ${renderSpec.samples} --percent ${renderSpec.percent}${renderSpec.step > 1 ? ` --step ${renderSpec.step}` : ""}`,
	);

	const assembleArgs = [
		"reel-assemble",
		"--out output.mp4",
		"--cuts cuts.json",
		"--brief brief.json",
		`--codec ${renderSpec.codec}`,
		`--crf ${renderSpec.crf}`,
		...(renderSpec.step > 1 ? [`--step ${renderSpec.step}`] : []),
		...(renderSpec.camera && renderSpec.camera !== "none" ? [`--camera ${renderSpec.camera}`] : ["--camera none"]),
		...(renderSpec.audio ? [`--audio "${renderSpec.audio}"`] : []),
	].join(" ");

	return [
		`Render Pine PR reel job \`${jobId}\` (${renderSpec.slug}, ${renderSpec.engine}, ${renderSpec.samples} samples, ${renderSpec.percent}%, ${renderSpec.expectedRenderedFrames} frames @ ${renderSpec.outputFps} fps).`,
		"",
		"Follow these steps inside your workspace using a deterministic job folder `jobs/" + jobId + "` so retries resume from existing frames:",
		'1. Set PATH and workspace temp/cache: `export PATH="/opt/homebrew/bin:/usr/local/bin:$HOME/.local/bin:$PATH" TMPDIR="$PWD/jobs/' +
			jobId +
			'/tmp" BLENDER_USER_CACHE="$PWD/jobs/' +
			jobId +
			'/blender-cache"` and `mkdir -p "$TMPDIR" "$BLENDER_USER_CACHE"`.',
		`2. If \`jobs/${jobId}/render-spec.json\` does not exist yet, download and extract the bundle:`,
		"   ```sh",
		`   cd "jobs/${jobId}"`,
		`   curl -4 -fsSL -o "${bundleFilename}" "${bundleGetUrl}"`,
		`   tar ${extractFlag} "${bundleFilename}" && rm -f "${bundleFilename}"`,
		"   ```",
		"3. Render every shot (frame-resumable — never pass `--fresh` on retry):",
		"   ```sh",
		`   cd "jobs/${jobId}"`,
		...renderCmds.map((c) => `   ${c}`),
		"   ```",
		"4. Assemble the final MP4 and compute SHA-256 + byte size:",
		"   ```sh",
		`   cd "jobs/${jobId}"`,
		`   ${assembleArgs}`,
		"   shasum -a 256 output.mp4",
		"   ```",
		"5. Upload `output.mp4` via presigned PUT (IPv4, no extra auth headers):",
		"   ```sh",
		`   curl -4 -fsSL -H "Expect:" -X PUT -T "jobs/${jobId}/output.mp4" "${outputPutUrl}"`,
		"   ```",
		"6. Clean up `jobs/" + jobId + "` after upload succeeds, and reply with ONLY a JSON object:",
		'   `{"ok":true,"jobId":"' + jobId + '","sha256":"<hex>","bytes":<int>,"frames":' + renderSpec.expectedRenderedFrames + ',"renderSec":<int>}`',
		'   (or `{"ok":false,"jobId":"' + jobId + '","error":"<short reason>"}` if any step fails).',
	].join("\n");
}

function copyDirRecursive(src, dst) {
	fs.mkdirSync(dst, { recursive: true });
	for (const entry of fs.readdirSync(src, { withFileTypes: true })) {
		const s = path.join(src, entry.name);
		const d = path.join(dst, entry.name);
		if (entry.isDirectory()) {
			copyDirRecursive(s, d);
		} else if (entry.isFile()) {
			fs.copyFileSync(s, d);
		}
	}
}

function sha256File(filePath) {
	const hash = crypto.createHash("sha256");
	const fd = fs.openSync(filePath, "r");
	try {
		const buf = Buffer.allocUnsafe(1024 * 1024);
		for (;;) {
			const n = fs.readSync(fd, buf, 0, buf.length, null);
			if (n <= 0) break;
			hash.update(n === buf.length ? buf : buf.subarray(0, n));
		}
	} finally {
		fs.closeSync(fd);
	}
	return hash.digest("hex");
}

function detectAudioFile(reelDir, explicitAudio) {
	if (explicitAudio) {
		const resolved = path.isAbsolute(explicitAudio) ? explicitAudio : path.resolve(reelDir, explicitAudio);
		if (!fs.existsSync(resolved)) throw new Error(`Audio file not found: ${resolved}`);
		return resolved;
	}
	for (const candidate of AUDIO_CANDIDATES) {
		const full = path.join(reelDir, candidate);
		if (fs.existsSync(full) && fs.statSync(full).isFile()) return full;
	}
	return null;
}

/**
 * Validates an ffprobe JSON payload against `render-spec.json`.
 */
export function verifyFfprobeAgainstSpec(probe, spec) {
	const problems = [];
	const streams = Array.isArray(probe?.streams) ? probe.streams : [];
	const video = streams.find((s) => s.codec_type === "video");
	if (!video) {
		return { ok: false, problems: ["missing video stream"] };
	}
	const expectedCodec = spec.codec === "h264" ? "h264" : "hevc";
	if (video.codec_name !== expectedCodec) {
		problems.push(`codec_name=${video.codec_name}, expected ${expectedCodec}`);
	}
	const expectedPixFmt = spec.codec === "h264" ? "yuv420p" : "yuv420p10le";
	if (video.pix_fmt !== expectedPixFmt) {
		problems.push(`pix_fmt=${video.pix_fmt}, expected ${expectedPixFmt}`);
	}
	if (video.color_space && video.color_space !== "bt709") {
		problems.push(`color_space=${video.color_space}, expected bt709`);
	}
	const rateParts = String(video.avg_frame_rate || video.r_frame_rate || "0/1").split("/");
	const fps = rateParts.length === 2 && Number(rateParts[1]) > 0 ? Number(rateParts[0]) / Number(rateParts[1]) : 0;
	if (Math.abs(fps - spec.outputFps) > 0.5) {
		problems.push(`fps=${fps.toFixed(2)}, expected ${spec.outputFps}`);
	}
	if (spec.audio) {
		const audio = streams.find((s) => s.codec_type === "audio");
		if (!audio) problems.push("expected audio stream (spec.audio is set), found none");
	}
	return {
		ok: problems.length === 0,
		problems,
		video: {
			codec: video.codec_name,
			pixFmt: video.pix_fmt,
			width: video.width,
			height: video.height,
			fps: Number(fps.toFixed(3)),
			colorSpace: video.color_space || null,
		},
	};
}

/**
 * Verifies a downloaded rendered MP4 against SHA-256 (optional) and `render-spec.json`.
 */
export function verifyRenderedOutput({ filePath, spec, expectedSha256 = null }) {
	const resolved = path.resolve(filePath);
	if (!fs.existsSync(resolved)) throw new Error(`Output file not found: ${resolved}`);
	const stat = fs.statSync(resolved);
	const sha256 = sha256File(resolved);
	const problems = [];
	if (expectedSha256 && sha256.toLowerCase() !== String(expectedSha256).toLowerCase()) {
		problems.push(`sha256 mismatch: got ${sha256}, expected ${expectedSha256}`);
	}
	const rawProbe = execFileSync(
		"ffprobe",
		["-v", "error", "-print_format", "json", "-show_format", "-show_streams", resolved],
		{ encoding: "utf8", timeout: 30_000 },
	);
	const probe = JSON.parse(rawProbe);
	const probeCheck = verifyFfprobeAgainstSpec(probe, spec);
	problems.push(...probeCheck.problems);
	return {
		ok: problems.length === 0,
		filePath: resolved,
		bytes: stat.size,
		sha256,
		video: probeCheck.video || null,
		problems,
	};
}

/**
 * Packs a reel directory into a self-contained tar archive and verifies Blender path containment.
 */
export function packRenderBundle({
	reelDir,
	outPath = null,
	jobId = null,
	engine = "cycles",
	samples = 32,
	percent = 100,
	step = 1,
	camera = null,
	audio = null,
	codec = "hevc",
	crf = null,
	compress = "none",
	blenderBin = null,
	skipBlenderAudit = false,
}) {
	const resolvedReel = path.resolve(reelDir);
	const cutsPath = path.join(resolvedReel, "cuts.json");
	const briefPath = path.join(resolvedReel, "brief.json");
	if (!fs.existsSync(cutsPath)) throw new Error(`cuts.json not found in ${resolvedReel}`);
	if (!fs.existsSync(briefPath)) throw new Error(`brief.json not found in ${resolvedReel}`);

	const cuts = JSON.parse(fs.readFileSync(cutsPath, "utf8"));
	const brief = JSON.parse(fs.readFileSync(briefPath, "utf8"));
	const slug = path.basename(resolvedReel);
	const resolvedJobId = jobId || makeJobId(slug);
	const ext = compress === "zstd" ? ".tar.zst" : compress === "gzip" ? ".tar.gz" : ".tar";
	const finalOut = path.resolve(outPath || path.join(resolvedReel, `${resolvedJobId}${ext}`));

	const audioSource = detectAudioFile(resolvedReel, audio);
	const audioBundledName = audioSource ? `audio${path.extname(audioSource).toLowerCase()}` : null;

	const renderSpec = buildRenderSpec({
		jobId: resolvedJobId,
		slug,
		cuts,
		brief,
		engine,
		samples,
		percent,
		step,
		camera,
		codec,
		crf,
		audio: audioBundledName,
	});

	const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "pine-render-bundle-"));
	const stageDir = path.join(tmpRoot, "bundle");
	const auditScriptPath = path.join(tmpRoot, "audit_bundle.py");
	fs.mkdirSync(stageDir, { recursive: true });
	fs.writeFileSync(auditScriptPath, BLENDER_AUDIT_PY, "utf8");

	const auditReports = [];
	try {
		fs.copyFileSync(briefPath, path.join(stageDir, "brief.json"));
		fs.copyFileSync(cutsPath, path.join(stageDir, "cuts.json"));
		if (audioSource && audioBundledName) {
			fs.copyFileSync(audioSource, path.join(stageDir, audioBundledName));
		}

		const blender = resolveBlenderBin(blenderBin);
		for (const shot of renderSpec.shots) {
			const srcShotDir = path.join(resolvedReel, "shots", shot.name);
			const srcBlend = path.join(srcShotDir, "shot.blend");
			if (!fs.existsSync(srcBlend)) {
				throw new Error(`Missing Blender scene for shot "${shot.name}": ${srcBlend}`);
			}
			const dstShotDir = path.join(stageDir, "shots", shot.name);
			fs.mkdirSync(dstShotDir, { recursive: true });
			fs.copyFileSync(srcBlend, path.join(dstShotDir, "shot.blend"));

			const srcEditDir = path.join(srcShotDir, "edit");
			if (fs.existsSync(srcEditDir) && fs.statSync(srcEditDir).isDirectory()) {
				copyDirRecursive(srcEditDir, path.join(dstShotDir, "edit"));
			}

			if (!skipBlenderAudit) {
				const reportPath = path.join(tmpRoot, `audit-${shot.name}.json`);
				try {
					execFileSync(
						blender,
						[
							"-b",
							path.join(dstShotDir, "shot.blend"),
							"--factory-startup",
							"--python",
							auditScriptPath,
							"--",
							stageDir,
							resolvedReel,
							shot.name,
							reportPath,
						],
						{ stdio: ["ignore", "pipe", "pipe"], timeout: 180_000 },
					);
				} catch (err) {
					const stderr = err?.stderr?.toString("utf8") || "";
					throw new Error(
						`Blender self-containment audit failed for shot "${shot.name}": ${stderr.slice(-1500) || err.message}`,
					);
				}
				if (fs.existsSync(reportPath)) {
					auditReports.push(JSON.parse(fs.readFileSync(reportPath, "utf8")));
				}
			}
		}

		fs.writeFileSync(path.join(stageDir, "render-spec.json"), `${JSON.stringify(renderSpec, null, 2)}\n`, "utf8");
		fs.mkdirSync(path.dirname(finalOut), { recursive: true });

		const tarArgs =
			compress === "zstd"
				? ["-I", "zstd -1 -T0", "-cf", finalOut, "-C", stageDir, "."]
				: compress === "gzip"
					? ["-czf", finalOut, "-C", stageDir, "."]
					: ["-cf", finalOut, "-C", stageDir, "."];
		execFileSync("tar", tarArgs, { stdio: ["ignore", "pipe", "pipe"], timeout: 300_000 });

		const stat = fs.statSync(finalOut);
		const sha256 = sha256File(finalOut);
		return {
			jobId: resolvedJobId,
			bundlePath: finalOut,
			bundleFilename: path.basename(finalOut),
			bytes: stat.size,
			sha256,
			compress,
			renderSpec,
			auditReports,
		};
	} finally {
		fs.rmSync(tmpRoot, { recursive: true, force: true });
	}
}

function argValue(args, flag) {
	const i = args.indexOf(flag);
	return i >= 0 && i + 1 < args.length ? args[i + 1] : null;
}

async function runCli() {
	const args = process.argv.slice(2);
	if (args.length === 0 || args.includes("--help") || args.includes("-h")) {
		console.log(`Usage:
  pack-render-bundle.mjs --reel <dir> [--out <bundle.tar>] [--job-id <id>]
    [--engine cycles|eevee] [--samples 32] [--percent 100] [--step 1]
    [--camera <slug>] [--audio <file>] [--codec hevc|h264] [--crf 8]
    [--compress none|zstd|gzip] [--blender <path>] [--skip-blender-audit]
    [--stage-r2 [--expires ${DEFAULT_PRESIGN_EXPIRES_SEC}] [--bucket ${DEFAULT_R2_BUCKET}] [--account-id <id>]]

  pack-render-bundle.mjs --verify-output <output.mp4> --spec <render-spec.json> [--expected-sha256 <hex>]`);
		return;
	}

	const verifyFile = argValue(args, "--verify-output");
	if (verifyFile) {
		const specPath = argValue(args, "--spec");
		if (!specPath) throw new Error("--verify-output requires --spec <render-spec.json>");
		const spec = JSON.parse(fs.readFileSync(path.resolve(specPath), "utf8"));
		const res = verifyRenderedOutput({
			filePath: verifyFile,
			spec,
			expectedSha256: argValue(args, "--expected-sha256"),
		});
		console.log(JSON.stringify(res, null, 2));
		if (!res.ok) process.exit(1);
		return;
	}

	const reelDir = argValue(args, "--reel");
	if (!reelDir) throw new Error("--reel <dir> is required");

	const packed = packRenderBundle({
		reelDir,
		outPath: argValue(args, "--out"),
		jobId: argValue(args, "--job-id"),
		engine: argValue(args, "--engine") || "cycles",
		samples: argValue(args, "--samples") ? Number(argValue(args, "--samples")) : 32,
		percent: argValue(args, "--percent") ? Number(argValue(args, "--percent")) : 100,
		step: argValue(args, "--step") ? Number(argValue(args, "--step")) : 1,
		camera: argValue(args, "--camera"),
		audio: argValue(args, "--audio"),
		codec: argValue(args, "--codec") || "hevc",
		crf: argValue(args, "--crf") ? Number(argValue(args, "--crf")) : null,
		compress: argValue(args, "--compress") || "none",
		blenderBin: argValue(args, "--blender"),
		skipBlenderAudit: args.includes("--skip-blender-audit"),
	});

	if (!args.includes("--stage-r2")) {
		console.log(JSON.stringify(packed, null, 2));
		return;
	}

	const accountId = argValue(args, "--account-id") || process.env.PINE_R2_ACCOUNT_ID || DEFAULT_R2_ACCOUNT_ID;
	const bucket = argValue(args, "--bucket") || process.env.PINE_R2_BUCKET || DEFAULT_R2_BUCKET;
	const expiresSec = argValue(args, "--expires") ? Number(argValue(args, "--expires")) : DEFAULT_PRESIGN_EXPIRES_SEC;
	const creds = loadR2S3Credentials(process.env);
	if (!creds) {
		throw new Error("--stage-r2 requires R2_ACCESS_KEY_ID and R2_SECRET_ACCESS_KEY in env or ~/.config/pine-social/.env");
	}

	const jobPrefix = `jobs/${packed.jobId}/`;
	const bundleKey = `${jobPrefix}${packed.bundleFilename}`;
	const outputKey = `${jobPrefix}output.mp4`;

	// Prefer IPv4 `curl -4` against a presigned PUT URL for staging bundles up to 4.5 GiB:
	// avoids slow IPv6 paths and wrangler's 290 MiB / 300 s single-request caps.
	const CURL_PUT_MAX_BYTES = 4.5 * 1024 * 1024 * 1024;
	if (packed.bytes <= CURL_PUT_MAX_BYTES) {
		const bundlePut = presignS3Url({
			method: "PUT",
			key: bundleKey,
			accountId,
			bucket,
			expiresSec: Math.max(1800, expiresSec),
			accessKeyId: creds.accessKeyId,
			secretAccessKey: creds.secretAccessKey,
		});
		execFileSync("curl", ["-4", "-fsSL", "-H", "Expect:", "-X", "PUT", "-T", packed.bundlePath, bundlePut.url], {
			stdio: ["ignore", "pipe", "pipe"],
			timeout: 1_800_000,
		});
	} else {
		await uploadFileToR2({
			filePath: packed.bundlePath,
			key: bundleKey,
			accountId,
			bucket,
			cacheControl: "no-store",
			forceS3: true,
		});
	}

	const bundleGet = presignS3Url({
		method: "GET",
		key: bundleKey,
		accountId,
		bucket,
		expiresSec,
		accessKeyId: creds.accessKeyId,
		secretAccessKey: creds.secretAccessKey,
	});
	const outputPut = presignS3Url({
		method: "PUT",
		key: outputKey,
		accountId,
		bucket,
		expiresSec,
		accessKeyId: creds.accessKeyId,
		secretAccessKey: creds.secretAccessKey,
	});
	const outputGet = presignS3Url({
		method: "GET",
		key: outputKey,
		accountId,
		bucket,
		expiresSec,
		accessKeyId: creds.accessKeyId,
		secretAccessKey: creds.secretAccessKey,
	});

	const delegateTask = buildDelegateTask({
		jobId: packed.jobId,
		bundleFilename: packed.bundleFilename,
		bundleGetUrl: bundleGet.url,
		outputPutUrl: outputPut.url,
		renderSpec: packed.renderSpec,
	});

	console.log(
		JSON.stringify(
			{
				...packed,
				r2: {
					bucket,
					jobPrefix,
					bundleKey,
					outputKey,
					expiresSec,
					expiresAt: bundleGet.expiresAt,
					bundleGetUrl: bundleGet.url,
					outputPutUrl: outputPut.url,
					outputGetUrl: outputGet.url,
				},
				delegateTask,
			},
			null,
			2,
		),
	);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
	runCli().catch((err) => {
		console.error(err?.message || err);
		process.exit(1);
	});
}
