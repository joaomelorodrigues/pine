// An agent's instruction files (AGENTS.md, SOUL.md, TOOLS.md, MEMORY.md, and your rules for it), one tab each
// over an editor: the same part on the agent's page in Settings and in the side panel's Agent tab. With it, the
// tabs themselves (also for the files for all agents), their shape while they load, and the bar that keeps
// unsaved changes in sight.
import { type ReactNode, useEffect, useState } from "react";
import { Pulse } from "@/components/pulse";
import { ScrollContent } from "@/components/scroll-content";
import { Button } from "@/components/ui/button";
import { Item, ItemActions, ItemContent, ItemTitle } from "@/components/ui/item";
import { ScrollArea } from "@/components/ui/scroll-area";
import { Skeleton } from "@/components/ui/skeleton";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { useTabStrip } from "@/hooks/use-tab-strip";
import type { AgentDetail } from "./api.ts";
import { Editor } from "./Editor.tsx";

export type AgentFileKey = keyof AgentDetail["files"];

/** Keep edits over the old data until the saved version arrives. Neither a background reload nor
 * the completion of an earlier save should discard what the owner typed in the meantime. */
export function usePendingEdits<T>(data: unknown) {
	const [edits, setEdits] = useState<Record<string, T>>({});
	const [sent, setSent] = useState<typeof edits>();
	useEffect(() => {
		if (!data || !sent) return;
		setSent(undefined);
		setEdits((now) => Object.fromEntries(Object.entries(now).filter(([key, value]) => !Object.hasOwn(sent, key) || value !== sent[key])));
		// Wait for the next read, not just the write. Until then a second save would repeat the same changes.
		// eslint-disable-next-line react-hooks/exhaustive-deps
	}, [data]);
	return [edits, setEdits, () => setSent(edits), !!sent] as const;
}

/** The files of an agent, in the order of their tabs: which the owner changes here, and which only the agent or the owner's own hand does. */
export const AGENT_FILES: Array<{ key: "instructions" | "soul" | "tooling" | "memory" | "rules"; label: string; name: string; about: string; edit: boolean }> = [
	{ key: "instructions", label: "AGENTS.md", name: "AGENTS.md", about: "What the agent is for and how it works. The agent keeps this file up to date, and you can change it here.", edit: true },
	{ key: "soul", label: "SOUL.md", name: "SOUL.md", about: "The agent's character and tone.", edit: true },
	{ key: "tooling", label: "TOOLS.md", name: "TOOLS.md", about: "How this agent prefers to use tools, on top of the notes for all agents. May be empty.", edit: true },
	{ key: "memory", label: "MEMORY.md", name: "MEMORY.md", about: "Notes the agent keeps to remember things between conversations. You and the agent can edit this file.", edit: true },
	{ key: "rules", label: "Your rules", name: "agents/<id>/AGENTS.md", about: "Your rules for this agent, which the agent reads and cannot change. Edit the file in pine's home.", edit: false },
];

/** The files whose text was changed here and not saved yet: only those that are changed here at all. */
export const changedFiles = (files: AgentDetail["files"], texts: Partial<Record<AgentFileKey, string>>) => AGENT_FILES.filter((f) => f.edit && texts[f.key] !== undefined && texts[f.key] !== (files[f.key] ?? ""));

/**
 * An agent's files, one tab each: what the file is for, and the file in an editor, read only where the owner
 * does not change it here. `texts` holds what was typed and not saved, which the page keeps: it knows what
 * else is unsaved, and saves all of it at once (`onSave`, also ⌘S in the editor).
 */
export function AgentFiles({ id, files, texts, onText, onSave, focus }: { id: string; files: AgentDetail["files"]; texts: Partial<Record<AgentFileKey, string>>; onText: (key: AgentFileKey, text: string) => void; onSave: () => void; focus?: { key: AgentFileKey; seq: number } }) {
	const [file, setFile] = useState<AgentFileKey>(focus?.key ?? "instructions");
	useEffect(() => {
		if (focus) setFile(focus.key);
	}, [focus?.seq]);
	return (
		// The agent's four files always have their tab, MEMORY.md also before the agent wrote one; your rules only when there are some.
		<FileTabs files={AGENT_FILES.filter((f) => f.key !== "rules" || files.rules !== undefined)} value={file} onChange={setFile}>
			{(key) => (
				<div className="flex h-72 min-w-0 overflow-hidden rounded-lg border">
					<Editor key={`${id}:${key}`} file={`${key}.md`} text={texts[key] ?? files[key] ?? ""} readOnly={!AGENT_FILES.find((f) => f.key === key)!.edit} onChange={(v) => onText(key, v)} onSave={onSave} />
				</div>
			)}
		</FileTabs>
	);
}

export { useTabStrip as useFileTabStrip };

/** Files to read and change, one tab each: what the file is for, and the file in an editor. */
export function FileTabs<K extends string>({ files, value, onChange, children }: { files: Array<{ key: K; label: string; about?: string }>; value: K; onChange: (v: K) => void; children: (key: K) => ReactNode }) {
	const strip = useTabStrip(value, true);
	return (
		<Tabs value={value} onValueChange={onChange} className="min-w-0">
			<ScrollArea className="flex w-fit max-w-full min-w-0 flex-col rounded-lg bg-muted *:data-[slot=scroll-area-viewport]:scroll-fade-x">
				<ScrollContent className="min-w-fit">
					<TabsList ref={strip} activateOnFocus className="justify-start gap-1 rounded-none bg-transparent">
						{files.map((f) => (
							<TabsTrigger key={f.key} value={f.key}>
								{f.label}
							</TabsTrigger>
						))}
					</TabsList>
				</ScrollContent>
			</ScrollArea>
			{files.map((f) => (
				<TabsContent key={f.key} value={f.key} className="flex min-w-0 flex-col gap-2">
					{f.about ? <p className="text-muted-foreground">{f.about}</p> : null}
					{children(f.key)}
				</TabsContent>
			))}
		</Tabs>
	);
}

/** A set of file tabs over an editor, on its first load. */
export function FilesSkeleton({ shared = false }: { shared?: boolean }) {
	return (
		<div data-slot="files-skeleton" className="@container flex min-w-0 flex-col gap-2" aria-hidden>
			<div className="flex gap-1 overflow-hidden">
				{Array.from({ length: shared ? 3 : 4 }, (_, i) => <Skeleton key={i} className="h-8 w-22 shrink-0" />)}
			</div>
			<div className="flex flex-col gap-1 py-0.5">
				<Skeleton className="h-4 w-11/12" />
				<Skeleton className={shared ? "h-4 w-4/5 @md:hidden" : "h-4 w-5/6 @2xl:hidden"} />
				{shared ? null : <Skeleton className="h-4 w-1/3 @sm:hidden" />}
			</div>
			<Skeleton className={shared ? "h-96 w-full" : "h-72 w-full"} />
		</div>
	);
}

/**
 * The bar that keeps a page's unsaved changes in sight at its foot, wherever the change was made: what is
 * changed, Discard and Save changes. It sticks over the page as it scrolls, so it has the page's own ground
 * and a shadow, and stays above what scrolls under it.
 */
export function UnsavedBar({ busy, invalid, discard, save, children }: { busy: boolean; invalid?: boolean; discard: () => void; save: () => void; children: ReactNode }) {
	return (
		<Item variant="outline" size="sm" data-unsaved="" className="sticky bottom-4 z-20 bg-popover shadow-lg">
			<ItemContent className="min-w-0 basis-40">
				<ItemTitle className="line-clamp-none max-w-full wrap-anywhere">{children}</ItemTitle>
			</ItemContent>
			<ItemActions className="ms-auto max-w-full flex-wrap justify-end">
				<Button variant="ghost" disabled={busy} onClick={discard}>Discard</Button>
				<Button disabled={busy || invalid} onClick={save}>{busy ? <><Pulse label="Saving" data-icon="inline-start" />Saving…</> : "Save changes"}</Button>
			</ItemActions>
		</Item>
	);
}
