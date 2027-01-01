import type { Meta, StoryObj } from "@storybook/react-vite";
import { ListFilterIcon, PlusIcon, SearchIcon } from "lucide-react";
import { useState } from "react";
import { ButtonGroup } from "@/components/ui/button-group";
import { SidebarMenu, SidebarMenuButton, SidebarMenuItem, SidebarProvider } from "@/components/ui/sidebar";
import { TooltipProvider } from "@/components/ui/tooltip";
import { AgentPicker } from "./agent-picker.tsx";
import { LensBar } from "./lens-bar.tsx";
import { SubscriptionButton, SubscriptionPill } from "./subscription-pill.tsx";

const meta = {
	title: "Components/SubscriptionPill",
	component: SubscriptionPill,
	decorators: [(Story) => <TooltipProvider><Story /></TooltipProvider>],
} satisfies Meta<typeof SubscriptionPill>;
export default meta;
type Story = StoryObj<typeof meta>;

export const Active: Story = {
	args: { agent: "pine_gh", count: 2, paused: false, onToggle: () => {} },
};

export const Paused: Story = {
	args: { agent: "inbox", count: 1, paused: true, onToggle: () => {} },
};

export const Disabled: Story = {
	args: { agent: "inbox", count: 1, paused: true, disabled: true, onToggle: () => {} },
};

export const SchedulesOnly: Story = {
	args: { agent: "models", schedules: 2, paused: false, onToggle: () => {} },
};

export const Interactive: Story = {
	args: { agent: "pine_gh", count: 2, paused: false, onToggle: () => {} },
	render: (args) => {
		const [paused, setPaused] = useState(args.paused);
		return (
			<div className="flex items-center gap-2 text-sm">
				<span className="font-semibold">{args.agent}</span>
				<SubscriptionPill {...args} paused={paused} onToggle={() => setPaused((p) => !p)} />
			</div>
		);
	},
};

const TOOLBAR_AGENT = { id: "dev", color: "#e05a5a", model: "claude-sonnet", schedules: 1 };

/** Toolbar peer beside the agent picker: matches Search, `+`, and View in both active and paused states. */
export const Toolbar: Story = {
	args: { agent: "dev", schedules: 1, paused: false, onToggle: () => {} },
	render: (args) => {
		const [paused, setPaused] = useState(args.paused);
		const renderRow = (isPaused: boolean, toggle: () => void, width: string, label: string) => (
			<div className="flex flex-col gap-1.5">
				<span className="text-xs text-muted-foreground">{label}</span>
				<SidebarProvider className={`min-h-0 ${width} rounded-lg border bg-sidebar p-2`}>
					<SidebarMenu>
						<SidebarMenuItem className="flex items-center gap-0.5">
							<div className="@container/scope relative flex min-w-0 flex-1 items-center gap-0.5">
								<ButtonGroup className="w-full min-w-20 flex-1">
									<LensBar lens="all" onChange={() => {}} />
									<AgentPicker
										variant="outline"
										agents={[{ ...TOOLBAR_AGENT, subscriptionsPaused: isPaused }]}
										scope={["dev"]}
										onPick={() => {}}
									/>
								</ButtonGroup>
								<SubscriptionButton
									{...args}
									paused={isPaused}
									onToggle={toggle}
									className="@max-[148px]/scope:hidden"
								/>
							</div>
							<SidebarMenuButton className="w-8 flex-none" aria-label="Search conversations"><SearchIcon /></SidebarMenuButton>
							<SidebarMenuButton className="w-8 flex-none" aria-label="New conversation"><PlusIcon /></SidebarMenuButton>
							<SidebarMenuButton className="w-8 flex-none" aria-label="Group, sort and filter"><ListFilterIcon /></SidebarMenuButton>
						</SidebarMenuItem>
					</SidebarMenu>
				</SidebarProvider>
			</div>
		);
		return (
			<div className="flex flex-col gap-4 text-sm">
				{renderRow(paused, () => setPaused((p) => !p), "w-[320px]", "Wide 320px (interactive)")}
				{renderRow(true, () => {}, "w-[320px]", "Wide 320px (paused)")}
				{renderRow(paused, () => setPaused((p) => !p), "w-[280px]", "Default 280px (interactive)")}
				{renderRow(true, () => {}, "w-[240px]", "Narrow 240px (paused fallback mark)")}
			</div>
		);
	},
};
