import { TriangleAlertIcon } from "lucide-react";
import { Alert, AlertAction, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { agentName } from "../agent-names.ts";

/**
 * What pine says wherever an agent cannot answer for want of a model that answers: on its card at the top of a
 * conversation, after a message of yours that failed for it, and in Settings > Models. One notice, worded one way.
 * With no model at all it says what to do; with a model that cannot answer, why first. Its button leads to the
 * one way to connect a model, the setup conversation ("Onboarding").
 */
export function ModelNotice({ agent, model, problem, retry, onSetup, actionLabel }: {
	agent: string;
	/** The model it is set to run on, if any. */
	model?: string;
	/** Why that model cannot answer, as the daemon says it (`modelProblem`). */
	problem: string;
	/** A message was not answered for it: say to send it again. */
	retry?: boolean;
	/** Action to fix the model (Onboarding during initial setup, Settings or "Use default model" afterwards). */
	onSetup?: () => void;
	/** Label for the action button (defaults to "Set up a model…"). */
	actionLabel?: string;
}) {
	return (
		<Alert className="@container/notice wrap-anywhere select-text has-data-[slot=alert-action]:pr-2.5" data-slot="model-notice" data-agent={agent}>
			{/* The stock alert draws its icon in the text's color: the warning's own color wins here. */}
			<TriangleAlertIcon className="text-warn!" />
			<AlertDescription className="col-start-2 min-w-0">
				{model ? (
					/\bwhich is hidden\.$/.test(problem) ? (
						<>
							<b>{agentName(agent)}</b> uses a hidden provider: {problem} Unhide it in Settings › Models or choose another model.
						</>
					) : (
						<>
							<b>{agentName(agent)}</b> cannot answer: {problem} Sign in to the model's provider, install an agent CLI, add your own model server, or choose another model.
						</>
					)
				) : (
					"Connect a model first: sign in to a subscription, install an agent CLI, or add your own model server."
				)}
				{retry ? " Then send your message again." : null}
			</AlertDescription>
			{onSetup ? (
				<AlertAction className="static col-start-2 pt-1 @md/notice:col-start-3 @md/notice:row-start-1 @md/notice:pt-0">
					<Button variant="outline" size="xs" data-create={actionLabel === undefined ? "" : undefined} onClick={onSetup}>{actionLabel ?? "Set up a model…"}</Button>
				</AlertAction>
			) : null}
		</Alert>
	);
}
