import type { Meta, StoryObj } from "@storybook/react-vite";
import { useState } from "react";
import { AttachmentGroup } from "@/components/ui/attachment";
import { Bubble, BubbleContent } from "@/components/ui/bubble";
import { Button } from "@/components/ui/button";
import { Message, MessageContent } from "@/components/ui/message";
import { store } from "@/model";
import {
	ImageLightboxAttachment,
	ImageLightboxTrigger,
	LightboxDialog,
	LightboxGalleryProvider,
	LightboxGroupProvider,
	type LightboxSlideEntry,
} from "./image-lightbox.tsx";

function svgDataUrl(width: number, height: number, label: string, panels = 1, accent = "#5de4c7", bg = "#171922"): string {
	const panelW = Math.floor((width - 40 - (panels - 1) * 20) / panels);
	const rects = Array.from({ length: panels }, (_, i) => {
		const x = 20 + i * (panelW + 20);
		return `<rect x="${x}" y="60" width="${panelW}" height="${height - 80}" rx="12" fill="#232633" stroke="${accent}" stroke-opacity="0.45" stroke-width="2"/><text x="${x + panelW / 2}" y="${height / 2 + 20}" fill="#d4e0ec" font-family="ui-monospace,monospace" font-size="28" text-anchor="middle">Panel ${i + 1}</text>`;
	}).join("");
	const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}"><rect width="${width}" height="${height}" fill="${bg}"/><text x="24" y="40" fill="${accent}" font-family="ui-sans-serif,system-ui" font-size="22" font-weight="600">${label} (${width}×${height})</text>${rects}</svg>`;
	return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
}

const meta = {
	title: "Components/ImageLightbox",
	component: ImageLightboxTrigger,
	args: {
		src: svgDataUrl(2400, 900, "Three-panel screenshot", 3),
		alt: "Changes panel — 3 states",
		imageClassName: "block max-h-80 max-w-full cursor-zoom-in rounded-md border",
		draggable: false,
		onShare: async () => {},
		onShareMany: async () => {},
		onAttach: async () => {},
	},
	parameters: { layout: "padded" },
} satisfies Meta<typeof ImageLightboxTrigger>;
export default meta;
type Story = StoryObj<typeof meta>;

/** Wide panoramic screenshot: opens full width at 100% and expands to full viewport when zoomed in. */
export const Wide: Story = {};

/** Tall portrait screenshot: fits vertically without excess horizontal chrome. */
export const Portrait: Story = {
	args: {
		src: svgDataUrl(1080, 2400, "Phone screenshot", 1),
		alt: "Phone screenshot",
	},
};

/** Small image stays at its natural pixel size at 100% without blurring. */
export const Small: Story = {
	args: {
		src: svgDataUrl(220, 160, "Icon", 1),
		alt: "Small preview",
	},
};

/** Inline error fallback when an image fails to load, with Retry button instead of a broken image icon. */
export const BrokenImage: Story = {
	render: (args) => {
		store.connected = true;
		return <ImageLightboxTrigger {...args} src="data:image/png;base64,not-a-valid-image" alt="missing-frame.png" />;
	},
};

/** Vertical Attachment card trigger (as used on owner messages) that opens the full lightbox dialog. */
export const AsAttachment: Story = {
	render: (args) => <ImageLightboxAttachment src={args.src} alt={args.alt} onShare={args.onShare} onAttach={args.onAttach} />,
};

const SLIDESHOW_ITEMS: LightboxSlideEntry[] = [
	{ key: "s1", groupId: "owner-1", src: svgDataUrl(1200, 800, "Cover mockup", 2, "#38bdf8"), alt: "cover.png" },
	{ key: "s2", groupId: "owner-1", src: svgDataUrl(1600, 960, "Hero dark", 3, "#5de4c7"), alt: "hero-dark.png" },
	{ key: "s3", groupId: "agent-1", src: svgDataUrl(900, 1400, "Mobile flow", 1, "#f59e0b"), alt: "mobile-flow.png" },
	{ key: "s4", groupId: "agent-1", src: "data:image/png;base64,not-a-valid-image", alt: "broken-export.png" },
];

/** Multi-image slideshow across message groups (with inter-message separator and broken-image Empty fallback). */
export const Slideshow: Story = {
	tags: ["!autodocs"],
	render: (args) => {
		const [open, setOpen] = useState(true);
		return (
			<>
				<Button variant="outline" size="sm" onClick={() => setOpen(true)}>
					Open slideshow
				</Button>
				<LightboxDialog
					open={open}
					onOpenChange={setOpen}
					slides={SLIDESHOW_ITEMS}
					initialIndex={1}
					onShare={args.onShare}
					onShareMany={args.onShareMany}
					onAttach={args.onAttach}
				/>
			</>
		);
	},
};

const shifts: LightboxSlideEntry[] = Array.from({ length: 12 }, (_, i) => ({
	key: `platform-${i}`,
	groupId: i < 6 ? "morning" : "evening",
	src: svgDataUrl(960, 640, i < 6 ? "First shift" : "Last shift"),
	alt: `platform-${i + 1}.png`,
}));

/** Each group has six identical images. Cross the boundary with an arrow key, then Tab out. The frame should still identify the current image. */
export const LongFilmstrip: Story = {
	tags: ["!autodocs"],
	render: (args) => {
		const [open, setOpen] = useState(true);
		return (
			<>
				<Button variant="outline" size="sm" onClick={() => setOpen(true)}>Open slideshow</Button>
				<LightboxDialog open={open} onOpenChange={setOpen} slides={shifts} initialIndex={5} onShare={args.onShare} onShareMany={args.onShareMany} onAttach={args.onAttach} />
			</>
		);
	},
};

/** Interactive multi-turn conversation: click any owner attachment or agent reply image to browse the continuous slideshow with inter-message filmstrip separators. */
export const ConversationGallery: Story = {
	tags: ["!autodocs"],
	render: (args) => (
		<LightboxGalleryProvider>
			<div className="mx-auto flex w-full max-w-2xl flex-col gap-5 py-4">
				<LightboxGroupProvider groupId="turn-1">
					<Message align="end">
						<MessageContent>
							<AttachmentGroup>
								<ImageLightboxAttachment
									src={svgDataUrl(1200, 800, "Landing cover", 2, "#38bdf8", "#0f172a")}
									alt="cover-v1.png"
									onShare={args.onShare}
									onShareMany={args.onShareMany}
									onAttach={args.onAttach}
								/>
								<ImageLightboxAttachment
									src={svgDataUrl(1600, 960, "Hero dark variant", 3, "#5de4c7", "#111827")}
									alt="hero-dark.png"
									onShare={args.onShare}
									onShareMany={args.onShareMany}
									onAttach={args.onAttach}
								/>
							</AttachmentGroup>
							<Bubble align="end" variant="tinted">
								<BubbleContent>
									Peux-tu comparer ces deux maquettes et me proposer une version mobile + un état sombre ?
								</BubbleContent>
							</Bubble>
						</MessageContent>
					</Message>
				</LightboxGroupProvider>

				<LightboxGroupProvider groupId="turn-2">
					<Message>
						<MessageContent>
							<div className="space-y-3 text-sm leading-relaxed text-foreground">
								<p>
									Voici deux propositions basées sur tes maquettes — d&apos;abord le flux mobile, puis la grille
									desktop affinée :
								</p>
								<div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
									<ImageLightboxTrigger
										src={svgDataUrl(900, 1400, "Mobile flow v2", 1, "#f59e0b", "#1c1917")}
										alt="mobile-flow-v2.png"
										imageClassName="block max-h-60 w-full rounded-md border object-cover"
										onShare={args.onShare}
										onShareMany={args.onShareMany}
										onAttach={args.onAttach}
									/>
									<ImageLightboxTrigger
										src={svgDataUrl(1600, 1000, "Desktop grid refined", 3, "#a78bfa", "#1e1b4b")}
										alt="desktop-grid.png"
										imageClassName="block max-h-60 w-full rounded-md border object-cover"
										onShare={args.onShare}
										onShareMany={args.onShareMany}
										onAttach={args.onAttach}
									/>
								</div>
							</div>
						</MessageContent>
					</Message>
				</LightboxGroupProvider>

				<LightboxGroupProvider groupId="turn-3">
					<Message align="end">
						<MessageContent>
							<AttachmentGroup>
								<ImageLightboxAttachment
									src={svgDataUrl(1400, 900, "Header spacing notes", 2, "#f472b6", "#1f1224")}
									alt="spacing-ref.png"
									onShare={args.onShare}
									onShareMany={args.onShareMany}
									onAttach={args.onAttach}
								/>
								<ImageLightboxAttachment
									src="data:image/png;base64,not-a-valid-image"
									alt="broken-export.png"
									onShare={args.onShare}
									onShareMany={args.onShareMany}
									onAttach={args.onAttach}
								/>
							</AttachmentGroup>
							<Bubble align="end" variant="tinted">
								<BubbleContent>
									Top ! J&apos;ajoute aussi mes notes sur l&apos;espacement du header (et un export cassé pour tester le
									fallback).
								</BubbleContent>
							</Bubble>
						</MessageContent>
					</Message>
				</LightboxGroupProvider>

				<LightboxGroupProvider groupId="turn-4">
					<Message>
						<MessageContent>
							<div className="space-y-3 text-sm leading-relaxed text-foreground">
								<p>Bien pris — voilà le rendu final avec l&apos;espacement corrigé :</p>
								<ImageLightboxTrigger
									src={svgDataUrl(1800, 1000, "Final approved layout", 3, "#34d399", "#06201a")}
									alt="final-layout.png"
									imageClassName="block max-h-72 max-w-full rounded-md border object-cover"
									onShare={args.onShare}
									onShareMany={args.onShareMany}
									onAttach={args.onAttach}
								/>
							</div>
						</MessageContent>
					</Message>
				</LightboxGroupProvider>
			</div>
		</LightboxGalleryProvider>
	),
};

/** Composer attachment preview: no Attach button while clean; Save appears once an image is annotated to replace it in place. */
export const ReplaceMode: Story = {
	tags: ["!autodocs"],
	render: (args) => {
		const [open, setOpen] = useState(true);
		return (
			<>
				<Button variant="outline" size="sm" onClick={() => setOpen(true)}>
					Open attachment lightbox
				</Button>
				<LightboxDialog
					open={open}
					onOpenChange={setOpen}
					slides={SLIDESHOW_ITEMS.slice(0, 2)}
					initialIndex={0}
					attachMode="replace"
					onAttach={args.onAttach}
				/>
			</>
		);
	},
};
