import { type ReactElement, type ReactNode, useId, useRef, useState } from "react";
import { CheckIcon } from "lucide-react";
import { Field, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { InputGroup, InputGroupAddon, InputGroupButton, InputGroupInput } from "@/components/ui/input-group";
import { Popover, PopoverContent, PopoverDescription, PopoverHeader, PopoverTitle, PopoverTrigger } from "@/components/ui/popover";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { AGENT_COLORS, isHex } from "../theme.ts";
import { AgentAvatar } from "./agent-avatar.tsx";
import { FACE_SHAPES, faceOf } from "./agent-face.tsx";

/** What an agent id may be: the daemon checks the same (`checkAgentId` in src/admin.ts). */
export const AGENT_ID = /^[a-z][a-z0-9_-]{1,30}$/;

/**
 * What an agent's initials may be: one or two graphemes, each a letter, a digit or an emoji, with no space or
 * control character. The daemon checks the same (`isInitials` in src/config.ts).
 */
export function isAgentInitials(v: string): boolean {
	if (!v || v.length > 32 || /[\p{White_Space}\p{Cc}]/u.test(v)) return false;
	const parts = [...new Intl.Segmenter(undefined, { granularity: "grapheme" }).segment(v)].map((g) => g.segment);
	return parts.length <= 2 && parts.every((g) => /^[\p{L}\p{N}\p{Extended_Pictographic}\p{Regional_Indicator}]/u.test(g));
}

/**
 * An agent's avatar, changed on the avatar itself: a popover with its color (None for the stock avatar, the
 * presets drawn as its avatar would be in each, and any other color), its shape, and initials (one or two characters in place of the
 * name's first letter). Every color pick is the change, at once ("none" takes the color away); the initials
 * is sent on Enter or when the field is left, and "none" (the None button, or an emptied field) takes it away.
 * `trigger` is what opens it: the avatar as a button on the agent's settings page; in the side bar, where the
 * avatar lies inside the button that folds the group, a mark over it that only the menu opens.
 */
export function AgentAvatarPicker({ agent, onChange, onInitials, onShape, trigger, nativeButton = true, open, onOpenChange, children }: { agent: { id: string; color?: string; initials?: string; shape?: string; main?: boolean }; onChange: (color: string) => void; onInitials: (initials: string) => void; onShape: (shape: string) => void; trigger: ReactElement; nativeButton?: boolean; open?: boolean; onOpenChange?: (open: boolean) => void; children?: ReactNode }) {
	const field = useId();
	const color = isHex(agent.color) ? agent.color.toLowerCase() : undefined;
	const shape = faceOf(agent.shape) ?? "none";
	const choice = !color ? "none" : AGENT_COLORS.some((c) => c.hex === color) ? color : "other";
	return (
		<Popover open={open} onOpenChange={onOpenChange}>
			<PopoverTrigger render={trigger} nativeButton={nativeButton}>
				{children}
			</PopoverTrigger>
			<PopoverContent align="start" className="w-auto max-w-(--available-width)" data-slot="agent-avatar-picker">
				<PopoverHeader>
					<PopoverTitle className="wrap-anywhere">Avatar of {agent.id}</PopoverTitle>
					<PopoverDescription>How the agent's avatar looks throughout the app.</PopoverDescription>
				</PopoverHeader>
				<ToggleGroup aria-label={`Shape of ${agent.id}`} size="lg" className="grid w-full grid-cols-6 gap-1" value={[shape]} onValueChange={(v) => v[0] && onShape(v[0])}>
					<ToggleGroupItem value="none" data-shape="none" className="h-12 px-1">None</ToggleGroupItem>
					{FACE_SHAPES.map((f) => (
						<ToggleGroupItem key={f} value={f} data-shape={f} aria-label={f} title={f} className="h-12 px-1">
							<AgentAvatar agent={{ id: agent.id, color, shape: f, main: agent.main }} size="default" alive />
						</ToggleGroupItem>
					))}
				</ToggleGroup>
				<ToggleGroup aria-label={`Color of ${agent.id}`} variant="outline" size="sm" className="max-w-full flex-wrap" value={[choice]} onValueChange={(v) => v[0] && v[0] !== "other" && onChange(v[0])}>
					<ToggleGroupItem value="none" data-color="none">None</ToggleGroupItem>
					{AGENT_COLORS.map((c) => (
						<ToggleGroupItem key={c.hex} className="relative" value={c.hex} data-color={c.hex} aria-label={c.name} title={c.name}>
							{choice === c.hex ? <CheckIcon aria-hidden className="absolute top-0.5 right-0 size-2.5" /> : null}
							<AgentAvatar agent={{ id: agent.id, color: c.hex, initials: agent.initials, shape: agent.shape, main: agent.main }} size="sm" />
						</ToggleGroupItem>
					))}
				</ToggleGroup>
				<Field orientation="horizontal">
					<FieldLabel htmlFor={`${field}-other`}>Other</FieldLabel>
					{/* Without a color of its own the input shows a neutral grey, which is no change until one is set there. */}
					<Input id={`${field}-other`} name="color" type="color" className="w-10 shrink-0 p-0.5" value={color ?? "#808080"} onChange={(e) => onChange(e.target.value)} />
				</Field>
				{/* Keyed by the initials in force, so that the field starts again from them once a change has landed. */}
				<AgentInitialsField key={agent.initials ?? ""} id={`${field}-initials`} agent={agent} onInitials={onInitials} />
			</PopoverContent>
		</Popover>
	);
}

/** The initials field: what is typed is checked as the daemon checks it, and only a valid change is sent. */
function AgentInitialsField({ id, agent, onInitials }: { id: string; agent: { id: string; initials?: string; main?: boolean }; onInitials: (initials: string) => void }) {
	const was = agent.initials ?? "";
	const [value, setValue] = useState(was);
	const text = value.trim();
	// Emptied, the field takes the initials away; blanks alone are no initials, as the daemon says too.
	const valid = !value || isAgentInitials(text);
	const send = () => valid && text !== was && onInitials(text || "none");
	return (
		<Field orientation="horizontal" data-invalid={!valid || undefined}>
			<FieldLabel htmlFor={id}>Initials</FieldLabel>
			<InputGroup className="w-32">
				<InputGroupInput
					id={id}
					data-field="initials"
					aria-invalid={!valid || undefined}
					placeholder={agent.main ? "" : agent.id.slice(0, 1).toUpperCase()}
					value={value}
					onChange={(e) => setValue(e.target.value)}
					onKeyDown={(e) => e.key === "Enter" && (e.preventDefault(), send())}
					onBlur={send}
				/>
				{was ? (
					<InputGroupAddon align="inline-end">
						<InputGroupButton data-action="initials-none" onClick={() => (setValue(""), onInitials("none"))}>None</InputGroupButton>
					</InputGroupAddon>
				) : null}
			</InputGroup>
		</Field>
	);
}

/**
 * An agent's name made editable where it is shown. Enter or leaving the field renames it, Escape keeps
 * the name. What is typed is written as an id is (lower case, "-" for a space), and one that cannot be an
 * id is marked and not sent.
 */
export function AgentNameInput({ id, onDone, className }: { id: string; onDone: (to?: string) => void; className?: string }) {
	const [value, setValue] = useState(id);
	// Enter ends it, and so does the blur that may follow: it is answered once.
	const ended = useRef(false);
	const valid = AGENT_ID.test(value);
	const finish = (keep: boolean) => {
		if (ended.current) return;
		ended.current = true;
		onDone(keep && valid && value !== id ? value : undefined);
	};
	return (
		<Input
			autoFocus
			data-field="rename"
			aria-label={`New name for ${id}`}
			aria-invalid={!valid || undefined}
			className={className}
			value={value}
			onFocus={(e) => e.currentTarget.select()}
			onChange={(e) => setValue(e.target.value.toLowerCase().replace(/\s+/g, "-"))}
			onKeyDown={(e) => {
				if (e.key === "Enter") (e.preventDefault(), finish(true));
				if (e.key === "Escape") (e.preventDefault(), e.stopPropagation(), finish(false));
			}}
			onBlur={() => finish(true)}
		/>
	);
}
