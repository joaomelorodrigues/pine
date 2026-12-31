// Safe rendering for conversation shared files (inline under turns and in CodePanel > Files > Shared data).
// - Inline preview is strictly limited to magic-byte-verified raster images, video, and audio.
// - HTML, SVG, JS, and arbitrary binaries NEVER render inline (download-only with forced attachment).
import {
	AlertCircleIcon,
	CheckIcon,
	ChevronDownIcon,
	CopyIcon,
	DownloadIcon,
	FileIcon,
	FilmIcon,
	FolderCheckIcon,
	FolderOpenIcon,
	HardDriveIcon,
	ImageIcon,
	MusicIcon,
	PackageIcon,
	PlayIcon,
	SquareIcon,
	XIcon,
} from "lucide-react";
import { useMemo, useState } from "react";
import { LightboxDialog } from "@/components/image-lightbox";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Empty, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from "@/components/ui/empty";
import { ScrollArea } from "@/components/ui/scroll-area";
import type { ArtifactFolderEntry, BoardArtifactRef, ConversationArtifactMeta } from "./api.ts";

export type ArtifactPreviewKind = "image" | "video" | "audio";

const SAFE_PREVIEW_MIMES = new Map<string, ArtifactPreviewKind>([
	["image/png", "image"],
	["image/jpeg", "image"],
	["image/webp", "image"],
	["image/gif", "image"],
	["image/avif", "image"],
	["image/bmp", "image"],
	["video/mp4", "video"],
	["video/webm", "video"],
	["video/quicktime", "video"],
	["video/ogg", "video"],
	["audio/mpeg", "audio"],
	["audio/mp4", "audio"],
	["audio/ogg", "audio"],
	["audio/wav", "audio"],
	["audio/webm", "audio"],
	["audio/flac", "audio"],
	["audio/aac", "audio"],
]);

/** Safe inline preview kind for a verified MIME type (`undefined` -> download only). */
export function safeArtifactPreviewKind(mime: string | undefined): ArtifactPreviewKind | undefined {
	if (!mime) return undefined;
	const base = mime.split(";")[0]?.trim().toLowerCase();
	return base ? SAFE_PREVIEW_MIMES.get(base) : undefined;
}

export function formatArtifactBytes(bytes: number): string {
	if (!Number.isFinite(bytes) || bytes < 0) return "0 B";
	if (bytes < 1024) return `${bytes} B`;
	if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KiB`;
	if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MiB`;
	return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GiB`;
}

function ArtifactKindIcon({ kind }: { kind?: ArtifactPreviewKind }) {
	if (kind === "image") return <ImageIcon className="size-3.5 shrink-0 text-muted-foreground" />;
	if (kind === "video") return <FilmIcon className="size-3.5 shrink-0 text-muted-foreground" />;
	if (kind === "audio") return <MusicIcon className="size-3.5 shrink-0 text-muted-foreground" />;
	return <FileIcon className="size-3.5 shrink-0 text-muted-foreground" />;
}

function formatLocalDisplayPath(localPath: string): string {
	return localPath.replace(/^\/(?:Users|home)\/[^/]+(?=\/|$)/, "~");
}

function compactRevealLabel(label: string): string {
	if (/Finder/i.test(label)) return "Finder";
	if (/Explorer/i.test(label)) return "Explorer";
	return "Files";
}

function LocalArtifactCard({
	artifact,
	resolveUrl,
	onOpenPanel,
	onReveal,
	revealLabel = "Show in Finder",
	compact = false,
	panelItem = false,
}: {
	artifact: ConversationArtifactMeta;
	resolveUrl: (artifactId: string, inline: boolean, entry?: string) => string;
	onOpenPanel?: () => void;
	onReveal?: (localPath: string) => void;
	revealLabel?: string;
	compact?: boolean;
	panelItem?: boolean;
}) {
	const isFolder = artifact.kind === "folder";
	const entries = artifact.entries ?? [];
	const [expanded, setExpanded] = useState(!compact && isFolder && entries.length > 0);
	const [copied, setCopied] = useState(false);
	const [previewEntry, setPreviewEntry] = useState<ArtifactFolderEntry | null>(null);
	const [lightboxSlide, setLightboxSlide] = useState<{ src: string; alt: string } | null>(null);

	const dataAttr = panelItem ? { "data-panel-artifact-id": artifact.id } : { "data-artifact-id": artifact.id };
	const displayPath = artifact.localPath ? formatLocalDisplayPath(artifact.localPath) : undefined;

	if (artifact.missing) {
		return (
			<div
				className="rounded-lg border border-dashed border-border/70 bg-muted/15 px-3 py-2.5 text-xs text-muted-foreground"
				data-artifact-storage="local"
				data-artifact-missing="true"
				{...dataAttr}
			>
				<div className="flex items-center gap-2">
					<AlertCircleIcon className="size-3.5 shrink-0 text-muted-foreground" />
					<span className="min-w-0 flex-1 truncate font-medium line-through" title={artifact.name}>
						{artifact.name}
					</span>
					<Badge variant="outline" className="h-4 shrink-0 px-1.5 font-normal text-[10px] text-muted-foreground">
						Missing on disk
					</Badge>
				</div>
				<div className="mt-1 flex items-center gap-1.5 text-[11px] text-muted-foreground/80">
					{displayPath ? (
						<span className="min-w-0 truncate font-mono" title={artifact.localPath}>
							{displayPath}
						</span>
					) : null}
					<span className="shrink-0 tabular-nums">· {formatArtifactBytes(artifact.bytes)}</span>
				</div>
			</div>
		);
	}

	const filePreview = !isFolder ? safeArtifactPreviewKind(artifact.mediaType) : undefined;
	const fileInlineHref = filePreview ? resolveUrl(artifact.id, true) : undefined;
	const fileDownloadHref = !isFolder ? resolveUrl(artifact.id, false) : undefined;
	const totalFiles = typeof artifact.fileCount === "number" ? artifact.fileCount : entries.length;
	const remainingCount = Math.max(0, totalFiles - entries.length);
	const previewKind = previewEntry ? safeArtifactPreviewKind(previewEntry.mediaType) : undefined;
	const previewUrl = previewEntry && previewKind ? resolveUrl(artifact.id, true, previewEntry.name) : undefined;

	const copyPath = () => {
		if (!artifact.localPath) return;
		void navigator.clipboard?.writeText(artifact.localPath).then(
			() => {
				setCopied(true);
				setTimeout(() => setCopied(false), 1800);
			},
			() => {},
		);
	};

	return (
		<div
			className="overflow-hidden rounded-lg border border-border/80 bg-card/70 text-xs"
			data-artifact-storage="local"
			data-artifact-kind={artifact.kind ?? "file"}
			{...dataAttr}
		>
			{filePreview === "image" && fileInlineHref ? (
				<div className="bg-background/60 p-1.5">
					<img
						src={fileInlineHref}
						alt={artifact.name}
						loading="lazy"
						className={compact ? "mx-auto max-h-64 max-w-full rounded object-contain" : "max-h-72 max-w-full rounded object-contain"}
					/>
				</div>
			) : filePreview === "video" && fileInlineHref ? (
				<div className="bg-black/90">
					<video
						src={fileInlineHref}
						controls
						playsInline
						preload="metadata"
						className={compact ? "max-h-72 w-full object-contain" : "max-h-80 w-full object-contain"}
					/>
				</div>
			) : filePreview === "audio" && fileInlineHref ? (
				<div className="bg-background/60 px-2.5 pt-2">
					<audio src={fileInlineHref} controls preload="metadata" className="h-8 w-full" />
				</div>
			) : null}

			<div className="flex items-start gap-2.5 px-3 py-2.5">
				<div className="mt-0.5 flex size-8 shrink-0 items-center justify-center rounded-md border border-primary/30 bg-primary/10 text-primary">
					{isFolder ? <FolderCheckIcon className="size-4" /> : <ArtifactKindIcon kind={filePreview} />}
				</div>
				<div className="min-w-0 flex-1">
					<div className="flex flex-wrap items-center gap-1.5">
						<span className="truncate font-medium text-foreground" title={artifact.name}>
							{artifact.name}
						</span>
						<Badge variant="secondary" className="h-4 gap-1 px-1.5 font-normal text-[10px] text-muted-foreground">
							<HardDriveIcon className="size-2.5" />
							<span>Local</span>
						</Badge>
					</div>
					<div className="mt-0.5 flex flex-wrap items-center gap-x-1.5 gap-y-0.5 text-[11px] text-muted-foreground">
						<span className="font-medium text-foreground/85 tabular-nums">{formatArtifactBytes(artifact.bytes)}</span>
						{isFolder ? (
							<span>
								· {totalFiles} file{totalFiles === 1 ? "" : "s"}
							</span>
						) : (
							<span>· {artifact.mediaType.split(";")[0]}</span>
						)}
						{artifact.fromAgent ? <span>· {artifact.fromAgent}</span> : null}
					</div>
					{displayPath ? (
						<div className="mt-1 truncate font-mono text-[11px] text-muted-foreground/85" title={artifact.localPath}>
							{displayPath}
						</div>
					) : null}
				</div>
			</div>

			{isFolder && entries.length > 0 ? (
				<div className="border-t border-border/60 bg-muted/20">
					<button
						type="button"
						aria-expanded={expanded}
						onClick={() => setExpanded((v) => !v)}
						className="flex w-full items-center justify-between px-3 py-1.5 text-[11px] text-muted-foreground transition-colors hover:bg-muted/40 hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/50"
					>
						<span>
							Folder contents ({totalFiles} file{totalFiles === 1 ? "" : "s"})
						</span>
						<ChevronDownIcon className={`size-3.5 transition-transform ${expanded ? "rotate-180" : ""}`} />
					</button>
					{expanded ? (
						<div className="divide-y divide-border/40 border-t border-border/50">
							{entries.map((entry) => {
								const kind = safeArtifactPreviewKind(entry.mediaType);
								const isPreviewing = previewEntry?.name === entry.name;
								const entryDownloadHref = resolveUrl(artifact.id, false, entry.name);
								const entryBase = entry.name.split("/").pop() || entry.name;
								return (
									<div key={entry.name} className="flex items-center gap-2 px-3 py-1.5 text-[11px] hover:bg-muted/35">
										<ArtifactKindIcon kind={kind} />
										<span className="min-w-0 flex-1 truncate font-mono text-foreground/90" title={entry.name}>
											{entry.name}
										</span>
										<span className="shrink-0 text-muted-foreground tabular-nums">{formatArtifactBytes(entry.bytes)}</span>
										{kind ? (
											<Button
												variant="ghost"
												size="icon-xs"
												className="size-5 text-muted-foreground hover:text-foreground"
												aria-label={isPreviewing ? `Close preview of ${entryBase}` : `Preview ${entryBase}`}
												onClick={() => {
													if (kind === "image") {
														setLightboxSlide({ src: resolveUrl(artifact.id, true, entry.name), alt: entryBase });
													} else {
														setPreviewEntry((cur) => (cur?.name === entry.name ? null : entry));
													}
												}}
											>
												{isPreviewing ? <SquareIcon className="size-2.5" /> : <PlayIcon className="size-3" />}
											</Button>
										) : null}
										<a
											href={entryDownloadHref}
											download={entryBase}
											rel="noopener noreferrer"
											aria-label={`Download ${entryBase}`}
											className="inline-flex size-5 shrink-0 items-center justify-center rounded text-muted-foreground hover:bg-muted hover:text-foreground"
										>
											<DownloadIcon className="size-3" />
										</a>
									</div>
								);
							})}
							{remainingCount > 0 ? (
								<div className="px-3 py-1.5 text-[11px] text-muted-foreground">
									+ {remainingCount} more file{remainingCount === 1 ? "" : "s"}
								</div>
							) : null}
						</div>
					) : null}
				</div>
			) : null}

			{previewEntry && previewUrl && (previewKind === "video" || previewKind === "audio") ? (
				<div className="border-t border-border/60 bg-background/80">
					{previewKind === "video" ? (
						<div className="bg-black/90">
							<video src={previewUrl} controls playsInline preload="metadata" className="max-h-72 w-full object-contain" />
						</div>
					) : (
						<div className="px-2.5 pt-2">
							<audio src={previewUrl} controls preload="metadata" className="h-8 w-full" />
						</div>
					)}
					<div className="flex items-center gap-2 px-3 py-1.5 text-[11px] text-muted-foreground">
						<span className="min-w-0 flex-1 truncate font-mono text-foreground">{previewEntry.name}</span>
						<Button
							variant="ghost"
							size="icon-xs"
							className="size-5"
							aria-label="Close preview"
							onClick={() => setPreviewEntry(null)}
						>
							<XIcon className="size-3" />
						</Button>
					</div>
				</div>
			) : null}

			<div className="flex flex-wrap items-center gap-1.5 border-t border-border/60 bg-background/40 px-2.5 py-2">
				{onReveal && artifact.localPath ? (
					<Button
						variant="secondary"
						size="xs"
						className="h-6 gap-1.5 px-2 text-xs"
						onClick={() => onReveal(artifact.localPath!)}
						data-artifact-reveal={artifact.id}
					>
						<FolderOpenIcon className="size-3" />
						{compact ? (
							<span>{compactRevealLabel(revealLabel)}</span>
						) : (
							<>
								<span className="hidden sm:inline">{revealLabel}</span>
								<span className="sm:hidden">{compactRevealLabel(revealLabel)}</span>
							</>
						)}
					</Button>
				) : null}
				{fileDownloadHref ? (
					<a
						href={fileDownloadHref}
						download={artifact.name}
						rel="noopener noreferrer"
						className="inline-flex h-6 items-center gap-1 rounded-md border border-border/80 bg-background px-2 font-medium text-foreground hover:bg-muted"
						data-artifact-download={panelItem ? undefined : artifact.id}
						data-panel-artifact-download={panelItem ? artifact.id : undefined}
					>
						<DownloadIcon className="size-3" />
						<span>Download</span>
					</a>
				) : null}
				<div className="ms-auto flex items-center gap-1">
					{artifact.localPath ? (
						<Button
							variant="ghost"
							size="icon-xs"
							className="size-6 text-muted-foreground hover:text-foreground"
							onClick={copyPath}
							aria-label={copied ? "Path copied" : "Copy path"}
							title={copied ? "Copied" : "Copy path"}
						>
							{copied ? <CheckIcon className="size-3 text-primary" /> : <CopyIcon className="size-3" />}
						</Button>
					) : null}
					{onOpenPanel && !compact ? (
						<Button
							variant="ghost"
							size="xs"
							onClick={onOpenPanel}
							className="h-6 gap-1 px-2 text-xs text-muted-foreground hover:text-foreground"
						>
							<PackageIcon className="size-3" />
							<span>Shared data</span>
						</Button>
					) : null}
				</div>
			</div>

			{lightboxSlide ? (
				<LightboxDialog
					open
					onOpenChange={(isOpen) => {
						if (!isOpen) setLightboxSlide(null);
					}}
					slides={[lightboxSlide]}
					initialIndex={0}
				/>
			) : null}
		</div>
	);
}

/** Compact artifact cards rendered directly under a conversation turn. */
export function TurnArtifactsList({
	artifacts,
	resolveUrl,
	onOpenPanel,
	onReveal,
	revealLabel,
}: {
	artifacts: ConversationArtifactMeta[];
	resolveUrl: (artifactId: string, inline: boolean, entry?: string) => string;
	onOpenPanel?: () => void;
	onReveal?: (localPath: string) => void;
	revealLabel?: string;
}) {
	if (!artifacts.length) return null;
	return (
		<div className="mt-2 flex flex-col gap-2" data-conversation-artifacts="true">
			{artifacts.map((art) => {
				if (art.storage === "local") {
					return (
						<LocalArtifactCard
							key={art.id}
							artifact={art}
							resolveUrl={resolveUrl}
							onOpenPanel={onOpenPanel}
							onReveal={onReveal}
							revealLabel={revealLabel}
						/>
					);
				}
				const preview = safeArtifactPreviewKind(art.mediaType);
				const downloadHref = resolveUrl(art.id, false);
				const inlineHref = preview ? resolveUrl(art.id, true) : undefined;
				const sourceLabel = art.fromPeer ? `${art.fromAgent ?? "agent"}@${art.fromPeer}` : art.fromAgent;
				return (
					<div
						key={art.id}
						className="overflow-hidden rounded-lg border border-border/70 bg-muted/20 text-xs"
						data-artifact-id={art.id}
					>
						{preview === "image" && inlineHref ? (
							<div className="bg-background/60 p-1.5">
								<img
									src={inlineHref}
									alt={art.name}
									loading="lazy"
									className="max-h-72 max-w-full rounded object-contain"
								/>
							</div>
						) : preview === "video" && inlineHref ? (
							<div className="bg-black/90">
								<video
									src={inlineHref}
									controls
									playsInline
									preload="metadata"
									className="max-h-80 w-full object-contain"
								/>
							</div>
						) : preview === "audio" && inlineHref ? (
							<div className="bg-background/60 px-2.5 pt-2">
								<audio src={inlineHref} controls preload="metadata" className="h-8 w-full" />
							</div>
						) : null}
						<div className="flex flex-wrap items-center gap-2 px-2.5 py-2">
							<ArtifactKindIcon kind={preview} />
							<span className="min-w-0 truncate font-medium text-foreground" title={art.name}>
								{art.name}
							</span>
							<span className="shrink-0 text-muted-foreground">{formatArtifactBytes(art.bytes)}</span>
							{sourceLabel ? (
								<span className="shrink-0 text-muted-foreground">· {sourceLabel}</span>
							) : null}
							<div className="ml-auto flex items-center gap-1.5">
								{onOpenPanel ? (
									<Button
										variant="ghost"
										size="xs"
										onClick={onOpenPanel}
										className="h-6 px-2 text-xs text-muted-foreground hover:text-foreground"
									>
										Shared data
									</Button>
								) : null}
								<a
									href={downloadHref}
									download={art.name}
									rel="noopener noreferrer"
									className="inline-flex h-6 items-center gap-1 rounded-md border border-border/80 bg-background px-2 font-medium text-foreground hover:bg-muted"
									data-artifact-download={art.id}
								>
									<DownloadIcon className="size-3" />
									<span>Download</span>
								</a>
							</div>
						</div>
					</div>
				);
			})}
		</div>
	);
}

/** Side-panel view (`CodePanel > Files > Shared data`) listing shared files and local deliverables in the conversation. */
export function ArtifactsPanel({
	artifacts,
	resolveUrl,
	emptyDescription,
	showHeader = true,
	onReveal,
	revealLabel,
}: {
	artifacts: ConversationArtifactMeta[];
	resolveUrl: (artifactId: string, inline: boolean, entry?: string) => string;
	emptyDescription?: string;
	showHeader?: boolean;
	onReveal?: (localPath: string) => void;
	revealLabel?: string;
}) {
	if (!artifacts.length) {
		return (
			<Empty>
				<EmptyHeader>
					<EmptyMedia variant="icon">
						<PackageIcon />
					</EmptyMedia>
					<EmptyTitle>No shared data yet</EmptyTitle>
					<EmptyDescription>
						{emptyDescription ?? "Files and folders delivered by agents in this conversation appear here."}
					</EmptyDescription>
				</EmptyHeader>
			</Empty>
		);
	}
	const totalBytes = artifacts.reduce((sum, a) => sum + a.bytes, 0);
	return (
		<div className="flex min-h-0 flex-1 flex-col" data-artifacts-panel="true">
			{showHeader ? (
				<div className="flex items-center justify-between border-b border-border/70 px-3 py-2 text-xs text-muted-foreground">
					<span>
						{artifacts.length} item{artifacts.length === 1 ? "" : "s"}
					</span>
					<span className="tabular-nums">{formatArtifactBytes(totalBytes)}</span>
				</div>
			) : null}
			<ScrollArea className="min-h-0 flex-1">
				<div className="flex flex-col gap-3 p-3">
					{artifacts.map((art) => {
						if (art.storage === "local") {
							return (
								<LocalArtifactCard
									key={art.id}
									artifact={art}
									resolveUrl={resolveUrl}
									onReveal={onReveal}
									revealLabel={revealLabel}
									compact
									panelItem
								/>
							);
						}
						const preview = safeArtifactPreviewKind(art.mediaType);
						const downloadHref = resolveUrl(art.id, false);
						const inlineHref = preview ? resolveUrl(art.id, true) : undefined;
						const sourceLabel = art.fromPeer ? `${art.fromAgent ?? "agent"}@${art.fromPeer}` : art.fromAgent;
						return (
							<div
								key={art.id}
								className="overflow-hidden rounded-lg border border-border/70 bg-muted/20 text-xs"
								data-panel-artifact-id={art.id}
							>
								{preview === "image" && inlineHref ? (
									<div className="bg-background/60 p-2">
										<img
											src={inlineHref}
											alt={art.name}
											loading="lazy"
											className="mx-auto max-h-64 max-w-full rounded object-contain"
										/>
									</div>
								) : preview === "video" && inlineHref ? (
									<div className="bg-black/90">
										<video
											src={inlineHref}
											controls
											playsInline
											preload="metadata"
											className="max-h-72 w-full object-contain"
										/>
									</div>
								) : preview === "audio" && inlineHref ? (
									<div className="bg-background/60 px-3 pt-2.5">
										<audio src={inlineHref} controls preload="metadata" className="h-8 w-full" />
									</div>
								) : null}
								<div className="flex flex-col gap-1.5 px-3 py-2.5">
									<div className="flex items-center gap-2">
										<ArtifactKindIcon kind={preview} />
										<span className="min-w-0 flex-1 truncate font-medium text-foreground" title={art.name}>
											{art.name}
										</span>
										<a
											href={downloadHref}
											download={art.name}
											rel="noopener noreferrer"
											className="inline-flex h-6 shrink-0 items-center gap-1 rounded-md border border-border/80 bg-background px-2 font-medium text-foreground hover:bg-muted"
											data-panel-artifact-download={art.id}
										>
											<DownloadIcon className="size-3" />
											<span>Download</span>
										</a>
									</div>
									<div className="flex flex-wrap items-center gap-1.5 text-[11px] text-muted-foreground">
										<Badge variant="outline" className="h-4 px-1.5 font-normal text-[10px]">
											{art.mediaType.split(";")[0]}
										</Badge>
										<span>{formatArtifactBytes(art.bytes)}</span>
										{sourceLabel ? <span>· {sourceLabel}</span> : null}
										{art.sha256 ? (
											<span className="font-mono opacity-75" title={`SHA-256: ${art.sha256}`}>
												· {art.sha256.slice(0, 8)}
											</span>
										) : null}
									</div>
								</div>
							</div>
						);
					})}
				</div>
			</ScrollArea>
		</div>
	);
}

const MAX_COLLAPSED_BOARD_ARTIFACTS = 2;

/**
 * Compact artifact chips rendered directly under a board task or note.
 * - Collapsed tasks show up to 2 chips without byte sizes + a `+N` expand pill.
 * - Safe raster images show a tiny thumbnail and open in `LightboxDialog`.
 * - Video and audio toggle a compact inline preview drawer below the chips.
 * - Non-previewable files (PDF, archives, SVG, HTML, JS) are strictly download-only.
 * - Expired blobs render as a dashed muted chip with no active download link.
 */
export function BoardItemArtifacts({
	artifacts,
	resolveUrl,
	expanded = false,
	onExpand,
	onOpenPanel,
}: {
	artifacts?: BoardArtifactRef[];
	resolveUrl?: (artifactId: string, inline: boolean) => string;
	expanded?: boolean;
	onExpand?: () => void;
	onOpenPanel?: () => void;
}) {
	const [showAll, setShowAll] = useState(false);
	const [previewId, setPreviewId] = useState<string | null>(null);
	const [lightboxIndex, setLightboxIndex] = useState<number | null>(null);

	const list = artifacts ?? [];
	const imageArtifacts = useMemo(
		() =>
			resolveUrl
				? list.filter((a) => !a.expired && safeArtifactPreviewKind(a.mediaType) === "image")
				: [],
		[list, resolveUrl],
	);
	const imageSlides = useMemo(
		() =>
			resolveUrl
				? imageArtifacts.map((a) => ({
						key: a.id,
						src: resolveUrl(a.id, true),
						alt: a.name,
						title: `${a.name} (${formatArtifactBytes(a.bytes)})`,
					}))
				: [],
		[imageArtifacts, resolveUrl],
	);

	if (!list.length) return null;

	const revealAll = expanded || showAll;
	const visible = revealAll ? list : list.slice(0, MAX_COLLAPSED_BOARD_ARTIFACTS);
	const hidden = list.length - visible.length;
	const activePreview =
		previewId && resolveUrl
			? list.find((a) => a.id === previewId && !a.expired && (safeArtifactPreviewKind(a.mediaType) === "video" || safeArtifactPreviewKind(a.mediaType) === "audio"))
			: undefined;
	const activeKind = activePreview ? safeArtifactPreviewKind(activePreview.mediaType) : undefined;
	const activeInlineHref = activePreview && resolveUrl ? resolveUrl(activePreview.id, true) : undefined;
	const activeDownloadHref = activePreview && resolveUrl ? resolveUrl(activePreview.id, false) : undefined;
	const activeSourceLabel = activePreview
		? activePreview.fromPeer
			? `${activePreview.fromAgent ?? "agent"}@${activePreview.fromPeer}`
			: activePreview.fromAgent
		: undefined;

	return (
		<div className="mt-1 flex w-full min-w-0 flex-col gap-1.5" data-board-artifacts="true">
			<div className="flex flex-wrap items-center gap-1">
				{visible.map((art) => {
					const preview = safeArtifactPreviewKind(art.mediaType);
					const sizeText = formatArtifactBytes(art.bytes);
					const sourceLabel = art.fromPeer ? `${art.fromAgent ?? "agent"}@${art.fromPeer}` : art.fromAgent;
					const tooltip = [art.name, sizeText, sourceLabel, art.expired ? "expired" : undefined].filter(Boolean).join(" · ");

					if (art.expired || !resolveUrl) {
						return (
							<span
								key={art.id}
								title={tooltip}
								data-board-artifact={art.id}
								data-expired="true"
								className="inline-flex h-6 max-w-full items-center gap-1 rounded-md border border-dashed border-border/60 bg-muted/20 px-1.5 text-[11px] text-muted-foreground/75"
							>
								<ArtifactKindIcon kind={preview} />
								<span className="max-w-36 truncate line-through">{art.name}</span>
								<span className="shrink-0 text-[10px]">· expired</span>
							</span>
						);
					}

					const downloadHref = resolveUrl(art.id, false);
					const inlineHref = preview ? resolveUrl(art.id, true) : undefined;

					if (preview === "image" && inlineHref) {
						const imgIdx = imageArtifacts.findIndex((x) => x.id === art.id);
						return (
							<span
								key={art.id}
								data-board-artifact={art.id}
								className="inline-flex h-6 max-w-full items-center overflow-hidden rounded-md border border-border/75 bg-muted/30 text-[11px] text-foreground"
							>
								<button
									type="button"
									title={tooltip}
									onClick={() => imgIdx >= 0 && setLightboxIndex(imgIdx)}
									className="inline-flex h-full min-w-0 items-center gap-1.5 px-1.5 hover:bg-muted/70"
									data-board-artifact-preview={art.id}
								>
									<img
										src={inlineHref}
										alt=""
										loading="lazy"
										className="size-4 shrink-0 rounded-[3px] object-cover"
									/>
									<span className="max-w-36 truncate font-medium">{art.name}</span>
									{revealAll ? <span className="shrink-0 text-muted-foreground tabular-nums">{sizeText}</span> : null}
								</button>
								<a
									href={downloadHref}
									download={art.name}
									rel="noopener noreferrer"
									aria-label={`Download ${art.name}`}
									title={`Download ${art.name}`}
									data-board-artifact-download={art.id}
									className="inline-flex h-full shrink-0 items-center border-l border-border/60 px-1 text-muted-foreground hover:bg-muted/70 hover:text-foreground"
								>
									<DownloadIcon className="size-3" />
								</a>
							</span>
						);
					}

					if ((preview === "video" || preview === "audio") && inlineHref) {
						const isPlaying = previewId === art.id;
						return (
							<span
								key={art.id}
								data-board-artifact={art.id}
								data-preview-open={isPlaying ? "true" : undefined}
								className={`inline-flex h-6 max-w-full items-center overflow-hidden rounded-md border text-[11px] ${
									isPlaying
										? "border-primary/50 bg-primary/10 text-foreground"
										: "border-border/75 bg-muted/30 text-foreground"
								}`}
							>
								<button
									type="button"
									title={tooltip}
									aria-label={isPlaying ? `Hide preview of ${art.name}` : `Preview ${art.name}`}
									onClick={() => setPreviewId((cur) => (cur === art.id ? null : art.id))}
									data-board-artifact-preview={art.id}
									className="inline-flex h-full min-w-0 items-center gap-1 px-1.5 hover:bg-muted/70"
								>
									{isPlaying ? <SquareIcon className="size-2.5 shrink-0 fill-current text-primary" /> : <PlayIcon className="size-2.5 shrink-0 fill-current text-muted-foreground" />}
									<ArtifactKindIcon kind={preview} />
									<span className="max-w-36 truncate font-medium">{art.name}</span>
									{revealAll ? <span className="shrink-0 text-muted-foreground tabular-nums">{sizeText}</span> : null}
								</button>
								<a
									href={downloadHref}
									download={art.name}
									rel="noopener noreferrer"
									aria-label={`Download ${art.name}`}
									title={`Download ${art.name}`}
									data-board-artifact-download={art.id}
									className="inline-flex h-full shrink-0 items-center border-l border-border/60 px-1 text-muted-foreground hover:bg-muted/70 hover:text-foreground"
								>
									<DownloadIcon className="size-3" />
								</a>
							</span>
						);
					}

					return (
						<a
							key={art.id}
							href={downloadHref}
							download={art.name}
							rel="noopener noreferrer"
							title={tooltip}
							data-board-artifact={art.id}
							data-board-artifact-download={art.id}
							className="inline-flex h-6 max-w-full items-center gap-1 rounded-md border border-border/75 bg-muted/30 px-1.5 text-[11px] text-foreground hover:bg-muted/70"
						>
							<ArtifactKindIcon kind={preview} />
							<span className="max-w-36 truncate font-medium">{art.name}</span>
							{revealAll ? <span className="shrink-0 text-muted-foreground tabular-nums">{sizeText}</span> : null}
							<DownloadIcon className="size-3 shrink-0 text-muted-foreground" />
						</a>
					);
				})}
				{hidden > 0 ? (
					<button
						type="button"
						data-board-artifacts-more={hidden}
						onClick={() => (onExpand ? onExpand() : setShowAll(true))}
						className="inline-flex h-6 items-center rounded-md border border-border/70 bg-background px-1.5 text-[11px] font-medium text-muted-foreground hover:bg-muted hover:text-foreground"
					>
						+{hidden}
					</button>
				) : null}
			</div>

			{activePreview && activeInlineHref && activeDownloadHref ? (
				<div
					className="overflow-hidden rounded-md border border-border/75 bg-muted/20 text-[11px]"
					data-board-artifact-drawer={activePreview.id}
				>
					{activeKind === "video" ? (
						<div className="bg-black/90">
							<video
								src={activeInlineHref}
								controls
								playsInline
								preload="metadata"
								className="max-h-36 w-full object-contain"
							/>
						</div>
					) : (
						<div className="bg-background/60 px-2 pt-2">
							<audio src={activeInlineHref} controls preload="metadata" className="h-8 w-full" />
						</div>
					)}
					<div className="flex flex-wrap items-center gap-1.5 px-2 py-1 text-muted-foreground">
						<span className="min-w-0 truncate font-medium text-foreground" title={activePreview.name}>
							{activePreview.name}
						</span>
						<span className="shrink-0 tabular-nums">{formatArtifactBytes(activePreview.bytes)}</span>
						{activeSourceLabel ? <span className="shrink-0">· {activeSourceLabel}</span> : null}
						<div className="ml-auto flex items-center gap-1">
							{onOpenPanel ? (
								<Button
									variant="ghost"
									size="xs"
									onClick={onOpenPanel}
									className="h-5 px-1.5 text-[11px] text-muted-foreground hover:text-foreground"
								>
									Shared data
								</Button>
							) : null}
							<a
								href={activeDownloadHref}
								download={activePreview.name}
								rel="noopener noreferrer"
								aria-label={`Download ${activePreview.name}`}
								className="inline-flex size-5 items-center justify-center rounded hover:bg-muted hover:text-foreground"
							>
								<DownloadIcon className="size-3" />
							</a>
							<button
								type="button"
								aria-label="Close preview"
								onClick={() => setPreviewId(null)}
								className="inline-flex size-5 items-center justify-center rounded hover:bg-muted hover:text-foreground"
							>
								<XIcon className="size-3" />
							</button>
						</div>
					</div>
				</div>
			) : null}

			{lightboxIndex !== null && imageSlides.length > 0 ? (
				<LightboxDialog
					open
					onOpenChange={(isOpen) => {
						if (!isOpen) setLightboxIndex(null);
					}}
					slides={imageSlides}
					initialIndex={lightboxIndex}
				/>
			) : null}
		</div>
	);
}
