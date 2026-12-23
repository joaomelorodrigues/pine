// Global auto-title proposal toast: lets the owner apply, regenerate, or keep the current title
// without silently renaming conversations behind their back, with a "Don't ask again" checkbox
// tied to `defaults.chatTitles` ("ask" -> "auto").
import { RefreshCwIcon, SparklesIcon } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Spinner } from "@/components/ui/spinner";
import {
	createToastManager,
	Toast,
	ToastClose,
	ToastContent,
	ToastDescription,
	ToastPortal,
	ToastProvider,
	ToastTitle,
	ToastViewport,
	toast,
	useToastManager,
} from "@/components/ui/toast";
import { store, type TitleSuggestion, useModel } from "./model.ts";
import { errText } from "./text.ts";

const titleToasts = createToastManager();

function TitleSuggestionCard({ item }: { item: TitleSuggestion }) {
	const s = useModel(store);
	const [alwaysAuto, setAlwaysAuto] = useState(false);
	const [busy, setBusy] = useState<"apply" | "regenerate" | "dismiss" | undefined>();
	const current = s.titleOf(item.agent, item.session);

	const apply = async () => {
		if (busy) return;
		setBusy("apply");
		try {
			await s.acceptTitleSuggestion(item.agent, item.session, alwaysAuto);
		} catch (e) {
			toast.add({ title: errText(e), type: "error" });
			setBusy(undefined);
		}
	};

	const regenerate = async () => {
		if (busy) return;
		setBusy("regenerate");
		try {
			await s.regenerateConversationTitle(item.agent, item.session, { fromToast: true });
		} catch (e) {
			toast.add({ title: errText(e), type: "error" });
		} finally {
			setBusy(undefined);
		}
	};

	const dismiss = async () => {
		if (busy) return;
		setBusy("dismiss");
		try {
			await s.dismissTitleSuggestion(item.agent, item.session);
		} catch (e) {
			toast.add({ title: errText(e), type: "error" });
			setBusy(undefined);
		}
	};

	return (
		<>
			<div className="flex items-start gap-2.5">
				<SparklesIcon aria-hidden="true" className="mt-0.5 size-4 shrink-0 text-muted-foreground" />
				<div className="flex min-w-0 flex-1 flex-col gap-0.5">
					<ToastTitle className="wrap-anywhere">Rename conversation?</ToastTitle>
					<ToastDescription className="truncate text-xs">
						{item.agent}
						{current ? ` · ${current}` : ""}
					</ToastDescription>
				</div>
				<ToastClose disabled={Boolean(busy)} onClick={() => void dismiss()} />
			</div>
			<p
				data-slot="title-suggestion-value"
				className="rounded-md bg-muted/60 px-2.5 py-1.5 text-sm font-medium text-foreground wrap-anywhere select-text"
			>
				{busy === "regenerate" ? "Generating another title…" : item.title}
			</p>
			<label className="flex cursor-pointer items-center gap-2 text-xs text-muted-foreground select-none">
				<Checkbox
					checked={alwaysAuto}
					disabled={Boolean(busy)}
					onCheckedChange={(v) => setAlwaysAuto(Boolean(v))}
				/>
				<span>Don&apos;t ask again (auto-apply titles)</span>
			</label>
			<div className="flex flex-wrap items-center justify-end gap-2">
				<Button size="sm" variant="ghost" disabled={Boolean(busy)} onClick={() => void regenerate()}>
					{busy === "regenerate" ? <Spinner data-icon="inline-start" /> : <RefreshCwIcon data-icon="inline-start" />}
					Regenerate
				</Button>
				<Button size="sm" variant="outline" disabled={Boolean(busy)} onClick={() => void dismiss()}>
					Keep
				</Button>
				<Button size="sm" data-tone="add" disabled={Boolean(busy)} onClick={() => void apply()}>
					{busy === "apply" ? <Spinner data-icon="inline-start" /> : null}
					Apply
				</Button>
			</div>
		</>
	);
}

function TitleToastList() {
	const { toasts } = useToastManager();
	return (
		<ToastPortal>
			<ToastViewport data-slot="title-suggestion-toasts">
				{toasts.map((t) => (
					<Toast key={t.id} toast={t} swipeDirection={[]}>
						<ToastContent data-slot="title-suggestion-toast" className="flex-col items-stretch gap-3">
							{t.description}
						</ToastContent>
					</Toast>
				))}
			</ToastViewport>
		</ToastPortal>
	);
}

export function TitleSuggestionToast() {
	const s = useModel(store);
	const shown = useRef(new Map<string, { toastId: string; title: string }>());
	const items = [...s.titleSuggestions.entries()];

	useEffect(() => {
		const activeKeys = new Set(items.map(([k]) => k));
		for (const [key, entry] of shown.current) {
			if (!activeKeys.has(key)) {
				titleToasts.close(entry.toastId);
				shown.current.delete(key);
			}
		}
		for (const [key, item] of items) {
			const existing = shown.current.get(key);
			if (!existing) {
				const toastId = titleToasts.add({
					timeout: 0,
					description: <TitleSuggestionCard key={key} item={item} />,
				});
				shown.current.set(key, { toastId, title: item.title });
			} else if (existing.title !== item.title) {
				titleToasts.update(existing.toastId, {
					description: <TitleSuggestionCard key={key} item={item} />,
				});
				shown.current.set(key, { toastId: existing.toastId, title: item.title });
			}
		}
	}, [items]);

	return (
		<ToastProvider toastManager={titleToasts}>
			<TitleToastList />
		</ToastProvider>
	);
}
