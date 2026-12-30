import type { Meta, StoryObj } from "@storybook/react-vite";
import { useState } from "react";
import { expect, fn, within } from "storybook/test";
import { SidebarMenu, SidebarMenuItem, SidebarProvider } from "@/components/ui/sidebar";
import { ViewMenu as Menu } from "./view-menu.tsx";
import { parseHidePattern, type HideRule } from "../hide-rules.ts";

// How the side bar's list is grouped and filtered, in its toolbar.
const GROUPS = [
	{ value: "agent", label: "Agent" },
	{ value: "folder", label: "Folder" },
	{ value: "time", label: "Time" },
];
const FILTERS = [
	{ value: "unread", label: "Unread" },
	{ value: "working", label: "Working" },
	{ value: "pinned", label: "Pinned" },
];

const SORTS = [
	{ value: "last", label: "Last used" },
	{ value: "name", label: "Name" },
	{ value: "active", label: "Active" },
];

const LAYOUTS = [
	{ value: "curved", label: "Curved rail" },
	{ value: "tree", label: "Straight rail" },
	{ value: "flush", label: "Flush" },
];

const SESSIONS = [
	{ value: "git", label: "Git" },
	{ value: "model", label: "Model" },
	{ value: "folder", label: "Folder" },
	{ value: "mode", label: "Mode" },
	{ value: "reasoning", label: "Reasoning" },
];

type Args = Parameters<typeof Menu<string, string, string>>[0];

const meta = {
	title: "Components/ViewMenu",
	component: Menu,
	parameters: { layout: "centered" },
	args: { groups: GROUPS, group: ["agent"], onToggleGroup: fn(), onReorderGroup: fn(), filters: FILTERS, active: [], count: () => ({ unread: 3, working: 1, pinned: 4 }), onToggle: fn(), atDefault: true, onReset: fn() },
	render: (args) => <Held {...(args as Args)} />,
} satisfies Meta<typeof Menu>;
export default meta;
type Story = StoryObj<typeof meta>;

const SAMPLE_SESSIONS = ["reel-pr-821", "reel-pr-825", "reel-pr-816", "cron-nightly", "collab-multi", "catalogues-ard"];

function Held(args: Args) {
	const [group, setGroup] = useState<string[]>([...args.group]);
	const [active, setActive] = useState(args.active);
	const [by, setBy] = useState<string[]>(["last"]);
	const [up, setUp] = useState(false);
	const [layout, setLayout] = useState("curved");
	const [onlyHere, setOnlyHere] = useState<boolean | "mixed">(true);
	const [hideArchive, setHideArchive] = useState(false);
	const [hideEphemeral, setHideEphemeral] = useState(false);
	const [hideRules, setHideRules] = useState<HideRule[]>([{ pattern: "/^reel-pr-[0-9]+/", enabled: false }]);
	const [sessionDetails, setSessionDetails] = useState<string[]>(["git", "model"]);
	const toggleGroup = (g: string) => {
		args.onToggleGroup(g);
		setGroup((cur) => (cur.includes(g) ? cur.filter((x) => x !== g) : [...cur, g]));
	};
	const reorderGroup = (next: readonly string[]) => {
		args.onReorderGroup(next);
		setGroup([...next]);
	};
	const toggleBy = (s: string) => {
		setBy((cur) => (cur.includes(s) ? cur.filter((x) => x !== s) : [...cur, s]));
	};
	const previewPattern = (raw: string) => {
		const parsed = parseHidePattern(raw);
		if (!parsed.ok) return parsed;
		return { ok: true as const, count: SAMPLE_SESSIONS.filter((s) => parsed.test(s)).length };
	};
	const hasActiveHideRules = hideRules.some((r) => r.enabled);
	return (
		<SidebarProvider className="min-h-0 w-64">
			<SidebarMenu>
				<SidebarMenuItem className="flex justify-end">
					<Menu
						{...args}
						group={group}
						onToggleGroup={toggleGroup}
						onReorderGroup={reorderGroup}
						sort={{ options: SORTS, by, up, onToggleBy: toggleBy, onReorderBy: (next) => setBy([...next]), onUp: setUp }}
						active={active}
						onToggle={(v) => (args.onToggle(v), setActive(active.includes(v) ? active.filter((x) => x !== v) : [...active, v]))}
						hide={{
							archive: { hidden: hideArchive, count: () => 2, onChange: setHideArchive },
							ephemeral: { hidden: hideEphemeral, count: () => 5, onChange: setHideEphemeral },
							activePatterns: hideRules.filter((r) => r.enabled).map((r) => r.pattern),
							rules: () =>
								hideRules.map((r) => {
									const res = previewPattern(r.pattern);
									return { pattern: r.pattern, enabled: r.enabled, count: res.ok ? res.count : 0 };
								}),
							onToggleRule: (pattern) => setHideRules((cur) => cur.map((r) => (r.pattern === pattern ? { ...r, enabled: !r.enabled } : r))),
							onAddRule: (pattern) => {
								const trimmed = pattern.trim();
								const parsed = parseHidePattern(trimmed);
								if (!parsed.ok) return false;
								setHideRules((cur) =>
									cur.some((r) => r.pattern === trimmed)
										? cur.map((r) => (r.pattern === trimmed ? { ...r, enabled: true } : r))
										: [{ pattern: trimmed, enabled: true }, ...cur],
								);
								return true;
							},
							onRemoveRule: (pattern) => setHideRules((cur) => cur.filter((r) => r.pattern !== pattern)),
							preview: previewPattern,
						}}
						sessions={{
							options: SESSIONS,
							active: sessionDetails,
							onToggle: (v) => setSessionDetails((cur) => (cur.includes(v) ? cur.filter((x) => x !== v) : [...cur, v])),
							onReorder: (next) => setSessionDetails([...next]),
						}}
						layout={{ options: LAYOUTS, value: layout, onChange: setLayout }}
						onlyHere={{ label: "Only show in zones", checked: onlyHere, onChange: setOnlyHere }}
						atDefault={group.length === 1 && group[0] === "agent" && by.length === 1 && by[0] === "last" && !up && active.length === 0 && sessionDetails.length === 2 && sessionDetails[0] === "git" && sessionDetails[1] === "model" && layout === "curved" && onlyHere === true && !hideArchive && !hideEphemeral && !hasActiveHideRules}
						onReset={() => (args.onReset?.(), setGroup(["agent"]), setBy(["last"]), setUp(false), setActive([]), setSessionDetails(["git", "model"]), setLayout("curved"), setOnlyHere(true), setHideArchive(false), setHideEphemeral(false), setHideRules((cur) => cur.map((r) => ({ ...r, enabled: false }))))}
					/>
				</SidebarMenuItem>
			</SidebarMenu>
		</SidebarProvider>
	);
}

/** At its defaults: grouped by agent, the last used first, no filter on. */
export const ViewMenu: Story = {};

export const ThreeLevels: Story = { args: { group: ["agent", "folder", "time"] } };

/** Open: Group by, Sort by, Show and Layout each say what they are at, and Reset to defaults has nothing to do. */
export const ViewMenuOpen: Story = {
	play: async ({ canvas, userEvent }) => {
		await userEvent.click(canvas.getByRole("button"));
		const body = within(document.body);
		await expect(await body.findByRole("menuitem", { name: /Group by/ })).toHaveTextContent("Agent");
		await expect(body.getByRole("menuitem", { name: /Sort by/ })).toHaveTextContent("Last used");
		await expect(body.getByRole("menuitem", { name: /Sessions/ })).toHaveTextContent("Git › Model");
		await expect(body.getByRole("menuitem", { name: /Layout/ })).toHaveTextContent("Curved rail");
		await expect(body.getByRole("menuitem", { name: "Reset to defaults" })).toHaveAttribute("aria-disabled", "true");
	},
};

/** Two filters on: the button says how many and is lit, and Reset to defaults clears them. */
export const ViewMenuFiltered: Story = {
	args: { active: ["unread", "pinned"] },
	play: async ({ canvas, userEvent }) => {
		await userEvent.click(canvas.getByRole("button"));
		const body = within(document.body);
		await userEvent.click(await body.findByRole("menuitem", { name: "Reset to defaults" }));
		await expect(canvas.getByRole("button")).not.toHaveAttribute("data-active");
	},
};

/** Multiple group-by and sort-by levels: checked items sit at the top numbered 1, 2, … and reorder via drag or Alt+↑. */
export const ViewMenuMultiGroup: Story = {
	args: { group: ["folder", "time"] },
	play: async ({ canvas, userEvent }) => {
		await userEvent.click(canvas.getByRole("button"));
		const body = within(document.body);
		const groupTrigger = await body.findByRole("menuitem", { name: /Group by/ });
		await expect(groupTrigger).toHaveTextContent("Folder › Time");
		await userEvent.keyboard("{ArrowDown}{ArrowRight}");
		const items = await body.findAllByRole("menuitemcheckbox");
		await expect(items.map((el) => el.getAttribute("data-group-by"))).toEqual(["folder", "time", "agent"]);
		await expect(items[0]).toHaveAttribute("aria-checked", "true");
		await expect(items[0]).toHaveAttribute("data-group-order", "1");
		await expect(items[0].querySelector("[data-slot=order-box]")).toHaveTextContent("1");
		await expect(items[1]).toHaveAttribute("aria-checked", "true");
		await expect(items[1]).toHaveAttribute("data-group-order", "2");
		await expect(items[1].querySelector("[data-slot=order-box]")).toHaveTextContent("2");
		await expect(items[2]).toHaveAttribute("aria-checked", "false");
		await expect(items[2].querySelector("[data-slot=order-box]")).toHaveTextContent("");
		// Alt+ArrowUp on Time moves it above Folder and renumbers both to 1, 2.
		await userEvent.keyboard("{ArrowDown}{Alt>}{ArrowUp}{/Alt}");
		await expect(groupTrigger).toHaveTextContent("Time › Folder");
		const reordered = body.getAllByRole("menuitemcheckbox");
		await expect(reordered[0]).toHaveAttribute("data-group-by", "time");
		await expect(reordered[0].querySelector("[data-slot=order-box]")).toHaveTextContent("1");
		await expect(reordered[1]).toHaveAttribute("data-group-by", "folder");
		await expect(reordered[1].querySelector("[data-slot=order-box]")).toHaveTextContent("2");
		// Unchecking both leaves Group by at None (no "None" checkbox row).
		await userEvent.click(body.getByRole("menuitemcheckbox", { name: "Time" }));
		await userEvent.click(body.getByRole("menuitemcheckbox", { name: "Folder" }));
		await expect(groupTrigger).toHaveTextContent("None");
		await expect(body.queryByRole("menuitemcheckbox", { name: "None" })).toBeNull();
		// Sort by supports checkboxes (Last used, Name, Active) and reordering.
		const sortTrigger = body.getByRole("menuitem", { name: /Sort by/ });
		await userEvent.keyboard("{ArrowLeft}{ArrowDown}{ArrowRight}");
		await userEvent.click(await body.findByRole("menuitemcheckbox", { name: "Active" }));
		await expect(sortTrigger).toHaveTextContent("Last used › Active");
		await userEvent.keyboard("{Home}{ArrowDown}{Alt>}{ArrowUp}{/Alt}");
		await expect(sortTrigger).toHaveTextContent("Active › Last used");
		// Show the reordered groups alongside the new sort order.
		await userEvent.keyboard("{ArrowLeft}{ArrowUp}{ArrowRight}");
		await userEvent.click(await body.findByRole("menuitemcheckbox", { name: "Time" }));
		await userEvent.click(body.getByRole("menuitemcheckbox", { name: "Folder" }));
	},
};
