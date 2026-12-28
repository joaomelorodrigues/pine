import type { Meta, StoryObj } from "@storybook/react-vite";
import type { DesignTouch } from "../../../src/design.ts";
import { DesignPreviewCard } from "./design-preview.tsx";

const svgUrl = (svg: string) => "data:image/svg+xml;utf8," + encodeURIComponent(svg);

const MOCK_HERO = svgUrl(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 320 200">
	<rect width="320" height="200" fill="#141720"/>
	<rect x="24" y="18" width="52" height="8" rx="3" fill="#7aa2f7" opacity="0.9"/>
	<rect x="218" y="18" width="32" height="8" rx="3" fill="#565f89" opacity="0.6"/>
	<rect x="258" y="18" width="38" height="8" rx="3" fill="#565f89" opacity="0.6"/>
	<rect x="24" y="54" width="164" height="14" rx="4" fill="#e4f0fb" opacity="0.92"/>
	<rect x="24" y="76" width="140" height="14" rx="4" fill="#e4f0fb" opacity="0.72"/>
	<rect x="24" y="102" width="150" height="7" rx="3" fill="#a6accd" opacity="0.5"/>
	<rect x="24" y="114" width="122" height="7" rx="3" fill="#a6accd" opacity="0.4"/>
	<rect x="24" y="136" width="76" height="22" rx="6" fill="#7aa2f7"/>
	<rect x="108" y="136" width="60" height="22" rx="6" fill="#24283b" stroke="#414868" stroke-width="1.5"/>
	<rect x="206" y="48" width="90" height="120" rx="10" fill="#1f2335" stroke="#3b4261" stroke-width="1.5"/>
	<rect x="218" y="62" width="66" height="44" rx="5" fill="#292e42"/>
	<rect x="218" y="116" width="52" height="7" rx="2" fill="#c0caf5" opacity="0.75"/>
	<rect x="218" y="130" width="62" height="6" rx="2" fill="#a6accd" opacity="0.4"/>
</svg>`);

const MOCK_MOBILE = svgUrl(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 320 200">
	<rect width="320" height="200" fill="#1b1e28"/>
	<rect x="96" y="12" width="128" height="176" rx="14" fill="#141720" stroke="#3b4261" stroke-width="1.5"/>
	<rect x="138" y="20" width="44" height="5" rx="2.5" fill="#3b4261"/>
	<rect x="110" y="38" width="100" height="10" rx="3" fill="#e4f0fb" opacity="0.9"/>
	<rect x="110" y="54" width="84" height="6" rx="2" fill="#a6accd" opacity="0.5"/>
	<rect x="110" y="72" width="100" height="48" rx="7" fill="#24283b"/>
	<rect x="110" y="128" width="100" height="20" rx="5" fill="#7aa2f7"/>
	<rect x="110" y="156" width="100" height="20" rx="5" fill="#24283b"/>
</svg>`);

const MOCK_PRICING = svgUrl(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 320 200">
	<rect width="320" height="200" fill="#161923"/>
	<rect x="96" y="18" width="128" height="10" rx="3" fill="#e4f0fb" opacity="0.9"/>
	<rect x="20" y="44" width="86" height="136" rx="8" fill="#1f2335" stroke="#2f3549" stroke-width="1.2"/>
	<rect x="117" y="38" width="86" height="142" rx="8" fill="#242a40" stroke="#7aa2f7" stroke-width="1.6"/>
	<rect x="214" y="44" width="86" height="136" rx="8" fill="#1f2335" stroke="#2f3549" stroke-width="1.2"/>
	<rect x="32" y="60" width="44" height="7" rx="2" fill="#a6accd" opacity="0.7"/>
	<rect x="32" y="76" width="56" height="12" rx="3" fill="#e4f0fb" opacity="0.85"/>
	<rect x="129" y="54" width="48" height="7" rx="2" fill="#7aa2f7"/>
	<rect x="129" y="70" width="60" height="12" rx="3" fill="#e4f0fb"/>
	<rect x="129" y="148" width="62" height="18" rx="5" fill="#7aa2f7"/>
	<rect x="226" y="60" width="52" height="7" rx="2" fill="#a6accd" opacity="0.7"/>
	<rect x="226" y="76" width="56" height="12" rx="3" fill="#e4f0fb" opacity="0.85"/>
</svg>`);

const MOCK_SETTINGS = svgUrl(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 320 200">
	<rect width="320" height="200" fill="#1a1d27"/>
	<rect width="84" height="200" fill="#141720"/>
	<rect x="14" y="22" width="56" height="7" rx="2" fill="#565f89" opacity="0.7"/>
	<rect x="14" y="40" width="56" height="18" rx="4" fill="#292e42"/>
	<rect x="14" y="66" width="48" height="7" rx="2" fill="#565f89" opacity="0.55"/>
	<rect x="14" y="84" width="52" height="7" rx="2" fill="#565f89" opacity="0.55"/>
	<rect x="104" y="24" width="112" height="11" rx="3" fill="#e4f0fb" opacity="0.9"/>
	<rect x="104" y="50" width="192" height="36" rx="6" fill="#24283b"/>
	<rect x="104" y="96" width="192" height="36" rx="6" fill="#24283b"/>
	<rect x="104" y="142" width="192" height="36" rx="6" fill="#24283b"/>
	<rect x="262" y="62" width="24" height="12" rx="6" fill="#7aa2f7"/>
	<rect x="262" y="108" width="24" height="12" rx="6" fill="#414868"/>
</svg>`);

const PREVIEW_SRCS: Record<string, string> = {
	"hero.html": MOCK_HERO,
	"mobile.html": MOCK_MOBILE,
	"pricing.html": MOCK_PRICING,
	"settings.html": MOCK_SETTINGS,
	"onboarding.html": MOCK_HERO,
	"empty-state.html": MOCK_SETTINGS,
};

const sampleTouch = (file: string, label: string, overrides?: Partial<DesignTouch>): DesignTouch => ({
	workspace: "landing-refresh",
	workspaceName: "Landing Refresh",
	scope: "session",
	file,
	label,
	frameKind: "html",
	kind: "updated",
	at: 1_700_000_000_000,
	...overrides,
});

const meta = {
	component: DesignPreviewCard,
	decorators: [
		(Story) => (
			<div className="mx-auto w-[calc(100vw-2rem)] max-w-2xl p-4">
				<Story />
			</div>
		),
	],
	args: {
		agent: "dev",
		previewSrcs: PREVIEW_SRCS,
		onOpen: () => {},
	},
} satisfies Meta<typeof DesignPreviewCard>;
export default meta;

type Story = StoryObj<typeof meta>;

/** Single frame live edit (exact #730 horizontal card layout with zone selector). */
export const SingleFrameActive: Story = {
	args: {
		active: true,
		frames: [
			sampleTouch("hero.html", "Hero", {
				selector: "#hero-cta",
				kind: "updated",
			}),
		],
	},
};

/** Single settled frame after the turn finishes. */
export const SingleFrameFinished: Story = {
	args: {
		active: false,
		frames: [
			sampleTouch("hero.html", "Hero", {
				kind: "created",
			}),
		],
	},
};

/** Two frames touched in the latest turn: side-by-side pair Bento. */
export const TwoFramesBento: Story = {
	args: {
		active: false,
		frames: [
			sampleTouch("hero.html", "Desktop Hero", { at: 200 }),
			sampleTouch("mobile.html", "Mobile Hero", { at: 100 }),
		],
	},
};

/** Three frames touched: most recently edited frame takes the hero left cell. */
export const ThreeFramesHeroBento: Story = {
	args: {
		active: true,
		frames: [
			sampleTouch("hero.html", "Desktop Hero", { selector: ".cta-row", at: 300 }),
			sampleTouch("mobile.html", "Mobile Hero", { at: 200 }),
			sampleTouch("pricing.html", "Pricing", { at: 100 }),
		],
	},
};

/** Four frames touched: compact 2×2 Bento grid. */
export const FourFramesBento: Story = {
	args: {
		active: false,
		frames: [
			sampleTouch("hero.html", "Desktop Hero", { at: 400 }),
			sampleTouch("mobile.html", "Mobile Hero", { at: 300 }),
			sampleTouch("pricing.html", "Pricing", { at: 200 }),
			sampleTouch("settings.html", "Settings", { at: 100 }),
		],
	},
};

/** Six frames touched: 2×2 Bento of the 4 latest frames plus `+2 more` in the header. */
export const SixFramesOverflowBento: Story = {
	args: {
		active: false,
		frames: [
			sampleTouch("hero.html", "Desktop Hero", { at: 600 }),
			sampleTouch("mobile.html", "Mobile Hero", { at: 500 }),
			sampleTouch("pricing.html", "Pricing", { at: 400 }),
			sampleTouch("settings.html", "Settings", { at: 300 }),
			sampleTouch("onboarding.html", "Onboarding", { at: 200 }),
			sampleTouch("empty-state.html", "Empty State", { at: 100 }),
		],
	},
};
