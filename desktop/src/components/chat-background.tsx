import { useEffect, useId, useRef, useState, useSyncExternalStore, type CSSProperties, type ReactNode } from "react";
import { CheckIcon, ImagePlusIcon } from "lucide-react";
import { cn } from "cn";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Field, FieldError, FieldLabel } from "@/components/ui/field";
import { Slider } from "@/components/ui/slider";
import { Spinner } from "@/components/ui/spinner";
import { agentName } from "../agent-names.ts";
import { backgroundFrom, type Background, dimOf, isScene, MAX_DIM, PRESETS, tintOf } from "../backgrounds.ts";
import { store } from "../model.ts";
import { SCENES, sceneUrl } from "../scenes.ts";

const useStore = <T,>(read: () => T): T => useSyncExternalStore(store.subscribe, read);

/** The layers of a background, filling what they are in. `picture` is its bytes, once they are here. */
function Layers({ background, picture, color }: { background: Background; picture?: string; color?: string }) {
	const fill = "absolute inset-0";
	const src = "preset" in background ? sceneUrl(background.preset) : picture;
	if ("preset" in background && !src) {
		const preset = PRESETS.find((p) => p.id === background.preset);
		// One of a newer app's: nothing, rather than another one.
		return preset ? <div className={fill} style={{ "--tint": tintOf(color) } as CSSProperties}>{preset.layers.map((style, i) => <div key={i} className={fill} style={style} />)}</div> : null;
	}
	return src ? (
		<>
			<img src={src} alt="" draggable={false} className={cn(fill, "size-full object-cover", "preset" in background && "object-bottom")} />
			<div className={fill} style={{ backgroundColor: `color-mix(in srgb, var(--bg) ${dimOf(background) ?? 0}%, transparent)` }} />
		</>
	) : null;
}

/** What kind of background an agent's conversations have, for what stands on it (index.css): a scene is a picture too. */
export const useBackgroundKind = (agent: string): "preset" | "picture" | undefined =>
	useStore(() => {
		const background = store.chatBackgrounds[agent];
		return background && ("picture" in background || isScene(background.preset) ? "picture" : "preset");
	});

/** A background as a small picture of a window: the whole of it, not a corner. `fine` for one whose lines would be lost that small. */
function Miniature({ fine, ...props }: Parameters<typeof Layers>[0] & { fine?: boolean }) {
	return <span className={cn("absolute top-0 left-0 -z-10 origin-top-left", fine ? "size-[150%] scale-[.6667]" : "size-[400%] scale-25")}><Layers {...props} /></span>;
}

/** What lies behind an agent's conversation. Its parent is `relative isolate` and has the theme's background. */
export function ChatBackground({ agent }: { agent: string }) {
	const background = useStore(() => store.chatBackgrounds[agent]);
	const picture = useStore(() => store.backgroundPictures.get(agent)?.data);
	const color = useStore(() => store.agent(agent)?.color);
	const name = background && "picture" in background ? background.picture : undefined;
	useEffect(() => void (name && store.loadBackgroundPicture(agent, name)), [agent, name]);
	if (!background) return null;
	return (
		<div aria-hidden data-slot="chat-background" className="pointer-events-none absolute inset-0 -z-10 overflow-hidden">
			<Layers background={background} picture={picture} color={color} />
		</div>
	);
}

function Tile({ label, on, onClick, children, action }: { label: string; on: boolean; onClick: () => void; children?: ReactNode; action: string }) {
	return (
		<div className="flex min-w-0 flex-col items-center gap-1">
			<button type="button" data-action={action} aria-pressed={on} aria-label={label} onClick={onClick} className={cn("relative isolate flex h-16 w-full items-center justify-center overflow-hidden rounded-lg border bg-background outline-none focus-visible:ring-3 focus-visible:ring-ring/50", on ? "border-ring ring-1 ring-ring" : "hover:border-muted-foreground/50")}>
				{children}
				{on ? <span className="absolute top-1 right-1 flex size-4 items-center justify-center rounded-full bg-foreground text-background"><CheckIcon className="size-3" /></span> : null}
			</button>
			<span aria-hidden className="max-w-full truncate text-xs text-muted-foreground">{label}</span>
		</div>
	);
}

const GRID = "grid grid-cols-[repeat(auto-fill,minmax(5.5rem,1fr))] gap-3";

/** Chooses what lies behind an agent's conversations. Saved at once. */
export function BackgroundPicker({ agent }: { agent: string }) {
	const id = useId();
	const file = useRef<HTMLInputElement>(null);
	const background = useStore(() => store.chatBackgrounds[agent]);
	const picture = useStore(() => store.backgroundPictures.get(agent)?.data);
	const color = useStore(() => store.agent(agent)?.color);
	const [busy, setBusy] = useState(false);
	const [error, setError] = useState<string>();
	const own = background && "picture" in background ? background : undefined;
	useEffect(() => void (own && store.loadBackgroundPicture(agent, own.picture)), [agent, own?.picture]);
	const preset = background && "preset" in background ? background.preset : undefined;
	const dim = dimOf(background);
	const pick = (next: Parameters<typeof store.setBackground>[1]) => (setError(undefined), void store.setBackground(agent, next));
	const choose = async (chosen: File | undefined) => {
		if (!chosen) return;
		setError(undefined);
		setBusy(true);
		try {
			await store.setBackground(agent, { picture: await backgroundFrom(chosen), dim: own?.dim ?? 50 });
		} catch (e) {
			setError(e instanceof Error ? e.message : String(e));
		} finally {
			setBusy(false);
		}
	};
	return (
		<div data-slot="background-picker" className="flex flex-col gap-4">
			<div role="group" aria-label="Chat background" className={GRID}>
				<Tile label="None" action="background-none" on={!background} onClick={() => pick({})} />
				{PRESETS.map((p) => (
					<Tile key={p.id} label={p.name} action={`background-${p.id}`} on={preset === p.id} onClick={() => pick({ preset: p.id })}>
						<Miniature background={{ preset: p.id }} color={color} fine={p.fine} />
					</Tile>
				))}
				<Tile label={own ? "Your picture" : "Picture…"} action="background-picture" on={Boolean(own)} onClick={() => file.current?.click()}>
					{own ? <Miniature background={own} picture={picture} /> : null}
					{busy ? <Spinner /> : own ? null : <ImagePlusIcon className="size-5 text-muted-foreground" />}
				</Tile>
				<input ref={file} type="file" accept="image/png,image/jpeg,image/webp,image/gif,image/avif" aria-label="Background picture" hidden onChange={(e) => (void choose(e.target.files?.[0]), (e.target.value = ""))} />
			</div>
			<div className="flex flex-col gap-2">
				<h3 id={`${id}-scenes`} className="text-xs font-medium text-muted-foreground">Scenes</h3>
				<div role="group" aria-labelledby={`${id}-scenes`} className={GRID}>
					{SCENES.map((scene) => (
						<Tile key={scene.id} label={scene.name} action={`background-${scene.id}`} on={preset === scene.id} onClick={() => pick({ preset: scene.id })}>
							<span className="absolute inset-0 -z-10"><Layers background={{ preset: scene.id, dim: 0 }} /></span>
						</Tile>
					))}
				</div>
			</div>
			{error ? <FieldError>{error}</FieldError> : null}
			{dim !== undefined ? (
				<Field orientation="horizontal">
					<FieldLabel htmlFor={id} className="flex-none">Dim</FieldLabel>
					<Slider id={id} aria-label="Dim the picture" min={0} max={MAX_DIM} step={5} value={[dim]} onValueChange={(v) => store.previewBackgroundDim(agent, Array.isArray(v) ? v[0] : v)} onValueCommitted={(v) => pick({ dim: Array.isArray(v) ? v[0] : v })} />
					{own ? <Button variant="outline" size="sm" data-action="change-background-picture" onClick={() => file.current?.click()}>Change…</Button> : null}
				</Field>
			) : null}
		</div>
	);
}

/** The picker in a dialog of its own, from the agent's menu. */
export function BackgroundDialog() {
	const agent = useStore(() => store.choosingBackground);
	return (
		<Dialog open={Boolean(agent)} onOpenChange={(open) => !open && store.chooseBackground(undefined)}>
			<DialogContent className="max-h-[calc(100dvh-2rem)] overflow-y-auto sm:max-w-xl">
				<DialogHeader>
					<DialogTitle>Chat background</DialogTitle>
					<DialogDescription>Behind every chat with {agent ? agentName(agent) : "this agent"}, on all your devices.</DialogDescription>
				</DialogHeader>
				{agent ? <BackgroundPicker agent={agent} /> : null}
			</DialogContent>
		</Dialog>
	);
}
