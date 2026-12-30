// Safe rendering for conversation file artifacts (inline under turns and in CodePanel > Artifacts).
// - Inline preview is strictly limited to magic-byte-verified raster images, video, and audio.
// - HTML, SVG, JS, and arbitrary binaries NEVER render inline (download-only with forced attachment).
import { DownloadIcon, FileIcon, FilmIcon, ImageIcon, MusicIcon, PackageIcon } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Empty, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from "@/components/ui/empty";
import { ScrollArea } from "@/components/ui/scroll-area";
import type { ConversationArtifactMeta } from "./api.ts";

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

/** Compact artifact cards rendered directly under a conversation turn. */
export function TurnArtifactsList({
	artifacts,
	resolveUrl,
	onOpenPanel,
}: {
	artifacts: ConversationArtifactMeta[];
	resolveUrl: (artifactId: string, inline: boolean) => string;
	onOpenPanel?: () => void;
}) {
	if (!artifacts.length) return null;
	return (
		<div className="mt-2 flex flex-col gap-2" data-conversation-artifacts="true">
			{artifacts.map((art) => {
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
										Artifacts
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

/** Dedicated side-panel view (`CodePanel > Artifacts`) listing all artifacts in the conversation. */
export function ArtifactsPanel({
	artifacts,
	resolveUrl,
	emptyDescription,
}: {
	artifacts: ConversationArtifactMeta[];
	resolveUrl: (artifactId: string, inline: boolean) => string;
	emptyDescription?: string;
}) {
	if (!artifacts.length) {
		return (
			<Empty>
				<EmptyHeader>
					<EmptyMedia variant="icon">
						<PackageIcon />
					</EmptyMedia>
					<EmptyTitle>No artifacts yet</EmptyTitle>
					<EmptyDescription>
						{emptyDescription ?? "Files delivered by agents in this conversation appear here for preview and download."}
					</EmptyDescription>
				</EmptyHeader>
			</Empty>
		);
	}
	const totalBytes = artifacts.reduce((sum, a) => sum + a.bytes, 0);
	return (
		<div className="flex min-h-0 flex-1 flex-col" data-artifacts-panel="true">
			<div className="flex items-center justify-between border-b border-border/70 px-3 py-2 text-xs text-muted-foreground">
				<span>
					{artifacts.length} artifact{artifacts.length === 1 ? "" : "s"}
				</span>
				<span>{formatArtifactBytes(totalBytes)}</span>
			</div>
			<ScrollArea className="min-h-0 flex-1">
				<div className="flex flex-col gap-3 p-3">
					{artifacts.map((art) => {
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
											className="max-h-64 w-full rounded object-contain"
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
										<span className="font-mono opacity-75" title={`SHA-256: ${art.sha256}`}>
											· {art.sha256.slice(0, 8)}
										</span>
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
