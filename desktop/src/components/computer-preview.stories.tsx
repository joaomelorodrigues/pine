import type { Meta, StoryObj } from "@storybook/react-vite";
import { ComputerPreviewCard } from "./computer-preview.tsx";

const MOCK_NOTES_FRAME =
	"data:image/svg+xml;utf8," +
	encodeURIComponent(
		`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 320 200">
			<rect width="320" height="200" fill="#1b1e28"/>
			<rect width="88" height="200" fill="#222634"/>
			<rect x="12" y="18" width="60" height="8" rx="3" fill="#506477" opacity="0.7"/>
			<rect x="12" y="36" width="64" height="24" rx="5" fill="#303340"/>
			<rect x="20" y="44" width="44" height="6" rx="2" fill="#e4f0fb" opacity="0.8"/>
			<rect x="106" y="22" width="128" height="10" rx="3" fill="#e4f0fb" opacity="0.9"/>
			<rect x="106" y="44" width="184" height="6" rx="2" fill="#a6accd" opacity="0.55"/>
			<rect x="106" y="58" width="160" height="6" rx="2" fill="#a6accd" opacity="0.45"/>
			<rect x="106" y="72" width="110" height="6" rx="2" fill="#a6accd" opacity="0.45"/>
		</svg>`,
	);

const meta = {
	component: ComputerPreviewCard,
	decorators: [
		(Story) => (
			<div className="mx-auto w-[calc(100vw-2rem)] max-w-2xl p-4">
				<Story />
			</div>
		),
	],
	args: {
		onFocus: () => {},
	},
} satisfies Meta<typeof ComputerPreviewCard>;
export default meta;

type Story = StoryObj<typeof meta>;

/** Background steering with a live window frame and synthetic pointer overlay. */
export const BackgroundActive: Story = {
	args: {
		app: "Notes",
		detail: "Writing \"Hello from the background\"",
		mode: "background",
		active: true,
		hasFrame: true,
		frameSrc: MOCK_NOTES_FRAME,
		pointer: { x: 0.56, y: 0.38, kind: "type" },
	},
};

/** App launched in the background before its first window opens. */
export const WaitingForWindow: Story = {
	args: {
		app: "Notes",
		detail: "Window › Notes",
		mode: "background",
		active: true,
		hasFrame: false,
	},
};

/** Foreground fallback while steering a canvas app. */
export const ForegroundTakeover: Story = {
	args: {
		app: "Blender",
		detail: "Dragging in viewport",
		mode: "foreground",
		active: true,
		hasFrame: true,
		frameSrc: MOCK_NOTES_FRAME,
		pointer: { x: 0.42, y: 0.52, kind: "drag" },
	},
};

/** Settled frozen preview after the turn finishes. */
export const Finished: Story = {
	args: {
		app: "Notes",
		detail: "Hello from the background · Finished",
		mode: "background",
		active: false,
		hasFrame: true,
		frameSrc: MOCK_NOTES_FRAME,
	},
};
