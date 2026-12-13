import {
	CopyIcon,
	DownloadIcon,
	EllipsisIcon,
	FileTextIcon,
	ImageIcon,
	PencilIcon,
	Trash2Icon,
} from "lucide-react";
import { memo, useCallback } from "react";
import { Button } from "@/components/ui/button";
import {
	DropdownMenu,
	DropdownMenuContent,
	DropdownMenuGroup,
	DropdownMenuItem,
	DropdownMenuSeparator,
	DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { cn } from "@/lib/utils";
import type { DesignFrameLayout } from "../../../src/design.ts";

interface FrameMenuProps {
	frame: DesignFrameLayout;
	exporting?: string;
	onRename: (file: string) => void;
	onDuplicate: (file: string) => void;
	onExportFile: (file: string, format: "pdf" | "png", scale?: number) => void;
	onExportHtml: (file: string) => void;
	onDelete: (file: string) => void;
}

export interface FrameHeaderProps extends FrameMenuProps {
	focused: boolean;
	setHeaderEl: (file: string, el: HTMLDivElement | null) => void;
	onPointerDown: (file: string, e: React.PointerEvent<HTMLDivElement>) => void;
	onPointerMove: (e: React.PointerEvent<HTMLDivElement>) => void;
	onPointerUp: (e: React.PointerEvent<HTMLDivElement>) => void;
}

export const FrameHeader = memo(function FrameHeader({
	focused,
	setHeaderEl,
	onPointerDown,
	onPointerMove,
	onPointerUp,
	...menu
}: FrameHeaderProps) {
	const { frame } = menu;
	const file = frame.file;
	const bindRef = useCallback((el: HTMLDivElement | null) => setHeaderEl(file, el), [file, setHeaderEl]);
	const handleDown = useCallback((e: React.PointerEvent<HTMLDivElement>) => onPointerDown(file, e), [file, onPointerDown]);

	return (
		<div
			ref={bindRef}
			data-slot="design-frame-header"
			data-frame-file={file}
			onPointerDown={handleDown}
			onPointerMove={onPointerMove}
			onPointerUp={onPointerUp}
			onPointerCancel={onPointerUp}
			className={cn(
				"@container absolute top-0 left-0 z-15 -mt-7 flex h-6 cursor-grab items-center gap-1 overflow-hidden rounded-t px-1 text-xs active:cursor-grabbing",
				focused ? "bg-active-fill font-medium text-foreground" : "text-muted-foreground hover:text-foreground",
			)}
		>
			<span
				className="flex min-w-0 flex-1 items-center gap-1 truncate font-mono"
				title={`${frame.label || file} · ${Math.round(frame.width)}×${Math.round(frame.height)}`}
			>
				{frame.kind === "image" ? <ImageIcon className="size-3 shrink-0 opacity-75" /> : null}
				<span className="truncate">{frame.label || file}</span>
			</span>
			<span className="hidden font-mono text-[11px] @[175px]:inline">
				{Math.round(frame.width)}×{Math.round(frame.height)}
			</span>
			<FrameMenu {...menu} className="hidden @[40px]:inline-flex" />
		</div>
	);
});

export function FrameMenu({ frame, exporting, onRename, onDuplicate, onExportFile, onExportHtml, onDelete, className }: FrameMenuProps & { className?: string }) {
	const file = frame.file;
	return (
		<DropdownMenu>
			<DropdownMenuTrigger render={<Button variant="ghost" size="icon-xs" className={className} aria-label={`Actions for ${file}`} />}>
				<EllipsisIcon />
			</DropdownMenuTrigger>
			<DropdownMenuContent align="end" className="w-fit min-w-56">
				<DropdownMenuGroup>
					<DropdownMenuItem className="whitespace-nowrap" onClick={() => onRename(file)}>
						<PencilIcon />
						Rename frame…
					</DropdownMenuItem>
					<DropdownMenuItem className="whitespace-nowrap" onClick={() => onDuplicate(file)}>
						<CopyIcon />
						Duplicate frame
					</DropdownMenuItem>
				</DropdownMenuGroup>
				{frame.kind === "html" ? (
					<>
						<DropdownMenuSeparator />
						<DropdownMenuGroup>
							<DropdownMenuItem className="whitespace-nowrap" disabled={Boolean(exporting)} onClick={() => onExportFile(file, "pdf")}>
								<FileTextIcon />
								Export PDF
							</DropdownMenuItem>
							<DropdownMenuItem className="whitespace-nowrap" disabled={Boolean(exporting)} onClick={() => onExportFile(file, "png", 2)}>
								<ImageIcon />
								Export PNG (2×)
							</DropdownMenuItem>
							<DropdownMenuItem className="whitespace-nowrap" disabled={Boolean(exporting)} onClick={() => onExportFile(file, "png", 1)}>
								<ImageIcon />
								Export PNG (1×)
							</DropdownMenuItem>
							<DropdownMenuItem className="whitespace-nowrap" onClick={() => onExportHtml(file)}>
								<DownloadIcon />
								Export standalone HTML
							</DropdownMenuItem>
						</DropdownMenuGroup>
					</>
				) : null}
				<DropdownMenuSeparator />
				<DropdownMenuGroup>
					<DropdownMenuItem variant="destructive" className="whitespace-nowrap" onClick={() => onDelete(file)}>
						<Trash2Icon />
						Delete frame…
					</DropdownMenuItem>
				</DropdownMenuGroup>
			</DropdownMenuContent>
		</DropdownMenu>
	);
}
