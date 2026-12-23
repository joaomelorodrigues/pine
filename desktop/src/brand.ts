// What the app calls itself, and the logo it wears: pine's own, or the owner's (Settings > General > Appearance).
// Kept by the daemon (`/ui/brand`), so that every app connected to it wears the same, and here too, so that a
// window has it from its first moment.

/** How much of it the foot of the side bar shows. */
export type BrandShow = "both" | "logo" | "none";

export interface Brand {
	/** The owner's name for the app; "Pine" without one. */
	name?: string;
	/** The owner's logo, a small picture as a `data:` URL; pine's mark without one. */
	logo?: string;
	/** "both" without one. */
	show?: BrandShow;
}

export const BRAND_NAME = "Pine";
export const MAX_BRAND_NAME = 40;
const MAX_LOGO = 100_000;
const LOGO = /^data:image\/(png|jpeg|webp);base64,[A-Za-z0-9+/]+={0,2}$/;
const KEY = "pine.brand";

/** Only what a brand has: a short name, a small picture that is one, how it shows. */
export function cleanBrand(raw: unknown): Brand {
	if (!raw || typeof raw !== "object") return {};
	const r = raw as Record<string, unknown>;
	const name = typeof r.name === "string" ? r.name.replace(/\p{Cc}/gu, " ").trim().slice(0, MAX_BRAND_NAME).trim() : "";
	return {
		...(name ? { name } : {}),
		...(typeof r.logo === "string" && r.logo.length <= MAX_LOGO && LOGO.test(r.logo) ? { logo: r.logo } : {}),
		...(r.show === "logo" || r.show === "none" ? { show: r.show } : {}),
	};
}

export function keptBrand(): Brand {
	try {
		return cleanBrand(JSON.parse(localStorage.getItem(KEY) ?? "{}"));
	} catch {
		return {};
	}
}

export function keepBrand(brand: Brand): void {
	try {
		if (Object.keys(brand).length) localStorage.setItem(KEY, JSON.stringify(brand));
		else localStorage.removeItem(KEY);
	} catch {
		// No storage here (a private window): the next window asks the daemon again.
	}
}

/** A picture of the owner's as a logo: drawn anew at 128 px at most, so that it is small whatever was chosen, and only a picture. */
export async function logoFrom(file: Blob): Promise<string> {
	const url = URL.createObjectURL(file);
	try {
		const img = new Image();
		img.src = url;
		await img.decode().catch(() => {
			throw new Error("This file is not a picture Pine can read. Choose a PNG, JPEG, WebP, or SVG file.");
		});
		// An SVG may name no size of its own.
		const w = img.naturalWidth || 128;
		const h = img.naturalHeight || 128;
		const canvas = document.createElement("canvas");
		// Halved until it fits: a photograph as a PNG can be large even at this size.
		for (let side = 128; side >= 32; side /= 2) {
			// An SVG is sharp at any size; a small picture is not made larger.
			const scale = Math.min(side / Math.max(w, h), file.type === "image/svg+xml" ? Infinity : 1);
			canvas.width = Math.max(1, Math.round(w * scale));
			canvas.height = Math.max(1, Math.round(h * scale));
			canvas.getContext("2d")!.drawImage(img, 0, 0, canvas.width, canvas.height);
			const logo = canvas.toDataURL("image/png");
			if (logo.length <= MAX_LOGO) return logo;
		}
		throw new Error("This picture is too large for a logo. Choose a simpler one.");
	} finally {
		URL.revokeObjectURL(url);
	}
}
