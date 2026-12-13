import { type ReactElement, type ReactNode, useId } from "react";
import { CheckIcon } from "lucide-react";
import { Field, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Popover, PopoverContent, PopoverDescription, PopoverHeader, PopoverTitle, PopoverTrigger } from "@/components/ui/popover";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { clampSectionColor, SECTION_COLORS } from "../section-colors.ts";

/**
 * Color picker for a sidebar collapsible section (a folder, a conversation group, or an agent):
 * None clears the tint, curated presets pick a restrained tone in one click, and Other lets the
 * owner choose any color while clamping saturation and lightness so the sidebar stays readable.
 */
export function SectionColorPicker({
	label,
	color,
	onChange,
	trigger,
	nativeButton = false,
	open,
	onOpenChange,
	children,
}: {
	/** Name of the folder, group, or agent shown in the popover heading. */
	label: string;
	/** Current `#rrggbb` tint, or undefined when uncolored. */
	color?: string;
	/** Called immediately with the clamped `#rrggbb` color, or undefined to clear. */
	onChange: (color: string | undefined) => void;
	/** Element the popover anchors to. */
	trigger: ReactElement;
	nativeButton?: boolean;
	open?: boolean;
	onOpenChange?: (open: boolean) => void;
	children?: ReactNode;
}) {
	const field = useId();
	const safe = clampSectionColor(color);
	const choice = !safe ? "none" : SECTION_COLORS.some((c) => c.hex === safe) ? safe : "other";
	return (
		<Popover open={open} onOpenChange={onOpenChange}>
			<PopoverTrigger render={trigger} nativeButton={nativeButton}>
				{children}
			</PopoverTrigger>
			<PopoverContent align="start" className="w-auto max-w-(--available-width)" data-slot="section-color-picker">
				<PopoverHeader>
					<PopoverTitle className="wrap-anywhere">Color of {label}</PopoverTitle>
					<PopoverDescription>Tints this section in the sidebar. Vivid picks are softened to stay readable.</PopoverDescription>
				</PopoverHeader>
				<ToggleGroup
					aria-label={`Color of ${label}`}
					variant="outline"
					size="sm"
					spacing={1}
					className="max-w-full flex-wrap"
					value={[choice]}
					onValueChange={(v) => v[0] && v[0] !== "other" && onChange(v[0] === "none" ? undefined : v[0])}
				>
					<ToggleGroupItem value="none" data-color="none">None</ToggleGroupItem>
					{SECTION_COLORS.map((c) => (
						<ToggleGroupItem key={c.hex} className="relative" value={c.hex} data-color={c.hex} aria-label={c.name} title={c.name}>
							{choice === c.hex ? <CheckIcon aria-hidden className="absolute top-0.5 right-0 size-2.5" /> : null}
							<span aria-hidden className="size-3.5 rounded-full border border-border/50" style={{ backgroundColor: c.hex }} />
						</ToggleGroupItem>
					))}
				</ToggleGroup>
				<Field orientation="horizontal">
					<FieldLabel htmlFor={`${field}-other`}>Other</FieldLabel>
					<Input
						id={`${field}-other`}
						name="section-color"
						type="color"
						className="w-10 shrink-0 p-0.5"
						value={safe ?? "#808080"}
						onChange={(e) => onChange(clampSectionColor(e.target.value))}
					/>
				</Field>
			</PopoverContent>
		</Popover>
	);
}
