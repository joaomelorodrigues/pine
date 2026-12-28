import type { Meta, StoryObj } from "@storybook/react-vite";
import { useEffect } from "react";
import { Button } from "@/components/ui/button";
import { toast } from "@/components/ui/toast";
import { Notices } from "./Notices.tsx";

// The app's passing notices, at the window's corner. Press a button to see one come in; point at the pile to open it.
const NOTICES = [
	{ label: "Saved", type: "success", description: "Saved notes.md." },
	{ label: "Told", type: "info", description: "Pine 0.108.0 is ready to install." },
	{ label: "Warned", type: "warning", title: "A skill could not be loaded", description: "invoices (finance). pine can't read the SKILL.md file." },
	{ label: "Failed", type: "error", description: "Not saved: the disk is full." },
	{ label: "Plain", description: "The conversation was moved to main." },
];
const show = ({ label: _, ...notice }: (typeof NOTICES)[number]) => toast.add({ ...notice, timeout: 0 });

const meta: Meta = { title: "Pine/Notices" };
export default meta;
type Story = StoryObj;

/** One of each kind, by its color. Four or more pile up: the oldest are hidden until one before them is closed. */
export const Kinds: Story = {
	render: function Kinds() {
		useEffect(() => {
			const ids = NOTICES.slice(0, 1).map(show);
			return () => ids.forEach((id) => toast.close(id));
		}, []);
		return (
			<div className="flex h-96 flex-wrap content-start gap-2">
				{NOTICES.map((n) => <Button key={n.label} variant="outline" size="sm" onClick={() => show(n)}>{n.label}</Button>)}
				<Notices />
			</div>
		);
	},
};
