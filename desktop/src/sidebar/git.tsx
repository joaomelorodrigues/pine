import type { GitPrBrief } from "../api.ts";

/** Accept only plain `https://github.com/...` PR links before handing them to the OS browser. */
export function safeGitHubPrUrl(url: string | undefined): string | undefined {
	if (!url || !url.startsWith("https://github.com/") || /\s/.test(url)) return undefined;
	try {
		return new URL(url).origin === "https://github.com" ? url : undefined;
	} catch {
		return undefined;
	}
}

/** Semantic text color token for a pull request's state. */
export function prTone(state: GitPrBrief["state"]): string {
	if (state === "open") return "text-add";
	if (state === "merged") return "text-merged";
	if (state === "closed") return "text-del";
	return "text-muted-foreground";
}

/** Semantic background color token for a 6px CI status dot. */
export function ciDotTone(ci: GitPrBrief["ci"]): string | undefined {
	if (ci === "pass") return "bg-add";
	if (ci === "fail") return "bg-del";
	if (ci === "pending") return "bg-warn";
	return undefined;
}

/** Semantic text color token for a CI status label. */
export function ciTextTone(ci: GitPrBrief["ci"]): string | undefined {
	if (ci === "pass") return "text-add";
	if (ci === "fail") return "text-del";
	if (ci === "pending") return "text-warn";
	return undefined;
}

/** Plain-language label for a CI check status. */
export function ciLabel(ci: NonNullable<GitPrBrief["ci"]>): string {
	if (ci === "pass") return "CI passing";
	if (ci === "fail") return "CI failing";
	return "CI pending";
}

