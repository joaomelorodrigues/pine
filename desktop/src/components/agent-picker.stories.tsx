import type { Meta, StoryObj } from "@storybook/react-vite";
import { useState } from "react";
import { expect, fn, waitFor, within } from "storybook/test";
import { ChevronDownIcon, PaletteIcon, PencilLineIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { CommandGroup, CommandItem } from "@/components/ui/command";
import { SidebarMenu, SidebarMenuItem, SidebarProvider } from "@/components/ui/sidebar";
const toggledIn = (scope: string[], id: string) => (scope.includes(id) ? scope.filter((x) => x !== id) : [...scope, id]);
import type { Standing } from "../standing.ts";
import { macKeys } from "../text.ts";
import { AgentPicker as Picker } from "./agent-picker.tsx";

// Which agents a lens shows, at the top of the side bar.
const AGENTS = [
	{ id: "main", main: true, description: "Administers pine and is the one to ask", model: "claude-sonnet" },
	{ id: "scout", color: "#e0805a", description: "Looks things up on the web", model: "claude-sonnet" },
	{ id: "books", model: "qwen3-8b" },
	{ id: "coder", color: "#3aa675", model: "qwen3-8b" },
	{ id: "mail", model: "qwen3-8b" },
];

/** Fifty agents, a few of which call for something: the list scrolls, the actions stay in reach. */
const MANY = [...AGENTS, ...Array.from({ length: 45 }, (_, i) => ({ id: `agent-${i + 1}`, model: "qwen3-8b" }))];

/** Books needs the owner, scout works. */
const STANDING = (id: string): Standing | undefined => (id === "books" ? "waits" : id === "scout" ? "working" : undefined);

const ACTIONS = (close: () => void) => (
	<CommandGroup forceMount>
		<CommandItem forceMount value="rename" onSelect={close}><PencilLineIcon />Rename…</CommandItem>
		<CommandItem forceMount value="color" onSelect={close}><PaletteIcon />Avatar…</CommandItem>
	</CommandGroup>
);

const meta = {
	title: "Components/AgentPicker",
	component: Picker,
	parameters: { layout: "centered" },
	args: { agents: AGENTS, scope: [], standing: (_id: string): Standing | undefined => undefined, onPick: fn(), onToggle: fn(), onNewAgent: fn() },
	render: (args) => <Held {...args} />,
} satisfies Meta<typeof Picker>;
export default meta;
type Story = StoryObj<typeof meta>;

/** The picker with its scope kept here, as the store keeps a lens's. */
function Held(args: Parameters<typeof Picker>[0]) {
	const [scope, setScope] = useState(args.scope);
	return (
		<SidebarProvider className="min-h-0 w-64">
			<SidebarMenu>
				<SidebarMenuItem>
					<Picker {...args} scope={scope} onPick={(to) => (args.onPick(to), setScope(to))} onToggle={(id) => (args.onToggle?.(id), setScope(toggledIn(scope, id)))} />
				</SidebarMenuItem>
			</SidebarMenu>
		</SidebarProvider>
	);
}

/** No agent picked: All agents on one line, count in the tooltip. */
export const AgentPickerAll: Story = {};

/** One agent picked: its avatar and name on one line, description in the tooltip. */
export const AgentPickerOne: Story = { args: { scope: ["scout"] } };

/** Two picked: both avatars beside the count. */
export const AgentPickerTwo: Story = { args: { scope: ["main", "scout"] } };

/** Several picked: overlapping avatars fill the available width beside the count, with no "+X" while they all fit. */
export const AgentPickerSeveral: Story = {
	args: { scope: ["main", "scout", "books", "coder"] },
	play: async ({ canvasElement }) => {
		await waitFor(() => expect(canvasElement.querySelectorAll("[data-slot=avatar-group] [data-slot=avatar]")).toHaveLength(4));
		await expect(canvasElement.querySelector("[data-slot=avatar-group-count]")).toBeNull();
	},
};

/** More picked than fit beside the count: as many overlapping avatars as fit, then "+X" for the rest. */
export const AgentPickerOverflow: Story = {
	args: { agents: MANY, scope: MANY.slice(0, 12).map((a) => a.id) },
	play: async ({ canvasElement }) => {
		await waitFor(() => expect(canvasElement.querySelector("[data-slot=avatar-group-count]")).not.toBeNull());
		const shown = canvasElement.querySelectorAll("[data-slot=avatar-group] [data-slot=avatar]").length;
		const rest = Number(canvasElement.querySelector("[data-slot=avatar-group-count]")?.textContent?.replace("+", ""));
		await expect(shown).toBeGreaterThan(1);
		await expect(rest).toBeGreaterThanOrEqual(2);
		await expect(shown + rest).toBe(12);
	},
};

/** Open: All agents, then every agent with what it calls for, the picked one checked, its actions, New agent. */
export const AgentPickerOpen: Story = {
	args: { scope: ["main"], standing: STANDING, children: ACTIONS },
	play: async ({ canvas, userEvent }) => {
		await userEvent.click(canvas.getByRole("button", { name: /Pick others/ }));
		await within(document.body).findByRole("combobox");
		const options = [...document.querySelectorAll("[data-slot=agent-option]")].map((o) => o.getAttribute("data-agent"));
		await expect(options).toEqual([null, "main", "scout", "books", "coder", "mail"]);
		await expect(document.querySelector("[data-slot=agent-option][data-agent=main]")).toHaveAttribute("data-checked", "true");
	},
};

/** The picker stays open when you add coder. Press Return with Command or Ctrl to remove it, then add it back for the snapshot. */
export const AgentPickerToggle: Story = {
	args: { scope: ["main"], standing: STANDING },
	play: async ({ canvas, userEvent, args }) => {
		await userEvent.click(canvas.getByRole("button", { name: /Pick others/ }));
		const body = within(document.body);
		await body.findByRole("combobox");
		await userEvent.hover(body.getByRole("option", { name: /coder/ }));
		await userEvent.click(await body.findByRole("button", { name: "Show coder too" }));
		await expect(args.onToggle).toHaveBeenCalledWith("coder");
		await expect(args.onPick).not.toHaveBeenCalled();
		await waitFor(() => expect(body.getByRole("button", { name: "Stop showing coder" })).toBeDefined());
		await userEvent.keyboard("coder");
		await userEvent.keyboard(macKeys() ? "{Meta>}{Enter}{/Meta}" : "{Control>}{Enter}{/Control}");
		await waitFor(() => expect(body.getByRole("button", { name: "Show coder too" })).toBeDefined());
		await expect(body.queryByRole("combobox")).not.toBeNull();
		await userEvent.click(body.getByRole("button", { name: "Show coder too" }));
		await userEvent.clear(body.getByRole("combobox"));
	},
};

export const CompactPaused: Story = {
	args: { agents: [{ ...AGENTS[1], subscriptionsPaused: true }, ...AGENTS.slice(2)], scope: ["scout"], variant: "outline", onMenu: fn() },
	render: (args) => <SidebarProvider className="min-h-0 w-14"><Picker {...args} /></SidebarProvider>,
};

export const ManyWithActions: Story = {
	args: { agents: MANY, scope: ["books"], standing: STANDING, children: ACTIONS, onMenu: fn(), open: true },
};

/** Fifty agents: the list scrolls on its own, a word finds one, New agent stays in reach. */
export const AgentPickerMany: Story = {
	args: { agents: MANY, standing: STANDING },
	play: async ({ canvas, userEvent }) => {
		const scrollbar = () => document.querySelector("[data-slot=agent-list] [data-slot=scroll-area-scrollbar]");
		await userEvent.click(canvas.getByRole("button", { name: /Pick others/ }));
		await within(document.body).findByRole("combobox");
		await waitFor(() => expect(scrollbar()).not.toBeNull());
		await userEvent.keyboard("agent-4");
		await expect(document.querySelector("[data-slot=agent-option][data-agent=main]")).toBeNull();
		await expect(document.querySelector("[data-action=new-agent]")).not.toBeNull();
		await userEvent.keyboard("5");
		await waitFor(() => expect(scrollbar()).toBeNull());
	},
};

/** Single-select mode (used on the draft welcome card): mutualized Popover > Command with search, without multi-select. */
export const AgentPickerSingleMenu: Story = {
	args: {
		agents: AGENTS,
		scope: ["scout"],
		showActivity: false,
		multiple: false,
		showNewAgent: false,
	},
	render: (args) => {
		const [scope, setScope] = useState(args.scope);
		const current = scope[0] ?? "main";
		return (
			<Picker
				{...args}
				scope={scope}
				onPick={(to) => (args.onPick(to), setScope(to))}
				trigger={
					<Button variant="ghost" size="sm" data-control="agent" aria-label={`Agent: ${current}. Click to switch agent`}>
						<span>{current}</span>
						<ChevronDownIcon data-icon="inline-end" />
					</Button>
				}
			/>
		);
	},
	play: async ({ canvas, userEvent, args }) => {
		await userEvent.click(canvas.getByRole("button", { name: /Agent: scout/ }));
		const body = within(document.body);
		await body.findByRole("combobox");
		const coder = await body.findByRole("option", { name: /coder/ });
		await userEvent.click(coder);
		await expect(args.onPick).toHaveBeenCalledWith(["coder"]);
	},
};
