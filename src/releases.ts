// Latest GitHub release summary and cached visual-highlight media for the 0-tab What's new section.
// Builds all external links from fixed GitHub templates and serves highlight media only from
// allowlisted GitHub and Pine R2 media hosts, verified by magic bytes.
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";

function sniffMedia(head: Buffer): string | null {
	if (head.length >= 8 && head.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return "image/png";
	if (head.length >= 3 && head[0] === 0xff && head[1] === 0xd8 && head[2] === 0xff) return "image/jpeg";
	if (head.length >= 6 && ["GIF87a", "GIF89a"].includes(head.subarray(0, 6).toString("latin1"))) return "image/gif";
	if (head.length >= 12 && head.subarray(0, 4).toString("latin1") === "RIFF" && head.subarray(8, 12).toString("latin1") === "WEBP") return "image/webp";
	if (head.length >= 12 && head.subarray(4, 8).toString("latin1") === "ftyp") return "video/mp4";
	if (head.length >= 4 && head.subarray(0, 4).equals(Buffer.from([0x1a, 0x45, 0xdf, 0xa3]))) return "video/webm";
	return null;
}

export const RELEASES_PAGE = "https://github.com/pmndre/pine/releases";
export const LATEST_RELEASE_API = "https://api.github.com/repos/pmndre/pine/releases/latest";
export const RELEASES_API = "https://api.github.com/repos/pmndre/pine/releases";

// Pine's public Cloudflare R2 bucket for PR reels (`DEFAULT_R2_PUBLIC_URL` in `.agents/skills/pr-reel/scripts/upload-r2.mjs`).
export const REELS_R2_HOST = "pub-d782ee841ac9486b80ecdb057ab918db.r2.dev";

export const ALLOWED_RELEASE_MEDIA_HOSTS = new Set([
	"gist.githubusercontent.com",
	"raw.githubusercontent.com",
	"user-images.githubusercontent.com",
	"objects.githubusercontent.com",
	"release-assets.githubusercontent.com",
	"github.com",
	REELS_R2_HOST,
]);

const RELEASE_CACHE_TTL_MS = 30 * 60 * 1000;
const RELEASE_CACHE_VERSION = 6;
const TIMELINE_CACHE_VERSION = 1;
const MAX_MEDIA_BYTES = 20 * 1024 * 1024;
const MAX_TIMELINE_BYTES = 256 * 1024;
const MAX_CACHED_MEDIA_FILES = 96;
const MAX_RELEASES = 15;
const MIN_RELEASES_PAGE1 = 10;
const MAX_RELEASE_PAGES = 2;
const MAX_HIGHLIGHTS = 60;
const MAX_CHANGES = 120;
const MAX_VIDEO_ENRICH = 5;
const STABLE_TAG_RE = /^v(\d{1,5}\.\d{1,5}\.\d{1,5})$/;
const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const SHA_RE = /^[0-9a-f]{7,40}$/i;

export interface TimelineSeries {
	id: string;
	name: string;
	commits: number;
	added: number;
	deleted: number;
	share: number;
	focus?: string;
	contributors?: number;
}

export interface TimelineAge {
	id: string;
	label: string;
	from: string;
	to?: string;
}

export interface TimelinePoint {
	date: string;
	shares: number[];
	commits: number;
	velocity: number;
}

export interface TimelineMilestone {
	date: string;
	label: string;
	pr?: number;
	author?: string;
	featured?: boolean;
}

export interface TimelineReleaseMark {
	tag: string;
	date: string;
}

export interface TimelineModule {
	name: string;
	added: number;
	shares: number[];
}

export interface ReleaseTimeline {
	v: 1;
	headSha: string;
	from: string;
	to: string;
	totals: {
		commits: number;
		contributors: number;
		releases: number;
		adrs: number;
		added: number;
		deleted: number;
		days: number;
	};
	series: TimelineSeries[];
	ages: TimelineAge[];
	points: TimelinePoint[];
	milestones: TimelineMilestone[];
	releases: TimelineReleaseMark[];
	modules: TimelineModule[];
}

export interface ReleaseHighlight {
	prNumber?: number;
	title: string;
	description?: string;
	imageUrl: string;
	videoUrl?: string;
	prUrl: string;
}

export interface ReleaseChange {
	text: string;
	kind?: string;
	prNumber?: number;
	prUrl?: string;
}

export interface ReleaseSummary {
	version: string;
	tag: string;
	name: string;
	publishedAt: string;
	url: string;
	timelineUrl?: string;
	highlights: ReleaseHighlight[];
	changes: ReleaseChange[];
	totalChanges: number;
}

/** Clean https URL on an allowlisted GitHub or Pine R2 media host (no credentials or custom port). */
export function isAllowedReleaseMediaUrl(raw: unknown): raw is string {
	if (typeof raw !== "string" || !raw || raw.length > 2048) return false;
	try {
		const u = new URL(raw);
		return u.protocol === "https:" && !u.username && !u.password && !u.port && ALLOWED_RELEASE_MEDIA_HOSTS.has(u.hostname.toLowerCase());
	} catch {
		return false;
	}
}

const decodeHtml = (s: string) => s.replace(/&quot;/g, '"').replace(/&#39;|&apos;/g, "'").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&");
const positiveInt = (s?: string) => { const n = Number(s); return Number.isSafeInteger(n) && n > 0 ? n : undefined; };
const prFromUrl = (raw?: string) => positiveInt(raw ? /^https:\/\/github\.com\/pmndre\/pine\/pull\/(\d{1,7})(?:[/?#]|$)/i.exec(raw.trim())?.[1] : undefined);
const prFromText = (raw: string) => positiveInt(/(?:^|\(|\s)#(\d{1,7})(?:\)|\s|$)/.exec(raw)?.[1]);

function cleanHighlightLabel(raw: string): { title: string; description?: string } {
	const text = decodeHtml(raw)
		.replace(/\s*[—–-]\s*click to watch(?:\s+hd)?\s+mp4\b/gi, "")
		.replace(/^#\d+\s+/, "")
		.replace(/\s*\(#\d+\)\s*$/, "")
		.replace(/\s+/g, " ")
		.trim();
	if (!text) return { title: "Release highlight" };
	const colon = /^([^:]{10,56}):\s+(.{6,})$/.exec(text);
	if (colon && !colon[1].startsWith("/")) return { title: colon[1].trim(), description: colon[2].trim() };
	if (text.length > 52) {
		const sep = /^(.{14,48}?)\s+(?:across|with|for|in)\s+(.{8,})$/i.exec(text);
		if (sep) return { title: sep[1].trim(), description: text };
	}
	return { title: text };
}

function extractHighlights(body: string, releaseUrl: string): ReleaseHighlight[] {
	const scope = /^###\s+Visual highlights\b[\s\S]*?(?=^##\s|(?![\s\S]))/im.exec(body)?.[0] ?? body;
	const out: ReleaseHighlight[] = [];
	const seen = new Set<string>();
	for (const [, aAttrs = "", imgAttrs = ""] of scope.matchAll(/<a\b([^>]*)>\s*<img\b([^>]*?)\/?\s*>\s*<\/a>/gi)) {
		if (out.length >= MAX_HIGHLIGHTS) break;
		const attr = (s: string, name: string) => { const m = new RegExp(`\\b${name}=(?:"([^"]*)"|'([^']*)')`, "i").exec(s); return m?.[1] ?? m?.[2] ?? ""; };
		const imageUrl = decodeHtml(attr(imgAttrs, "src").trim());
		if (!isAllowedReleaseMediaUrl(imageUrl) || seen.has(imageUrl)) continue;
		seen.add(imageUrl);
		const rawLabel = (attr(aAttrs, "title") || attr(imgAttrs, "alt")).trim();
		const prNumber = prFromUrl(decodeHtml(attr(aAttrs, "href"))) ?? prFromText(rawLabel);
		const { title, description } = cleanHighlightLabel(rawLabel);
		out.push({ ...(prNumber ? { prNumber } : {}), title, ...(description ? { description } : {}), imageUrl, prUrl: prNumber ? `https://github.com/pmndre/pine/pull/${prNumber}` : releaseUrl });
	}
	return out;
}

function extractChanges(body: string): ReleaseChange[] {
	const out: ReleaseChange[] = [];
	const seen = new Set<string>();
	for (const line of body.split("\n")) {
		if (out.length >= MAX_CHANGES) break;
		let raw = /^\s*[-*]\s+(.+)$/.exec(line)?.[1].trim() ?? "";
		if (!raw || raw.startsWith("**Full Changelog**")) continue;
		const prNumber = positiveInt(/in\s+https:\/\/github\.com\/pmndre\/pine\/pull\/(\d{1,7})\s*$/i.exec(raw)?.[1]) ?? prFromText(raw);
		raw = raw.replace(/\s+by\s+@[\w-]+\s+in\s+https:\/\/\S+\s*$/i, "").replace(/\s*\(\[#\d+\]\([^)]+\)\)\s*$/, "").replace(/\s*\(#\d+\)\s*$/, "").trim();
		const km = /^`?([a-z]+)`?(?:\([^)]+\))?!?:\s*/i.exec(raw);
		const text = (km ? raw.slice(km[0].length).trim() : raw).replace(/^./, (c) => c.toUpperCase());
		const key = prNumber ? `pr:${prNumber}` : text.toLowerCase();
		if (!text || seen.has(key)) continue;
		seen.add(key);
		out.push({ text, ...(km ? { kind: km[1].toLowerCase() } : {}), ...(prNumber ? { prNumber, prUrl: `https://github.com/pmndre/pine/pull/${prNumber}` } : {}) });
	}
	return out;
}

/** Whether a release tag is a clean stable semver tag (`vX.Y.Z`). */
export function isValidReleaseTag(raw: unknown): raw is string {
	return typeof raw === "string" && STABLE_TAG_RE.test(raw);
}

/** Parse a GitHub release JSON payload into a clean, link-sanitized ReleaseSummary. */
export function parseRelease(raw: unknown): ReleaseSummary | undefined {
	if (!raw || typeof raw !== "object") return undefined;
	const rec = raw as Record<string, unknown>;
	if (rec.draft === true || rec.prerelease === true) return undefined;
	const tag = typeof rec.tag_name === "string" ? rec.tag_name.trim() : "";
	const version = STABLE_TAG_RE.exec(tag)?.[1];
	if (!version) return undefined;
	const url = `${RELEASES_PAGE}/tag/v${version}`;
	const body = typeof rec.body === "string" ? rec.body : "";
	const highlights = extractHighlights(body, url);
	const changes = extractChanges(body);
	const byPr = new Map(changes.filter((c) => c.prNumber).map((c) => [c.prNumber!, c]));
	for (const h of highlights) {
		const match = !h.description && h.prNumber ? byPr.get(h.prNumber) : undefined;
		if (match && match.text.toLowerCase() !== h.title.toLowerCase()) h.description = match.text;
	}
	let timelineUrl: string | undefined;
	if (Array.isArray(rec.assets)) {
		for (const asset of rec.assets) {
			if (!asset || typeof asset !== "object") continue;
			const a = asset as Record<string, unknown>;
			if (a.name === "timeline.json" && isAllowedReleaseMediaUrl(a.browser_download_url)) {
				timelineUrl = a.browser_download_url;
				break;
			}
		}
	}
	return {
		version,
		tag,
		name: typeof rec.name === "string" && rec.name.trim() ? rec.name.trim() : tag,
		publishedAt: typeof rec.published_at === "string" ? rec.published_at : "",
		url,
		...(timelineUrl ? { timelineUrl } : {}),
		highlights,
		changes,
		totalChanges: Math.max(changes.length, highlights.length),
	};
}

const isPlainObject = (raw: unknown): raw is Record<string, unknown> => Boolean(raw) && typeof raw === "object" && !Array.isArray(raw);

function isIsoDate(raw: unknown): raw is string {
	if (typeof raw !== "string" || !ISO_DATE_RE.test(raw)) return false;
	const [y, m, d] = raw.split("-").map(Number);
	const dt = new Date(Date.UTC(y, m - 1, d));
	return dt.getUTCFullYear() === y && dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d;
}

const boundedString = (raw: unknown, maxLen: number): string | undefined => {
	if (typeof raw !== "string" || raw.length > maxLen) return undefined;
	const trimmed = raw.trim();
	return trimmed.length > 0 ? trimmed : undefined;
};

const nonNegInt = (raw: unknown, max = 1_000_000_000): number | undefined =>
	typeof raw === "number" && Number.isSafeInteger(raw) && raw >= 0 && raw <= max ? raw : undefined;

const posInt = (raw: unknown, max = 9_999_999): number | undefined =>
	typeof raw === "number" && Number.isSafeInteger(raw) && raw >= 1 && raw <= max ? raw : undefined;

const finitePercent = (raw: unknown): number | undefined =>
	typeof raw === "number" && Number.isFinite(raw) && raw >= 0 && raw <= 100 ? raw : undefined;

const finiteNonNeg = (raw: unknown, max = 1_000_000): number | undefined =>
	typeof raw === "number" && Number.isFinite(raw) && raw >= 0 && raw <= max ? raw : undefined;

function parseShares(raw: unknown, expectedLen: number): number[] | undefined {
	if (!Array.isArray(raw) || raw.length !== expectedLen) return undefined;
	const out: number[] = [];
	for (const item of raw) {
		const n = finitePercent(item);
		if (n === undefined) return undefined;
		out.push(n);
	}
	return out;
}

/** Strictly validate an untrusted timeline JSON payload into a clean ReleaseTimeline. */
export function parseTimeline(raw: unknown): ReleaseTimeline | undefined {
	if (!isPlainObject(raw)) return undefined;
	if (raw.v !== 1) return undefined;
	if (typeof raw.headSha !== "string" || !SHA_RE.test(raw.headSha)) return undefined;
	if (!isIsoDate(raw.from) || !isIsoDate(raw.to) || raw.from > raw.to) return undefined;

	if (!isPlainObject(raw.totals)) return undefined;
	const tCommits = nonNegInt(raw.totals.commits);
	const tContributors = nonNegInt(raw.totals.contributors, 100_000);
	const tReleases = nonNegInt(raw.totals.releases, 100_000);
	const tAdrs = nonNegInt(raw.totals.adrs, 100_000);
	const tAdded = nonNegInt(raw.totals.added);
	const tDeleted = nonNegInt(raw.totals.deleted);
	const tDays = nonNegInt(raw.totals.days, 100_000);
	if (
		tCommits === undefined ||
		tContributors === undefined ||
		tReleases === undefined ||
		tAdrs === undefined ||
		tAdded === undefined ||
		tDeleted === undefined ||
		tDays === undefined
	) {
		return undefined;
	}

	if (!Array.isArray(raw.series) || raw.series.length < 1 || raw.series.length > 8) return undefined;
	const series: TimelineSeries[] = [];
	for (const item of raw.series) {
		if (!isPlainObject(item)) return undefined;
		const id = boundedString(item.id, 64);
		const name = boundedString(item.name, 80);
		const commits = nonNegInt(item.commits);
		const added = nonNegInt(item.added);
		const deleted = nonNegInt(item.deleted);
		const share = finitePercent(item.share);
		if (!id || !name || commits === undefined || added === undefined || deleted === undefined || share === undefined) {
			return undefined;
		}
		let focus: string | undefined;
		if (item.focus !== undefined) {
			focus = boundedString(item.focus, 200);
			if (!focus) return undefined;
		}
		let contributors: number | undefined;
		if (item.contributors !== undefined) {
			contributors = posInt(item.contributors, 100_000);
			if (contributors === undefined) return undefined;
		}
		series.push({
			id,
			name,
			commits,
			added,
			deleted,
			share,
			...(focus ? { focus } : {}),
			...(contributors !== undefined ? { contributors } : {}),
		});
	}

	if (!Array.isArray(raw.ages) || raw.ages.length > 16) return undefined;
	const ages: TimelineAge[] = [];
	for (const item of raw.ages) {
		if (!isPlainObject(item)) return undefined;
		const id = boundedString(item.id, 16);
		const label = boundedString(item.label, 80);
		if (!id || !label || !isIsoDate(item.from)) return undefined;
		let to: string | undefined;
		if (item.to !== undefined) {
			if (!isIsoDate(item.to) || item.from > item.to) return undefined;
			to = item.to;
		}
		ages.push({ id, label, from: item.from, ...(to ? { to } : {}) });
	}

	if (!Array.isArray(raw.points) || raw.points.length < 1 || raw.points.length > 64) return undefined;
	const points: TimelinePoint[] = [];
	for (const item of raw.points) {
		if (!isPlainObject(item)) return undefined;
		if (!isIsoDate(item.date)) return undefined;
		const shares = parseShares(item.shares, series.length);
		const commits = nonNegInt(item.commits);
		const velocity = finiteNonNeg(item.velocity);
		if (!shares || commits === undefined || velocity === undefined) return undefined;
		points.push({ date: item.date, shares, commits, velocity });
	}

	if (!Array.isArray(raw.milestones) || raw.milestones.length > 40) return undefined;
	const milestones: TimelineMilestone[] = [];
	for (const item of raw.milestones) {
		if (!isPlainObject(item)) return undefined;
		const label = boundedString(item.label, 120);
		if (!isIsoDate(item.date) || !label) return undefined;
		let pr: number | undefined;
		if (item.pr !== undefined) {
			pr = posInt(item.pr, 9_999_999);
			if (pr === undefined) return undefined;
		}
		let author: string | undefined;
		if (item.author !== undefined) {
			author = boundedString(item.author, 80);
			if (!author) return undefined;
		}
		let featured: boolean | undefined;
		if (item.featured !== undefined) {
			if (typeof item.featured !== "boolean") return undefined;
			featured = item.featured;
		}
		milestones.push({
			date: item.date,
			label,
			...(pr !== undefined ? { pr } : {}),
			...(author ? { author } : {}),
			...(featured !== undefined ? { featured } : {}),
		});
	}

	if (!Array.isArray(raw.releases) || raw.releases.length > 500) return undefined;
	const releases: TimelineReleaseMark[] = [];
	for (const item of raw.releases) {
		if (!isPlainObject(item)) return undefined;
		if (!isValidReleaseTag(item.tag) || !isIsoDate(item.date)) return undefined;
		releases.push({ tag: item.tag, date: item.date });
	}

	if (!Array.isArray(raw.modules) || raw.modules.length > 16) return undefined;
	const modules: TimelineModule[] = [];
	for (const item of raw.modules) {
		if (!isPlainObject(item)) return undefined;
		const name = boundedString(item.name, 80);
		const added = nonNegInt(item.added);
		const shares = parseShares(item.shares, series.length);
		if (!name || added === undefined || !shares) return undefined;
		modules.push({ name, added, shares });
	}

	return {
		v: 1,
		headSha: raw.headSha,
		from: raw.from,
		to: raw.to,
		totals: {
			commits: tCommits,
			contributors: tContributors,
			releases: tReleases,
			adrs: tAdrs,
			added: tAdded,
			deleted: tDeleted,
			days: tDays,
		},
		series,
		ages,
		points,
		milestones,
		releases,
		modules,
	};
}

/** Parse a GitHub releases list payload into stable, non-empty, deduplicated releases (newest first). */
export function parseReleases(raw: unknown, limit = MAX_RELEASES): ReleaseSummary[] {
	if (!Array.isArray(raw)) return [];
	const out: ReleaseSummary[] = [];
	const seen = new Set<string>();
	for (const item of raw) {
		if (out.length >= limit) break;
		const parsed = parseRelease(item);
		if (!parsed || seen.has(parsed.tag)) continue;
		if (!parsed.highlights.length && !parsed.changes.length) continue;
		seen.add(parsed.tag);
		out.push(parsed);
	}
	return out;
}

interface DiskReleasesCache { v?: number; fetchedAt: number; releases: ReleaseSummary[]; enriched?: string[] }
interface DiskTimelineCache { v?: number; fetchedAt: number; timeline: ReleaseTimeline }
const memReleases = new Map<string, DiskReleasesCache>();
const memTimeline = new Map<string, DiskTimelineCache>();
const inFlightReleases = new Map<string, Promise<ReleaseSummary[]>>();
const inFlightTimeline = new Map<string, Promise<ReleaseTimeline | null>>();
const inFlightEnrich = new Map<string, Promise<ReleaseSummary | null>>();
const inFlightMedia = new Map<string, Promise<{ mime: string; bytes: Buffer } | undefined>>();

const writeAtomic = (file: string, data: string | Buffer) => {
	try {
		fs.mkdirSync(path.dirname(file), { recursive: true });
		const tmp = `${file}.${process.pid}.tmp`;
		fs.writeFileSync(tmp, data);
		fs.renameSync(tmp, file);
	} catch { /* best-effort cache */ }
};

async function resolveGistVideo(imageUrl: string): Promise<string | undefined> {
	const gistId = /^https:\/\/gist\.githubusercontent\.com\/[^/]+\/([0-9a-f]{16,40})\//i.exec(imageUrl)?.[1];
	if (!gistId) return undefined;
	for (let attempt = 0; attempt < 2; attempt++) {
		try {
			const res = await fetch(`https://api.github.com/gists/${gistId}`, {
				headers: { accept: "application/vnd.github+json", "user-agent": "Pine" },
				signal: AbortSignal.timeout(5_000),
			});
			if (!res.ok) {
				await res.body?.cancel().catch(() => {});
				return undefined;
			}
			const data = (await res.json()) as { files?: Record<string, { filename?: string; raw_url?: string }> };
			for (const f of Object.values(data.files ?? {})) {
				if (typeof f?.filename === "string" && /\.(?:mp4|webm)$/i.test(f.filename) && isAllowedReleaseMediaUrl(f.raw_url)) {
					return f.raw_url;
				}
			}
			return undefined;
		} catch {
			// Retry once on transient TLS/NAT64 socket reset.
		}
	}
	return undefined;
}

function readReleasesCache(cacheFile: string): DiskReleasesCache | undefined {
	let cached = memReleases.get(cacheFile);
	if (!cached) {
		try {
			const raw = JSON.parse(fs.readFileSync(cacheFile, "utf8")) as DiskReleasesCache;
			if (raw?.v === RELEASE_CACHE_VERSION && typeof raw?.fetchedAt === "number" && Array.isArray(raw?.releases)) {
				cached = raw;
				memReleases.set(cacheFile, raw);
			}
		} catch { /* absent */ }
	}
	return cached;
}

async function enrichReleaseVideos(release: ReleaseSummary): Promise<void> {
	for (const h of release.highlights.slice(0, MAX_VIDEO_ENRICH)) {
		if (h.videoUrl) continue;
		const videoUrl = await resolveGistVideo(h.imageUrl);
		if (videoUrl) h.videoUrl = videoUrl;
	}
}

export async function recentReleases(home: string, opts: { fresh?: boolean; apiUrl?: string; ttlMs?: number } = {}): Promise<ReleaseSummary[]> {
	const apiUrl = opts.apiUrl ?? RELEASES_API;
	const cacheFile = path.join(home, "cache", "releases.json");
	const cached = readReleasesCache(cacheFile);
	if (!opts.fresh && cached && Date.now() - cached.fetchedAt < (opts.ttlMs ?? RELEASE_CACHE_TTL_MS)) return cached.releases;
	const key = `${cacheFile}:${apiUrl}`;
	const running = inFlightReleases.get(key);
	if (running) return running;
	const task = (async (): Promise<ReleaseSummary[]> => {
		try {
			const collected: ReleaseSummary[] = [];
			const seen = new Set<string>();
			for (let page = 1; page <= MAX_RELEASE_PAGES; page++) {
				const sep = apiUrl.includes("?") ? "&" : "?";
				const res = await fetch(`${apiUrl}${sep}per_page=100&page=${page}`, {
					headers: { accept: "application/vnd.github+json", "user-agent": "Pine" },
					signal: AbortSignal.timeout(10_000),
				});
				if (!res.ok) {
					await res.body?.cancel().catch(() => {});
					break;
				}
				const raw = await res.json();
				if (!Array.isArray(raw) || !raw.length) break;
				for (const item of parseReleases(raw, MAX_RELEASES)) {
					if (seen.has(item.tag)) continue;
					seen.add(item.tag);
					collected.push(item);
					if (collected.length >= MAX_RELEASES) break;
				}
				if (collected.length >= MIN_RELEASES_PAGE1 || raw.length < 100) break;
			}
			if (!collected.length) return cached?.releases ?? [];
			// Carry forward previously resolved gist MP4 URLs so TTL refreshes never re-query GitHub gists.
			const prevByTag = new Map((cached?.releases ?? []).map((r) => [r.tag, r]));
			const prevEnriched = new Set(cached?.enriched ?? []);
			const nextEnriched = new Set<string>();
			for (const rel of collected) {
				const prev = prevByTag.get(rel.tag);
				if (prev) {
					const prevImages = new Set(prev.highlights.map((h) => h.imageUrl));
					const videoByImage = new Map(prev.highlights.filter((h) => h.videoUrl).map((h) => [h.imageUrl, h.videoUrl!]));
					for (const h of rel.highlights) {
						const v = videoByImage.get(h.imageUrl);
						if (v) h.videoUrl = v;
					}
					// Keep enriched only when highlights were already present and no new enrichable highlight appeared
					// (e.g. visual highlights edited into a release body after initial publish).
					const enrichable = rel.highlights.slice(0, MAX_VIDEO_ENRICH);
					if (prevEnriched.has(rel.tag) && enrichable.length > 0 && enrichable.every((h) => prevImages.has(h.imageUrl))) {
						nextEnriched.add(rel.tag);
					}
				}
			}
			const latest = collected[0];
			if (latest && latest.highlights.length > 0 && !nextEnriched.has(latest.tag)) {
				await enrichReleaseVideos(latest);
				nextEnriched.add(latest.tag);
			}
			const entry: DiskReleasesCache = { v: RELEASE_CACHE_VERSION, fetchedAt: Date.now(), releases: collected, enriched: [...nextEnriched] };
			memReleases.set(cacheFile, entry);
			writeAtomic(cacheFile, `${JSON.stringify(entry)}\n`);
			return collected;
		} catch {
			return cached?.releases ?? [];
		} finally {
			inFlightReleases.delete(key);
		}
	})();
	inFlightReleases.set(key, task);
	return task;
}

/** Return one cached release by stable tag, lazily enriching its highlight gist videos once. */
export async function releaseByTag(home: string, tag: string): Promise<ReleaseSummary | null> {
	if (!isValidReleaseTag(tag)) return null;
	const list = await recentReleases(home);
	const cacheFile = path.join(home, "cache", "releases.json");
	const cached = readReleasesCache(cacheFile);
	const target = (cached?.releases ?? list).find((r) => r.tag === tag);
	if (!target) return null;
	const enriched = new Set(cached?.enriched ?? []);
	if (enriched.has(tag) || !target.highlights.length) return target;
	const key = `${cacheFile}:${tag}`;
	const running = inFlightEnrich.get(key);
	if (running) return running;
	const task = (async (): Promise<ReleaseSummary | null> => {
		try {
			await enrichReleaseVideos(target);
			const current = readReleasesCache(cacheFile);
			if (current) {
				const tags = new Set(current.enriched ?? []);
				tags.add(tag);
				const updated: DiskReleasesCache = { ...current, enriched: [...tags] };
				memReleases.set(cacheFile, updated);
				writeAtomic(cacheFile, `${JSON.stringify(updated)}\n`);
			}
			return target;
		} catch {
			return target;
		} finally {
			inFlightEnrich.delete(key);
		}
	})();
	inFlightEnrich.set(key, task);
	return task;
}

export async function latestRelease(home: string, opts: { fresh?: boolean; apiUrl?: string; ttlMs?: number } = {}): Promise<ReleaseSummary | null> {
	if (!opts.apiUrl) {
		const list = await recentReleases(home, opts);
		return list[0] ?? null;
	}
	try {
		const res = await fetch(opts.apiUrl, { headers: { accept: "application/vnd.github+json", "user-agent": "Pine" }, signal: AbortSignal.timeout(10_000) });
		if (!res.ok) {
			await res.body?.cancel().catch(() => {});
			return null;
		}
		const parsed = parseRelease(await res.json());
		if (!parsed) return null;
		await enrichReleaseVideos(parsed);
		return parsed;
	} catch {
		return null;
	}
}

async function fetchAllowedBytes(rawUrl: string, maxBytes: number, timeoutMs: number): Promise<Buffer | undefined> {
	let current = rawUrl;
	for (let hops = 0; hops < 6; hops++) {
		if (!isAllowedReleaseMediaUrl(current)) return undefined;
		const res = await fetch(current, { redirect: "manual", headers: { "user-agent": "Pine" }, signal: AbortSignal.timeout(timeoutMs) });
		if (res.status >= 300 && res.status < 400) {
			const loc = res.headers.get("location");
			void res.body?.cancel().catch(() => {});
			if (!loc) return undefined;
			try { current = new URL(loc, current).href; } catch { return undefined; }
			continue;
		}
		if (!res.ok || !res.body || Number(res.headers.get("content-length") ?? 0) > maxBytes) { void res.body?.cancel().catch(() => {}); return undefined; }
		const chunks: Uint8Array[] = [];
		let total = 0;
		for await (const chunk of res.body as AsyncIterable<Uint8Array>) {
			// Returning from the loop cancels the stream through its iterator.
			if ((total += chunk.length) > maxBytes) return undefined;
			chunks.push(chunk);
		}
		return Buffer.concat(chunks, total);
	}
	return undefined;
}

function readTimelineCache(cacheFile: string): DiskTimelineCache | undefined {
	let cached = memTimeline.get(cacheFile);
	if (!cached) {
		try {
			const stat = fs.statSync(cacheFile);
			if (stat.size > MAX_TIMELINE_BYTES + 4096) return undefined;
			const raw = JSON.parse(fs.readFileSync(cacheFile, "utf8")) as { v?: unknown; fetchedAt?: unknown; timeline?: unknown };
			const timeline = parseTimeline(raw?.timeline);
			if (raw?.v === TIMELINE_CACHE_VERSION && typeof raw?.fetchedAt === "number" && Number.isFinite(raw.fetchedAt) && timeline) {
				cached = { v: TIMELINE_CACHE_VERSION, fetchedAt: raw.fetchedAt, timeline };
				memTimeline.set(cacheFile, cached);
			}
		} catch { /* absent or malformed */ }
	}
	return cached;
}

function readPackagedTimeline(): ReleaseTimeline | null {
	const root = path.resolve(import.meta.dirname, "..");
	// Published packages keep timeline.json beside changes.json; a local checkout may have build/timeline.json.
	for (const file of [path.join(root, "timeline.json"), path.join(root, "build", "timeline.json")]) {
		try {
			const stat = fs.statSync(file);
			if (stat.size > MAX_TIMELINE_BYTES) continue;
			const parsed = parseTimeline(JSON.parse(fs.readFileSync(file, "utf8")));
			if (parsed) return parsed;
		} catch { /* absent or invalid */ }
	}
	return null;
}

/** Return the release timeline, cached on disk with allowlisted GitHub fetch and packaged fallback (never shells out to git). */
export async function releaseTimeline(home: string, opts: { fresh?: boolean; apiUrl?: string; ttlMs?: number } = {}): Promise<ReleaseTimeline | null> {
	const cacheFile = path.join(home, "cache", "release-timeline.json");
	const cached = readTimelineCache(cacheFile);
	if (!opts.fresh && cached && Date.now() - cached.fetchedAt < (opts.ttlMs ?? RELEASE_CACHE_TTL_MS)) return cached.timeline;
	const key = `${cacheFile}:${opts.apiUrl ?? ""}`;
	const running = inFlightTimeline.get(key);
	if (running) return running;
	const task = (async (): Promise<ReleaseTimeline | null> => {
		try {
			const latest = await latestRelease(home, opts);
			if (latest?.timelineUrl && isAllowedReleaseMediaUrl(latest.timelineUrl)) {
				const bytes = await fetchAllowedBytes(latest.timelineUrl, MAX_TIMELINE_BYTES, 15_000);
				if (bytes) {
					const parsed = parseTimeline(JSON.parse(bytes.toString("utf8")));
					if (parsed) {
						const entry: DiskTimelineCache = { v: TIMELINE_CACHE_VERSION, fetchedAt: Date.now(), timeline: parsed };
						memTimeline.set(cacheFile, entry);
						writeAtomic(cacheFile, `${JSON.stringify(entry)}\n`);
						return parsed;
					}
				}
			}
			return cached?.timeline ?? readPackagedTimeline();
		} catch {
			return cached?.timeline ?? readPackagedTimeline();
		} finally {
			inFlightTimeline.delete(key);
		}
	})();
	inFlightTimeline.set(key, task);
	return task;
}

export async function releaseMedia(home: string, rawUrl: string): Promise<{ mime: string; bytes: Buffer } | undefined> {
	if (!isAllowedReleaseMediaUrl(rawUrl)) return undefined;
	const dir = path.join(home, "cache", "release-media");
	const file = path.join(dir, crypto.createHash("sha256").update(rawUrl).digest("hex"));
	const running = inFlightMedia.get(file);
	if (running) return running;
	const task = (async () => {
		try {
			// A cached video can be 20 MB. Share the read and keep it off the daemon's event loop.
			const cached = await fs.promises.readFile(file).catch(() => undefined);
			if (cached) {
				const mime = sniffMedia(cached.subarray(0, 16));
				if (mime) return { mime, bytes: cached };
			}
			const bytes = await fetchAllowedBytes(rawUrl, MAX_MEDIA_BYTES, 25_000);
			const mime = bytes ? sniffMedia(bytes.subarray(0, 16)) : null;
			if (!bytes || !mime) return undefined;
			writeAtomic(file, bytes);
			try {
				const files = fs.readdirSync(dir).map((n) => ({ p: path.join(dir, n), t: fs.statSync(path.join(dir, n)).mtimeMs })).sort((a, b) => b.t - a.t);
				for (const f of files.slice(MAX_CACHED_MEDIA_FILES)) fs.rmSync(f.p, { force: true });
			} catch { /* ignore */ }
			return { mime, bytes };
		} catch {
			return undefined;
		} finally {
			inFlightMedia.delete(file);
		}
	})();
	inFlightMedia.set(file, task);
	return task;
}

/** Control-API fallback when connected to an older daemon that predates `/releases/*` endpoints. */
export async function handleReleaseFallback(cacheHome: string, url: string): Promise<{ ok: boolean; status: number; data: unknown } | undefined> {
	let parsed: URL;
	try { parsed = new URL(url, "http://daemon"); } catch { return undefined; }
	if (parsed.pathname === "/releases/list") {
		return { ok: true, status: 200, data: { releases: await recentReleases(cacheHome, { fresh: parsed.searchParams.get("fresh") === "1" }) } };
	}
	if (parsed.pathname === "/releases/tag") {
		return { ok: true, status: 200, data: { release: await releaseByTag(cacheHome, parsed.searchParams.get("tag") ?? "") } };
	}
	if (parsed.pathname === "/releases/latest") {
		return { ok: true, status: 200, data: { release: await latestRelease(cacheHome, { fresh: parsed.searchParams.get("fresh") === "1" }) } };
	}
	if (parsed.pathname === "/releases/timeline") {
		return { ok: true, status: 200, data: { timeline: await releaseTimeline(cacheHome, { fresh: parsed.searchParams.get("fresh") === "1" }) } };
	}
	if (parsed.pathname === "/releases/media") {
		const pic = await releaseMedia(cacheHome, parsed.searchParams.get("url") ?? "");
		return pic ? { ok: true, status: 200, data: { mime: pic.mime, base64: pic.bytes.toString("base64") } } : { ok: false, status: 404, data: { error: "no such picture" } };
	}
	return undefined;
}
