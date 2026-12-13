import type { Meta, StoryObj } from "@storybook/react-vite";
import { useState } from "react";
import { expect, within } from "storybook/test";
import { LensBar as Bar } from "./lens-bar.tsx";
import type { Lens } from "../lenses.ts";

function Shown({ start }: { start: Lens }) {
	const [lens, setLens] = useState(start);
	return (
		<div className="flex w-64 items-center text-sm">
			<Bar lens={lens} onChange={setLens} />
		</div>
	);
}

const meta = { title: "Components/LensBar", component: Shown, parameters: { layout: "centered" } } satisfies Meta<typeof Shown>;
export default meta;
type Story = StoryObj<typeof meta>;

export const LensBar: Story = { args: { start: "all" } };

export const LensBarPicked: Story = {
	args: { start: "all" },
	play: async ({ canvas, canvasElement, userEvent }) => {
		const trigger = canvas.getByRole("button", { name: /Sidebar view: Conversations/ });
		const body = within(document.body);
		await userEvent.click(trigger);
		await userEvent.click(await body.findByRole("menuitemradio", { name: /^Work/ }));
		await expect(canvasElement.querySelector("[data-slot=lens-bar]")).toHaveAttribute("data-lens", "work");
		// Radio choices leave the menu open. Close it before using the trigger again.
		await userEvent.keyboard("{Escape}");
		await userEvent.click(canvas.getByRole("button", { name: /Sidebar view: Work/ }));
		await userEvent.click(await body.findByRole("menuitemradio", { name: /^Automations/ }));
		await expect(canvasElement.querySelector("[data-slot=lens-bar]")).toHaveAttribute("data-lens", "automations");
		await userEvent.keyboard("{Escape}");
		await userEvent.click(canvas.getByRole("button", { name: /Sidebar view: Automations/ }));
		await body.findByRole("menu");
		await expect(document.querySelector("[role=menuitemradio][data-lens=search]")).toBeNull();
	},
};
