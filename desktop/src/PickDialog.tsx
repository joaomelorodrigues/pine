import { useCallback, useMemo, useRef, useState } from "react";
import { useMediaQuery } from "usehooks-ts";
import { cn } from "cn";
import { AlertDialog, AlertDialogContent, AlertDialogDescription, AlertDialogHeader, AlertDialogTitle } from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { Command, CommandEmpty, CommandGroup, CommandInput, CommandItem, CommandList } from "@/components/ui/command";
import { Dialog, DialogClose, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { useNamedLine } from "./lists.tsx";
import type { Picker } from "./model.ts";
import { narrow } from "./text.ts";
import { ModelIcon } from "@/components/model-icon";
import { Skeleton } from "@/components/ui/skeleton";

export function PickDialog({ p }: { p: Picker }) {
	const [query, setQuery] = useState(p.initial ?? "");
	// A name to change starts selected up to its extension, as a file's name is renamed elsewhere; once the dialog has put the focus in it.
	// Kept between renders: a new ref is called again, and would select what was just typed.
	const select = useCallback(
		(el: HTMLInputElement | null) => {
			if (el && p.initial && p.selected !== undefined) requestAnimationFrame(() => el.setSelectionRange(0, p.selected!));
		},
		[p],
	);
	const shown = useMemo(() => (p.free ? p.items : narrow(query, p.items)), [query, p]);
	// In a removal picker both the action and its consequences have to be readable in full.
	const removal = p.items.some((i) => i.tone === "bad");
	const line = useNamedLine(query, p.current, !p.loading);
	const description = p.rename ? "Type a name, then Save." : p.free ? "Type a name and press Enter." : "Type to narrow the list, or choose with the arrows and Enter.";
	const save = () => {
		const typed = query.trim();
		// A name left as it was is no rename: it may be only the title shown for a conversation that has none.
		if (typed) p.done(p.rename && typed === p.initial?.trim() ? undefined : typed);
	};
	const list = (
		<Command
			{...line}
			shouldFilter={false}
			loop
			onKeyDown={(e) => {
				// Words of the owner's own count before the list where both are possible.
				if (e.key === "Enter" && p.free && query.trim()) (e.preventDefault(), save());
			}}
		>
			<CommandInput ref={select} placeholder={p.placeholder ?? "Type to narrow the list"} value={query} onValueChange={setQuery} />
			<CommandList className="scroll-fade" aria-busy={p.loading || undefined}>
				{/* The title shows as the group's heading: the dialog's own title is for screen readers. */}
				<CommandGroup heading={p.title} className="wrap-anywhere">
					{p.loading
						? ["w-1/2", "w-2/3", "w-2/5"].map((w) => (
								<div key={w} className="flex h-8 items-center px-2.5">
									<Skeleton className={cn("h-4", w)} />
								</div>
							))
						: shown.map((i) => (
								<CommandItem key={i.value} value={i.value} data-checked={i.value === p.current} data-variant={i.tone === "bad" ? "destructive" : undefined} onSelect={() => p.done(i.value)}>
									{removal ? (
										<span className="flex min-w-0 flex-col gap-0.5">
											{i.label}
											{i.about ? <span className="text-xs text-muted-foreground group-data-[selected=true]/command-item:text-inherit">{i.about}</span> : null}
										</span>
									) : (
										<>
											{i.model ? <ModelIcon model={i.model} /> : null}
											<span className={cn(i.about ? "max-w-3/5 flex-none truncate" : "min-w-0")}>{i.label}</span>
											{i.about ? <span className="min-w-0 truncate text-xs text-muted-foreground">{i.about}</span> : null}
										</>
									)}
								</CommandItem>
							))}
				</CommandGroup>
				{p.free || p.loading ? null : <CommandEmpty>No matches.</CommandEmpty>}
			</CommandList>
		</Command>
	);
	const close = (open: boolean) => open || p.done(undefined);
	// On a touch screen the dialog takes the focus itself, not its field: a focus nobody asked for raises the
	// on-screen keyboard over the list. The owner taps into the field to narrow it. Base UI does the same for
	// a dialog opened by a touch on its trigger, but this one is opened by the app, with no trigger.
	const touch = useMediaQuery("(pointer: coarse)");
	const popup = useRef<HTMLDivElement>(null);
	const initialFocus = touch ? popup : true;
	// A choice that cannot be taken back stays an alert dialog: announced as one, and not closed by a click beside it.
	// Its padding is the Command's alone, as in CommandDialog, so that both look alike.
	if (removal)
		return (
			<AlertDialog open onOpenChange={close}>
				<AlertDialogContent ref={popup} initialFocus={initialFocus} className="command-dialog-fit translate-y-0 grid-cols-1 gap-0 overflow-hidden p-0 data-[size=default]:sm:max-w-xl">
					<AlertDialogHeader className="sr-only">
						<AlertDialogTitle>{p.title}</AlertDialogTitle>
						<AlertDialogDescription>{description}</AlertDialogDescription>
					</AlertDialogHeader>
					{list}
				</AlertDialogContent>
			</AlertDialog>
		);
	// CommandDialog's own composition, with the focus said where it opens.
	return (
		<Dialog open onOpenChange={close}>
			<DialogHeader className="sr-only">
				<DialogTitle>{p.title}</DialogTitle>
				<DialogDescription>{description}</DialogDescription>
			</DialogHeader>
			<DialogContent ref={popup} initialFocus={initialFocus} showCloseButton={false} className={cn("grid-cols-1 overflow-hidden p-0 sm:max-w-xl", p.rename ? "gap-0" : "command-dialog-fit translate-y-0")}>
				{list}
				{p.rename ? (
					<DialogFooter className="mx-0 mb-0">
						<DialogClose render={<Button variant="ghost" />}>Cancel</DialogClose>
						<Button disabled={!query.trim()} onClick={save}>
							Save
						</Button>
					</DialogFooter>
				) : null}
			</DialogContent>
		</Dialog>
	);
}
