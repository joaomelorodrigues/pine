import { CodeIcon, EyeIcon, FileCodeIcon, Maximize2Icon } from "lucide-react";
import { memo, useEffect, useState, useSyncExternalStore, type ReactNode } from "react";
import { LightboxDialog } from "@/components/image-lightbox";
import { Button } from "@/components/ui/button";
import { CodeBlock, CodeBlockActions, CodeBlockContent, CodeBlockCopyButton, CodeBlockHeader, CodeBlockLine, CodeBlockTitle } from "@/components/ui/code-block";
import { Skeleton } from "@/components/ui/skeleton";
import { MERMAID_SECURITY_CONFIG, mermaidThemeVariables, prepareMermaidSource, repairMermaidSource, sanitizeMermaidSvg, svgToDataUrl, type MermaidPalette } from "@/lib/mermaid-safe";

type MermaidApi = typeof import("mermaid")["default"];

let mermaidLoader: Promise<MermaidApi> | undefined;
const loadMermaid = (): Promise<MermaidApi> => (mermaidLoader ??= import("mermaid").then((m) => m.default));

// Serialize mermaid.initialize() + mermaid.render() calls because Mermaid keeps one global config singleton.
let renderQueue: Promise<unknown> = Promise.resolve();
let nextRenderId = 0;

/** Bounded cache of rendered data:image/svg+xml URIs keyed by `themeKey\0source`. */
const MERMAID_CACHE = new Map<string, string>();
const MERMAID_CACHE_MAX = 100;

function cacheDiagram(key: string, url: string): void {
	if (MERMAID_CACHE.size >= MERMAID_CACHE_MAX) {
		const oldest = MERMAID_CACHE.keys().next().value;
		if (oldest !== undefined) MERMAID_CACHE.delete(oldest);
	}
	MERMAID_CACHE.set(key, url);
}

// Single shared MutationObserver watching `<html class / data-theme / style>` so theme switches re-render diagrams.
const themeListeners = new Set<() => void>();
let themeObserver: MutationObserver | undefined;
let cachedThemeKey = "";

function computeThemeKey(): string {
	if (typeof document === "undefined") return "dark";
	const root = document.documentElement;
	return [
		root.classList.contains("dark") ? "dark" : "light",
		root.dataset.theme ?? "",
		root.style.getPropertyValue("--bg"),
		root.style.getPropertyValue("--surface"),
		root.style.getPropertyValue("--text"),
		root.style.getPropertyValue("--brand"),
		root.style.getPropertyValue("--line"),
	].join("|");
}

function subscribeTheme(listener: () => void): () => void {
	themeListeners.add(listener);
	if (!themeObserver && typeof document !== "undefined" && typeof MutationObserver !== "undefined") {
		cachedThemeKey = computeThemeKey();
		themeObserver = new MutationObserver(() => {
			const next = computeThemeKey();
			if (next === cachedThemeKey) return;
			cachedThemeKey = next;
			for (const cb of themeListeners) cb();
		});
		themeObserver.observe(document.documentElement, { attributes: true, attributeFilter: ["class", "data-theme", "style"] });
	}
	return () => {
		themeListeners.delete(listener);
		if (!themeListeners.size && themeObserver) {
			themeObserver.disconnect();
			themeObserver = undefined;
		}
	};
}

function getThemeKey(): string {
	if (!themeObserver) cachedThemeKey = computeThemeKey();
	return cachedThemeKey;
}

function readPalette(): MermaidPalette {
	const root = document.documentElement;
	const styles = getComputedStyle(root);
	const prop = (name: string) => styles.getPropertyValue(name).trim();
	return {
		dark: root.classList.contains("dark"),
		bg: prop("--bg"),
		surface: prop("--surface"),
		raised: prop("--raised"),
		sunk: prop("--sunk"),
		line: prop("--line"),
		text: prop("--text"),
		textMuted: prop("--text-muted"),
		brand: prop("--brand"),
		onAccent: prop("--on-accent"),
		info: prop("--info"),
		plan: prop("--plan"),
		warn: prop("--warn"),
		bad: prop("--bad"),
		fontSans: prop("--font-sans"),
	};
}

function renderMermaid(source: string): Promise<string> {
	const run = async (): Promise<string> => {
		const prepared = prepareMermaidSource(source);
		if (!prepared) throw new Error("Diagram is empty.");
		const mermaid = await loadMermaid();
		const palette = readPalette();
		mermaid.initialize({
			...MERMAID_SECURITY_CONFIG,
			theme: "base",
			themeVariables: mermaidThemeVariables(palette),
		});
		const renderOnce = async (text: string): Promise<string> => {
			const id = `pine-mmd-${++nextRenderId}`;
			try {
				const { svg } = await mermaid.render(id, text);
				const clean = sanitizeMermaidSvg(svg);
				if (!clean) throw new Error("Diagram did not produce a valid SVG.");
				return svgToDataUrl(clean);
			} finally {
				// Mermaid can leave a temporary render container in document.body if parsing or layout throws.
				document.getElementById(`d${id}`)?.remove();
				document.getElementById(id)?.remove();
			}
		};
		try {
			return await renderOnce(prepared);
		} catch (err) {
			const repaired = repairMermaidSource(prepared);
			if (!repaired) throw err;
			return await renderOnce(repaired);
		}
	};
	const next = renderQueue.then(run, run);
	renderQueue = next.catch(() => {});
	return next;
}

function formatError(err: unknown): string {
	const raw = err instanceof Error ? err.message : String(err ?? "Could not render diagram.");
	const line = raw.split(/\r?\n/).map((s) => s.trim()).find(Boolean) ?? "Could not render diagram.";
	return line.length > 180 ? `${line.slice(0, 179)}…` : line;
}

/**
 * Renders a Mermaid diagram (flowchart, sequence, state, class, ER, gantt, etc.) inside a stock
 * `CodeBlock` frame as an inert `<img>` SVG data URI (no raw HTML injection and no inline `<svg>`
 * in the host DOM). Includes a diagram/source toggle, copy button, and zoomable lightbox.
 */
export const MermaidBlock = memo(function MermaidBlock({
	code,
	language = "mermaid",
	file,
	incomplete = false,
	fallback,
	className,
	onCopy,
	onShare,
	onAttach,
}: {
	code: string;
	language?: string;
	file?: string;
	incomplete?: boolean;
	/** Rendered when an auto-detected unlabeled fence fails to parse as Mermaid. */
	fallback?: ReactNode;
	className?: string;
	onCopy?: (blob: Blob) => Promise<void>;
	onShare?: (blob: Blob, name: string, anchor?: { x: number; y: number; width: number; height: number }) => Promise<void>;
	onAttach?: (file: File) => Promise<void>;
}) {
	const themeKey = useSyncExternalStore(subscribeTheme, getThemeKey, () => "dark");
	const cacheKey = `${themeKey}\0${code}`;
	const cached = !incomplete ? MERMAID_CACHE.get(cacheKey) : undefined;

	const [result, setResult] = useState<{ key: string; url?: string; error?: string } | undefined>();
	const [showSource, setShowSource] = useState(false);
	const [open, setOpen] = useState(false);

	useEffect(() => {
		if (incomplete || cached) return;
		let alive = true;
		void renderMermaid(code).then(
			(url) => {
				cacheDiagram(cacheKey, url);
				if (alive) setResult({ key: cacheKey, url });
			},
			(err) => {
				if (alive) setResult({ key: cacheKey, error: formatError(err) });
			},
		);
		return () => {
			alive = false;
		};
	}, [code, cacheKey, incomplete, cached]);

	const url = cached ?? (result?.key === cacheKey ? result.url : undefined);
	const error = !cached && result?.key === cacheKey ? result.error : undefined;

	// If an auto-detected unlabeled fence turned out not to be valid Mermaid, silently render the fallback code block.
	if (error && fallback) return <>{fallback}</>;

	const lines = code.split("\n");
	const showingCode = incomplete || showSource || Boolean(error);

	return (
		<CodeBlock data-mermaid="" data-language={language || "mermaid"} className={className}>
			<CodeBlockHeader>
				{file ? (
					<CodeBlockTitle title={file}>
						<FileCodeIcon />
						{file}
					</CodeBlockTitle>
				) : (
					<CodeBlockTitle>{language || "mermaid"}</CodeBlockTitle>
				)}
				<CodeBlockActions>
					{url && !incomplete ? (
						<>
							<Button
								variant="ghost"
								size="icon-xs"
								aria-label={showSource ? "Show diagram" : "Show source"}
								title={showSource ? "Show diagram" : "Show source"}
								onClick={() => setShowSource((v) => !v)}
							>
								{showSource ? <EyeIcon /> : <CodeIcon />}
							</Button>
							{!showSource ? (
								<Button
									variant="ghost"
									size="icon-xs"
									aria-label="Enlarge diagram"
									title="Enlarge diagram"
									onClick={() => setOpen(true)}
								>
									<Maximize2Icon />
								</Button>
							) : null}
						</>
					) : null}
					<CodeBlockCopyButton value={code} />
				</CodeBlockActions>
			</CodeBlockHeader>

			{error ? (
				<div className="px-3 pt-2 text-xs text-muted-foreground" role="status">
					Could not render diagram: {error}
				</div>
			) : null}

			{showingCode ? (
				<CodeBlockContent>
					{lines.map((line, i) => (
						<CodeBlockLine key={i}>{line}</CodeBlockLine>
					))}
				</CodeBlockContent>
			) : url ? (
				<div className="p-3 pt-2">
					<button
						type="button"
						aria-label={file ? `Enlarge ${file} diagram` : "Enlarge Mermaid diagram"}
						className="flex w-full cursor-zoom-in justify-center rounded-md p-1 outline-none focus-visible:ring-1 focus-visible:ring-ring"
						onClick={() => setOpen(true)}
					>
						<img src={url} alt={file || "Mermaid diagram"} draggable={false} className="block max-h-[32rem] max-w-full object-contain" />
					</button>
				</div>
			) : (
				<div className="flex flex-col gap-2 p-3 pt-2">
					<Skeleton className="h-36 w-full rounded-md" />
				</div>
			)}

			{url ? <LightboxDialog open={open} onOpenChange={setOpen} src={url} alt={file || "Mermaid diagram"} title={file || "Diagram"} surface onCopy={onCopy} onShare={onShare} onAttach={onAttach} /> : null}
		</CodeBlock>
	);
});
