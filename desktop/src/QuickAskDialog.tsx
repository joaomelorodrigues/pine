import { ArrowUpIcon } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { useMediaQuery } from "usehooks-ts";
import { AgentAvatar } from "@/components/agent-avatar";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { InputGroup, InputGroupAddon, InputGroupButton, InputGroupTextarea } from "@/components/ui/input-group";
import { Kbd } from "@/components/ui/kbd";
import { Spinner } from "@/components/ui/spinner";
import { store, useModel } from "./model.ts";
import { enterInsertsNewline, shortcut, submitsOnEnter } from "./text.ts";

/**
 * Spotlight-style quick ask dialog (`⌘J` / Favorites rail chat button):
 * opens with the input focused and submits immediately on Enter into a fresh conversation with the main agent.
 */
export function QuickAskDialog({ onSubmit }: { onSubmit?: (question: string) => Promise<boolean> | boolean | void }) {
	const s = useModel(store);
	const [question, setQuestion] = useState("");
	const [sending, setSending] = useState(false);
	const inputRef = useRef<HTMLTextAreaElement>(null);
	const touch = useMediaQuery("(pointer: coarse)");
	const newlineByDefault = enterInsertsNewline(touch, s.platform);
	const main = s.mainAgent();
	const targetName = main?.id ?? "main";
	const canSend = Boolean(question.trim()) && !sending;

	useEffect(() => {
		inputRef.current?.focus();
	}, []);

	const close = () => s.openQuickAsk(false);

	const submit = async () => {
		const text = question.trim();
		if (!text || sending) return;
		setSending(true);
		try {
			if (onSubmit) {
				const ok = await onSubmit(text);
				if (ok !== false) close();
			} else {
				await s.submitQuickAsk(text);
			}
		} finally {
			setSending(false);
		}
	};

	return (
		<Dialog open onOpenChange={(open) => open || close()}>
			<DialogContent
				showCloseButton={false}
				initialFocus={inputRef}
				data-slot="quick-ask-dialog"
				className="top-1/3 translate-y-0 gap-2.5 p-3 sm:max-w-xl"
			>
				<DialogHeader className="sr-only">
					<DialogTitle>Ask {targetName}</DialogTitle>
					<DialogDescription>Start a new conversation with {targetName}.</DialogDescription>
				</DialogHeader>
				<div className="flex items-center justify-between gap-2 px-0.5">
					<div className="flex min-w-0 items-center gap-2">
						<AgentAvatar agent={main ?? { id: targetName }} size="xs" />
						<span className="truncate text-xs font-medium text-foreground">Ask {targetName}</span>
						<span className="truncate text-xs text-muted-foreground">· New conversation</span>
					</div>
					<Kbd className="shrink-0">{shortcut("⌘J")}</Kbd>
				</div>
				<InputGroup>
					<InputGroupTextarea
						ref={inputRef}
						autoFocus
						rows={1}
						enterKeyHint={newlineByDefault ? "enter" : "send"}
						aria-label={`Ask ${targetName}`}
						placeholder={`Ask ${targetName} a question…`}
						value={question}
						className="max-h-48 min-h-11 px-3 py-2.5 leading-snug"
						onChange={(e) => setQuestion(e.target.value)}
						onKeyDown={(e) => {
							if (e.nativeEvent.isComposing) return;
							if (submitsOnEnter(e, newlineByDefault)) {
								e.preventDefault();
								void submit();
							}
						}}
					/>
					<InputGroupAddon align="block-end" className="justify-between px-2.5 pt-1 pb-2">
						<span className="flex items-center gap-1.5 text-xs text-muted-foreground">
							{newlineByDefault ? (
								<>
									<Kbd>{shortcut("⌘↩")}</Kbd>
									<span>to ask</span>
								</>
							) : (
								<>
									<Kbd>↩</Kbd>
									<span>to ask</span>
									<span aria-hidden="true">·</span>
									<Kbd>⇧↩</Kbd>
									<span>new line</span>
								</>
							)}
						</span>
						<InputGroupButton
							variant="default"
							size="icon-sm"
							data-action="send"
							className="rounded-full aria-disabled:opacity-50"
							aria-disabled={!canSend || undefined}
							aria-label={sending ? "Starting conversation…" : `Ask ${targetName}`}
							onClick={() => void submit()}
						>
							{sending ? <Spinner /> : <ArrowUpIcon />}
						</InputGroupButton>
					</InputGroupAddon>
				</InputGroup>
			</DialogContent>
		</Dialog>
	);
}
