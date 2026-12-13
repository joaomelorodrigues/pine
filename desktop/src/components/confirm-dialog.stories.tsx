import type { Meta, StoryObj } from "@storybook/react-vite";
import { ConfirmButton, ConfirmDialog } from "./confirm-dialog.tsx";

const meta = {
	title: "Components/ConfirmDialog",
	component: ConfirmDialog,
	tags: ["!autodocs"],
	parameters: { layout: "fullscreen" },
} satisfies Meta<typeof ConfirmDialog>;
export default meta;

export const Remove = () => (
	<div className="p-4">
		<ConfirmButton label="Remove" action="remove" title="Remove server?" confirmLabel="Remove" confirmAction="confirm" onConfirm={() => {}} />
	</div>
);

export const LongFilename: StoryObj<typeof meta> = {
	args: {
		open: true,
		title: `Leave ${"survey_station_summer_record_".repeat(4)}.md without saving your changes?`,
		confirmLabel: "Leave",
		onConfirm: () => {},
		onOpenChange: () => {},
	},
};
