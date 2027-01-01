import type { Meta, StoryObj } from "@storybook/react-vite";
import { StatusMark as Mark } from "./status-mark.tsx";
import type { Standing } from "../standing.ts";

// What a side-bar line or a tab calls for: the owner is waited for, an agent works, a run failed, something is new.
const meta = { title: "Components/StatusMark", component: Mark } satisfies Meta<typeof Mark>;
export default meta;
type Story = StoryObj<typeof meta>;

/** A conversation waits for the owner: an approval or a question. */
export const StatusMarkWaits: Story = { args: { standing: "waits" } };

/** An agent is at work. */
export const StatusMarkWorking: Story = { args: { standing: "working" } };

/** A turn is waiting in line for a free model slot. */
export const StatusMarkQueued: Story = { args: { standing: "queued" } };

/** Something new that the owner has not seen. */
export const StatusMarkUnread: Story = { args: { standing: "unread" } };

/** The last run failed, and the owner has not looked at it. */
export const StatusMarkFailed: Story = { args: { standing: "failed" } };

/** The owner left an unsent draft in the composer. */
export const StatusMarkDraft: Story = { args: { standing: "draft" } };

/** Only a background command is running in this conversation (yields to all other status marks). */
export const StatusMarkBackground: Story = { args: { standing: "background" } };

const ALL: Standing[] = ["waits", "working", "queued", "failed", "unread", "draft", "background"];

/** Every state in one column, as the side bar stacks them: each mark is the same box, and their centres line up. */
export const StatusMarkColumn: Story = {
	render: () => (
		<div data-marks="" className="flex flex-col gap-2 text-sm">
			{ALL.map((s) => (
				<div key={s} className="flex items-center gap-2">
					<span className="w-16 text-muted-foreground">{s}</span>
					<Mark standing={s} />
				</div>
			))}
		</div>
	),
};
