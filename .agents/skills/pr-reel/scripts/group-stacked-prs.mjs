#!/usr/bin/env node
// Pure, forge-agnostic stacked-PR grouping for `pr-reel` triage.
//
// Chains PRs/MRs within an ordered merge batch using only standard branch refs
// (`baseRefName === prev.headRefName`, with fallbacks for GitLab/Forgejo/REST
// shapes) — zero GitHub Stacks API, zero `gh`, zero network calls.
//
// Usage (CLI):
//   node group-stacked-prs.mjs --input prs.json
//   cat prs.json | node group-stacked-prs.mjs

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const STANDALONE_RE = /<!--\s*pr-reel-standalone\s*-->/i;
const EXISTING_REEL_RE = /<!--\s*pr-reel\s*-->|\.mp4\b/i;
const EXPLICIT_SKIP_RE = /<!--\s*(?:pr-reel-skip|changelog-ignore-pr|pr-reel-retired(?:\b[^>]*)?)\s*-->/i;

function readRef(value) {
	if (typeof value === "string") {
		const trimmed = value.trim();
		return trimmed || null;
	}
	if (value && typeof value === "object" && typeof value.ref === "string") {
		const trimmed = value.ref.trim();
		return trimmed || null;
	}
	return null;
}

export function extractBaseRef(pr) {
	return (
		readRef(pr?.baseRefName) ??
		readRef(pr?.targetBranch) ??
		readRef(pr?.target_branch) ??
		readRef(pr?.base) ??
		null
	);
}

export function extractHeadRef(pr) {
	return (
		readRef(pr?.headRefName) ??
		readRef(pr?.sourceBranch) ??
		readRef(pr?.source_branch) ??
		readRef(pr?.head) ??
		null
	);
}

export function extractFiles(pr) {
	if (!Array.isArray(pr?.files)) return [];
	const out = [];
	for (const entry of pr.files) {
		const p = typeof entry === "string" ? entry : typeof entry?.path === "string" ? entry.path : null;
		if (p && p.trim()) out.push(p.trim());
	}
	return out;
}

export function extractAuthor(pr) {
	const raw =
		typeof pr?.author === "string"
			? pr.author
			: typeof pr?.author?.login === "string"
				? pr.author.login
				: typeof pr?.user?.login === "string"
					? pr.user.login
					: null;
	return raw && raw.trim() ? raw.trim() : null;
}

export function extractCommitSha(pr) {
	const raw =
		typeof pr?.commitSha === "string"
			? pr.commitSha
			: typeof pr?.mergeCommit === "string"
				? pr.mergeCommit
				: typeof pr?.mergeCommit?.oid === "string"
					? pr.mergeCommit.oid
					: typeof pr?.merge_commit_sha === "string"
						? pr.merge_commit_sha
						: null;
	return raw && raw.trim() ? raw.trim() : null;
}

export function hasStandaloneMarker(body) {
	return STANDALONE_RE.test(String(body ?? ""));
}

export function hasExistingReelMarker(body) {
	return EXISTING_REEL_RE.test(String(body ?? ""));
}

export function hasExplicitSkipMarker(body) {
	return EXPLICIT_SKIP_RE.test(String(body ?? ""));
}

/**
 * Group chronologically ordered PRs/MRs from a merge batch into singletons or
 * bottom-to-top stacks using standard `baseRefName === prev.headRefName` chaining.
 *
 * - A PR carrying `<!-- pr-reel-standalone -->` opts out of stacking (neither
 *   attaches to an earlier PR nor gets absorbed by a later PR).
 * - Output groups are ordered by their top PR's position in the input batch.
 *
 * @param {Array<Record<string, any>>} prs
 */
export function groupStackedPrs(prs) {
	if (!Array.isArray(prs) || prs.length === 0) return [];

	/** @type {Array<{ prs: any[], lastIndex: number, standalone: boolean }>} */
	const rawGroups = [];
	/** @type {Map<string, { prs: any[], lastIndex: number, standalone: boolean }>} */
	const groupByHead = new Map();

	for (let i = 0; i < prs.length; i++) {
		const pr = prs[i];
		const baseRef = extractBaseRef(pr);
		const headRef = extractHeadRef(pr);
		const standalone = hasStandaloneMarker(pr?.body);

		let group = null;
		if (!standalone && baseRef && baseRef !== headRef) {
			const parent = groupByHead.get(baseRef);
			if (parent && !parent.standalone) {
				group = parent;
				groupByHead.delete(baseRef);
				group.prs.push(pr);
				group.lastIndex = i;
			}
		}

		if (!group) {
			group = { prs: [pr], lastIndex: i, standalone };
			rawGroups.push(group);
		}

		if (!standalone && headRef) {
			groupByHead.set(headRef, group);
		}
	}

	rawGroups.sort((a, b) => a.lastIndex - b.lastIndex);

	return rawGroups.map((entry) => {
		const chain = entry.prs;
		const topPr = chain[chain.length - 1];
		const lowerPrs = chain.slice(0, -1);

		const fileSet = new Set();
		const authorSet = new Set();
		for (const pr of chain) {
			for (const f of extractFiles(pr)) fileSet.add(f);
			const author = extractAuthor(pr);
			if (author) authorSet.add(author);
		}

		const hasExistingReel = chain.some((pr) => hasExistingReelMarker(pr?.body));
		const allExplicitlySkipped = chain.every((pr) => hasExplicitSkipMarker(pr?.body));
		const topExplicitlySkipped = hasExplicitSkipMarker(topPr?.body);

		let skipReason = null;
		if (hasExistingReel) skipReason = "already-has-reel";
		else if (allExplicitlySkipped) skipReason = "explicit-skip";

		return {
			stacked: chain.length > 1,
			standalone: entry.standalone,
			topPr,
			lowerPrs,
			prs: chain,
			combinedPrs: chain.map((pr) => pr?.number).filter((n) => n != null),
			commitSha: extractCommitSha(topPr),
			files: [...fileSet],
			authors: [...authorSet],
			markers: {
				hasExistingReel,
				allExplicitlySkipped,
				topExplicitlySkipped,
			},
			skipReason,
		};
	});
}

function runCli(argv) {
	let inputPath = null;
	for (let i = 0; i < argv.length; i++) {
		if (argv[i] === "--input" && argv[i + 1]) {
			inputPath = argv[++i];
		} else if (argv[i] === "-h" || argv[i] === "--help") {
			console.log("Usage: node group-stacked-prs.mjs [--input <prs.json>]");
			process.exit(0);
		}
	}
	const raw = inputPath ? fs.readFileSync(inputPath, "utf8") : fs.readFileSync(0, "utf8");
	const prs = JSON.parse(raw);
	const groups = groupStackedPrs(prs);
	process.stdout.write(`${JSON.stringify(groups, null, 2)}\n`);
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
	runCli(process.argv.slice(2));
}
