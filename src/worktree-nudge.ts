// Passive worktree/repo nudge detection for Agent workspace conversations.
// Pure filesystem inspection (no git subprocesses) so every tool completion check is sub-millisecond
// and read-only commands / normal chat never trigger a nudge.
import fs from "node:fs";
import path from "node:path";
import { isInside, realish } from "./security.ts";
import { expandHome } from "./util.ts";
import { readText } from "./workspace-view.ts";

/** One detected git worktree or repository candidate for an unattached conversation. */
export interface WorktreeNudgeCandidate {
	kind: "worktree" | "repo";
	/** Canonical path to the linked worktree (kind="worktree") or git repo root (kind="repo"). */
	path: string;
	/** Canonical path to the main repository checkout (same as `path` for kind="repo"). */
	repo: string;
	/** Short display label (repo directory name, or owner/repo slug once known). */
	label: string;
	/** Checked-out branch name when `kind === "worktree"`. */
	branch?: string;
	/** Pull request associated with this branch when already known from GitHub cache. */
	pr?: { number: number; state: "open" | "draft" | "merged" | "closed" };
	/** Epoch ms when this candidate was last modified in the conversation. */
	at: number;
}

/** Nudge state attached to an unattached Agent workspace conversation. */
export interface WorktreeNudge {
	candidates: WorktreeNudgeCandidate[];
}

const MAX_CANDIDATES = 5;

/** Walk upward from `startDir` looking for `.git` (file = linked worktree, dir = main checkout). */
export function findGitTop(startDir: string): { top: string; linked: boolean } | undefined {
	try {
		let cur = realish(startDir);
		while (true) {
			try {
				const st = fs.lstatSync(path.join(cur, ".git"));
				if (st.isFile()) return { top: cur, linked: true };
				if (st.isDirectory()) return { top: cur, linked: false };
			} catch {}
			const up = path.dirname(cur);
			if (up === cur) return undefined;
			cur = up;
		}
	} catch {
		return undefined;
	}
}

/** Only small, regular Git metadata files are useful for a nudge on the tool completion path. */
function gitText(dir: string, name: string): string {
	const file = readText(dir, name, 16 * 1024);
	return file?.truncated ? "" : file?.text?.trim() ?? "";
}

/** Read a linked git worktree's main repo root and branch directly from `.git` without spawning git. */
export function readLinkedWorktreeFast(top: string): { path: string; repo: string; branch?: string } | undefined {
	try {
		const m = /^gitdir:\s*(.+)$/m.exec(gitText(top, ".git"));
		if (!m) return undefined;
		const gitDir = realish(path.resolve(top, m[1].trim()));
		const commonRaw = gitText(gitDir, "commondir");
		const common = commonRaw ? realish(path.resolve(gitDir, commonRaw)) : "";
		if (path.basename(common) !== ".git") return undefined;
		const repo = realish(path.dirname(common));
		const worktreePath = realish(top);
		if (repo === worktreePath) return undefined;
		const branch = /^ref:\s*refs\/heads\/(.+)$/.exec(gitText(gitDir, "HEAD"))?.[1]?.trim();
		return { path: worktreePath, repo, ...(branch ? { branch } : {}) };
	} catch {
		return undefined;
	}
}

/** Return a nudge candidate if `targetPath` lies in a git repo or linked worktree outside `skipRoots`. */
export function detectTargetAt(targetPath: string, skipRoots: string[], now = Date.now()): WorktreeNudgeCandidate | undefined {
	try {
		const resolved = realish(path.resolve(expandHome(targetPath)));
		const skipped = (p: string) => skipRoots.some((r) => r && isInside(realish(r), p));
		if (skipped(resolved)) return undefined;
		let start = resolved;
		try {
			if (!fs.statSync(resolved).isDirectory()) start = path.dirname(resolved);
		} catch {
			start = path.dirname(resolved);
		}
		const found = findGitTop(start);
		if (!found || skipped(found.top)) return undefined;
		if (found.linked) {
			const wt = readLinkedWorktreeFast(found.top);
			if (!wt?.branch) return undefined;
			return { kind: "worktree", path: wt.path, repo: wt.repo, label: path.basename(wt.repo), branch: wt.branch, at: now };
		}
		return { kind: "repo", path: found.top, repo: found.top, label: path.basename(found.top), at: now };
	} catch {
		return undefined;
	}
}

const GIT_MUTATION_RE = /\bgit\b[\s\S]*?\b(?:worktree\s+add|commit|push|merge|rebase|cherry-pick|am|apply|checkout\s+-[bB]|switch\s+-[cC])\b/;
const GH_PR_MUTATION_RE = /\bgh\s+pr\s+(?:create|merge|edit|ready|reopen|close)\b/;
const CD_RE = /^cd\s+(?:"([^"]+)"|'([^']+)'|(\S+))/;
const GIT_C_RE = /\bgit\b[^;&|\n]*?\s-C\s+(?:"([^"]+)"|'([^']+)'|(\S+))/;
const WT_ADD_RE = /\bworktree\s+add(?:\s+(?:-(?:b|B|-reason|-orphan)\s+(?:"[^"]+"|'[^']+'|\S+)|-\S+))*\s+(?:"([^"]+)"|'([^']+)'|(\S+))/;

const cap = (m: RegExpExecArray | null) => m?.[1] ?? m?.[2] ?? m?.[3];

/** Extract existing directory paths touched by a mutating git or `gh pr` bash command; returns `[]` for read-only commands. */
export function extractBashWritePaths(command: string, cwd: string): string[] {
	if (!GIT_MUTATION_RE.test(command) && !GH_PR_MUTATION_RE.test(command)) return [];
	const raw: string[] = [];
	let cur = cwd;
	for (const seg of command.split(/\s*(?:&&|\|\||;|\n)\s*/)) {
		const s = seg.trim();
		if (!s) continue;
		const cd = cap(CD_RE.exec(s));
		if (cd && !cd.startsWith("-") && !cd.includes("$")) {
			cur = path.resolve(cur, expandHome(cd));
			continue;
		}
		if (GIT_MUTATION_RE.test(s)) {
			const cDir = cap(GIT_C_RE.exec(s));
			const repoDir = cDir && !cDir.includes("$") ? path.resolve(cur, expandHome(cDir)) : cur;
			const wt = cap(WT_ADD_RE.exec(s));
			raw.push(wt && !wt.includes("$") ? path.resolve(repoDir, expandHome(wt)) : repoDir);
		} else if (GH_PR_MUTATION_RE.test(s)) {
			raw.push(cur);
		}
	}
	const out: string[] = [];
	for (const p of raw) {
		try {
			if (!fs.existsSync(p)) continue;
			const canon = realish(p);
			if (!out.includes(canon)) out.push(canon);
		} catch {}
	}
	return out;
}

/** Merge a candidate into a conversation's nudge list (linked worktree supersedes plain repo for the same repo). */
export function mergeCandidate(existing: WorktreeNudgeCandidate[], next: WorktreeNudgeCandidate): WorktreeNudgeCandidate[] {
	const nextPath = realish(next.path);
	const nextRepo = realish(next.repo);
	const filtered = existing.filter((c) => {
		if (realish(c.path) === nextPath) return false;
		if (next.kind === "worktree" && c.kind === "repo" && realish(c.repo) === nextRepo) return false;
		return true;
	});
	if (next.kind === "repo" && filtered.some((c) => c.kind === "worktree" && realish(c.repo) === nextRepo)) return filtered;
	return [...filtered, { ...next, path: nextPath, repo: nextRepo }]
		.sort((a, b) => (a.kind !== b.kind ? (a.kind === "worktree" ? -1 : 1) : b.at - a.at))
		.slice(0, MAX_CANDIDATES);
}
