import { type ReactElement, type ReactNode, useId, useState } from "react";
import { CheckIcon } from "lucide-react";
import { Field, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { InputGroup, InputGroupAddon, InputGroupButton, InputGroupInput } from "@/components/ui/input-group";
import { Popover, PopoverContent, PopoverDescription, PopoverHeader, PopoverTitle, PopoverTrigger } from "@/components/ui/popover";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { clampSectionColor, isZoneIcon, SECTION_COLORS } from "../section-colors.ts";

/**
 * Style picker for a sidebar collapsible section (a folder, a conversation group, or a zone):
 * None clears the tint, curated presets pick a restrained tone in one click, and Other lets the
 * owner choose any color while clamping saturation and lightness so the sidebar stays readable.
 * When `onIcon` is provided (custom zones), also offers an Icon field for a single emoji.
 */
export function SectionColorPicker({
	label,
	color,
	icon,
	onChange,
	onIcon,
	trigger,
	nativeButton = false,
	open,
	onOpenChange,
	children,
}: {
	/** Name of the folder, group, or zone shown in the popover heading. */
	label: string;
	/** Current `#rrggbb` tint, or undefined when uncolored. */
	color?: string;
	/** Current explicit single-emoji icon (custom zones only). */
	icon?: string;
	/** Called immediately with the clamped `#rrggbb` color, or undefined to clear. */
	onChange: (color: string | undefined) => void;
	/** When supplied, renders the Icon field and switches the popover heading to "Style of …". */
	onIcon?: (icon: string | undefined) => void;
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
					<PopoverTitle className="wrap-anywhere">{onIcon ? `Style of ${label}` : `Color of ${label}`}</PopoverTitle>
					<PopoverDescription>
						{onIcon
							? "Sets this zone's color and icon in the sidebar. Vivid picks are softened to stay readable."
							: "Tints this section in the sidebar. Vivid picks are softened to stay readable."}
					</PopoverDescription>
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
				{onIcon ? (
					<SectionIconField key={icon ?? ""} id={`${field}-icon`} icon={icon} onIcon={onIcon} />
				) : null}
			</PopoverContent>
		</Popover>
	);
}

/** Single-emoji icon field: validated as the daemon validates it; Enter or blur sends, None clears. */
function SectionIconField({ id, icon, onIcon }: { id: string; icon?: string; onIcon: (icon: string | undefined) => void }) {
	const was = icon ?? "";
	const [value, setValue] = useState(was);
	const text = value.trim();
	const valid = !value || isZoneIcon(text);
	const send = () => valid && text !== was && onIcon(text || undefined);
	return (
		<Field orientation="horizontal" data-invalid={!valid || undefined}>
			<FieldLabel htmlFor={id}>Icon</FieldLabel>
			<InputGroup className="w-32">
				<InputGroupInput
					id={id}
					data-field="zone-icon"
					aria-invalid={!valid || undefined}
					placeholder="Emoji"
					value={value}
					onChange={(e) => setValue(e.target.value)}
					onKeyDown={(e) => e.key === "Enter" && (e.preventDefault(), send())}
					onBlur={send}
				/>
				{was ? (
					<InputGroupAddon align="inline-end">
						<InputGroupButton data-action="icon-none" onClick={() => (setValue(""), onIcon(undefined))}>None</InputGroupButton>
					</InputGroupAddon>
				) : null}
			</InputGroup>
		</Field>
	);
}
