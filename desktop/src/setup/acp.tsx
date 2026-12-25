// The way to a model through another vendor's agent CLI over the Agent Client Protocol (Antigravity,
// Gemini CLI, Claude Code, Codex, OpenCode): the owner picks a program from the ACP Registry (read
// only once they enter this branch), confirms installing it, and signs in with their own account
// (in the browser, with a pasted code, or in a terminal where the program needs a TTY). Once it
// answers without needing a sign-in, the daemon settles the default model (`settleModel`) and the
// onboarding steps go on from there.
import { ExternalLinkIcon } from "lucide-react";
import { useEffect, useRef } from "react";
import { FieldCard, FormCard } from "@/components/field-card";
import { Pulse } from "@/components/pulse";
import { QuestionCard } from "@/components/question-card";
import { Button } from "@/components/ui/button";
import { CodeBlock, CodeBlockActions, CodeBlockContent, CodeBlockCopyButton, CodeBlockHeader, CodeBlockTitle } from "@/components/ui/code-block";
import { Item, ItemActions, ItemContent, ItemDescription, ItemTitle } from "@/components/ui/item";
import { Progress, ProgressLabel, ProgressValue } from "@/components/ui/progress";
import { AcpPrograms, progressText, progressValue } from "../acp-programs.ts";
import type { AcpAnswer, AcpAvailable } from "../api.ts";
import { bridge } from "../bridge.ts";
import { Model, store, useModel } from "../model.ts";
import type { SetupBranch, SetupContext } from "./types.ts";

const WHICH = "Which program?";
const where = () => (store.remote ? `on ${store.remote}, where pine runs` : store.local ? "on this computer" : "on the computer pine runs on");

/** What this branch has under way while it is picked: kept here so it survives switching tabs. */
class AcpSetup extends Model {
	readonly acp = new AcpPrograms();
	/** Program picked to confirm before installing. */
	picked?: AcpAvailable;
	/** Answer from installing or refreshing when it worked without settling a default model. */
	ready?: { id: string; name: string; answer: AcpAnswer };
	/** Program name already recorded in the conversation's answers. */
	private saidId?: string;

	constructor() {
		super();
		this.acp.subscribe(() => this.touch());
	}

	async load(): Promise<void> {
		await Promise.all([this.acp.load(), this.acp.look()]);
	}

	sayOnce(ctx: SetupContext, id: string, name: string): void {
		if (this.saidId === id) return;
		this.saidId = id;
		ctx.said(WHICH, name);
	}

	async install(ctx: SetupContext): Promise<void> {
		const target = this.picked;
		if (!target) return;
		const answer = await this.acp.install(target.id);
		if (!answer) return;
		this.sayOnce(ctx, target.id, answer.name || target.name);
		this.picked = undefined;
		if (answer.signIn) {
			await this.acp.signIn(target.id);
			return;
		}
		this.ready = { id: target.id, name: answer.name || target.name, answer };
		this.touch();
		await ctx.changed();
	}

	async useInstalled(ctx: SetupContext, target: AcpAvailable): Promise<void> {
		this.sayOnce(ctx, target.id, target.name);
		const existing = this.acp.list?.installed.find((p) => p.id === target.id);
		if (existing?.signIn) {
			await this.acp.signIn(target.id);
			return;
		}
		const answer = await this.acp.refresh(target.id);
		if (!answer) return;
		if (answer.signIn) {
			await this.acp.signIn(target.id);
			return;
		}
		this.ready = { id: target.id, name: answer.name || target.name, answer };
		this.touch();
		await ctx.changed();
	}

	async finishTerminal(ctx: SetupContext, id: string): Promise<void> {
		await this.acp.cancelSignIn();
		const answer = await this.acp.refresh(id);
		if (!answer) return;
		if (answer.signIn) {
			await this.acp.signIn(id);
			return;
		}
		const name = answer.name || this.acp.list?.installed.find((p) => p.id === id)?.name || id;
		this.ready = { id, name, answer };
		this.touch();
		await ctx.changed();
	}

	stop(): void {
		void this.acp.cancelSignIn();
		this.picked = undefined;
		this.ready = undefined;
		this.saidId = undefined;
		this.acp.available = undefined;
		this.acp.lookError = undefined;
		this.touch();
	}
}

const flow = new AcpSetup();

function Card({ ctx }: { ctx: SetupContext }) {
	useModel(flow);
	const { acp } = flow;
	const openedUrl = useRef<string | undefined>(undefined);
	const wasSigning = useRef(false);

	useEffect(() => {
		if (!acp.available && !acp.looking && !acp.lookError) void flow.load();
	}, [acp.available, acp.looking, acp.lookError]);

	// Open the sign-in page once automatically as soon as the program prints a URL, matching `SignInRun`.
	const signInUrl = acp.signing?.url;
	useEffect(() => {
		if (!signInUrl) {
			openedUrl.current = undefined;
			return;
		}
		if (openedUrl.current === signInUrl) return;
		openedUrl.current = signInUrl;
		void bridge.open(signInUrl);
	}, [signInUrl]);

	// When a sign-in finishes and clears `acp.signing`, refresh Onboarding's facts so it advances.
	const signing = Boolean(acp.signing);
	useEffect(() => {
		if (wasSigning.current && !signing) void ctx.changed();
		wasSigning.current = signing;
	}, [signing, ctx]);

	const back = (
		<Button
			size="sm"
			variant="ghost"
			data-action="back"
			onClick={() => {
				flow.stop();
				ctx.back();
			}}
		>
			Back
		</Button>
	);

	// 1. A program is currently signing in.
	const s = acp.signing;
	if (s) {
		const prog = acp.list?.installed.find((p) => p.id === s.id);
		const name = prog?.name ?? s.id;
		const cmd = prog?.login ?? `pine acp login ${s.id}`;
		const cancel = (
			<Button
				size="sm"
				variant="ghost"
				data-action="cancel"
				onClick={() => {
					flow.stop();
					ctx.back();
				}}
			>
				Cancel
			</Button>
		);
		if (s.step === "terminal") {
			return (
				<FormCard
					key="terminal"
					data-card="setup-acp-signin"
					data-acp-sign-in={s.id}
					title={`Sign in to ${name}`}
					about={`${name} signs in interactively in a terminal. Run this command ${where()}, then continue.`}
					start={cancel}
					end={<Button size="sm" data-action="refresh" onClick={() => void flow.finishTerminal(ctx, s.id)}>Ask for models again</Button>}
				>
					<CodeBlock size="sm">
						<CodeBlockHeader>
							<CodeBlockTitle>Terminal</CodeBlockTitle>
							<CodeBlockActions>
								<CodeBlockCopyButton value={cmd} />
							</CodeBlockActions>
						</CodeBlockHeader>
						<CodeBlockContent wrap>{cmd}</CodeBlockContent>
					</CodeBlock>
				</FormCard>
			);
		}
		if (s.step === "failed") {
			return (
				<FormCard
					key="failed"
					data-card="setup-acp-signin"
					data-acp-sign-in={s.id}
					title={`Sign in to ${name}`}
					error={`The sign-in did not work: ${s.error ?? "it ended"}`}
					start={cancel}
					end={<Button size="sm" variant="outline" data-action="retry" onClick={() => void acp.signIn(s.id)}>Try again</Button>}
				/>
			);
		}
		if (s.step === "waiting" && s.asks) {
			return (
				<FieldCard
					data-card="setup-acp-signin"
					data-acp-sign-in={s.id}
					title={`Sign in to ${name}`}
					label="Code"
					help="When you have signed in, the page shows a code. Paste it here."
					button="Continue"
					start={cancel}
					onSend={(code) => void acp.sendCode(code)}
				>
					{s.url ? (
						<Button size="sm" variant="outline" className="self-start" data-action="open" onClick={() => void bridge.open(s.url!)}>
							<ExternalLinkIcon data-icon="inline-start" />
							Open the sign-in page again
						</Button>
					) : null}
				</FieldCard>
			);
		}
		return (
			<FormCard
				data-card="setup-acp-signin"
				data-acp-sign-in={s.id}
				title={`Sign in to ${name} in your browser`}
				about={s.url ? "The sign-in page opened in your browser. Sign in there, then come back here." : "Starting the sign-in…"}
				start={cancel}
				end={
					s.url ? (
						<Button size="sm" variant="outline" data-action="open" onClick={() => void bridge.open(s.url!)}>
							<ExternalLinkIcon data-icon="inline-start" />
							Open the sign-in page again
						</Button>
					) : null
				}
			>
				<span className="flex items-start gap-2 text-muted-foreground">
					<Pulse label="Loading" className="translate-y-1.5" />
					{s.url ? "Waiting for you to sign in in the browser…" : "Starting…"}
				</span>
			</FormCard>
		);
	}

	// 2. Installing or asking a program for its models.
	if (acp.busy) {
		const name = flow.picked?.name ?? acp.list?.installed.find((p) => p.id === acp.busy!.id)?.name ?? acp.busy.id;
		const val = progressValue(acp.progress);
		return (
			<FormCard key="install" data-card="setup-acp-install" title={acp.busy.step === "install" ? `Installing ${name}…` : `Asking ${name}…`}>
				<Progress data-acp-progress="" value={val}>
					<ProgressLabel>{progressText(acp.progress)}</ProgressLabel>
					{val === null ? null : <ProgressValue />}
				</Progress>
			</FormCard>
		);
	}

	// 3. Ready, but the daemon chose no default model by itself (e.g. a previous model could answer).
	if (flow.ready) {
		const { id, name, answer } = flow.ready;
		const models = [`acp-${id}/default`, ...answer.models.filter((m) => m !== "default").map((m) => `acp-${id}/${m}`)];
		return (
			<Item variant="outline" size="sm" data-slot="setup-acp-ready">
				<ItemContent className="min-w-0 basis-44">
					<ItemTitle className="line-clamp-none max-w-full">{name} is ready</ItemTitle>
					<ItemDescription className="line-clamp-none">
						{answer.chosen ? `Your agents now run on ${answer.chosen}.` : "Choose the model your agents run on."}
					</ItemDescription>
				</ItemContent>
				{answer.chosen ? null : (
					<ItemActions>
						<Button size="sm" onClick={() => void store.chooseDefaultModel(models).then(ctx.changed)}>Choose a model…</Button>
					</ItemActions>
				)}
			</Item>
		);
	}

	// 4. Confirming install of the chosen program.
	if (flow.picked) {
		const target = flow.picked;
		const whose = target.vendor ?? target.name;
		return (
			<FormCard
				key="confirm"
				data-card="setup-acp-confirm"
				title={`Install ${target.name}?`}
				about={`This runs ${whose}'s own program ${where()}. It signs in with your account at ${whose}, and your plan's terms decide whether this use is allowed. pine keeps the program in a sandbox and turns its own tools off, so it acts only through pine's tools.`}
				start={<Button size="sm" variant="ghost" data-action="back" onClick={() => ((flow.picked = undefined), flow.touch())}>Back</Button>}
				end={<Button size="sm" data-action="install" onClick={() => void flow.install(ctx)}>Install</Button>}
			>
				{target.terms && /^https?:\/\//.test(target.terms) ? (
					<Button size="sm" variant="outline" className="self-start" onClick={() => void bridge.open(target.terms!)}>
						<ExternalLinkIcon data-icon="inline-start" />
						View {whose}'s terms
					</Button>
				) : null}
			</FormCard>
		);
	}

	// 5. Looking up the registry, or error.
	if (acp.looking || (!acp.available && !acp.lookError)) {
		return (
			<FormCard data-card="setup-acp" title="Looking up agent CLIs…" start={back}>
				<span className="flex items-start gap-2 text-muted-foreground">
					<Pulse label="Loading" className="translate-y-1.5" />
					Reading the ACP Registry…
				</span>
			</FormCard>
		);
	}
	if (acp.lookError) {
		return (
			<FormCard
				data-card="setup-acp"
				title="Could not read the ACP Registry"
				error={acp.lookError}
				start={back}
				end={<Button size="sm" variant="outline" onClick={() => void flow.load()}>Try again</Button>}
			/>
		);
	}

	// 6. Pick which offered program to install or use.
	const usable = (acp.available ?? []).filter((a) => !a.cannot);
	if (!usable.length) {
		return <FormCard data-card="setup-acp" title="No agent CLI can be installed here" about="None of the programs pine knows can run on this computer right now." start={back} />;
	}
	return (
		<QuestionCard
			id="acp"
			question={WHICH}
			header="Agent CLI"
			from="pine asks"
			options={usable.map((a) => ({
				id: a.id,
				label: a.name,
				description: [a.description, a.installed ? "Already installed." : a.vendor ? `By ${a.vendor}.` : undefined].filter(Boolean).join(" "),
			}))}
			autoFocus
			actions={back}
			onAnswer={([n]) => {
				const chosen = usable[n - 1];
				if (chosen.installed) return void flow.useInstalled(ctx, chosen);
				flow.picked = chosen;
				flow.touch();
			}}
		/>
	);
}

export const acpBranch: SetupBranch = {
	id: "acp",
	label: "An agent CLI (ACP)",
	description: "Antigravity, Gemini CLI, Claude Code, Codex, OpenCode or Cursor, signed in with your existing plan.",
	available: (facts) => !facts.acp?.cannot,
	derive: (facts) => {
		const model = facts.main.model;
		if (!model?.startsWith("acp-")) return undefined;
		const id = model.slice(4, model.indexOf("/"));
		const name = facts.acp?.installed.find((p) => p.id === id)?.name ?? id;
		return [{ question: WHICH, answer: name }];
	},
	Card,
	leave: () => flow.stop(),
};
