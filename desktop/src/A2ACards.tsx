// Structured A2A v1.0 Task status & Artifact result views used by P2P invocation panels.
import {
	CheckIcon,
	ChevronDownIcon,
	ChevronRightIcon,
	CopyIcon,
	DownloadIcon,
	ExternalLinkIcon,
	FileCodeIcon,
	FileIcon,
	PackageIcon,
	ShieldAlertIcon,
} from "lucide-react";
import { useState } from "react";
import { AgentAvatar } from "@/components/agent-avatar";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Spinner } from "@/components/ui/spinner";
import { cn } from "@/lib/utils";
import {
	estimateBase64Bytes,
	formatA2ATaskState,
	formatBytesCompact,
	parseA2AArtifactUrl,
	sanitizeA2AExternalHref,
} from "../../src/a2a-sanitize.ts";
import type { A2AArtifact, A2APart, A2ATask, A2ATaskState } from "./api.ts";
import { Markdown } from "./markdown.tsx";

export function A2AStatusBadge({ state, className }: { state: A2ATaskState; className?: string }) {
	const info = formatA2ATaskState(state);
	const variant = info.tone === "bad" ? "destructive" : info.tone === "good" ? "secondary" : "outline";
	return (
		<Badge
			variant={variant}
			data-a2a-state={state}
			className={cn(
				"gap-1 font-mono text-[11px]",
				info.tone === "good" && "border-add/30 bg-add/10 text-add",
				info.tone === "info" && "border-info/30 bg-info/10 text-info",
				info.tone === "warn" && "border-warn/40 bg-warn/10 text-warn",
				className,
			)}
		>
			{info.spinning ? <Spinner className="size-3" /> : null}
			<span>{info.label}</span>
		</Badge>
	);
}

function JsonDataPart({ data, mediaType }: { data: unknown; mediaType?: string }) {
	const [open, setOpen] = useState(false);
	const [copied, setCopied] = useState(false);
	let formatted = "";
	try {
		formatted = JSON.stringify(data, null, 2);
	} catch {
		formatted = String(data);
	}
	const copy = () => {
		if (typeof navigator !== "undefined" && navigator.clipboard) {
			void navigator.clipboard.writeText(formatted).then(() => {
				setCopied(true);
				window.setTimeout(() => setCopied(false), 1500);
			});
		}
	};

	return (
		<div className="rounded-md border border-border/60 bg-muted/40">
			<div className="flex items-center justify-between gap-2 px-2.5 py-1.5">
				<button
					type="button"
					className="flex min-w-0 items-center gap-1.5 text-left font-mono text-xs text-muted-foreground hover:text-foreground"
					onClick={() => setOpen((v) => !v)}
				>
					{open ? <ChevronDownIcon className="size-3.5 shrink-0" /> : <ChevronRightIcon className="size-3.5 shrink-0" />}
					<FileCodeIcon className="size-3.5 shrink-0" />
					<span className="truncate">{mediaType || "application/json"}</span>
				</button>
				<Button variant="ghost" size="icon-xs" aria-label="Copy JSON data" onClick={copy}>
					{copied ? <CheckIcon className="size-3 text-add" /> : <CopyIcon className="size-3" />}
				</Button>
			</div>
			{open ? (
				<pre className="max-h-72 overflow-auto border-t border-border/60 p-2.5 font-mono text-xs leading-relaxed text-foreground">
					{formatted}
				</pre>
			) : null}
		</div>
	);
}

function downloadBase64File(base64: string, filename: string): void {
	if (typeof window === "undefined" || typeof document === "undefined") return;
	try {
		const bin = window.atob(base64);
		const bytes = new Uint8Array(bin.length);
		for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
		const blob = new Blob([bytes], { type: "application/octet-stream" });
		const url = URL.createObjectURL(blob);
		const a = document.createElement("a");
		a.href = url;
		a.download = filename || "attachment";
		document.body.appendChild(a);
		a.click();
		a.remove();
		window.setTimeout(() => URL.revokeObjectURL(url), 1000);
	} catch {}
}

function ArtifactPartView({
	part,
	resolveArtifactUrl,
}: {
	part: A2APart;
	resolveArtifactUrl?: (artifactId: string, inline: boolean) => string;
}) {
	const a2aArtifactId = part.url !== undefined ? parseA2AArtifactUrl(part.url) : undefined;
	const safeHref = part.url !== undefined && !a2aArtifactId ? sanitizeA2AExternalHref(part.url) : undefined;
	const hasUnsafeUrl = part.url !== undefined && !a2aArtifactId && !safeHref;
	const partBytes =
		typeof part.metadata?.bytes === "number" && Number.isFinite(part.metadata.bytes)
			? part.metadata.bytes
			: typeof part.raw === "string" && part.raw.length > 0
				? estimateBase64Bytes(part.raw)
				: undefined;
	const resolvedArtifactDownload = a2aArtifactId && resolveArtifactUrl ? resolveArtifactUrl(a2aArtifactId, false) : undefined;

	return (
		<div className="flex flex-col gap-2">
			{typeof part.text === "string" && part.text.trim() ? (
				<div className="min-w-0 text-sm leading-relaxed">
					<Markdown text={part.text} />
				</div>
			) : null}

			{part.data !== undefined ? <JsonDataPart data={part.data} mediaType={part.mediaType} /> : null}

			{a2aArtifactId ? (
				<div
					data-a2a-artifact-ref={a2aArtifactId}
					className="inline-flex w-fit max-w-full items-center gap-2 rounded-md border border-border/70 bg-muted/40 px-2.5 py-1 text-xs text-foreground"
				>
					<FileIcon className="size-3.5 shrink-0 text-muted-foreground" />
					<span className="truncate font-mono">{part.filename || `artifact-${a2aArtifactId.slice(0, 8)}`}</span>
					{part.mediaType ? <span className="shrink-0 text-muted-foreground">({part.mediaType})</span> : null}
					{partBytes !== undefined ? (
						<span className="shrink-0 font-mono text-muted-foreground">{formatBytesCompact(partBytes)}</span>
					) : null}
					{resolvedArtifactDownload ? (
						<a
							href={resolvedArtifactDownload}
							download={part.filename || a2aArtifactId}
							className="inline-flex shrink-0 items-center gap-1 rounded border border-border/70 bg-background/80 px-1.5 py-0.5 text-[11px] hover:bg-muted"
						>
							<DownloadIcon className="size-3" />
							<span>Download</span>
						</a>
					) : null}
				</div>
			) : safeHref ? (
				<a
					href={safeHref}
					target="_blank"
					rel="noopener noreferrer"
					className="inline-flex w-fit max-w-full items-center gap-1.5 rounded-md border border-border/70 bg-muted/40 px-2.5 py-1 text-xs text-foreground transition-colors hover:bg-muted"
				>
					<ExternalLinkIcon className="size-3.5 shrink-0 text-muted-foreground" />
					<span className="truncate font-mono">{part.filename || safeHref}</span>
					{part.mediaType ? <span className="shrink-0 text-muted-foreground">({part.mediaType})</span> : null}
				</a>
			) : hasUnsafeUrl ? (
				<div
					data-a2a-blocked-url="true"
					className="inline-flex w-fit max-w-full items-center gap-1.5 rounded-md border border-destructive/40 bg-destructive/5 px-2.5 py-1 text-xs text-destructive"
				>
					<ShieldAlertIcon className="size-3.5 shrink-0" />
					<span className="truncate font-mono">Blocked unsafe link</span>
				</div>
			) : null}

			{typeof part.raw === "string" && part.raw.length > 0 ? (
				<div className="inline-flex w-fit max-w-full items-center gap-2 rounded-md border border-border/70 bg-muted/40 px-2.5 py-1 text-xs text-muted-foreground">
					<FileIcon className="size-3.5 shrink-0" />
					<span className="truncate font-mono text-foreground">{part.filename || "binary attachment"}</span>
					{part.mediaType ? <span className="shrink-0">({part.mediaType})</span> : null}
					<span className="shrink-0 font-mono">{formatBytesCompact(partBytes ?? estimateBase64Bytes(part.raw))}</span>
					<button
						type="button"
						onClick={() => downloadBase64File(part.raw!, part.filename || "attachment")}
						className="inline-flex shrink-0 items-center gap-1 rounded border border-border/70 bg-background/80 px-1.5 py-0.5 text-[11px] text-foreground hover:bg-muted"
					>
						<DownloadIcon className="size-3" />
						<span>Download</span>
					</button>
				</div>
			) : null}
		</div>
	);
}

/** Structured A2A v1.0 Artifact card (text, collapsible JSON data, sanitized external URLs, binary chips). */
export function ArtifactCardView({
	artifact,
	resolveArtifactUrl,
	className,
}: {
	artifact: A2AArtifact;
	resolveArtifactUrl?: (artifactId: string, inline: boolean) => string;
	className?: string;
}) {
	const title = artifact.name || `Artifact ${artifact.artifactId.slice(0, 8)}`;
	return (
		<div
			data-slot="a2a-artifact-card"
			data-artifact-id={artifact.artifactId}
			className={cn("flex flex-col gap-2 rounded-lg border border-border/70 bg-background/80 p-3", className)}
		>
			<div className="flex flex-wrap items-center justify-between gap-2">
				<div className="flex min-w-0 items-center gap-1.5">
					<PackageIcon className="size-3.5 shrink-0 text-muted-foreground" aria-hidden="true" />
					<span className="truncate font-mono text-xs font-medium">{title}</span>
					{artifact.description ? (
						<span className="truncate text-xs text-muted-foreground">— {artifact.description}</span>
					) : null}
				</div>
				<span className="font-mono text-[11px] text-muted-foreground">
					{artifact.parts.length} {artifact.parts.length === 1 ? "part" : "parts"}
				</span>
			</div>
			<div className="flex flex-col gap-2">
				{artifact.parts.map((part, i) => (
					<ArtifactPartView key={`${artifact.artifactId}:${i}`} part={part} resolveArtifactUrl={resolveArtifactUrl} />
				))}
			</div>
		</div>
	);
}

/** Structured A2A v1.0 Task result card combining live task status badge and rendered ArtifactCards. */
export function A2ATaskCardView({
	task,
	agentName,
	onCancel,
	resolveArtifactUrl,
	className,
}: {
	task: A2ATask;
	agentName?: string;
	onCancel?: () => void;
	resolveArtifactUrl?: (artifactId: string, inline: boolean) => string;
	className?: string;
}) {
	const resolvedAgent =
		agentName || (typeof task.metadata?.agent === "string" ? task.metadata.agent : undefined) || "remote agent";
	const promptText = task.history
		?.find((m) => m.role === "ROLE_USER")
		?.parts.map((p) => p.text)
		.filter(Boolean)
		.join(" ");
	const statusMessage = task.status.message?.parts
		.map((p) => p.text)
		.filter(Boolean)
		.join(" ");
	const isActive = task.status.state === "TASK_STATE_SUBMITTED" || task.status.state === "TASK_STATE_WORKING";

	return (
		<div
			data-slot="a2a-task-card"
			data-task-id={task.id}
			className={cn("flex flex-col gap-2.5 rounded-lg border border-border/70 bg-card/70 p-3", className)}
		>
			<div className="flex flex-wrap items-center justify-between gap-2">
				<div className="flex min-w-0 items-center gap-2">
					<AgentAvatar agent={{ id: resolvedAgent }} size="xs" />
					<span className="truncate font-mono text-xs font-medium">{resolvedAgent}</span>
					<A2AStatusBadge state={task.status.state} />
				</div>
				<div className="flex items-center gap-2">
					<span className="font-mono text-[11px] text-muted-foreground">{task.id.slice(0, 8)}</span>
					{isActive && onCancel ? (
						<Button variant="ghost" size="xs" onClick={onCancel}>
							Cancel
						</Button>
					) : null}
				</div>
			</div>

			{promptText ? (
				<p className="line-clamp-2 rounded bg-muted/40 px-2.5 py-1.5 text-xs text-muted-foreground">{promptText}</p>
			) : null}

			{statusMessage ? <p className="text-xs text-muted-foreground">{statusMessage}</p> : null}

			{task.artifacts && task.artifacts.length > 0 ? (
				<div className="flex flex-col gap-2">
					{task.artifacts.map((artifact) => (
						<ArtifactCardView key={artifact.artifactId} artifact={artifact} resolveArtifactUrl={resolveArtifactUrl} />
					))}
				</div>
			) : isActive ? (
				<div className="flex items-center gap-2 text-xs text-muted-foreground">
					<Spinner className="size-3.5" />
					<span>Waiting for A2A artifacts…</span>
				</div>
			) : null}
		</div>
	);
}
