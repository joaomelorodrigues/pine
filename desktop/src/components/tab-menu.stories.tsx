import type { Meta, StoryObj } from "@storybook/react-vite";
import { XIcon } from "lucide-react";
import { expect, fn, within } from "storybook/test";
import { Button } from "@/components/ui/button";
import { AgentAvatar } from "./agent-avatar.tsx";
import { TabMenu } from "./tab-menu.tsx";

// The menu of a tab in the title bar, opened as the owner opens it: with a right click on the tab.
const meta = { title: "Components/TabMenu", component: TabMenu } satisfies Meta<typeof TabMenu>;
export default meta;
type Story = StoryObj<typeof meta>;

const tab = (agent: string, name?: string, preview = false) => (
	<div data-slot="tab" data-preview={preview || undefined} className="flex h-8 w-52 items-center gap-2 rounded-md bg-background pr-1.5 pl-2.5 text-foreground ring-1 ring-border">
		<AgentAvatar agent={{ id: agent, color: "#5a8de0" }} size="sm" />
		<span className={preview ? "truncate italic" : "truncate"}>
			<b className="font-medium">{agent}</b>
			{name ? ` · ${name}` : null}
		</span>
		<span className="flex-1" />
		<Button variant="ghost" size="icon-xs" aria-label="Close this tab"><XIcon /></Button>
	</div>
);

// At the tab, as a mouse would: the menu opens where the pointer is.
const rightClick: Story["play"] = async ({ canvas, userEvent }) => {
	const target = canvas.getByText(/scout/);
	const at = target.getBoundingClientRect();
	await userEvent.pointer({ keys: "[MouseRight]", target, coords: { clientX: at.left + 8, clientY: at.bottom - 4 } });
};

/** A conversation that is not pinned, with tabs on both sides: every entry can be chosen, and Pin is offered. */
export const Conversation: Story = {
	args: { trigger: tab("scout", "the landing page"), pin: "pin", onAction: fn() },
	play: rightClick,
};

/** A pinned conversation in the last tab: Unpin is offered, and there is nothing to its right to close. */
export const PinnedLast: Story = {
	args: { trigger: tab("scout", "release notes"), pin: "unpin", right: false, onAction: fn() },
	play: rightClick,
};

/** An agent's conversation, the only tab: it can be closed and pinned. */
export const MainAlone: Story = {
	args: { trigger: tab("scout"), pin: "pin", others: false, right: false, onAction: fn() },
	play: rightClick,
};

/** Off a Mac (Windows, Linux): the key that closes a tab is written as the system writes it, Ctrl+W. */
export const OffMac: Story = {
	args: { trigger: tab("scout", "the landing page"), pin: "pin", onAction: fn() },
	beforeEach: () => {
		const was = document.documentElement.dataset.platform;
		document.documentElement.dataset.platform = "win32";
		return () => {
			if (was === undefined) delete document.documentElement.dataset.platform;
			else document.documentElement.dataset.platform = was;
		};
	},
	play: async (context) => {
		await rightClick!(context);
		await expect(await within(document.body).findByText("Ctrl+W")).toBeInTheDocument();
	},
};

/** On desktop, where multiple windows are supported: Move to New Window is offered for a conversation tab. */
export const MoveToNewWindow: Story = {
	args: { trigger: tab("scout", "the landing page"), pin: "pin", moveToWindow: true, onAction: fn() },
	play: async (context) => {
		await rightClick!(context);
		await expect(await within(document.body).findByRole("menuitem", { name: "Move to New Window" })).toBeInTheDocument();
	},
};

/** A tab in a group with others, in a window wide enough for groups: Split Right and Split Down give it a group of its own. */
export const Splits: Story = {
	args: { trigger: tab("scout", "the landing page"), pin: "pin", split: true, onAction: fn() },
	play: rightClick,
};

/** A preview tab (italic title): offers Keep Open so it stays when clicking other sessions. */
export const Preview: Story = {
	args: { trigger: tab("scout", "the landing page", true), pin: "pin", preview: true, onAction: fn() },
	play: async (context) => {
		await rightClick!(context);
		await expect(await within(document.body).findByRole("menuitem", { name: "Keep Open" })).toBeInTheDocument();
	},
};

/** The code panel's tab: it closes and splits, and there are no other tabs of its kind to close. */
export const Pane: Story = {
	args: { trigger: tab("scout", "code panel"), closeMany: false, split: true, onAction: fn() },
	play: rightClick,
};
