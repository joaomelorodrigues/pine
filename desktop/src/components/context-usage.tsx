import { GaugeIcon } from "lucide-react";
import { useState } from "react";
import { cn } from "cn";
import { Button } from "@/components/ui/button";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Progress, ProgressLabel, ProgressValue } from "@/components/ui/progress";
import { Separator } from "@/components/ui/separator";
import { useCanHover } from "@/components/hover-tooltip";
import { store, type Tab } from "../model.ts";
import { ago, count, formatCost, resetsIn, speedText } from "../text.ts";

/** Whose usage windows a quota is, in the words the owner knows the subscription by. */
const PLANS: Record<string, string> = { anthropic: "Claude", "openai-codex": "ChatGPT" };

/** How full something is, as the button says it: nearly full is a warning, about to run out is danger. */
const toneOf = (percent: number) => (percent >= 85 ? "bad" : percent >= 65 ? "warn" : undefined);

/**
 * How full the conversation's context window is (Context) and what it has cost when reported:
 * a percentage beside the mode under the composer (in a task, which has none, in its head), the
 * breakdown on hover. Where its provider has usage windows (a Claude or ChatGPT subscription), the
 * card shows them too, and the button names the binding one once it is nearly used up.
 */
export function ContextUsage({ tab }: { tab: Tab }) {
	const canHover = useCanHover();
	const [open, setOpen] = useState(false);
	const show = (next: boolean) => {
		setOpen(next);
		if (next) void store.lookAtQuota(tab);
	};
	const percent = tab.context;
	const total = tab.tokens.input + tab.tokens.cached;
	const ctxTokens = tab.contextTokens ?? (total || undefined);
	const hasTurnTokens = total > 0 || tab.tokens.output > 0 || tab.tokens.reasoning > 0;
	const speed = speedText(tab.speed);
	const quota = tab.quota;
	const binding = quota?.windows[quota.binding];
	const quotaTone = binding ? toneOf(binding.used) : undefined;
	const contextTone = percent !== undefined ? toneOf(percent) : undefined;
	const tone = contextTone === "bad" || quotaTone === "bad" ? "bad" : contextTone ?? quotaTone;
	const color = tone === "bad" ? "text-destructive" : tone === "warn" ? "text-warn" : "text-muted-foreground";
	const now = Date.now();
	const trigger = [
		percent !== undefined ? `${ctxTokens ? `${count(ctxTokens)} · ` : ""}${Math.round(percent)}%` : "",
		tab.cost ? formatCost(tab.cost.total, tab.cost.currency) : "",
		binding && quotaTone ? `${binding.label} ${Math.round(binding.used)}%` : "",
	].filter(Boolean).join(" · ");
	// There is room for one figure: a binding warning goes first. The breakdown has the rest.
	const warning = binding && quotaTone && !(contextTone === "bad" && quotaTone !== "bad") ? binding : undefined;
	const turnParts = [
		total ? `${count(total)} in` : "",
		tab.tokens.output ? `${count(tab.tokens.output)} out` : "",
		tab.tokens.reasoning ? `${count(tab.tokens.reasoning)} thought` : "",
	].filter(Boolean);
	if (tab.context === undefined && tab.cost === undefined) return null;
	return (
		<Popover open={open} onOpenChange={show}>
			<PopoverTrigger
				openOnHover={canHover}
				delay={10}
				closeDelay={100}
				data-tone={tone}
				aria-label={`Context: ${trigger}`}
				onFocus={(e) => { if (e.currentTarget.matches(":focus-visible")) show(true); }}
				render={<Button variant="ghost" size="xs" data-control="context" className={cn("max-w-28 shrink-0 tabular-nums", color)} />}
			>
				<GaugeIcon data-icon="inline-start" />
				<span className="truncate">{warning ? `${warning.label} ${Math.round(warning.used)}%` : percent !== undefined ? `${Math.round(percent)}%` : trigger}</span>
			</PopoverTrigger>
			<PopoverContent side="top" align="end" initialFocus={false} className="max-h-(--available-height) w-64 gap-3 overflow-y-auto wrap-anywhere">
				{percent !== undefined ? (
					<Progress value={Math.min(100, percent)}>
						<ProgressLabel>Context</ProgressLabel>
						<ProgressValue>
							{() =>
								ctxTokens && tab.contextWindow
									? `${count(ctxTokens)} / ${count(tab.contextWindow)} · ${Math.round(percent)}%`
									: `${ctxTokens ? `${count(ctxTokens)} tokens · ` : ""}${Math.round(percent)}% full`
							}
						</ProgressValue>
					</Progress>
				) : null}
				{quota
					? quota.windows.map((w, i) => (
							<Progress key={w.label} value={Math.min(100, w.used)} data-quota={w.label} data-binding={i === quota.binding || undefined}>
								<ProgressLabel>{`${PLANS[quota.provider] ?? quota.provider}${quota.plan && i === 0 ? ` ${quota.plan.replace(/^./, (c) => c.toUpperCase())}` : ""} · ${w.label}`}</ProgressLabel>
								<ProgressValue>{() => `${Math.round(w.used)}% used${w.resetsAt ? ` · resets ${resetsIn(w.resetsAt, now)}` : ""}`}</ProgressValue>
							</Progress>
						))
					: null}
				{tab.cost || hasTurnTokens ? (
					<>
						{percent !== undefined || quota ? <Separator /> : null}
						<dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 text-xs tabular-nums">
							{tab.cost ? (
								<>
									<dt className="text-muted-foreground">Cost</dt>
									<dd className="text-right">
										{formatCost(tab.cost.total, tab.cost.currency)}
										{tab.cost.turn && tab.cost.turn > 0 && tab.cost.turn < tab.cost.total ? (
											<span className="text-muted-foreground"> ({formatCost(tab.cost.turn, tab.cost.currency)} last turn)</span>
										) : null}
									</dd>
								</>
							) : null}
							{turnParts.length ? (
								<>
									<dt className="text-muted-foreground">Last turn</dt>
									<dd className="text-right">{turnParts.join(" · ")}</dd>
								</>
							) : null}
						</dl>
					</>
				) : null}
				{tab.cacheShare !== undefined || speed || (quota && now - quota.at >= 120_000) ? (
					<p className="text-muted-foreground">
						{tab.cacheShare !== undefined ? `${tab.cacheShare}% of the last request came from the model server's cache.` : ""} {speed}
						{quota && now - quota.at >= 120_000 ? ` Usage as of ${ago(quota.at, now)}.` : ""}
					</p>
				) : null}
			</PopoverContent>
		</Popover>
	);
}
