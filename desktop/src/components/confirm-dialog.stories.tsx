import type { Meta, StoryObj } from "@storybook/react-vite";
import { ConfirmDialog } from "./confirm-dialog.tsx";

const meta = {
	title: "Components/ConfirmDialog",
	component: ConfirmDialog,
	tags: ["!autodocs"],
	parameters: { layout: "fullscreen" },
} satisfies Meta<typeof ConfirmDialog>;
export default meta;

export const LongFilename: StoryObj<typeof meta> = {
	args: {
		open: true,
		title: `Leave ${"survey_station_summer_record_".repeat(4)}.md without saving your changes?`,
		confirmLabel: "Leave",
		onConfirm: () => {},
		onOpenChange: () => {},
	},
};
