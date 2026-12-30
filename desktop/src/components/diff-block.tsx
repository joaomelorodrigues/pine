import { FileCodeIcon } from "lucide-react";
import { memo, type ReactNode, useMemo } from "react";
import { CodeBlock, CodeBlockActions, CodeBlockContent, CodeBlockCopyButton, CodeBlockFooter, CodeBlockHeader, CodeBlockLine, CodeBlockTitle } from "@/components/ui/code-block";
import { parseDiffLines } from "@/lib/diff-lines";
import { cn } from "@/lib/utils";

/**
 * A unified diff in pine's colors, shared by the Changes panel, chat markdown blocks, memory
 * update cards, and the manual. Line variants carry pine's semantic diff roles (`--add`, `--del`,
 * `--info`) from `index.css`; with a header (`title`, `actions`, `language`, or `file`), actions
 * sit in the header as in `AnswerCode`, and without one Copy floats on hover/focus as in `Printed`.
 */
export const DiffBlock = memo(function DiffBlock({
	text,
	language,
	file,
	title,
	actions,
	footer,
	size = "default",
	wrap,
	className,
	headerClassName,
	contentClassName,
	...props
}: {
	text: string;
	language?: string;
	file?: string;
	title?: ReactNode;
	actions?: ReactNode;
	footer?: ReactNode;
	size?: "default" | "sm";
	wrap?: boolean;
	className?: string;
	headerClassName?: string;
	contentClassName?: string;
} & Omit<React.ComponentProps<"div">, "title">) {
	const lines = useMemo(() => parseDiffLines(text), [text]);
	const headed = Boolean(title || actions || file || language);
	return (
		<CodeBlock data-diff="" data-language={language || undefined} size={size} className={cn("select-text", className)} {...props}>
			{headed ? (
				<CodeBlockHeader className={headerClassName}>
					{title ? (
						<CodeBlockTitle className="flex items-center gap-1.5">{title}</CodeBlockTitle>
					) : file ? (
						<CodeBlockTitle title={file}>
							<FileCodeIcon />
							{file}
						</CodeBlockTitle>
					) : language ? (
						<CodeBlockTitle>{language}</CodeBlockTitle>
					) : null}
					<CodeBlockActions>{actions ?? <CodeBlockCopyButton value={text} />}</CodeBlockActions>
				</CodeBlockHeader>
			) : (
				<CodeBlockActions>
					<CodeBlockCopyButton value={text} />
				</CodeBlockActions>
			)}
			<CodeBlockContent wrap={wrap} className={cn("leading-normal", contentClassName)}>
				{lines.map((line, i) => {
					if (line.kind === "hunk") return <CodeBlockLine key={i} variant="highlighted">{line.text}</CodeBlockLine>;
					if (line.kind === "added") return <CodeBlockLine key={i} variant="added">{line.text}</CodeBlockLine>;
					if (line.kind === "removed") return <CodeBlockLine key={i} variant="removed">{line.text}</CodeBlockLine>;
					if (line.kind === "file" || line.kind === "meta") return <CodeBlockLine key={i} data-diff-kind={line.kind}>{line.text}</CodeBlockLine>;
					return <CodeBlockLine key={i}>{line.text}</CodeBlockLine>;
				})}
			</CodeBlockContent>
			{footer ? <CodeBlockFooter className="flex-wrap justify-between border-t border-border/60 pt-2.5">{footer}</CodeBlockFooter> : null}
		</CodeBlock>
	);
});
