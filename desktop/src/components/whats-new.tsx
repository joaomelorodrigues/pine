import { cn } from "cn";
import { ArrowUpRightIcon, ChevronRightIcon, FilmIcon, SparklesIcon, XIcon } from "lucide-react";
import { type ReactNode, useCallback, useEffect, useRef, useState } from "react";
import { api, bytesOf, type ReleaseHighlight, type ReleaseSummary, type ReleaseTimeline } from "@/api";
import { bridge } from "@/bridge";
import { store, useModel } from "@/model";
import { plural } from "@/text";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardAction, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Item, ItemActions, ItemContent, ItemGroup, ItemTitle } from "@/components/ui/item";
import { Select, SelectContent, SelectGroup, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Skeleton } from "@/components/ui/skeleton";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { WhatsNewTimeline } from "./whats-new-timeline.tsx";

const DISMISSED_KEY = "pine.whatsNew.dismissed";
const TILE = "h-full transition-colors";
// Share the first-load grid with the common release: one lead, two smaller tiles and the compact row.
const GRID = "grid-cols-2 @3xl/notab:grid-cols-3";
const LEAD = "@lg/notab:flex-row @lg/notab:items-stretch @3xl/notab:flex-col";
const MEDIA = "@lg/notab:w-1/2 @lg/notab:border-r @lg/notab:border-b-0 @3xl/notab:w-full @3xl/notab:border-r-0 @3xl/notab:border-b";

interface ResolvedMedia { src: string; stillSrc?: string; isVideo: boolean }
type MediaResolver = (url: string) => string | Promise<ResolvedMedia | null>;

let cachedReleases: ReleaseSummary[] | undefined;
let releasesRequest: Promise<ReleaseSummary[]> | undefined;
let cachedTimeline: ReleaseTimeline | null | undefined;
let timelineRequest: Promise<ReleaseTimeline | null> | undefined;
const enrichedTags = new Map<string, string>();
const highlightSig = (r: ReleaseSummary) => r.highlights.map((h) => h.imageUrl).join("\n");
// A release can show five 20 MB videos. Keep a small cache across visits, but never revoke a
// URL still in use by another tile (including a poster shown while its video loads).
const MEDIA_BUDGET = 32 * 1024 * 1024;
const mediaCache = new Map<string, ResolvedMedia & { size: number }>();
const mediaRequests = new Map<string, Promise<ResolvedMedia | null>>();
const mediaUsers = new Map<string, number>();
let mediaBytes = 0;

function trimMedia() {
	for (const [url, media] of mediaCache) {
		if (mediaBytes <= MEDIA_BUDGET) break;
		if (mediaUsers.has(url)) continue;
		mediaCache.delete(url);
		mediaBytes -= media.size;
		URL.revokeObjectURL(media.src);
		if (media.stillSrc) URL.revokeObjectURL(media.stillSrc);
	}
}

/** Freeze frame 0 of an animated GIF so tiles stay calm at rest and animate only on hover/focus. */
async function extractStillFrame(blob: Blob): Promise<{ url: string; size: number } | undefined> {
	if (typeof createImageBitmap !== "function" || typeof document === "undefined") return undefined;
	let bitmap: ImageBitmap | undefined;
	try {
		bitmap = await createImageBitmap(blob);
		const canvas = document.createElement("canvas");
		canvas.width = bitmap.width;
		canvas.height = bitmap.height;
		const ctx = canvas.getContext("2d");
		if (!ctx) return undefined;
		ctx.drawImage(bitmap, 0, 0);
		const still = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, "image/webp", 0.9));
		if (!still) return undefined;
		return { url: URL.createObjectURL(still), size: still.size };
	} catch {
		return undefined;
	} finally {
		bitmap?.close();
	}
}

const readDismissed = () => { try { return localStorage.getItem(DISMISSED_KEY); } catch { return null; } };
const writeDismissed = (tag: string | null) => { try { tag ? localStorage.setItem(DISMISSED_KEY, tag) : localStorage.removeItem(DISMISSED_KEY); } catch { /* ignore */ } };

async function defaultResolveMedia(url: string): Promise<ResolvedMedia | null> {
	const cached = mediaCache.get(url);
	if (cached) return cached;
	const running = mediaRequests.get(url);
	if (running) return running;
	const task = api.releaseMedia(url)
		.then(async (pic) => {
			if (!pic?.base64 || !pic?.mime) return null;
			const blob = new Blob([bytesOf(pic.base64)], { type: pic.mime });
			const still = pic.mime === "image/gif" ? await extractStillFrame(blob) : undefined;
			const entry = {
				src: URL.createObjectURL(blob),
				...(still ? { stillSrc: still.url } : {}),
				size: blob.size + (still?.size ?? 0),
				isVideo: pic.mime.startsWith("video/"),
			};
			mediaCache.set(url, entry);
			mediaBytes += entry.size;
			trimMedia();
			return entry;
		})
		.catch(() => null)
		.finally(() => void mediaRequests.delete(url));
	mediaRequests.set(url, task);
	return task;
}

function formatReleaseDate(iso: string): string | undefined {
	const ts = Date.parse(iso);
	if (!Number.isFinite(ts)) return undefined;
	const days = Math.floor((Date.now() - ts) / 86_400_000);
	if (days <= 0) return "Today";
	if (days === 1) return "Yesterday";
	return days < 14 ? `${days}d ago` : new Date(ts).toLocaleDateString(undefined, { month: "short", day: "numeric" });
}

function formatReleaseMeta(release: ReleaseSummary): string {
	return [
		formatReleaseDate(release.publishedAt),
		release.totalChanges ? plural(release.totalChanges, "change") : undefined,
	].filter(Boolean).join(" · ");
}

function HighlightMedia({ url, fallbackUrl, alt, playing, resolveImage, className }: { url: string; fallbackUrl?: string; alt: string; playing: boolean; resolveImage: MediaResolver; className?: string }) {
	const videoRef = useRef<HTMLVideoElement | null>(null);
	const [state, setState] = useState<{ url: string; media: ResolvedMedia | null; loading: boolean }>(() => {
		const hit = mediaCache.get(url) ?? null;
		return { url, media: hit, loading: !hit };
	});

	useEffect(() => {
		let cancelled = false;
		const res = resolveImage(url);
		if (typeof res === "string") return setState({ url, media: { src: res, isVideo: false }, loading: false });
		const sources = fallbackUrl ? [url, fallbackUrl] : [url];
		for (const key of sources) mediaUsers.set(key, (mediaUsers.get(key) ?? 0) + 1);
		setState((prev) => (prev.url === url && prev.media ? prev : { url, media: null, loading: true }));
		void res.catch(() => null).then((media) => !cancelled && setState({ url, media, loading: false }));
		return () => {
			cancelled = true;
			for (const key of sources) {
				const remaining = mediaUsers.get(key)! - 1;
				if (remaining) mediaUsers.set(key, remaining);
				else mediaUsers.delete(key);
			}
			// During a version switch a replacement tile can reuse this tile's poster in the same commit.
			queueMicrotask(trimMedia);
		};
	}, [url, fallbackUrl, resolveImage]);

	const resolved = state.url === url ? state.media : null;
	const fallback = !resolved && fallbackUrl ? (mediaCache.get(fallbackUrl) ?? null) : null;
	const media = resolved ?? fallback;
	const loading = !media && (state.url === url ? state.loading : true);

	useEffect(() => {
		const v = videoRef.current;
		if (!v || !media?.isVideo) return;
		if (playing) void v.play().catch(() => {});
		else v.pause();
	}, [playing, media?.src, media?.isVideo]);

	if (loading) return <Skeleton className={cn("aspect-video w-full rounded-none", className)} />;
	if (!media) return <div className={cn("flex aspect-video w-full items-center justify-center bg-muted/60 text-muted-foreground", className)}><FilmIcon className="size-5 shrink-0 opacity-60" /></div>;
	if (media.isVideo) {
		return <video ref={videoRef} src={media.src} muted loop playsInline preload="auto" aria-label={alt} className={cn("aspect-video w-full bg-muted/40 object-cover", className)} />;
	}
	return <img src={playing ? media.src : (media.stillSrc ?? media.src)} alt={alt} loading="lazy" className={cn("aspect-video w-full bg-muted/40 object-cover", className)} />;
}

function TileButton({ onClick, className, children }: { onClick: () => void; className?: string; children: (playing: boolean) => ReactNode }) {
	const [playing, setPlaying] = useState(false);
	return (
		<button
			type="button"
			onClick={onClick}
			onMouseEnter={() => setPlaying(true)}
			onMouseLeave={() => setPlaying(false)}
			onFocus={() => setPlaying(true)}
			onBlur={() => setPlaying(false)}
			className={cn("group/tile min-w-0 cursor-pointer rounded-xl text-left outline-none focus-visible:ring-1 focus-visible:ring-ring", className)}
		>
			{children(playing)}
		</button>
	);
}

function CompactTile({ item, onClick, resolveImage, className }: { item: ReleaseHighlight; onClick: () => void; resolveImage: MediaResolver; className?: string }) {
	return (
		<TileButton onClick={onClick} className={className}>
			{(playing) => (
				<Card size="sm" className={cn(TILE, "flex-row items-center gap-2.5 p-2")}>
					<div className="w-20 shrink-0 overflow-hidden rounded-md border border-border/60">
						<HighlightMedia url={item.videoUrl ?? item.imageUrl} fallbackUrl={item.videoUrl ? item.imageUrl : undefined} alt={item.title} playing={playing} resolveImage={resolveImage} />
					</div>
					<div className="flex min-w-0 flex-1 flex-col gap-0.5">
						<div className="flex items-center justify-between gap-1.5">
							<span className="truncate text-xs font-medium text-foreground">{item.title}</span>
							{item.prNumber ? <code className="shrink-0 font-mono text-xs text-muted-foreground">#{item.prNumber}</code> : null}
						</div>
						{item.description ? <span className="truncate text-xs text-muted-foreground">{item.description}</span> : null}
					</div>
				</Card>
			)}
		</TileButton>
	);
}

export interface WhatsNewViewProps {
	release: ReleaseSummary | null;
	/** Available releases (newest first); when 2+ are present with `onSelectTag`, renders a version Select in the header. */
	releases?: ReleaseSummary[];
	onSelectTag?: (tag: string) => void;
	timeline?: ReleaseTimeline | null;
	defaultView?: "highlights" | "timeline";
	loading?: boolean;
	dismissed?: boolean;
	onDismiss?: () => void;
	onRestore?: () => void;
	onOpenUrl?: (url: string) => void;
	resolveImage?: MediaResolver;
}

/** Responsive Bento What's new section: borderless on background, hover-only video playback, stock shadcn primitives. */
export function WhatsNewView({ release, releases, onSelectTag, timeline, defaultView = "highlights", loading = false, dismissed = false, onDismiss, onRestore, onOpenUrl, resolveImage = defaultResolveMedia }: WhatsNewViewProps) {
	const openUrl = useCallback((url: string) => (onOpenUrl ? onOpenUrl(url) : void bridge.open(url)), [onOpenUrl]);
	const [view, setView] = useState<"highlights" | "timeline">(defaultView);

	if (loading) {
		return (
			<div data-slot="whats-new-skeleton" className="flex w-full max-w-4xl flex-col gap-3" aria-busy="true" aria-label="Loading release highlights">
				<div className="flex items-center justify-between gap-2">
					<div className="flex items-center gap-2"><Skeleton className="h-4 w-20 bg-accent" /><Skeleton className="h-7 w-20 bg-accent" /></div>
					<Skeleton className="size-6 bg-accent" />
				</div>
				<div className={cn("grid gap-2 @lg/notab:gap-3", GRID)}>
					<Card size="sm" className={cn("col-span-2 gap-0 py-0 @3xl/notab:row-span-2", LEAD)}>
						<div className={cn("shrink-0 border-b border-transparent", MEDIA)}><Skeleton className="aspect-video w-full rounded-none" /></div>
						<div className="flex min-w-0 flex-1 flex-col gap-1 p-3 @lg/notab:p-4 @3xl/notab:p-3.5">
							<Skeleton className="h-5 w-48 max-w-full" />
							<Skeleton className="h-4 w-72 max-w-full" />
							<Skeleton className="h-3 w-1/2 @3xl/notab:hidden" />
						</div>
					</Card>
					{[0, 1].map((i) => (
						<Card key={i} size="sm" className="gap-0 py-0">
							<Skeleton className="aspect-video w-full rounded-none border-b border-transparent" />
							<div className="px-2.5 py-2 @lg/notab:px-3 @lg/notab:py-2.5"><Skeleton className="h-4 w-3/4 @sm/notab:h-5" /></div>
						</Card>
					))}
				</div>
				<div className="grid grid-cols-1 gap-3 @lg/notab:grid-cols-2 @3xl/notab:grid-cols-3">
					{["", "hidden @lg/notab:flex", "hidden @3xl/notab:flex"].map((visibility) => (
						<Card key={visibility} size="sm" className={cn("h-9 justify-center gap-1 px-3 @lg/notab:h-16", visibility)}>
							<Skeleton className="h-4 w-1/2" />
							<Skeleton className="hidden h-4 w-3/4 @lg/notab:block" />
						</Card>
					))}
				</div>
			</div>
		);
	}
	if (!release) return null;
	if (dismissed) {
		return (
			<div data-slot="whats-new-dismissed" className="flex w-full max-w-4xl justify-center">
				<Button variant="ghost" size="sm" className="text-muted-foreground" onClick={onRestore}>
					<SparklesIcon data-icon="inline-start" />What&apos;s new in {release.tag}
				</Button>
			</div>
		);
	}

	const highlights = release.highlights;
	if (!highlights.length && !release.changes.length && !timeline) return null;

	const activeView = timeline ? view : "highlights";
	const versions = releases && releases.length > 1 && onSelectTag ? releases : undefined;
	const versionItems = versions?.map((r) => ({ value: r.tag, label: r.tag }));
	const meta = formatReleaseMeta(release);

	const [hero, ...rest] = highlights;
	const medium = rest.slice(0, 2);
	const compact = highlights.slice(3, 5);
	const hasBottomRow = compact.length > 0;
	const remaining = (visible: number) => release.totalChanges > visible ? `+ ${plural(release.totalChanges - visible, "more change")}` : `Release ${release.tag}`;

	return (
		<section data-slot="whats-new" aria-label={`What's new in Pine ${release.tag}`} className="flex w-full max-w-4xl flex-col gap-3">
			<div className="flex flex-wrap items-center justify-between gap-3">
				<div className="flex min-w-0 flex-wrap items-center gap-2">
					<span className="font-medium text-foreground">What&apos;s new</span>
					{versions && versionItems ? (
						<Select items={versionItems} value={release.tag} onValueChange={(v) => v && v !== release.tag && onSelectTag?.(String(v))}>
							<SelectTrigger size="sm" aria-label="Release version" data-slot="whats-new-version">
								<SelectValue>
									{(value: string | null) => <code className="font-mono">{value ?? release.tag}</code>}
								</SelectValue>
							</SelectTrigger>
							<SelectContent alignItemWithTrigger={false} align="start" className="w-auto min-w-64 max-w-(--available-width)">
								<SelectGroup>
									{versions.map((r, idx) => {
										const itemMeta = formatReleaseMeta(r);
										return (
											<SelectItem key={r.tag} value={r.tag}>
												<span className="flex w-full min-w-0 items-center justify-between gap-4">
													<span className="flex items-center gap-2">
														<code className="font-mono">{r.tag}</code>
														{idx === 0 ? <Badge variant="secondary">Latest</Badge> : null}
													</span>
													{itemMeta ? <span className="truncate text-xs text-muted-foreground tabular-nums">{itemMeta}</span> : null}
												</span>
											</SelectItem>
										);
									})}
								</SelectGroup>
							</SelectContent>
						</Select>
					) : (
						<Badge variant="secondary"><code className="font-mono">{release.tag}</code></Badge>
					)}
					{meta ? <span className="hidden text-xs text-muted-foreground @sm/notab:inline">{meta}</span> : null}
				</div>
				{timeline || !hasBottomRow || onDismiss ? (
					<div className="flex shrink-0 items-center gap-1.5">
						{timeline ? (
							<ToggleGroup
								variant="outline"
								size="sm"
								spacing={0}
								aria-label="What's new view"
								value={[activeView]}
								onValueChange={(next) => {
									const picked = next[0];
									if (picked === "highlights" || picked === "timeline") setView(picked);
								}}
							>
								<ToggleGroupItem value="highlights">Highlights</ToggleGroupItem>
								<ToggleGroupItem value="timeline">Timeline</ToggleGroupItem>
							</ToggleGroup>
						) : null}
						{activeView === "highlights" && !hasBottomRow ? (
							<Button variant="ghost" size="sm" className="hidden @lg/notab:inline-flex" onClick={() => openUrl(release.url)}>
								Changelog<ArrowUpRightIcon data-icon="inline-end" />
							</Button>
						) : null}
						{onDismiss ? (
							<Button variant="ghost" size="icon-xs" aria-label="Dismiss What's new" onClick={onDismiss}>
								<XIcon />
							</Button>
						) : null}
					</div>
				) : null}
			</div>

			{activeView === "timeline" && timeline ? (
				<WhatsNewTimeline
					timeline={timeline}
					selectedTag={release.tag}
					selectedPublishedAt={release.publishedAt}
					onOpenUrl={openUrl}
				/>
			) : hero ? (
				<div className="flex flex-col gap-2 @lg/notab:gap-3">
					<div className={cn("grid gap-2 @lg/notab:gap-3", highlights.length === 1 ? "grid-cols-1" : highlights.length === 2 ? "grid-cols-1 @sm/notab:grid-cols-2" : GRID)}>
						<TileButton key={hero.imageUrl} onClick={() => openUrl(hero.prUrl)} className={cn(highlights.length >= 3 && "col-span-2 @3xl/notab:row-span-2")}>
							{(playing) => (
								<Card size="sm" className={cn(TILE, "gap-0 py-0", highlights.length === 1 ? "@lg/notab:flex-row @lg/notab:items-stretch" : highlights.length >= 3 && LEAD)}>
									<div className={cn("shrink-0 overflow-hidden border-b border-border/60", highlights.length === 1 && "@lg/notab:w-1/2 @lg/notab:border-r @lg/notab:border-b-0", highlights.length >= 3 && MEDIA)}>
										<HighlightMedia url={hero.videoUrl ?? hero.imageUrl} fallbackUrl={hero.videoUrl ? hero.imageUrl : undefined} alt={hero.title} playing={playing} resolveImage={resolveImage} />
									</div>
									<div className={cn("flex min-w-0 flex-1 flex-col justify-between gap-2 p-3", highlights.length >= 3 && "@lg/notab:p-4 @3xl/notab:p-3.5")}>
										<CardHeader className="p-0">
											<CardTitle className="truncate">{hero.title}</CardTitle>
											{hero.description ? <CardDescription className="line-clamp-2 text-xs @3xl/notab:line-clamp-1">{hero.description}</CardDescription> : null}
											<CardAction className="flex items-center gap-1.5">
												{highlights.length >= 3 ? <Badge variant="secondary" className="hidden @3xl/notab:inline-flex">Featured</Badge> : null}
												{hero.prNumber ? <Badge variant="secondary"><code className="font-mono text-muted-foreground">#{hero.prNumber}</code></Badge> : null}
											</CardAction>
										</CardHeader>
									</div>
								</Card>
							)}
						</TileButton>

						{medium.map((item) => (
							<TileButton key={item.imageUrl} onClick={() => openUrl(item.prUrl)}>
								{(playing) => (
									<Card size="sm" className={cn(TILE, "gap-0 py-0")}>
										<div className="overflow-hidden border-b border-border/60">
											<HighlightMedia url={item.videoUrl ?? item.imageUrl} fallbackUrl={item.videoUrl ? item.imageUrl : undefined} alt={item.title} playing={playing} resolveImage={resolveImage} />
										</div>
										<div className="flex items-center justify-between gap-2 px-2.5 py-2 @lg/notab:px-3 @lg/notab:py-2.5">
											<span className="truncate text-xs font-medium text-foreground">{item.title}</span>
											{item.prNumber ? <Badge variant="secondary" className="hidden @sm/notab:inline-flex"><code className="font-mono text-muted-foreground">#{item.prNumber}</code></Badge> : null}
										</div>
									</Card>
								)}
							</TileButton>
						))}
					</div>

					{hasBottomRow ? (
						<div className={cn("hidden gap-3 @lg/notab:grid", compact.length === 1 ? "grid-cols-2" : "@lg/notab:grid-cols-2 @3xl/notab:grid-cols-3")}>
							{compact.map((item, idx) => (
								<CompactTile
									key={item.imageUrl}
									item={item}
									onClick={() => openUrl(item.prUrl)}
									resolveImage={resolveImage}
									className={cn(compact.length === 2 && idx === 1 && "@lg/notab:hidden @3xl/notab:block")}
								/>
							))}
							<button
								type="button"
								onClick={() => openUrl(release.url)}
								className="group/tile min-w-0 cursor-pointer rounded-xl text-left outline-none focus-visible:ring-1 focus-visible:ring-ring"
							>
								<Card size="sm" className={cn(TILE, "flex-row items-center justify-between gap-2.5 px-3 py-2")}>
									<div className="flex min-w-0 flex-col gap-0.5">
										<span className="truncate text-xs font-medium text-foreground">Full changelog</span>
										<span className="truncate text-xs text-muted-foreground">
											<span className="@3xl/notab:hidden">{remaining(4)}</span>
											<span className="hidden @3xl/notab:inline">{remaining(3 + compact.length)}</span>
										</span>
									</div>
									<ArrowUpRightIcon className="size-4 shrink-0 text-muted-foreground" />
								</Card>
							</button>
						</div>
					) : null}

					<ItemGroup className="gap-1.5 @lg/notab:hidden">
						<Item variant="outline" size="xs" className="bg-card" render={<button type="button" onClick={() => openUrl(release.url)} />}>
							<ItemContent>
								<ItemTitle className="text-xs">
									Full changelog{release.totalChanges ? ` · ${plural(release.totalChanges, "change")}` : ""}
								</ItemTitle>
							</ItemContent>
							<ItemActions><ArrowUpRightIcon className="size-3.5 shrink-0 text-muted-foreground" /></ItemActions>
						</Item>
					</ItemGroup>
				</div>
			) : (
				<ItemGroup className="gap-1.5">
					{release.changes.slice(0, 5).map((c, idx) => (
						<Item key={c.prNumber ? `pr-${c.prNumber}` : `${idx}-${c.text}`} variant="outline" size="xs" className="bg-card" render={<button type="button" onClick={() => openUrl(c.prUrl ?? release.url)} />}>
							{c.kind ? <Badge variant="secondary"><code className="font-mono text-muted-foreground">{c.kind}</code></Badge> : null}
							<ItemContent className="min-w-0">
								<ItemTitle className="line-clamp-none w-full text-left wrap-anywhere">{c.text}</ItemTitle>
							</ItemContent>
							<ItemActions>
								{c.prNumber ? <code className="font-mono text-xs text-muted-foreground">#{c.prNumber}</code> : null}
								<ChevronRightIcon className="size-3.5 shrink-0 text-muted-foreground" />
							</ItemActions>
						</Item>
					))}
					<Item variant="outline" size="xs" className="bg-card @lg/notab:hidden" render={<button type="button" onClick={() => openUrl(release.url)} />}>
						<ItemContent><ItemTitle className="text-xs">Full changelog</ItemTitle></ItemContent>
						<ItemActions><ArrowUpRightIcon className="size-3.5 shrink-0 text-muted-foreground" /></ItemActions>
					</Item>
				</ItemGroup>
			)}
		</section>
	);
}

/** Connected What's new section for <NoTab />: shows cached releases immediately, refreshes from the daemon (30 min TTL) on mount, and persists per-latest dismissal. */
export function WhatsNew() {
	const ready = useModel(store).service.status === "ready";
	const [releases, setReleases] = useState<ReleaseSummary[] | undefined>(() => cachedReleases);
	const [timeline, setTimeline] = useState<ReleaseTimeline | null | undefined>(() => cachedTimeline);
	const [selectedTag, setSelectedTag] = useState<string | null>(null);
	const [dismissedTag, setDismissedTag] = useState<string | null>(() => readDismissed());

	useEffect(() => {
		if (!ready) return;
		let cancelled = false;
		releasesRequest ??= api.releases()
			.then((res) => {
				if (res.length) {
					cachedReleases = res;
					for (const r of res) {
						if (enrichedTags.get(r.tag) !== highlightSig(r)) enrichedTags.delete(r.tag);
					}
					if (res[0].highlights.length) enrichedTags.set(res[0].tag, highlightSig(res[0]));
				}
				return res;
			})
			.catch(() => cachedReleases ?? [])
			.finally(() => { releasesRequest = undefined; });
		void releasesRequest.then((res) => {
			if (!cancelled && (res.length || !cachedReleases)) setReleases(res);
		});

		timelineRequest ??= api.releaseTimeline()
			.then((res) => {
				if (res) cachedTimeline = res;
				return res;
			})
			.catch(() => cachedTimeline ?? null)
			.finally(() => { timelineRequest = undefined; });
		void timelineRequest.then((res) => {
			if (!cancelled && (res || cachedTimeline === undefined)) setTimeline(res);
		});
		return () => { cancelled = true; };
	}, [ready]);

	const handleSelectTag = useCallback((tag: string) => {
		setSelectedTag(tag);
		const target = (cachedReleases ?? releases)?.find((r) => r.tag === tag);
		if (!target?.highlights.length) return;
		const sig = highlightSig(target);
		if (enrichedTags.get(tag) === sig) return;
		enrichedTags.set(tag, sig);
		void api.releaseByTag(tag).then((enriched) => {
			if (enrichedTags.get(tag) !== sig) return;
			if (!enriched) return void enrichedTags.delete(tag);
			const merge = (list: ReleaseSummary[] | undefined) => list?.map((r) => (r.tag === tag ? enriched : r));
			cachedReleases = merge(cachedReleases);
			setReleases((prev) => merge(prev));
		});
	}, [releases]);

	const latest = releases?.[0] ?? null;
	const active = (selectedTag ? releases?.find((r) => r.tag === selectedTag) : undefined) ?? latest;

	return (
		<WhatsNewView
			release={active}
			releases={releases}
			onSelectTag={handleSelectTag}
			timeline={timeline ?? null}
			loading={releases === undefined}
			dismissed={Boolean(latest && dismissedTag === latest.tag)}
			onDismiss={() => latest && (writeDismissed(latest.tag), setDismissedTag(latest.tag))}
			onRestore={() => (writeDismissed(null), setDismissedTag(null))}
		/>
	);
}
