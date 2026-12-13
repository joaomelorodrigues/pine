import type { Meta, StoryObj } from "@storybook/react-vite";
import { useState } from "react";
import { expect, within } from "storybook/test";
import { Button } from "@/components/ui/button";
import { SECTION_COLORS } from "../section-colors.ts";
import { SectionColorPicker } from "./section-color-picker.tsx";

function Demo({ initial, label = "pine-site" }: { initial?: string; label?: string }) {
	const [color, setColor] = useState<string | undefined>(initial);
	const [open, setOpen] = useState(true);
	return (
		<SectionColorPicker
			label={label}
			color={color}
			open={open}
			onOpenChange={setOpen}
			onChange={setColor}
			nativeButton
			trigger={<Button variant="outline" size="sm">{color ? `Color: ${color}` : "Color: None"}</Button>}
		/>
	);
}

const meta = {
	title: "Components/SectionColorPicker",
	component: Demo,
	parameters: { layout: "centered" },
} satisfies Meta<typeof Demo>;
export default meta;
type Story = StoryObj<typeof meta>;

export const LongFolder: Story = {
	args: { initial: SECTION_COLORS[4].hex, label: "StationPlatformWidthMeasurementsNorthboundAndSouthbound2026" },
};

export const Open: Story = {
	args: { initial: SECTION_COLORS[0].hex },
	play: async ({ userEvent }) => {
		const dialog = await within(document.body).findByRole("dialog");
		await expect(dialog.textContent).toContain("Color of pine-site");
		await userEvent.click(within(dialog).getByRole("button", { name: "Violet" }));
		await expect(within(dialog).getByRole("button", { name: "Violet" })).toHaveAttribute("aria-pressed", "true");
		await userEvent.click(within(dialog).getByRole("button", { name: "None" }));
		await expect(within(dialog).getByRole("button", { name: "None" })).toHaveAttribute("aria-pressed", "true");
	},
};
