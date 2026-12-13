import { CodeIcon, EyeIcon, FileTextIcon } from "lucide-react";
import { memo, useEffect, useId, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { Button } from "@/components/ui/button";
import { CodeBlock, CodeBlockActions, CodeBlockContent, CodeBlockCopyButton, CodeBlockFooter, CodeBlockHeader, CodeBlockLine, CodeBlockTitle } from "@/components/ui/code-block";
import { Separator } from "@/components/ui/separator";
import { cn } from "@/lib/utils";

const PREVIEW_HEADING_FLUSH = "[&_[data-slot=markdown]>*:first-child]:mt-0 [&_[data-slot=markdown]>*:first-child>:first-child]:mt-0";

/**
 * Renders a fenced Markdown code block inside a stock `CodeBlock` frame. Defaults to source view
 * with a one-click preview toggle (`EyeIcon` / `CodeIcon`), raw-source copy button, and capped
 * inline height with stock `CodeBlockFooter` ("Show more"). Stays in source view while
 * `incomplete` (streaming).
 */
export const MarkdownBlock = memo(function MarkdownBlock({
	code,
	language = "markdown",
	file,
	incomplete = false,
	defaultPreview = false,
	sourceLines,
	renderPreview,
	className,
}: {
	code: string;
	language?: string;
	file?: string;
	incomplete?: boolean;
	/** Start in rendered preview mode (used in stories; chat blocks default to source). */
	defaultPreview?: boolean;
	/** Pre-highlighted lines from `useCodeLines`; falls back to plain lines when omitted. */
	sourceLines?: ReactNode[];
	/** Renders the sanitized Markdown preview on demand (called only when preview is active). */
	renderPreview: () => ReactNode;
	className?: string;
}) {
	const [showPreview, setShowPreview] = useState(defaultPreview);
	const [expanded, setExpanded] = useState(false);
	const [overflows, setOverflows] = useState(false);
	const previewId = useId();
	const previewRef = useRef<HTMLDivElement>(null);

	const previewing = showPreview && !incomplete;
	const lines = sourceLines ?? code.split("\n");

	// Measure whether the capped inline preview overflows so "Show more" only appears for tall blocks.
	useLayoutEffect(() => {
		if (!previewing || expanded) return;
		const el = previewRef.current;
		if (!el) return;
		el.scrollTop = 0;
		const measure = () => setOverflows(el.scrollHeight > el.clientHeight + 4);
		measure();
		if (typeof ResizeObserver === "undefined") return;
		const observer = new ResizeObserver(measure);
		observer.observe(el);
		return () => observer.disconnect();
	}, [previewing, expanded, code]);

	// Reset collapse state when leaving preview mode so returning starts cleanly capped.
	useEffect(() => {
		if (!previewing) {
			setExpanded(false);
			setOverflows(false);
		}
	}, [previewing]);

	return (
		<CodeBlock data-markdown-block="" data-language={language || "markdown"} data-mode={previewing ? "preview" : "source"} className={className}>
			<CodeBlockHeader>
				{file ? (
					<CodeBlockTitle title={file}>
						<FileTextIcon />
						{file}
					</CodeBlockTitle>
				) : (
					<CodeBlockTitle>{language || "markdown"}</CodeBlockTitle>
				)}
				<CodeBlockActions>
					{!incomplete ? (
						<Button
							variant="ghost"
							size="icon-xs"
							data-action="toggle-preview"
							aria-label={previewing ? "Show source" : "Show preview"}
							aria-pressed={previewing}
							title={previewing ? "Show source" : "Show preview"}
							onClick={() => setShowPreview((v) => !v)}
						>
							{previewing ? <CodeIcon /> : <EyeIcon />}
						</Button>
					) : null}
					<CodeBlockCopyButton value={code} />
				</CodeBlockActions>
			</CodeBlockHeader>

			{previewing ? (
				<>
					<Separator className="mt-2.5" />
					<div
						id={previewId}
						ref={previewRef}
						data-slot="markdown-block-preview"
						onFocus={(event) => {
							// A keyboard jump to a clipped link must expand the preview, not scroll a hidden overflow box.
							const box = event.currentTarget;
							if (!expanded && (box.scrollTop || event.target.getBoundingClientRect().bottom > box.getBoundingClientRect().bottom)) setExpanded(true);
						}}
						className={cn(
							"px-4 py-3 text-read",
							PREVIEW_HEADING_FLUSH,
							!expanded && "max-h-96 overflow-y-hidden",
							!expanded && overflows && "scroll-fade-y",
						)}
					>
						{renderPreview()}
					</div>
					{overflows || expanded ? (
						<CodeBlockFooter className="justify-center border-t pt-2">
							<Button
								variant="ghost"
								size="xs"
								aria-expanded={expanded}
								aria-controls={previewId}
								onClick={() => setExpanded((v) => !v)}
							>
								{expanded ? "Show less" : "Show more"}
							</Button>
						</CodeBlockFooter>
					) : null}
				</>
			) : (
				<CodeBlockContent>
					{lines.map((line, i) => (
						<CodeBlockLine key={i}>{line}</CodeBlockLine>
					))}
				</CodeBlockContent>
			)}
		</CodeBlock>
	);
});
