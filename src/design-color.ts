// W3C Design Tokens Color Module 2025.10 + CSS Color Module Level 4 parsing, conversion,
// OKLCH gamut mapping, and formatting. Pure TypeScript with zero dependencies and no Node
// imports so both daemon/tests and the browser renderer can import it directly.

export type DtcgColorSpace =
	| "srgb"
	| "srgb-linear"
	| "hsl"
	| "hwb"
	| "lab"
	| "lch"
	| "oklab"
	| "oklch"
	| "display-p3"
	| "a98-rgb"
	| "prophoto-rgb"
	| "rec2020"
	| "xyz-d65"
	| "xyz-d50";

export type DtcgColorComponent = number | "none";

export interface DtcgColorValue {
	colorSpace: DtcgColorSpace;
	components: [DtcgColorComponent, DtcgColorComponent, DtcgColorComponent];
	alpha: number;
	/** Strict 6-digit lowercase hex (`#rrggbb`) sRGB fallback (also required by Figma Variables JSON). */
	hex: string;
}

export interface ParsedCssColor {
	colorSpace: DtcgColorSpace;
	components: [DtcgColorComponent, DtcgColorComponent, DtcgColorComponent];
	/** Gamut-mapped normalized sRGB channels in `0..1`. */
	r: number;
	g: number;
	b: number;
	/** Alpha channel in `0..1`. */
	a: number;
	/** Strict 6-digit lowercase `#rrggbb` sRGB fallback. */
	hex: string;
}

type Vec3 = [number, number, number];
type Mat3 = [Vec3, Vec3, Vec3];

export const DTCG_COLOR_SPACES: ReadonlySet<DtcgColorSpace> = new Set<DtcgColorSpace>([
	"srgb",
	"srgb-linear",
	"hsl",
	"hwb",
	"lab",
	"lch",
	"oklab",
	"oklch",
	"display-p3",
	"a98-rgb",
	"prophoto-rgb",
	"rec2020",
	"xyz-d65",
	"xyz-d50",
]);

const CSS_COLOR_FUNC_SPACES: Record<string, DtcgColorSpace> = {
	srgb: "srgb",
	"srgb-linear": "srgb-linear",
	"display-p3": "display-p3",
	"a98-rgb": "a98-rgb",
	"prophoto-rgb": "prophoto-rgb",
	rec2020: "rec2020",
	xyz: "xyz-d65",
	"xyz-d65": "xyz-d65",
	"xyz-d50": "xyz-d50",
};

const NAMED_COLORS: Record<string, [number, number, number, number]> = {
	transparent: [0, 0, 0, 0],
	black: [0, 0, 0, 1],
	white: [255, 255, 255, 1],
	red: [255, 0, 0, 1],
	green: [0, 128, 0, 1],
	blue: [0, 0, 255, 1],
	yellow: [255, 255, 0, 1],
	cyan: [0, 255, 255, 1],
	aqua: [0, 255, 255, 1],
	magenta: [255, 0, 255, 1],
	fuchsia: [255, 0, 255, 1],
	gray: [128, 128, 128, 1],
	grey: [128, 128, 128, 1],
	silver: [192, 192, 192, 1],
	maroon: [128, 0, 0, 1],
	olive: [128, 128, 0, 1],
	lime: [0, 255, 0, 1],
	teal: [0, 128, 128, 1],
	navy: [0, 0, 128, 1],
	purple: [128, 0, 128, 1],
	orange: [255, 165, 0, 1],
	rebeccapurple: [102, 51, 153, 1],
};

// ---- Numeric helpers ---------------------------------------------------------------------------

const clamp01 = (n: number): number => Math.min(1, Math.max(0, n));
const clampVec3 = (v: Vec3): Vec3 => [clamp01(v[0]), clamp01(v[1]), clamp01(v[2])];

function round6(n: number): number {
	const r = Math.round(n * 1e6) / 1e6;
	return r === 0 ? 0 : r;
}

function roundComponent(c: DtcgColorComponent): DtcgColorComponent {
	return c === "none" ? "none" : round6(c);
}

/** Normalizes hue angles to DTCG's `[0, 360)` range (`360` wraps to `0`). */
function normalizeHue(deg: number): number {
	const mod = ((deg % 360) + 360) % 360;
	const r = round6(mod);
	return r >= 360 || r === 0 ? 0 : r;
}

const toHex2 = (n255: number): string =>
	Math.min(255, Math.max(0, Math.round(n255)))
		.toString(16)
		.padStart(2, "0");

function mulMat3(m: Mat3, v: Vec3): Vec3 {
	return [
		m[0][0] * v[0] + m[0][1] * v[1] + m[0][2] * v[2],
		m[1][0] * v[0] + m[1][1] * v[1] + m[1][2] * v[2],
		m[2][0] * v[0] + m[2][1] * v[1] + m[2][2] * v[2],
	];
}

function invMat3(m: Mat3): Mat3 {
	const [a, b, c] = m[0];
	const [d, e, f] = m[1];
	const [g, h, i] = m[2];
	const det = a * (e * i - f * h) - b * (d * i - f * g) + c * (d * h - e * g);
	return [
		[(e * i - f * h) / det, (c * h - b * i) / det, (b * f - c * e) / det],
		[(f * g - d * i) / det, (a * i - c * g) / det, (c * d - a * f) / det],
		[(d * h - e * g) / det, (b * g - a * h) / det, (a * e - b * d) / det],
	];
}

// ---- CSS Color 4 transfer functions & matrices -------------------------------------------------
// Exact rational/64-bit constants from W3C CSS Color Module Level 4 (`conversions.js`).

const D50: Vec3 = [0.3457 / 0.3585, 1, (1 - 0.3457 - 0.3585) / 0.3585];
const LAB_EPSILON = 216 / 24389;
const LAB_KAPPA = 24389 / 27;

const M_LIN_SRGB_TO_XYZ_D65: Mat3 = [
	[506752 / 1228815, 87881 / 245763, 12673 / 70218],
	[87098 / 409605, 175762 / 245763, 12673 / 175545],
	[7918 / 409605, 87881 / 737289, 1001167 / 1053270],
];

const M_XYZ_D65_TO_LIN_SRGB: Mat3 = [
	[12831 / 3959, -329 / 214, -1974 / 3959],
	[-851781 / 878810, 1648619 / 878810, 36519 / 878810],
	[705 / 12673, -2585 / 12673, 705 / 667],
];

const M_LIN_P3_TO_XYZ_D65: Mat3 = [
	[608311 / 1250200, 189793 / 714400, 198249 / 1000160],
	[35783 / 156275, 247089 / 357200, 198249 / 2500400],
	[0, 32229 / 714400, 5220557 / 5000800],
];

const M_LIN_A98_TO_XYZ_D65: Mat3 = [
	[573536 / 994567, 263643 / 1420810, 187206 / 994567],
	[591459 / 1989134, 6239551 / 9945670, 374412 / 4972835],
	[53769 / 1989134, 351524 / 4972835, 4929758 / 4972835],
];

const M_LIN_PROPHOTO_TO_XYZ_D50: Mat3 = [
	[0.7977666449006423, 0.13518129740053308, 0.0313477341283922],
	[0.2880748288194013, 0.711835234241873, 0.00008993693872564],
	[0, 0, 0.8251046025104602],
];

const M_LIN_REC2020_TO_XYZ_D65: Mat3 = [
	[63426534 / 99577255, 20160776 / 139408157, 47086771 / 278816314],
	[26158966 / 99577255, 472592308 / 697040785, 8267143 / 139408157],
	[0, 19567812 / 697040785, 295819943 / 278816314],
];

// Bradford chromatic adaptation matrices
const M_D50_TO_D65: Mat3 = [
	[0.955473421488075, -0.02309845494876471, 0.06325924320057072],
	[-0.0283697093338637, 1.0099953980813041, 0.021041441191917323],
	[0.012314014864481998, -0.020507649298898964, 1.330365926242124],
];

// OKLab <-> XYZ-D65 (64-bit white-point-consistent CSS Color 4 matrices)
const M_XYZ_D65_TO_LMS: Mat3 = [
	[0.819022437996703, 0.3619062600528904, -0.1288737815209879],
	[0.0329836539323885, 0.9292868615863434, 0.0361446663506424],
	[0.0481771893596242, 0.2642395317527308, 0.6335478284694309],
];

const M_LMS_TO_OKLAB: Mat3 = [
	[0.210454268309314, 0.7936177747023054, -0.0040720430116193],
	[1.9779985324311684, -2.4285922420485799, 0.450593709617411],
	[0.0259040424655478, 0.7827717124575296, -0.8086757549230774],
];

const M_OKLAB_TO_LMS: Mat3 = [
	[1, 0.3963377773761749, 0.2158037573099136],
	[1, -0.1055613458156586, -0.0638541728258133],
	[1, -0.0894841775298119, -1.2914855480194092],
];

const M_LMS_TO_XYZ_D65: Mat3 = [
	[1.2268798758459243, -0.5578149944602171, 0.2813910456659647],
	[-0.0405757452148008, 1.112286803280317, -0.0717110580655164],
	[-0.0763729366746601, -0.4214933324022432, 1.5869240198367816],
];

function srgbToLinearChannel(val: number): number {
	const sign = val < 0 ? -1 : 1;
	const abs = Math.abs(val);
	if (abs <= 0.04045) return val / 12.92;
	return sign * Math.pow((abs + 0.055) / 1.055, 2.4);
}

function linearToSrgbChannel(val: number): number {
	const sign = val < 0 ? -1 : 1;
	const abs = Math.abs(val);
	if (abs > 0.0031308) return sign * (1.055 * Math.pow(abs, 1 / 2.4) - 0.055);
	return 12.92 * val;
}

function srgbToLinear(rgb: Vec3): Vec3 {
	return [srgbToLinearChannel(rgb[0]), srgbToLinearChannel(rgb[1]), srgbToLinearChannel(rgb[2])];
}

function linearToSrgb(rgb: Vec3): Vec3 {
	return [linearToSrgbChannel(rgb[0]), linearToSrgbChannel(rgb[1]), linearToSrgbChannel(rgb[2])];
}

function a98ToLinear(rgb: Vec3): Vec3 {
	return [
		(rgb[0] < 0 ? -1 : 1) * Math.pow(Math.abs(rgb[0]), 563 / 256),
		(rgb[1] < 0 ? -1 : 1) * Math.pow(Math.abs(rgb[1]), 563 / 256),
		(rgb[2] < 0 ? -1 : 1) * Math.pow(Math.abs(rgb[2]), 563 / 256),
	];
}

function proPhotoToLinearChannel(val: number): number {
	const sign = val < 0 ? -1 : 1;
	const abs = Math.abs(val);
	if (abs <= 16 / 512) return val / 16;
	return sign * Math.pow(abs, 1.8);
}

function proPhotoToLinear(rgb: Vec3): Vec3 {
	return [proPhotoToLinearChannel(rgb[0]), proPhotoToLinearChannel(rgb[1]), proPhotoToLinearChannel(rgb[2])];
}

// Display-referred Rec. 2020 EOTF (BT.1886 Annex 1 gamma 2.4 per CSS Color 4)
function rec2020ToLinear(rgb: Vec3): Vec3 {
	return [
		(rgb[0] < 0 ? -1 : 1) * Math.pow(Math.abs(rgb[0]), 2.4),
		(rgb[1] < 0 ? -1 : 1) * Math.pow(Math.abs(rgb[1]), 2.4),
		(rgb[2] < 0 ? -1 : 1) * Math.pow(Math.abs(rgb[2]), 2.4),
	];
}

function hslToSrgb(hDeg: number, sPct: number, lPct: number): Vec3 {
	const h = ((hDeg % 360) + 360) % 360;
	const s = clamp01(sPct / 100);
	const l = clamp01(lPct / 100);
	const c = (1 - Math.abs(2 * l - 1)) * s;
	const x = c * (1 - Math.abs(((h / 60) % 2) - 1));
	const m = l - c / 2;
	let r = 0;
	let g = 0;
	let b = 0;
	if (h < 60) [r, g, b] = [c, x, 0];
	else if (h < 120) [r, g, b] = [x, c, 0];
	else if (h < 180) [r, g, b] = [0, c, x];
	else if (h < 240) [r, g, b] = [0, x, c];
	else if (h < 300) [r, g, b] = [x, 0, c];
	else [r, g, b] = [c, 0, x];
	return [clamp01(r + m), clamp01(g + m), clamp01(b + m)];
}

function hwbToSrgb(hDeg: number, wPct: number, bPct: number): Vec3 {
	const w = wPct / 100;
	const b = bPct / 100;
	if (w + b >= 1) {
		const gray = w / (w + b);
		return [gray, gray, gray];
	}
	const [r, g, bl] = hslToSrgb(hDeg, 100, 50);
	const scale = 1 - w - b;
	return [r * scale + w, g * scale + w, bl * scale + w];
}

function labToXyzD50(lab: Vec3): Vec3 {
	const l116 = lab[0] / 116;
	const a500 = lab[1] / 500;
	const b200 = lab[2] / 200;
	const f1 = l116 + 16 / 116;
	const f0 = f1 + a500;
	const f2 = f1 - b200;
	const f0Cubed = f0 * f0 * f0;
	const f2Cubed = f2 * f2 * f2;
	const x = f0Cubed > LAB_EPSILON ? f0Cubed : (l116 + a500) * (116 / LAB_KAPPA);
	const y = lab[0] > LAB_KAPPA * LAB_EPSILON ? f1 * f1 * f1 : lab[0] / LAB_KAPPA;
	const z = f2Cubed > LAB_EPSILON ? f2Cubed : (l116 - b200) * (116 / LAB_KAPPA);
	return [x * D50[0], y * D50[1], z * D50[2]];
}

function polarToRect(c0: number, c: number, hDeg: number): Vec3 {
	const rad = (hDeg * Math.PI) / 180;
	return [c0, c * Math.cos(rad), c * Math.sin(rad)];
}

function xyzD65ToOklab(xyz: Vec3): Vec3 {
	const lms = mulMat3(M_XYZ_D65_TO_LMS, xyz);
	return mulMat3(M_LMS_TO_OKLAB, [Math.cbrt(lms[0]), Math.cbrt(lms[1]), Math.cbrt(lms[2])]);
}

function oklabToXyzD65(oklab: Vec3): Vec3 {
	const lms = mulMat3(M_OKLAB_TO_LMS, oklab);
	return mulMat3(M_LMS_TO_XYZ_D65, [lms[0] ** 3, lms[1] ** 3, lms[2] ** 3]);
}

function oklabToOklch(oklab: Vec3): Vec3 {
	const c = Math.hypot(oklab[1], oklab[2]);
	if (c <= 1e-6) return [oklab[0], 0, Number.NaN];
	let h = (Math.atan2(oklab[2], oklab[1]) * 180) / Math.PI;
	if (h < 0) h += 360;
	return [oklab[0], c, h];
}

function xyzD65ToSrgb(xyz: Vec3): Vec3 {
	return linearToSrgb(mulMat3(M_XYZ_D65_TO_LIN_SRGB, xyz));
}

function srgbToOklab(rgb: Vec3): Vec3 {
	return xyzD65ToOklab(mulMat3(M_LIN_SRGB_TO_XYZ_D65, srgbToLinear(rgb)));
}

// ---- OKLCH binary-search chroma reduction gamut mapping (CSS Color 4 §13.2) --------------------

const GAMUT_TOL = 1e-6;
const GAMUT_JND = 0.02;
const GAMUT_EPS = 1e-4;

function inSrgbGamut(rgb: Vec3): boolean {
	return (
		rgb[0] >= -GAMUT_TOL &&
		rgb[0] <= 1 + GAMUT_TOL &&
		rgb[1] >= -GAMUT_TOL &&
		rgb[1] <= 1 + GAMUT_TOL &&
		rgb[2] >= -GAMUT_TOL &&
		rgb[2] <= 1 + GAMUT_TOL
	);
}

function deltaEOK(a: Vec3, b: Vec3): number {
	return Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
}

function gamutMapOklchToSrgb(L: number, C: number, H: number): Vec3 {
	if (L >= 1) return [1, 1, 1];
	if (L <= 0) return [0, 0, 0];
	if (C <= 1e-6 || !Number.isFinite(H)) {
		return clampVec3(xyzD65ToSrgb(oklabToXyzD65([L, 0, 0])));
	}

	let min = 0;
	let max = C;
	let minInGamut = true;

	for (let i = 0; i < 64 && max - min > GAMUT_EPS; i++) {
		const chroma = (min + max) / 2;
		const candLab = polarToRect(L, chroma, H);
		const candSrgb = xyzD65ToSrgb(oklabToXyzD65(candLab));
		if (minInGamut && inSrgbGamut(candSrgb)) {
			min = chroma;
			continue;
		}
		const clipped = clampVec3(candSrgb);
		const e = deltaEOK(srgbToOklab(clipped), candLab);
		if (e < GAMUT_JND) {
			if (GAMUT_JND - e < GAMUT_EPS) return clipped;
			minInGamut = false;
			min = chroma;
		} else {
			max = chroma;
		}
	}

	return clampVec3(xyzD65ToSrgb(oklabToXyzD65(polarToRect(L, min, H))));
}

function xyzD65ToGamutMappedSrgb(xyz: Vec3): Vec3 {
	const direct = xyzD65ToSrgb(xyz);
	if (inSrgbGamut(direct)) return clampVec3(direct);
	const [L, C, H] = oklabToOklch(xyzD65ToOklab(xyz));
	return gamutMapOklchToSrgb(L, C, H);
}

function componentsToSrgb(
	space: DtcgColorSpace,
	components: [DtcgColorComponent, DtcgColorComponent, DtcgColorComponent],
): Vec3 {
	const c0 = components[0] === "none" ? 0 : components[0];
	const c1 = components[1] === "none" ? 0 : components[1];
	const c2 = components[2] === "none" ? 0 : components[2];

	switch (space) {
		case "srgb": {
			const v: Vec3 = [c0, c1, c2];
			if (inSrgbGamut(v)) return clampVec3(v);
			return xyzD65ToGamutMappedSrgb(mulMat3(M_LIN_SRGB_TO_XYZ_D65, srgbToLinear(v)));
		}
		case "srgb-linear": {
			const v: Vec3 = [c0, c1, c2];
			if (inSrgbGamut(v)) return clampVec3(linearToSrgb(v));
			return xyzD65ToGamutMappedSrgb(mulMat3(M_LIN_SRGB_TO_XYZ_D65, v));
		}
		case "hsl":
			return hslToSrgb(c0, c1, c2);
		case "hwb": {
			const v = hwbToSrgb(c0, c1, c2);
			if (inSrgbGamut(v)) return clampVec3(v);
			return xyzD65ToGamutMappedSrgb(mulMat3(M_LIN_SRGB_TO_XYZ_D65, srgbToLinear(v)));
		}
		case "lab":
			return xyzD65ToGamutMappedSrgb(mulMat3(M_D50_TO_D65, labToXyzD50([c0, c1, c2])));
		case "lch":
			return xyzD65ToGamutMappedSrgb(mulMat3(M_D50_TO_D65, labToXyzD50(polarToRect(c0, Math.max(0, c1), c2))));
		case "oklab": {
			const lab: Vec3 = [c0, c1, c2];
			const direct = xyzD65ToSrgb(oklabToXyzD65(lab));
			if (inSrgbGamut(direct)) return clampVec3(direct);
			const [L, C, H] = oklabToOklch(lab);
			return gamutMapOklchToSrgb(L, C, H);
		}
		case "oklch": {
			const L = c0;
			const C = Math.max(0, c1);
			const H = c2;
			const direct = xyzD65ToSrgb(oklabToXyzD65(polarToRect(L, C, H)));
			if (inSrgbGamut(direct)) return clampVec3(direct);
			return gamutMapOklchToSrgb(L, C, H);
		}
		case "display-p3":
			return xyzD65ToGamutMappedSrgb(mulMat3(M_LIN_P3_TO_XYZ_D65, srgbToLinear([c0, c1, c2])));
		case "a98-rgb":
			return xyzD65ToGamutMappedSrgb(mulMat3(M_LIN_A98_TO_XYZ_D65, a98ToLinear([c0, c1, c2])));
		case "prophoto-rgb":
			return xyzD65ToGamutMappedSrgb(
				mulMat3(M_D50_TO_D65, mulMat3(M_LIN_PROPHOTO_TO_XYZ_D50, proPhotoToLinear([c0, c1, c2]))),
			);
		case "rec2020":
			return xyzD65ToGamutMappedSrgb(mulMat3(M_LIN_REC2020_TO_XYZ_D65, rec2020ToLinear([c0, c1, c2])));
		case "xyz-d65":
			return xyzD65ToGamutMappedSrgb([c0, c1, c2]);
		case "xyz-d50":
			return xyzD65ToGamutMappedSrgb(mulMat3(M_D50_TO_D65, [c0, c1, c2]));
	}
}

function buildParsedColor(
	colorSpace: DtcgColorSpace,
	rawComponents: [DtcgColorComponent, DtcgColorComponent, DtcgColorComponent],
	alpha01: number,
): ParsedCssColor {
	const components: [DtcgColorComponent, DtcgColorComponent, DtcgColorComponent] = [
		roundComponent(rawComponents[0]),
		roundComponent(rawComponents[1]),
		roundComponent(rawComponents[2]),
	];
	const [r0, g0, b0] = componentsToSrgb(colorSpace, components);
	const r = clamp01(r0);
	const g = clamp01(g0);
	const b = clamp01(b0);
	const a = clamp01(alpha01);
	const hex = `#${toHex2(r * 255)}${toHex2(g * 255)}${toHex2(b * 255)}`;
	return {
		colorSpace,
		components,
		r: round6(r),
		g: round6(g),
		b: round6(b),
		a: round6(a),
		hex,
	};
}

function makeSrgbColor(r01: number, g01: number, b01: number, a01: number): ParsedCssColor {
	const r = clamp01(r01);
	const g = clamp01(g01);
	const b = clamp01(b01);
	return buildParsedColor("srgb", [r, g, b], a01);
}

// ---- CSS Color 4 argument parsers --------------------------------------------------------------

const CSS_NUM_RE = /^([+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?)$/i;
const CSS_PCT_RE = /^([+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?)%$/i;
const CSS_ANGLE_RE = /^([+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?)(deg|rad|grad|turn)?$/i;

const isNoneToken = (raw: string): boolean => raw.trim().toLowerCase() === "none";

function parseAlphaToken(raw: string, allowNone: boolean): number | undefined {
	const s = raw.trim();
	if (!s) return undefined;
	if (allowNone && isNoneToken(s)) return 0;
	const pm = CSS_PCT_RE.exec(s);
	if (pm) {
		const n = Number(pm[1]);
		return Number.isFinite(n) ? clamp01(n / 100) : undefined;
	}
	const nm = CSS_NUM_RE.exec(s);
	if (nm) {
		const n = Number(nm[1]);
		return Number.isFinite(n) ? clamp01(n) : undefined;
	}
	return undefined;
}

function parseRgbChannel(raw: string, allowNone: boolean): DtcgColorComponent | undefined {
	const s = raw.trim();
	if (!s) return undefined;
	if (allowNone && isNoneToken(s)) return "none";
	const pm = CSS_PCT_RE.exec(s);
	if (pm) {
		const n = Number(pm[1]);
		return Number.isFinite(n) ? clamp01(n / 100) : undefined;
	}
	const nm = CSS_NUM_RE.exec(s);
	if (nm) {
		const n = Number(nm[1]);
		return Number.isFinite(n) ? clamp01(n / 255) : undefined;
	}
	return undefined;
}

function parseHueToken(raw: string, allowNone: boolean): DtcgColorComponent | undefined {
	const s = raw.trim();
	if (!s) return undefined;
	if (allowNone && isNoneToken(s)) return "none";
	const m = CSS_ANGLE_RE.exec(s);
	if (!m) return undefined;
	const n = Number(m[1]);
	if (!Number.isFinite(n)) return undefined;
	const unit = (m[2] ?? "deg").toLowerCase();
	let deg = n;
	if (unit === "rad") deg = (n * 180) / Math.PI;
	else if (unit === "grad") deg = n * 0.9;
	else if (unit === "turn") deg = n * 360;
	return normalizeHue(deg);
}

/** Parses a `<number> | <percentage> | none` token, mapping `100%` to `pctScale`. */
function parseScaledToken(
	raw: string,
	pctScale: number,
	options?: { allowNone?: boolean; min?: number; max?: number; requirePct?: boolean },
): DtcgColorComponent | undefined {
	const s = raw.trim();
	if (!s) return undefined;
	if (options?.allowNone && isNoneToken(s)) return "none";

	let value: number | undefined;
	const pm = CSS_PCT_RE.exec(s);
	if (pm) {
		const n = Number(pm[1]);
		if (Number.isFinite(n)) value = (n / 100) * pctScale;
	} else if (!options?.requirePct) {
		const nm = CSS_NUM_RE.exec(s);
		if (nm) {
			const n = Number(nm[1]);
			if (Number.isFinite(n)) value = n;
		}
	}
	if (value === undefined) return undefined;
	if (options?.min !== undefined && value < options.min) value = options.min;
	if (options?.max !== undefined && value > options.max) value = options.max;
	return value;
}

interface ParsedFuncArgs {
	channels: [string, string, string];
	alpha?: string;
	isLegacyComma: boolean;
}

function parseFuncArgs(inner: string, allowLegacyComma: boolean): ParsedFuncArgs | undefined {
	const trimmed = inner.trim();
	if (!trimmed) return undefined;
	if (trimmed.includes(",")) {
		if (!allowLegacyComma || trimmed.includes("/")) return undefined;
		const parts = trimmed.split(",").map((p) => p.trim());
		if ((parts.length !== 3 && parts.length !== 4) || parts.some((p) => !p)) return undefined;
		return { channels: [parts[0], parts[1], parts[2]], alpha: parts[3], isLegacyComma: true };
	}
	const slashParts = trimmed.split("/");
	if (slashParts.length > 2) return undefined;
	const alpha = slashParts.length === 2 ? slashParts[1].trim() : undefined;
	if (slashParts.length === 2 && !alpha) return undefined;
	const channels = slashParts[0].trim().split(/\s+/).filter(Boolean);
	if (channels.length !== 3) return undefined;
	return { channels: [channels[0], channels[1], channels[2]], alpha, isLegacyComma: false };
}

// ---- Public API --------------------------------------------------------------------------------

/**
 * Parses CSS Color 4 strings: hex (`#rgb`, `#rgba`, `#rrggbb`, `#rrggbbaa`), `rgb()`/`rgba()`,
 * `hsl()`/`hsla()`, basic named colors + `transparent`, `hwb()`, `lab()`, `lch()`, `oklab()`,
 * `oklch()`, and `color(<space> c1 c2 c3 [/ a])`.
 */
export function parseCssColor(raw: string | undefined): ParsedCssColor | undefined {
	if (!raw) return undefined;
	const s = raw.trim();
	if (!s) return undefined;

	if (s.startsWith("#")) {
		const hex = s.slice(1);
		if (/^[0-9a-f]{3}$/i.test(hex)) {
			return makeSrgbColor(
				Number.parseInt(hex[0] + hex[0], 16) / 255,
				Number.parseInt(hex[1] + hex[1], 16) / 255,
				Number.parseInt(hex[2] + hex[2], 16) / 255,
				1,
			);
		}
		if (/^[0-9a-f]{4}$/i.test(hex)) {
			return makeSrgbColor(
				Number.parseInt(hex[0] + hex[0], 16) / 255,
				Number.parseInt(hex[1] + hex[1], 16) / 255,
				Number.parseInt(hex[2] + hex[2], 16) / 255,
				Number.parseInt(hex[3] + hex[3], 16) / 255,
			);
		}
		if (/^[0-9a-f]{6}$/i.test(hex)) {
			return makeSrgbColor(
				Number.parseInt(hex.slice(0, 2), 16) / 255,
				Number.parseInt(hex.slice(2, 4), 16) / 255,
				Number.parseInt(hex.slice(4, 6), 16) / 255,
				1,
			);
		}
		if (/^[0-9a-f]{8}$/i.test(hex)) {
			return makeSrgbColor(
				Number.parseInt(hex.slice(0, 2), 16) / 255,
				Number.parseInt(hex.slice(2, 4), 16) / 255,
				Number.parseInt(hex.slice(4, 6), 16) / 255,
				Number.parseInt(hex.slice(6, 8), 16) / 255,
			);
		}
		return undefined;
	}

	const fnMatch = /^([a-z-]+)\(([^()]+)\)$/i.exec(s);
	if (fnMatch) {
		const fn = fnMatch[1].toLowerCase();
		const inner = fnMatch[2];

		if (fn === "rgb" || fn === "rgba") {
			const args = parseFuncArgs(inner, true);
			if (!args) return undefined;
			const allowNone = !args.isLegacyComma;
			const a = args.alpha !== undefined ? parseAlphaToken(args.alpha, allowNone) : 1;
			if (a === undefined) return undefined;
			const r = parseRgbChannel(args.channels[0], allowNone);
			const g = parseRgbChannel(args.channels[1], allowNone);
			const b = parseRgbChannel(args.channels[2], allowNone);
			if (r === undefined || g === undefined || b === undefined) return undefined;
			return buildParsedColor("srgb", [r, g, b], a);
		}

		if (fn === "hsl" || fn === "hsla") {
			const args = parseFuncArgs(inner, true);
			if (!args) return undefined;
			const allowNone = !args.isLegacyComma;
			const a = args.alpha !== undefined ? parseAlphaToken(args.alpha, allowNone) : 1;
			if (a === undefined) return undefined;
			const h = parseHueToken(args.channels[0], allowNone);
			const sat = parseScaledToken(args.channels[1], 100, { allowNone, requirePct: args.isLegacyComma });
			const lig = parseScaledToken(args.channels[2], 100, { allowNone, requirePct: args.isLegacyComma });
			if (h === undefined || sat === undefined || lig === undefined) return undefined;
			const [r, g, b] = hslToSrgb(h === "none" ? 0 : h, sat === "none" ? 0 : sat, lig === "none" ? 0 : lig);
			return makeSrgbColor(r, g, b, a);
		}

		if (fn === "hwb") {
			const args = parseFuncArgs(inner, false);
			if (!args) return undefined;
			const a = args.alpha !== undefined ? parseAlphaToken(args.alpha, true) : 1;
			if (a === undefined) return undefined;
			const h = parseHueToken(args.channels[0], true);
			const w = parseScaledToken(args.channels[1], 100, { allowNone: true });
			const b = parseScaledToken(args.channels[2], 100, { allowNone: true });
			if (h === undefined || w === undefined || b === undefined) return undefined;
			return buildParsedColor("hwb", [h, w, b], a);
		}

		if (fn === "lab") {
			const args = parseFuncArgs(inner, false);
			if (!args) return undefined;
			const a = args.alpha !== undefined ? parseAlphaToken(args.alpha, true) : 1;
			if (a === undefined) return undefined;
			const L = parseScaledToken(args.channels[0], 100, { allowNone: true, min: 0, max: 100 });
			const ca = parseScaledToken(args.channels[1], 125, { allowNone: true });
			const cb = parseScaledToken(args.channels[2], 125, { allowNone: true });
			if (L === undefined || ca === undefined || cb === undefined) return undefined;
			return buildParsedColor("lab", [L, ca, cb], a);
		}

		if (fn === "lch") {
			const args = parseFuncArgs(inner, false);
			if (!args) return undefined;
			const a = args.alpha !== undefined ? parseAlphaToken(args.alpha, true) : 1;
			if (a === undefined) return undefined;
			const L = parseScaledToken(args.channels[0], 100, { allowNone: true, min: 0, max: 100 });
			const C = parseScaledToken(args.channels[1], 150, { allowNone: true, min: 0 });
			const H = parseHueToken(args.channels[2], true);
			if (L === undefined || C === undefined || H === undefined) return undefined;
			return buildParsedColor("lch", [L, C, H], a);
		}

		if (fn === "oklab") {
			const args = parseFuncArgs(inner, false);
			if (!args) return undefined;
			const a = args.alpha !== undefined ? parseAlphaToken(args.alpha, true) : 1;
			if (a === undefined) return undefined;
			const L = parseScaledToken(args.channels[0], 1, { allowNone: true, min: 0, max: 1 });
			const ca = parseScaledToken(args.channels[1], 0.4, { allowNone: true });
			const cb = parseScaledToken(args.channels[2], 0.4, { allowNone: true });
			if (L === undefined || ca === undefined || cb === undefined) return undefined;
			return buildParsedColor("oklab", [L, ca, cb], a);
		}

		if (fn === "oklch") {
			const args = parseFuncArgs(inner, false);
			if (!args) return undefined;
			const a = args.alpha !== undefined ? parseAlphaToken(args.alpha, true) : 1;
			if (a === undefined) return undefined;
			const L = parseScaledToken(args.channels[0], 1, { allowNone: true, min: 0, max: 1 });
			const C = parseScaledToken(args.channels[1], 0.4, { allowNone: true, min: 0 });
			const H = parseHueToken(args.channels[2], true);
			if (L === undefined || C === undefined || H === undefined) return undefined;
			return buildParsedColor("oklch", [L, C, H], a);
		}

		if (fn === "color") {
			if (inner.includes(",")) return undefined;
			const slashParts = inner.split("/");
			if (slashParts.length > 2) return undefined;
			const alphaRaw = slashParts.length === 2 ? slashParts[1].trim() : undefined;
			if (slashParts.length === 2 && !alphaRaw) return undefined;
			const a = alphaRaw !== undefined ? parseAlphaToken(alphaRaw, true) : 1;
			if (a === undefined) return undefined;
			const tokens = slashParts[0].trim().split(/\s+/).filter(Boolean);
			if (tokens.length !== 4) return undefined;
			const space = CSS_COLOR_FUNC_SPACES[tokens[0].toLowerCase()];
			if (!space) return undefined;
			const c0 = parseScaledToken(tokens[1], 1, { allowNone: true });
			const c1 = parseScaledToken(tokens[2], 1, { allowNone: true });
			const c2 = parseScaledToken(tokens[3], 1, { allowNone: true });
			if (c0 === undefined || c1 === undefined || c2 === undefined) return undefined;
			return buildParsedColor(space, [c0, c1, c2], a);
		}

		return undefined;
	}

	const named = NAMED_COLORS[s.toLowerCase()];
	if (named) return makeSrgbColor(named[0] / 255, named[1] / 255, named[2] / 255, named[3]);
	return undefined;
}

export const isCssColor = (raw: string | undefined): boolean => Boolean(parseCssColor(raw));

export function toDtcgColorValue(color: ParsedCssColor): DtcgColorValue {
	return {
		colorSpace: color.colorSpace,
		components: [
			roundComponent(color.components[0]),
			roundComponent(color.components[1]),
			roundComponent(color.components[2]),
		],
		alpha: round6(clamp01(color.a)),
		hex: color.hex,
	};
}

function parseDtcgComponent(raw: unknown): DtcgColorComponent | undefined {
	if (raw === "none") return "none";
	if (typeof raw === "number" && Number.isFinite(raw)) return raw;
	return undefined;
}

/**
 * Parses a W3C DTCG 2025.10 Color `$value` object across all 14 color spaces, preserving
 * `"none"` components, defaulting omitted `alpha` to `1`, and falling back to `hex` for
 * unknown/future color spaces.
 */
export function parseDtcgColorObject(obj: Record<string, unknown>): ParsedCssColor | undefined {
	const rawSpace = typeof obj.colorSpace === "string" ? obj.colorSpace.trim().toLowerCase() : undefined;
	const hasExplicitAlpha = obj.alpha !== undefined;
	const rawAlpha = !hasExplicitAlpha
		? 1
		: typeof obj.alpha === "number" && Number.isFinite(obj.alpha)
			? clamp01(obj.alpha)
			: undefined;
	if (rawAlpha === undefined) return undefined;

	if (rawSpace && DTCG_COLOR_SPACES.has(rawSpace as DtcgColorSpace)) {
		const space = rawSpace as DtcgColorSpace;
		if (Array.isArray(obj.components) && obj.components.length === 3) {
			const c0 = parseDtcgComponent(obj.components[0]);
			const c1 = parseDtcgComponent(obj.components[1]);
			const c2 = parseDtcgComponent(obj.components[2]);
			if (c0 !== undefined && c1 !== undefined && c2 !== undefined) {
				let n0 = c0;
				let n1 = c1;
				let n2 = c2;
				if ((space === "hsl" || space === "hwb") && typeof n0 === "number") n0 = normalizeHue(n0);
				if ((space === "lch" || space === "oklch") && typeof n2 === "number") n2 = normalizeHue(n2);
				if ((space === "lch" || space === "oklch") && typeof n1 === "number" && n1 < 0) n1 = 0;
				return buildParsedColor(space, [n0, n1, n2], rawAlpha);
			}
		}
	}

	if (typeof obj.hex === "string") {
		const fallback = parseCssColor(obj.hex);
		if (fallback) {
			return makeSrgbColor(fallback.r, fallback.g, fallback.b, hasExplicitAlpha ? rawAlpha : fallback.a);
		}
	}

	return undefined;
}

function fmtComp(c: DtcgColorComponent, suffix = ""): string {
	if (c === "none") return "none";
	return `${round6(c)}${suffix}`;
}

function formatSrgbHexOrRgba(color: ParsedCssColor, alpha: number): string {
	if (alpha >= 1) return color.hex;
	const r255 = Math.round(clamp01(color.r) * 255);
	const g255 = Math.round(clamp01(color.g) * 255);
	const b255 = Math.round(clamp01(color.b) * 255);
	return `rgba(${r255}, ${g255}, ${b255}, ${alpha})`;
}

/**
 * Formats a parsed color to clean CSS syntax:
 * - `srgb` (in-gamut without `"none"`): `#rrggbb` when opaque or `rgba(r, g, b, a)`.
 * - `hsl`: `#rrggbb` / `rgba(...)` (or `hsl(...)` when `"none"` is present).
 * - `oklch`/`oklab`/`lch`/`lab`/`hwb`: CSS Color 4 function syntax.
 * - Predefined RGB & XYZ spaces (or extended/missing `srgb`): `color(<space> c1 c2 c3 [/ a])`.
 */
export function formatCssColor(color: ParsedCssColor): string {
	const a = round6(clamp01(color.a));
	const alphaSuffix = a < 1 ? ` / ${a}` : "";
	const [c0, c1, c2] = color.components;
	const hasNone = c0 === "none" || c1 === "none" || c2 === "none";

	if (color.colorSpace === "srgb") {
		const inRange =
			!hasNone &&
			typeof c0 === "number" &&
			typeof c1 === "number" &&
			typeof c2 === "number" &&
			inSrgbGamut([c0, c1, c2]);
		if (inRange) return formatSrgbHexOrRgba(color, a);
		return `color(srgb ${fmtComp(c0)} ${fmtComp(c1)} ${fmtComp(c2)}${alphaSuffix})`;
	}

	if (color.colorSpace === "hsl") {
		if (!hasNone) return formatSrgbHexOrRgba(color, a);
		return `hsl(${fmtComp(c0)} ${fmtComp(c1, "%")} ${fmtComp(c2, "%")}${alphaSuffix})`;
	}

	if (color.colorSpace === "hwb") {
		return `hwb(${fmtComp(c0)} ${fmtComp(c1, "%")} ${fmtComp(c2, "%")}${alphaSuffix})`;
	}

	if (
		color.colorSpace === "oklch" ||
		color.colorSpace === "oklab" ||
		color.colorSpace === "lch" ||
		color.colorSpace === "lab"
	) {
		return `${color.colorSpace}(${fmtComp(c0)} ${fmtComp(c1)} ${fmtComp(c2)}${alphaSuffix})`;
	}

	return `color(${color.colorSpace} ${fmtComp(c0)} ${fmtComp(c1)} ${fmtComp(c2)}${alphaSuffix})`;
}

// ---- sRGB -> original CSS color space (for native <input type="color"> format preservation) ----

const M_XYZ_D65_TO_LIN_P3 = invMat3(M_LIN_P3_TO_XYZ_D65);
const M_XYZ_D65_TO_LIN_A98 = invMat3(M_LIN_A98_TO_XYZ_D65);
const M_XYZ_D50_TO_LIN_PROPHOTO = invMat3(M_LIN_PROPHOTO_TO_XYZ_D50);
const M_XYZ_D65_TO_LIN_REC2020 = invMat3(M_LIN_REC2020_TO_XYZ_D65);
const M_D65_TO_D50 = invMat3(M_D50_TO_D65);

const round4 = (n: number): number => {
	const r = Math.round(n * 1e4) / 1e4;
	return Object.is(r, -0) ? 0 : r;
};

const round2 = (n: number): number => {
	const r = Math.round(n * 100) / 100;
	return Object.is(r, -0) ? 0 : r;
};

function linearToA98(rgb: Vec3): Vec3 {
	return [
		(rgb[0] < 0 ? -1 : 1) * Math.pow(Math.abs(rgb[0]), 256 / 563),
		(rgb[1] < 0 ? -1 : 1) * Math.pow(Math.abs(rgb[1]), 256 / 563),
		(rgb[2] < 0 ? -1 : 1) * Math.pow(Math.abs(rgb[2]), 256 / 563),
	];
}

function linearToProPhotoChannel(val: number): number {
	const sign = val < 0 ? -1 : 1;
	const abs = Math.abs(val);
	if (abs >= 1 / 512) return sign * Math.pow(abs, 1 / 1.8);
	return 16 * val;
}

function linearToProPhoto(rgb: Vec3): Vec3 {
	return [linearToProPhotoChannel(rgb[0]), linearToProPhotoChannel(rgb[1]), linearToProPhotoChannel(rgb[2])];
}

function linearToRec2020(rgb: Vec3): Vec3 {
	return [
		(rgb[0] < 0 ? -1 : 1) * Math.pow(Math.abs(rgb[0]), 1 / 2.4),
		(rgb[1] < 0 ? -1 : 1) * Math.pow(Math.abs(rgb[1]), 1 / 2.4),
		(rgb[2] < 0 ? -1 : 1) * Math.pow(Math.abs(rgb[2]), 1 / 2.4),
	];
}

function srgbToHsl(rgb: Vec3): Vec3 {
	const [r, g, b] = rgb;
	const max = Math.max(r, g, b);
	const min = Math.min(r, g, b);
	const d = max - min;
	const l = (max + min) / 2;
	if (d <= 1e-6) return [0, 0, l * 100];
	const s = d / (1 - Math.abs(2 * l - 1));
	let h = 0;
	if (max === r) h = ((g - b) / d + (g < b ? 6 : 0)) * 60;
	else if (max === g) h = ((b - r) / d + 2) * 60;
	else h = ((r - g) / d + 4) * 60;
	return [normalizeHue(h), s * 100, l * 100];
}

function srgbToHwb(rgb: Vec3): Vec3 {
	const [h] = srgbToHsl(rgb);
	const w = Math.min(rgb[0], rgb[1], rgb[2]) * 100;
	const b = (1 - Math.max(rgb[0], rgb[1], rgb[2])) * 100;
	return [h, w, b];
}

function xyzD50ToLab(xyz: Vec3): Vec3 {
	const f = (t: number) => (t > LAB_EPSILON ? Math.cbrt(t) : (LAB_KAPPA * t + 16) / 116);
	const fx = f(xyz[0] / D50[0]);
	const fy = f(xyz[1] / D50[1]);
	const fz = f(xyz[2] / D50[2]);
	return [116 * fy - 16, 500 * (fx - fy), 200 * (fy - fz)];
}

function labToLch(lab: Vec3): Vec3 {
	const c = Math.hypot(lab[1], lab[2]);
	if (c <= 1e-6) return [lab[0], 0, 0];
	let h = (Math.atan2(lab[2], lab[1]) * 180) / Math.PI;
	if (h < 0) h += 360;
	return [lab[0], c, normalizeHue(h)];
}

/**
 * Re-encodes a `#rrggbb` color from a native `<input type="color">` back into the CSS color
 * syntax/space and alpha of `originalCss` (e.g. `oklch(...)`, `oklab(...)`, `hsl(...)`,
 * `color(display-p3 ...)`, or `rgba(...)`). Returns `hex` directly when `originalCss` is
 * opaque hex/named, `transparent`, a `var(...)` alias, or unparseable.
 */
export function formatHexInOriginalSpace(hex: string, originalCss: string | undefined): string {
	const picked = parseCssColor(hex);
	if (!picked) return hex;
	const rawOrig = (originalCss ?? "").trim();
	if (!rawOrig) return picked.hex;
	const orig = parseCssColor(rawOrig);
	if (!orig) return picked.hex;

	// Preserve translucency, except when coming from fully `transparent` (`alpha === 0`).
	const alpha = orig.a > 0 && orig.a < 1 ? round6(orig.a) : 1;
	const alphaSuffix = alpha < 1 ? ` / ${alpha}` : "";
	const rgb: Vec3 = [picked.r, picked.g, picked.b];
	const linSrgb = srgbToLinear(rgb);
	const xyzD65 = mulMat3(M_LIN_SRGB_TO_XYZ_D65, linSrgb);

	if (/^hsla?\(/i.test(rawOrig)) {
		const [h, s, l] = srgbToHsl(rgb);
		return `hsl(${round2(h)} ${round2(s)}% ${round2(l)}%${alphaSuffix})`;
	}

	if (orig.colorSpace === "oklch") {
		const [l, c, h] = oklabToOklch(xyzD65ToOklab(xyzD65));
		const fallbackH = typeof orig.components[2] === "number" ? orig.components[2] : 0;
		const hue = Number.isNaN(h) ? fallbackH : h;
		return `oklch(${round4(l)} ${round4(c)} ${round2(normalizeHue(hue))}${alphaSuffix})`;
	}
	if (orig.colorSpace === "oklab") {
		const [l, a, b] = xyzD65ToOklab(xyzD65);
		return `oklab(${round4(l)} ${round4(a)} ${round4(b)}${alphaSuffix})`;
	}
	if (orig.colorSpace === "hwb") {
		const [h, w, b] = srgbToHwb(rgb);
		return `hwb(${round2(h)} ${round2(w)}% ${round2(b)}%${alphaSuffix})`;
	}
	if (orig.colorSpace === "lab" || orig.colorSpace === "lch") {
		const lab = xyzD50ToLab(mulMat3(M_D65_TO_D50, xyzD65));
		if (orig.colorSpace === "lab") {
			return `lab(${round2(lab[0])} ${round2(lab[1])} ${round2(lab[2])}${alphaSuffix})`;
		}
		const [l, c, h] = labToLch(lab);
		return `lch(${round2(l)} ${round2(c)} ${round2(h)}${alphaSuffix})`;
	}
	if (/^color\(/i.test(rawOrig)) {
		let out: Vec3;
		switch (orig.colorSpace) {
			case "srgb":
				out = rgb;
				break;
			case "srgb-linear":
				out = linSrgb;
				break;
			case "display-p3":
				out = linearToSrgb(mulMat3(M_XYZ_D65_TO_LIN_P3, xyzD65));
				break;
			case "a98-rgb":
				out = linearToA98(mulMat3(M_XYZ_D65_TO_LIN_A98, xyzD65));
				break;
			case "prophoto-rgb":
				out = linearToProPhoto(mulMat3(M_XYZ_D50_TO_LIN_PROPHOTO, mulMat3(M_D65_TO_D50, xyzD65)));
				break;
			case "rec2020":
				out = linearToRec2020(mulMat3(M_XYZ_D65_TO_LIN_REC2020, xyzD65));
				break;
			case "xyz-d65":
				out = xyzD65;
				break;
			case "xyz-d50":
				out = mulMat3(M_D65_TO_D50, xyzD65);
				break;
			default:
				out = rgb;
		}
		return `color(${orig.colorSpace} ${round4(out[0])} ${round4(out[1])} ${round4(out[2])}${alphaSuffix})`;
	}

	if (alpha < 1) {
		return formatSrgbHexOrRgba(picked, alpha);
	}
	return picked.hex;
}
