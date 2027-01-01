#!/usr/bin/env node
// Pure, forge-agnostic parser and trust gate for optional `<!-- pr-reel-brief ... -->`
// blocks in PR descriptions.
//
// Lets trusted maintainers/collaborators provide bounded creative hints (surface, device,
// mode, theme, audio, title, subtitle, focus) without accepting free-form instructions or
// overriding release-locked visual axes (direction, look, lighting, camera, palette).
//
// Usage (CLI):
//   node parse-pr-brief.mjs --input pr.json --trusted-authors abernier,drcmda
//   cat pr.json | node parse-pr-brief.mjs --trusted-authors abernier,drcmda

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { MODELS } from "./ensure-model.mjs";

const BRIEF_BLOCK_RE = /<!--\s*pr-reel-brief\b([\s\S]*?)-->/gi;
const LINE_RE = /^([a-z][a-z0-9_-]*)\s*:\s*(.*)$/i;
const THEME_SLUG_RE = /^[a-z0-9][a-z0-9-]{0,31}$/;

export const DEFAULT_TRUSTED_ASSOCIATIONS = Object.freeze(["OWNER", "MEMBER", "COLLABORATOR"]);

export const BANNED_DEVICES = Object.freeze(
	new Set(["samsung-odyssey-oled-g9", "dell-ultrasharp", "google-pixel-7-pro"]),
);

export const RELEASE_LOCKED_KEYS = Object.freeze(
	new Set(["direction", "look", "lighting", "camera", "palette", "backdrop"]),
);

export const ALLOWED_KEYS = Object.freeze(
	new Set(["surface", "device", "mode", "theme", "audio", "title", "subtitle", "focus"]),
);

export const MAX_LENGTHS = Object.freeze({
	title: 32,
	subtitle: 55,
	focus: 240,
});

const SURFACE_ALIASES = {
	mobile: "mobile",
	phone: "mobile",
	foldable: "mobile",
	tablet: "tablet",
	desktop: "desktop",
	laptop: "desktop",
	display: "desktop",
};

const VALID_MODES = new Set(["2d", "3d"]);
const VALID_AUDIO = new Set(["auto", "tts", "sfx", "silent"]);

const CATEGORY_TO_SURFACE = {
	phone: "mobile",
	foldable: "mobile",
	tablet: "tablet",
	laptop: "desktop",
	display: "desktop",
};

function normLogin(value) {
	if (typeof value !== "string") return null;
	const cleaned = value.trim().replace(/^@+/, "").toLowerCase();
	return cleaned || null;
}

function normAssociation(value) {
	if (typeof value !== "string") return null;
	const cleaned = value.trim().toUpperCase();
	return cleaned || null;
}

function parseTrustedAuthorsList(input) {
	if (!input) return new Set();
	const rawList = Array.isArray(input) ? input : String(input).split(",");
	const out = new Set();
	for (const item of rawList) {
		const login = normLogin(item);
		if (login) out.add(login);
	}
	return out;
}

export function extractPrAuthor(pr) {
	const raw =
		typeof pr?.author === "string"
			? pr.author
			: typeof pr?.author?.login === "string"
				? pr.author.login
				: typeof pr?.user?.login === "string"
					? pr.user.login
					: null;
	return normLogin(raw);
}

export function extractPrAssociation(pr) {
	const raw =
		typeof pr?.authorAssociation === "string"
			? pr.authorAssociation
			: typeof pr?.author_association === "string"
				? pr.author_association
				: null;
	return normAssociation(raw);
}

export function isTrustedAuthor(pr, options = {}) {
	const author = extractPrAuthor(pr);
	const authorAssociation = extractPrAssociation(pr);
	const allowAssociations = options.allowAssociations !== false;
	const trustedAuthors = parseTrustedAuthorsList(options.trustedAuthors);
	const trustedAssociations = new Set(
		(Array.isArray(options.trustedAssociations)
			? options.trustedAssociations
			: DEFAULT_TRUSTED_ASSOCIATIONS
		)
			.map(normAssociation)
			.filter(Boolean),
	);

	if (author && trustedAuthors.has(author)) {
		return { trusted: true, author, authorAssociation, matchedBy: "login" };
	}
	if (allowAssociations && authorAssociation && trustedAssociations.has(authorAssociation)) {
		return { trusted: true, author, authorAssociation, matchedBy: "association" };
	}
	return { trusted: false, author, authorAssociation, matchedBy: null };
}

/**
 * Sanitize a free-text hint field: remove control/bidi/zero-width chars, HTML tags,
 * code fences/backticks, collapse whitespace, and clamp cleanly to maxLen.
 */
export function sanitizeHintText(raw, maxLen) {
	let text = String(raw ?? "");
	// Remove ASCII control chars and invisible/bidi Unicode characters.
	// biome-ignore lint/suspicious/noControlCharactersInRegex: intentional control-char stripping for safety
	text = text.replace(/[\u0000-\u001F\u007F\u200B-\u200F\u202A-\u202E\u2060-\u206F\uFEFF]/g, " ");
	// Strip HTML/XML tags and markdown code fences/backticks.
	text = text.replace(/<[^>]*>/g, " ");
	text = text.replace(/```+/g, " ");
	text = text.replace(/`+/g, "");
	// Collapse whitespace and trim.
	text = text.replace(/\s+/g, " ").trim();
	if (!text) return { value: null, truncated: false };
	if (text.length <= maxLen) return { value: text, truncated: false };

	const slice = text.slice(0, maxLen).trim();
	const lastSpace = slice.lastIndexOf(" ");
	const clamped = lastSpace >= Math.floor(maxLen * 0.6) ? slice.slice(0, lastSpace).trim() : slice;
	return { value: clamped, truncated: true };
}

/**
 * Parse and validate the interior of a single `<!-- pr-reel-brief ... -->` block.
 * Only keys in ALLOWED_KEYS are accepted.
 */
export function parseBriefBlock(rawBlock) {
	const hints = {};
	const warnings = [];
	let explicitSurface = false;

	const lines = String(rawBlock ?? "").split(/\r?\n/);
	for (const rawLine of lines) {
		const trimmed = rawLine.trim();
		if (!trimmed || trimmed.startsWith("#")) continue;

		const match = LINE_RE.exec(trimmed);
		if (!match) {
			warnings.push("Ignored malformed line in pr-reel-brief block");
			continue;
		}

		const key = match[1].toLowerCase();
		const rawValue = match[2].trim();

		if (RELEASE_LOCKED_KEYS.has(key)) {
			warnings.push(`Ignored release-locked key "${key}" (locked per release for visual homogeneity)`);
			continue;
		}
		if (!ALLOWED_KEYS.has(key)) {
			warnings.push(`Ignored unknown key "${key}"`);
			continue;
		}
		if (!rawValue) {
			warnings.push(`Ignored empty value for "${key}"`);
			continue;
		}

		if (key === "surface") {
			const mapped = SURFACE_ALIASES[rawValue.toLowerCase()];
			if (!mapped) {
				warnings.push(`Ignored invalid surface "${rawValue}" (allowed: mobile, tablet, desktop)`);
				continue;
			}
			hints.surface = mapped;
			explicitSurface = true;
			continue;
		}

		if (key === "device") {
			const slug = rawValue.toLowerCase();
			if (BANNED_DEVICES.has(slug)) {
				warnings.push(`Ignored banned device "${slug}"`);
				continue;
			}
			if (!Object.prototype.hasOwnProperty.call(MODELS, slug)) {
				warnings.push(`Ignored unknown device "${slug}"`);
				continue;
			}
			hints.device = slug;
			continue;
		}

		if (key === "mode") {
			const mode = rawValue.toLowerCase();
			if (!VALID_MODES.has(mode)) {
				warnings.push(`Ignored invalid mode "${rawValue}" (allowed: 2d, 3d)`);
				continue;
			}
			hints.mode = mode;
			continue;
		}

		if (key === "theme") {
			const theme = rawValue.toLowerCase();
			if (!THEME_SLUG_RE.test(theme)) {
				warnings.push(`Ignored invalid theme slug "${rawValue}"`);
				continue;
			}
			hints.theme = theme;
			continue;
		}

		if (key === "audio") {
			const audio = rawValue.toLowerCase();
			if (!VALID_AUDIO.has(audio)) {
				warnings.push(`Ignored invalid audio "${rawValue}" (allowed: auto, tts, sfx, silent)`);
				continue;
			}
			hints.audio = audio;
			continue;
		}

		if (key === "title" || key === "subtitle" || key === "focus") {
			const maxLen = MAX_LENGTHS[key];
			const { value, truncated } = sanitizeHintText(rawValue, maxLen);
			if (!value) {
				warnings.push(`Ignored empty "${key}" after sanitization`);
				continue;
			}
			if (truncated) {
				warnings.push(`Clamped "${key}" to <= ${maxLen} chars`);
			}
			hints[key] = value;
		}
	}

	// Reconcile surface and device when both (or only device) are provided.
	if (hints.device) {
		const inferredSurface = CATEGORY_TO_SURFACE[MODELS[hints.device]?.category] ?? null;
		if (!explicitSurface && inferredSurface) {
			hints.surface = inferredSurface;
		} else if (explicitSurface && inferredSurface && inferredSurface !== hints.surface) {
			warnings.push(
				`Dropped device "${hints.device}" (${inferredSurface}) because it conflicts with surface "${hints.surface}"`,
			);
			delete hints.device;
		}
	}

	return { hints, warnings };
}

function extractBriefBlocks(body) {
	const text = String(body ?? "");
	const blocks = [];
	BRIEF_BLOCK_RE.lastIndex = 0;
	let match = BRIEF_BLOCK_RE.exec(text);
	while (match !== null) {
		blocks.push(match[1]);
		match = BRIEF_BLOCK_RE.exec(text);
	}
	return blocks;
}

function normalizePrList(input) {
	if (Array.isArray(input)) return input;
	if (input && typeof input === "object" && Array.isArray(input.prs)) return input.prs;
	if (input && typeof input === "object") return [input];
	return [];
}

/**
 * Parse `<!-- pr-reel-brief ... -->` blocks across a single PR, stacked-PR group,
 * or array of PRs (ordered bottom-to-top; later trusted PRs override earlier keys).
 */
export function parsePrBrief(prOrGroup, options = {}) {
	const prs = normalizePrList(prOrGroup);
	const mergedHints = {};
	const warnings = [];
	const trustedPrs = [];
	const untrustedPrs = [];
	const sources = [];
	let found = false;

	for (const pr of prs) {
		const blocks = extractBriefBlocks(pr?.body);
		if (blocks.length === 0) continue;
		found = true;

		const trust = isTrustedAuthor(pr, options);
		const prNumber = pr?.number ?? null;

		if (!trust.trusted) {
			untrustedPrs.push({
				pr: prNumber,
				author: trust.author,
				authorAssociation: trust.authorAssociation,
			});
			warnings.push(
				`Ignored pr-reel-brief on PR${prNumber != null ? ` #${prNumber}` : ""} from untrusted author (${trust.author ?? "unknown"})`,
			);
			continue;
		}

		trustedPrs.push({
			pr: prNumber,
			author: trust.author,
			authorAssociation: trust.authorAssociation,
			matchedBy: trust.matchedBy,
		});

		for (const rawBlock of blocks) {
			const parsed = parseBriefBlock(rawBlock);
			for (const w of parsed.warnings) warnings.push(w);
			const keys = Object.keys(parsed.hints);
			if (keys.length > 0) {
				// If a later block changes surface without specifying device, clear any stale device
				// from an earlier PR in the stack that no longer matches the new surface.
				if (parsed.hints.surface && !parsed.hints.device && mergedHints.device) {
					const prevSurface = CATEGORY_TO_SURFACE[MODELS[mergedHints.device]?.category] ?? null;
					if (prevSurface && prevSurface !== parsed.hints.surface) {
						delete mergedHints.device;
					}
				}
				Object.assign(mergedHints, parsed.hints);
				sources.push({ pr: prNumber, author: trust.author, keys });
			}
		}
	}

	return {
		found,
		trusted: trustedPrs.length > 0,
		hints: mergedHints,
		warnings,
		trustedPrs,
		untrustedPrs,
		sources,
	};
}

function runCli(argv) {
	let inputPath = null;
	let trustedAuthors = process.env.PR_REEL_TRUSTED_AUTHORS ?? "";
	let allowAssociations = true;

	for (let i = 0; i < argv.length; i++) {
		const arg = argv[i];
		if (arg === "--input" && argv[i + 1]) {
			inputPath = argv[++i];
		} else if (arg === "--trusted-authors" && argv[i + 1]) {
			trustedAuthors = argv[++i];
		} else if (arg === "--strict-authors") {
			allowAssociations = false;
		} else if (arg === "-h" || arg === "--help") {
			console.log(
				"Usage: node parse-pr-brief.mjs [--input <pr-or-group.json>] [--trusted-authors <a,b>] [--strict-authors]",
			);
			process.exit(0);
		}
	}

	const raw = inputPath ? fs.readFileSync(inputPath, "utf8") : fs.readFileSync(0, "utf8");
	const data = JSON.parse(raw);
	const result = parsePrBrief(data, { trustedAuthors, allowAssociations });
	process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
	runCli(process.argv.slice(2));
}
