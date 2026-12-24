// What lies behind an agent's conversations: one of the app's own backgrounds, or a picture of the owner's
// (Settings > Agents > Overview, or the agent's menu). Kept by the daemon (`/ui/backgrounds`), so that every app
// connected to it shows the same. The app's own are drawn with the theme's colors and the agent's, so they fit
// any theme and need no files.
import type { CSSProperties } from "react";
import { SCENES } from "./scenes.ts";
import { isHex } from "./theme.ts";

export type Background = { preset: string; /** For a scene. */ dim?: number } | { /** Names the picture's bytes. */ picture: string; /** How much of the theme's background covers it, in percent. */ dim: number };

export const MAX_DIM = 90;
const MAX_PICTURE = 900_000;

const svg = (w: number, h: number, body: string, more = ""): string => `url("data:image/svg+xml,${encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}"${more}>${body}</svg>`)}")`;
const ink = (percent: number) => `color-mix(in srgb, var(--foreground) ${percent}%, transparent)`;
const tint = (percent: number) => `color-mix(in srgb, var(--tint) ${percent}%, transparent)`;
/** A drawing in one color of the theme: the SVG only says where. */
const drawn = (mask: string, color: string, size = "auto", at = "0 0", repeat = "repeat"): CSSProperties => ({ backgroundColor: color, maskImage: mask, maskSize: size, maskPosition: at, maskRepeat: repeat });

/** What the Forest background is made of, each on a square of 100. */
const SHAPES = {
	pine: "M50 13 72 42H63L84 80H16L37 42H28Z",
	mushroom: "M12 52C12 28 30 14 50 14S88 28 88 52ZM36 52H64V86H36Z",
	leaf: "M18 82C12 42 40 16 84 16 88 58 60 88 18 82Z",
	cabin: "M50 16 85 47V84H15V47Z",
	acorn: "M14 42C14 24 30 15 50 15S86 24 86 42ZM22 57H78C77 74 63 82 50 90 37 82 23 74 22 57Z",
	mountain: "M12 80 38 27 55 56 66 42 88 80Z",
	owl: "M20 15 38 25H62L80 15V60C80 78 67 87 50 87S20 78 20 60Z",
	sprout: "M50 46A21 21 0 1 0 50 88 21 21 0 1 0 50 46ZM50 40C49 25 37 16 21 17 22 32 34 41 50 40ZM50 40C51 25 63 16 79 17 78 32 66 41 50 40Z",
	stone: "M24 80C10 76 10 52 24 37 40 21 66 21 79 39 92 58 88 80 73 81Z",
	log: "M14 42H56V22H70V42H86V80H14Z",
} as const;
/** Those shapes as line drawings scattered over a tile. */
const FOREST = (() => {
	const at: Array<[keyof typeof SHAPES, number, number, number]> = [
		["pine", 18, 14, -6], ["mushroom", 112, 34, 10], ["leaf", 206, 12, 4], ["cabin", 292, 40, -5],
		["acorn", 58, 108, 12], ["mountain", 154, 122, -4], ["owl", 250, 118, 7],
		["sprout", 14, 204, -8], ["stone", 104, 214, 6], ["pine", 198, 212, 5], ["log", 290, 206, -7],
		["leaf", 60, 296, 14], ["cabin", 152, 304, 4], ["mushroom", 246, 298, -10],
	];
	return svg(360, 370, `<g fill="none" stroke="#000" stroke-width="5" stroke-linejoin="round">${at.map(([s, x, y, turn]) => `<path transform="translate(${x} ${y}) scale(.46) rotate(${turn} 50 50)" d="${SHAPES[s]}"/>`).join("")}</g>`);
})();
const WAVES = svg(96, 28, '<path d="M0 14C16 4 32 4 48 14S80 24 96 14" fill="none" stroke="#000" stroke-width="1.5"/>');
const STARS = (() => {
	// Scattered, and the same each time.
	let n = 7;
	const next = (max: number) => ((n = (n * 16807) % 2147483647) % (max * 10)) / 10;
	const dots = Array.from({ length: 34 }, () => `<circle cx="${next(320)}" cy="${next(320)}" r="${(0.6 + next(12) / 10).toFixed(1)}"/>`);
	const sparks = [[60, 80], [238, 46], [176, 220]].map(([x, y]) => `<path d="M${x} ${y! - 8}Q${x} ${y} ${x! + 8} ${y}Q${x} ${y} ${x} ${y! + 8}Q${x} ${y} ${x! - 8} ${y}Q${x} ${y} ${x} ${y! - 8}Z"/>`);
	return svg(320, 320, dots.join("") + sparks.join(""));
})();
const HILL = [
	"M0 150C120 60 220 40 330 110S540 190 660 90 880 20 1000 110V300H0Z",
	"M0 210C140 150 260 130 400 190S640 250 780 170 930 130 1000 160V300H0Z",
	"M0 260C180 210 320 220 480 250S800 280 1000 220V300H0Z",
].map((d) => svg(1000, 300, `<path d="${d}"/>`, ' preserveAspectRatio="none"'));

/** The app's own backgrounds: each a few layers, the first at the bottom. `--tint` is the agent's color. */
export const PRESETS: ReadonlyArray<{ id: string; name: string; /** Thin and small: drawn larger in the picker. */ fine?: boolean; layers: CSSProperties[] }> = [
	{ id: "forest", name: "Forest", layers: [{ backgroundColor: tint(5) }, drawn(FOREST, ink(8))] },
	{ id: "hills", name: "Hills", layers: [{ background: `linear-gradient(${tint(10)}, transparent 60%)` }, ...HILL.map((h, i) => drawn(h, tint(9 + i * 4), "100% 55%", "0 100%", "no-repeat"))] },
	{ id: "waves", name: "Waves", layers: [{ background: `linear-gradient(transparent, ${tint(12)})` }, drawn(WAVES, ink(9))] },
	{ id: "stars", name: "Stars", layers: [{ background: `radial-gradient(120% 80% at 50% 0%, ${tint(20)}, transparent)` }, drawn(STARS, ink(28))] },
	{ id: "aurora", name: "Aurora", layers: [{ background: `radial-gradient(60% 50% at 15% 10%, ${tint(26)}, transparent), radial-gradient(55% 45% at 90% 25%, color-mix(in srgb, var(--info) 20%, transparent), transparent), radial-gradient(70% 50% at 55% 100%, color-mix(in srgb, var(--plan) 20%, transparent), transparent)` }] },
	{ id: "dusk", name: "Dusk", layers: [{ background: `linear-gradient(200deg, ${tint(6)}, ${tint(28)})` }] },
	{ id: "dots", name: "Dots", fine: true, layers: [{ backgroundImage: `radial-gradient(${ink(14)} 1.2px, transparent 1.6px)`, backgroundSize: "22px 22px" }] },
	{ id: "grid", name: "Grid", fine: true, layers: [{ backgroundImage: `linear-gradient(${ink(6)} 1px, transparent 1px), linear-gradient(90deg, ${ink(6)} 1px, transparent 1px)`, backgroundSize: "28px 28px" }] },
];

/** How much a scene is dimmed until the owner says otherwise, in percent. */
export const SCENE_DIM = 20;
export const isScene = (id: string): boolean => SCENES.some((s) => s.id === id);
/** How much a background is dimmed; nothing for one that has no such thing. */
export const dimOf = (b: Background | undefined): number | undefined => (!b ? undefined : "picture" in b ? b.dim : isScene(b.preset) ? (b.dim ?? SCENE_DIM) : undefined);

/** The color a background is tinted with: the agent's, or the theme's for one that has none or a grey. */
export function tintOf(color: string | undefined): string {
	if (!isHex(color)) return "var(--brand)";
	const rgb = [1, 3, 5].map((i) => parseInt(color.slice(i, i + 2), 16));
	return Math.max(...rgb) - Math.min(...rgb) < 24 ? "var(--brand)" : color;
}

/** A picture of the owner's as a background: drawn anew, as a photograph no larger than a window shows, so that it is small whatever was chosen. */
export async function backgroundFrom(file: Blob): Promise<string> {
	const url = URL.createObjectURL(file);
	try {
		const img = new Image();
		img.src = url;
		await img.decode().catch(() => {
			throw new Error("This file is not a picture Pine can read. Choose a PNG, JPEG, WebP, GIF, or AVIF file.");
		});
		const canvas = document.createElement("canvas");
		const paint = canvas.getContext("2d")!;
		for (const side of [1920, 1600, 1280, 960]) {
			const scale = Math.min(1, side / Math.max(img.naturalWidth, img.naturalHeight));
			canvas.width = Math.max(1, Math.round(img.naturalWidth * scale));
			canvas.height = Math.max(1, Math.round(img.naturalHeight * scale));
			// A JPEG has no see-through parts: they take the theme's background.
			paint.fillStyle = getComputedStyle(document.documentElement).getPropertyValue("--bg").trim() || "#000";
			paint.fillRect(0, 0, canvas.width, canvas.height);
			paint.drawImage(img, 0, 0, canvas.width, canvas.height);
			for (const quality of [0.82, 0.65]) {
				const picture = canvas.toDataURL("image/jpeg", quality);
				if (picture.length <= MAX_PICTURE) return picture;
			}
		}
		throw new Error("This picture is too large for a background. Choose a smaller one.");
	} finally {
		URL.revokeObjectURL(url);
	}
}
