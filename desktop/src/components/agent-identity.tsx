import { type ReactElement, type ReactNode, useId, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogClose, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Field, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { InputGroup, InputGroupAddon, InputGroupButton, InputGroupInput } from "@/components/ui/input-group";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { AGENT_COLORS, isHex } from "../theme.ts";
import { agentNameTaken, isAgentName, tidyAgentName } from "../../../src/agent-name.ts";
import { AgentAvatar } from "./agent-avatar.tsx";
import { BLOUB_SHAPES, bloubShapeOf, EXPRESSIONS, MATERIALS } from "./agent-bloub.tsx";
import { ANIMAL_NAMES, PINE_NAMES } from "./bloub-shapes.ts";
import { agentName } from "../agent-names.ts";

/** The shapes to pick from, by group. */
const SHAPE_GROUPS: ReadonlyArray<readonly [string, readonly string[]]> = [["Basic", [...PINE_NAMES, ...BLOUB_SHAPES]], ["Animals", ANIMAL_NAMES]];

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

/** What the dialog can change of an avatar, as `updateAgent` takes it: "none" takes a color or the initials away. */
export type AvatarChange = { color?: string; initials?: string; shape?: string; material?: string; expression?: string };
type Look = { id: string; color?: string; initials?: string; shape?: string; material?: string; expression?: string; main?: boolean };

/**
 * An agent's avatar, changed in a dialog opened from the avatar itself: on the side, the avatar as it will look, its
 * style (Bloub's finishes) and initials (one or two characters in place of the drawing); beside it, a tab each for its
 * shape, its resting face and its color. Nothing is the agent's until Save, which sends only what differs; Cancel,
 * Escape and the X leave it as it was. `trigger` is what opens it: the avatar as a button on the agent's settings
 * page; in the side bar, where the avatar lies inside the button that folds the group, a mark over it that only the
 * menu opens.
 */
export function AgentAvatarPicker({ agent, onSave, trigger, nativeButton = true, open, onOpenChange, children }: { agent: Look; onSave: (change: AvatarChange) => void; trigger: ReactElement; nativeButton?: boolean; open?: boolean; onOpenChange?: (open: boolean) => void; children?: ReactNode }) {
	const [own, setOwn] = useState(false);
	const show = (next: boolean) => {
		setOwn(next);
		onOpenChange?.(next);
	};
	return (
		<Dialog open={open ?? own} onOpenChange={show}>
			<DialogTrigger render={trigger} nativeButton={nativeButton}>
				{children}
			</DialogTrigger>
			<DialogContent className="flex max-h-[calc(100dvh-2rem)] flex-col sm:max-w-3xl" data-slot="agent-avatar-picker">
				<DialogHeader>
					<DialogTitle className="wrap-anywhere">Avatar of {agentName(agent.id)}</DialogTitle>
					<DialogDescription>How the agent's avatar looks throughout the app.</DialogDescription>
				</DialogHeader>
				{/* Mounted only while the dialog is open, so that every opening starts from the avatar as it is. */}
				<AvatarDraft
					agent={agent}
					onSave={(change) => {
						if (Object.keys(change).length) onSave(change);
						show(false);
					}}
				/>
			</DialogContent>
		</Dialog>
	);
}

/** The picks not yet saved, and the two ways out. */
function AvatarDraft({ agent, onSave }: { agent: Look; onSave: (change: AvatarChange) => void }) {
	const field = useId();
	const [was] = useState(() => ({ color: isHex(agent.color) ? agent.color.toLowerCase() : undefined, initials: agent.initials ?? "", shape: agent.shape, material: agent.material, expression: agent.expression }));
	const [draft, setDraft] = useState(was);
	const [tab, setTab] = useState("shape");
	/** A pick of the drawing: the last choice counts, so it takes the initials away. */
	const pick = (look: Partial<typeof was>) => setDraft((d) => ({ ...d, ...look, initials: "" }));
	const { color } = draft;
	const initials = draft.initials.trim();
	const valid = !initials || isAgentInitials(initials);
	const lettered = valid && initials ? initials : undefined;
	const drawn = !lettered;
	const material = MATERIALS.find((m) => m === draft.material) ?? "flat";
	const shape = drawn ? bloubShapeOf(agent.id, agent.main, draft.shape) : undefined;
	const expression = drawn ? (EXPRESSIONS.find((e) => e === draft.expression) ?? "natural") : undefined;
	const choice = !color ? "none" : AGENT_COLORS.some((c) => c.hex === color) ? color : "other";
	const like = { id: agent.id, main: agent.main, color, shape: draft.shape, material: draft.material, expression: draft.expression };
	/** The avatar as Save would leave it: initials stand where no shape is drawn. */
	const next = lettered ? { ...like, shape: undefined, initials: lettered } : like;
	const name = agentName(agent.id);
	const save = () => {
		if (!valid) return;
		const change: AvatarChange = {};
		if (color !== was.color) change.color = color ?? "none";
		if (lettered) {
			if (lettered !== was.initials) change.initials = lettered;
			// Initials show only where no shape was chosen.
			if (was.shape) change.shape = "none";
		} else {
			if (was.initials) change.initials = "none";
			for (const key of ["shape", "material", "expression"] as const) if (draft[key] && draft[key] !== was[key]) change[key] = draft[key];
		}
		onSave(change);
	};
	/** One thing to pick: the avatar as it would look, over its name. */
	const tile = (value: string, label: string, look: Look, data?: Record<string, string>) => (
		<ToggleGroupItem key={value} value={value} aria-label={label} title={label} className="h-auto min-w-0 flex-col gap-1.5 px-1 py-2" {...data}>
			<AgentAvatar agent={look} size="lg" />
			<span className="max-w-full truncate text-xs font-normal text-muted-foreground capitalize">{label}</span>
		</ToggleGroupItem>
	);
	const grid = "grid w-full grid-cols-4 gap-1 sm:grid-cols-5";
	return (
		<>
			<div className="flex min-h-0 flex-col gap-4 overflow-y-auto sm:h-[32rem] sm:flex-row sm:overflow-hidden">
				<div className="flex shrink-0 flex-col gap-4 sm:w-56 sm:overflow-y-auto">
					<div className="flex justify-center rounded-xl bg-muted/50 py-3 sm:py-6">
						<AgentAvatar agent={next} size="lg" alive moving className="size-20 rounded-2xl *:rounded-2xl *:text-4xl after:rounded-2xl data-[size=lg]:size-20 sm:size-28 sm:data-[size=lg]:size-28" />
					</div>
					<div className="flex flex-col gap-1.5">
						<span aria-hidden className="text-xs font-medium text-muted-foreground">Style</span>
						<ToggleGroup aria-label={`Style of ${name}`} className="grid w-full grid-cols-4 gap-1 sm:grid-cols-2" value={drawn ? [material] : []} onValueChange={(v) => v[0] && pick({ material: v[0] })}>
							{MATERIALS.map((m) => tile(m, m, { ...like, material: m }, { "data-material": m }))}
						</ToggleGroup>
					</div>
					<Field data-invalid={!valid || undefined}>
						<FieldLabel htmlFor={`${field}-initials`}>Initials</FieldLabel>
						<InputGroup>
							<InputGroupInput
								id={`${field}-initials`}
								data-field="initials"
								aria-invalid={!valid || undefined}
								placeholder="AB"
								value={draft.initials}
								onChange={(e) => setDraft((d) => ({ ...d, initials: e.target.value }))}
								onKeyDown={(e) => e.key === "Enter" && !e.nativeEvent.isComposing && (e.preventDefault(), save())}
							/>
							{draft.initials ? (
								<InputGroupAddon align="inline-end">
									<InputGroupButton data-action="initials-none" onClick={() => setDraft((d) => ({ ...d, initials: "" }))}>None</InputGroupButton>
								</InputGroupAddon>
							) : null}
						</InputGroup>
					</Field>
				</div>
				<Tabs value={tab} onValueChange={(v) => setTab(String(v))} className="min-h-0 min-w-0 flex-1">
					<TabsList className="w-full shrink-0">
						<TabsTrigger value="shape">Shape</TabsTrigger>
						<TabsTrigger value="face">Expression</TabsTrigger>
						<TabsTrigger value="color">Color</TabsTrigger>
					</TabsList>
					<TabsContent value="shape" className="flex flex-col gap-4 sm:overflow-y-auto">
						{SHAPE_GROUPS.map(([group, names]) => (
							<section key={group} className="flex flex-col gap-1.5">
								<h3 className="text-xs font-medium text-muted-foreground">{group}</h3>
								<ToggleGroup aria-label={`${group} shapes of ${name}`} className={grid} value={shape ? [shape] : []} onValueChange={(v) => v[0] && pick({ shape: v[0] })}>
									{names.map((f) => tile(f, f, { ...like, shape: f }, { "data-shape": f }))}
								</ToggleGroup>
							</section>
						))}
					</TabsContent>
					<TabsContent value="face" className="sm:overflow-y-auto">
						<ToggleGroup aria-label={`Expression of ${name}`} className={grid} value={expression ? [expression] : []} onValueChange={(v) => v[0] && pick({ expression: v[0] })}>
							{EXPRESSIONS.map((e) => tile(e, e, { ...like, expression: e }, { "data-expression": e }))}
						</ToggleGroup>
					</TabsContent>
					<TabsContent value="color" className="flex flex-col gap-4 sm:overflow-y-auto">
						<ToggleGroup aria-label={`Color of ${name}`} className={grid} value={[choice]} onValueChange={(v) => v[0] && v[0] !== "other" && setDraft((d) => ({ ...d, color: v[0] === "none" ? undefined : v[0] }))}>
							{[{ hex: "none", name: "None" }, ...AGENT_COLORS].map((c) => tile(c.hex, c.name, { ...next, color: c.hex === "none" ? undefined : c.hex }, { "data-color": c.hex }))}
						</ToggleGroup>
						<Field orientation="horizontal">
							<FieldLabel htmlFor={`${field}-other`}>Other color</FieldLabel>
							{/* Without a color of its own the input shows a neutral grey, which is no change until one is set there. */}
							<Input id={`${field}-other`} name="color" type="color" className="w-10 shrink-0 p-0.5" value={color ?? "#808080"} onChange={(e) => setDraft((d) => ({ ...d, color: e.target.value.toLowerCase() }))} />
						</Field>
					</TabsContent>
				</Tabs>
			</div>
			<DialogFooter>
				<DialogClose render={<Button variant="outline" />}>Cancel</DialogClose>
				<Button disabled={!valid} onClick={save} data-action="avatar-save">Save</Button>
			</DialogFooter>
		</>
	);
}

/**
 * An agent's name made editable where it is shown. Enter or leaving the field names it, Escape keeps the name. An
 * empty field takes the name away, so that its id is shown again. What cannot be a name, or is what another agent
 * goes by, is marked and not sent. Its id is not changed here.
 */
export function AgentNameInput({ id, agents, onDone, className }: { id: string; agents: ReadonlyArray<{ id: string; name?: string }>; onDone: (name?: string) => void; className?: string }) {
	const was = agentName(id);
	const [value, setValue] = useState(was);
	// Enter ends it, and so does the blur that may follow: it is answered once.
	const ended = useRef(false);
	const name = tidyAgentName(value);
	const valid = !name || name === id || (isAgentName(name) && !agentNameTaken(agents, id, name));
	const finish = (keep: boolean) => {
		if (ended.current) return;
		ended.current = true;
		onDone(keep && valid && name !== was ? (name === id ? "" : name) : undefined);
	};
	return (
		<Input
			autoFocus
			data-field="rename"
			aria-label={`New name for ${was}`}
			aria-invalid={!valid || undefined}
			className={className}
			placeholder={id}
			value={value}
			onFocus={(e) => e.currentTarget.select()}
			onChange={(e) => setValue(e.target.value)}
			onKeyDown={(e) => {
				if (e.nativeEvent.isComposing) return;
				if (e.key === "Enter") (e.preventDefault(), finish(true));
				if (e.key === "Escape") (e.preventDefault(), e.stopPropagation(), finish(false));
			}}
			onBlur={() => finish(true)}
		/>
	);
}
