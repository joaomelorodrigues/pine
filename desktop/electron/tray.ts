// System tray icon, menu, badge state, and lifecycle rules for Linux and Windows.
// Pure TypeScript + node:zlib with no Electron runtime import so unit tests run directly under Node.
import { deflateSync } from "node:zlib";

export const DEFAULT_BADGE_COLOR = "#d0679d";

/** Actions triggered by clicking the tray icon or picking an item in its menu. */
export interface TrayActions {
	open: () => void;
	newWindow: () => void;
	addDevice: () => void;
	quit: () => void;
}

/** Platform-neutral subset of Electron's MenuItemConstructorOptions used by the tray menu. */
export type TrayMenuItem = { label: string; click: () => void } | { type: "separator" };

/** Minimal interface matching Electron's `Tray` instance so `TrayController` is testable without Electron. */
export interface NativeTrayLike<TImage, TMenu> {
	on(event: "click", listener: () => void): unknown;
	setImage(image: TImage): void;
	setToolTip(toolTip: string): void;
	setContextMenu(menu: TMenu | null): void;
	destroy(): void;
	isDestroyed(): boolean;
}

export interface TrayControllerOptions<TImage, TMenu> {
	platform: NodeJS.Platform;
	headless?: boolean;
	createTray: (image: TImage) => NativeTrayLike<TImage, TMenu>;
	createImage: (hasBadge: boolean, badgeColor: string) => TImage;
	buildMenu: (template: TrayMenuItem[]) => TMenu;
	actions: TrayActions;
}

/** Platforms where Pine uses a system tray icon (macOS uses the Dock). */
export function supportsTray(platform: NodeJS.Platform): boolean {
	return platform === "linux" || platform === "win32";
}

/** Whether a tray icon should exist right now: Linux/Windows with "Keep pine running" on, outside headless tests. */
export function shouldShowTray(platform: NodeJS.Platform, keepRunning: boolean, headless: boolean): boolean {
	return supportsTray(platform) && keepRunning && !headless;
}

/** Whether closing the last window leaves the app running (macOS always; Linux/Windows while kept in the tray). */
export function staysOpenWithoutWindows(platform: NodeJS.Platform, trayOpen: boolean): boolean {
	return platform === "darwin" || trayOpen;
}

/** Pixel sizes and DPI scales to populate in a tray `NativeImage` for each platform. */
export function trayIconSizes(platform: NodeJS.Platform): Array<{ scaleFactor: number; size: number }> {
	if (platform === "win32") {
		return [
			{ scaleFactor: 1, size: 16 },
			{ scaleFactor: 1.5, size: 24 },
			{ scaleFactor: 2, size: 32 },
		];
	}
	return [
		{ scaleFactor: 1, size: 22 },
		{ scaleFactor: 2, size: 44 },
	];
}

/** Hover tooltip text for the tray icon. */
export function trayTooltip(waitingCount: number): string {
	const count = Number.isFinite(waitingCount) ? Math.max(0, Math.floor(waitingCount)) : 0;
	return count > 0 ? `Pine — ${count} waiting for you` : "Pine";
}

/** Tray context menu matching the macOS Dock menu, plus Open Pine (for Linux desktops where click opens the menu) and Quit. */
export function trayMenuTemplate(actions: TrayActions): TrayMenuItem[] {
	return [
		{ label: "Open Pine", click: actions.open },
		{ label: "New Window", click: actions.newWindow },
		{ label: "Add a Device…", click: actions.addDevice },
		{ type: "separator" },
		{ label: "Quit", click: actions.quit },
	];
}

/** Parses a `#rrggbb` hex color into RGB bytes, falling back when missing or malformed. */
export function parseHexColor(hex: string | undefined, fallback = DEFAULT_BADGE_COLOR): [number, number, number] {
	const clean = typeof hex === "string" && /^#[0-9a-fA-F]{6}$/.test(hex) ? hex : fallback;
	return [parseInt(clean.slice(1, 3), 16), parseInt(clean.slice(3, 5), 16), parseInt(clean.slice(5, 7), 16)];
}

/** Whether a normalized glyph coordinate (in the 800×800 wordmark grid from `scripts/icons.mjs`) falls inside Pine's chevron mark. */
function inPineMark(gx: number, gy: number): boolean {
	if (gx < 0 || gx > 800 || gy < 0 || gy > 800) return false;
	// Top-right chevron of the P mark.
	if (gx >= 280 && gx <= 800 && gy >= 0 && gy <= 240) return true;
	if (gx >= 560 && gx <= 800 && gy >= 0 && gy <= 520) return true;
	return false;
}

/**
 * Renders Pine's tray icon (white rounded tile with subtle border + black chevron mark, and an optional
 * waiting dot in the bottom-right corner) into straight RGBA pixels using 4×4 supersampling.
 */
export function renderTrayIconRgba(options: { size: number; badge?: boolean; badgeColor?: string }): Uint8Array {
	const size = Math.max(8, Math.round(options.size));
	const badge = options.badge === true;
	const [br, bg, bb] = parseHexColor(options.badgeColor);
	const out = new Uint8Array(size * size * 4);
	const samples = 4;
	const totalSamples = samples * samples;

	// Rounded square geometry in [0, 1] space.
	const half = 0.46;
	const radius = 0.21;
	const borderWidth = Math.max(0.028, 1 / size);

	// Bottom-right badge dot + halo sit in the open corner of the `P` mark and stay inside [0, 1] at every size.
	const dotX = 0.77;
	const dotY = 0.77;
	const dotR = 0.17;
	const haloR = dotR + 0.045;

	for (let y = 0; y < size; y++) {
		for (let x = 0; x < size; x++) {
			let sumR = 0;
			let sumG = 0;
			let sumB = 0;
			let sumA = 0;

			for (let sy = 0; sy < samples; sy++) {
				const v = (y + (sy + 0.5) / samples) / size;
				for (let sx = 0; sx < samples; sx++) {
					const u = (x + (sx + 0.5) / samples) / size;

					let r = 0;
					let g = 0;
					let b = 0;
					let a = 0;

					// Base rounded tile (matches scripts/icons.mjs, legible on both dark and light panels).
					const qx = Math.abs(u - 0.5) - (half - radius);
					const qy = Math.abs(v - 0.5) - (half - radius);
					const sd = Math.hypot(Math.max(qx, 0), Math.max(qy, 0)) + Math.min(Math.max(qx, qy), 0) - radius;
					if (sd <= 0) {
						a = 1;
						const gx = ((u - 0.21) / 0.58) * 800;
						const gy = ((v - 0.21) / 0.58) * 800;
						if (inPineMark(gx, gy)) {
							r = 17;
							g = 17;
							b = 17;
						} else {
							const shade = 255 - 19 * v;
							if (sd > -borderWidth) {
								// Subtle 16% dark edge keeps the white tile distinct on light taskbars.
								const edge = shade * 0.84;
								r = edge;
								g = edge;
								b = edge;
							} else {
								r = shade;
								g = shade;
								b = shade;
							}
						}
					}

					// Waiting dot overlay with crisp white separation halo.
					if (badge) {
						const d = Math.hypot(u - dotX, v - dotY);
						if (d <= dotR) {
							r = br;
							g = bg;
							b = bb;
							a = 1;
						} else if (d <= haloR) {
							r = 255;
							g = 255;
							b = 255;
							a = 1;
						}
					}

					sumR += r * a;
					sumG += g * a;
					sumB += b * a;
					sumA += a;
				}
			}

			const idx = (y * size + x) * 4;
			if (sumA > 0) {
				out[idx] = Math.round(sumR / sumA);
				out[idx + 1] = Math.round(sumG / sumA);
				out[idx + 2] = Math.round(sumB / sumA);
				out[idx + 3] = Math.round((sumA / totalSamples) * 255);
			}
		}
	}
	return out;
}

const CRC_TABLE = (() => {
	const table = new Uint32Array(256);
	for (let n = 0; n < 256; n++) {
		let c = n;
		for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
		table[n] = c >>> 0;
	}
	return table;
})();

function crc32(buf: Buffer): number {
	let c = 0xffffffff;
	for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
	return (c ^ 0xffffffff) >>> 0;
}

function pngChunk(type: string, data: Buffer): Buffer {
	const head = Buffer.alloc(4);
	head.writeUInt32BE(data.length, 0);
	const body = Buffer.concat([Buffer.from(type, "ascii"), data]);
	const tail = Buffer.alloc(4);
	tail.writeUInt32BE(crc32(body), 0);
	return Buffer.concat([head, body, tail]);
}

/** Encodes straight RGBA pixels as a lossless 8-bit RGBA PNG buffer (platform-independent for `nativeImage.createFromBuffer`). */
export function encodePngRgba(width: number, height: number, rgba: Uint8Array): Buffer {
	const stride = width * 4;
	if (rgba.length !== stride * height) throw new Error(`expected ${stride * height} RGBA bytes, got ${rgba.length}`);
	const sig = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
	const ihdr = Buffer.alloc(13);
	ihdr.writeUInt32BE(width, 0);
	ihdr.writeUInt32BE(height, 4);
	ihdr[8] = 8; // 8-bit depth
	ihdr[9] = 6; // RGBA color type
	ihdr[10] = 0; // deflate compression
	ihdr[11] = 0; // standard filter method
	ihdr[12] = 0; // no interlace

	const raw = Buffer.alloc((stride + 1) * height);
	for (let y = 0; y < height; y++) {
		raw[y * (stride + 1)] = 0; // filter: None
		raw.set(rgba.subarray(y * stride, (y + 1) * stride), y * (stride + 1) + 1);
	}
	return Buffer.concat([sig, pngChunk("IHDR", ihdr), pngChunk("IDAT", deflateSync(raw)), pngChunk("IEND", Buffer.alloc(0))]);
}

/** Renders Pine's tray icon directly as a PNG buffer. */
export function renderTrayIconPng(options: { size: number; badge?: boolean; badgeColor?: string }): Buffer {
	const size = Math.max(8, Math.round(options.size));
	return encodePngRgba(size, size, renderTrayIconRgba({ ...options, size }));
}

/**
 * Manages the Linux/Windows system tray icon lifecycle, caching icon builds and avoiding redundant
 * D-Bus / Win32 updates when badge state or tooltip text has not changed.
 */
export class TrayController<TImage, TMenu> {
	private readonly opts: TrayControllerOptions<TImage, TMenu>;
	private tray: NativeTrayLike<TImage, TMenu> | undefined;
	private badgeCount = 0;
	private badgeColor = DEFAULT_BADGE_COLOR;
	private appliedImageKey: string | undefined;
	private appliedTooltip: string | undefined;

	constructor(opts: TrayControllerOptions<TImage, TMenu>) {
		this.opts = opts;
	}

	/** Whether a live tray icon is currently registered with the desktop. */
	get active(): boolean {
		return Boolean(this.tray && !this.tray.isDestroyed());
	}

	/** Creates or destroys the tray icon to match `keepRunning` on supported platforms. */
	sync(keepRunning: boolean): boolean {
		const want = shouldShowTray(this.opts.platform, keepRunning, this.opts.headless === true);
		if (!want) {
			this.destroy();
			return false;
		}
		if (this.active) return true;
		const hasBadge = this.badgeCount > 0;
		const imageKey = `${hasBadge ? "1" : "0"}:${this.badgeColor}`;
		const tooltip = trayTooltip(this.badgeCount);
		try {
			const image = this.opts.createImage(hasBadge, this.badgeColor);
			const instance = this.opts.createTray(image);
			instance.setToolTip(tooltip);
			// Set the context menu once: rebuilding it on every badge change dismisses open menus on Linux AppIndicator.
			instance.setContextMenu(this.opts.buildMenu(trayMenuTemplate(this.opts.actions)));
			instance.on("click", () => this.opts.actions.open());
			this.tray = instance;
			this.appliedImageKey = imageKey;
			this.appliedTooltip = tooltip;
			return true;
		} catch {
			this.tray = undefined;
			this.appliedImageKey = undefined;
			this.appliedTooltip = undefined;
			return false;
		}
	}

	/** Updates the waiting count and badge dot color; remembered even before the tray is created. */
	setBadge(count: number, color?: string): void {
		const normalizedCount = Number.isFinite(count) ? Math.max(0, Math.floor(count)) : 0;
		const normalizedColor = typeof color === "string" && /^#[0-9a-fA-F]{6}$/.test(color) ? color : DEFAULT_BADGE_COLOR;
		this.badgeCount = normalizedCount;
		this.badgeColor = normalizedColor;
		if (!this.active || !this.tray) return;

		const hasBadge = normalizedCount > 0;
		const imageKey = `${hasBadge ? "1" : "0"}:${normalizedColor}`;
		if (imageKey !== this.appliedImageKey) {
			this.tray.setImage(this.opts.createImage(hasBadge, normalizedColor));
			this.appliedImageKey = imageKey;
		}

		const tooltip = trayTooltip(normalizedCount);
		if (tooltip !== this.appliedTooltip) {
			this.tray.setToolTip(tooltip);
			this.appliedTooltip = tooltip;
		}
	}

	/** Removes the tray icon (called on quit or when "Keep pine running" is turned off). */
	destroy(): void {
		const current = this.tray;
		this.tray = undefined;
		this.appliedImageKey = undefined;
		this.appliedTooltip = undefined;
		if (!current) return;
		try {
			if (!current.isDestroyed()) current.destroy();
		} catch {
			// Best-effort cleanup on shutdown.
		}
	}
}
