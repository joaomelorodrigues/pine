// Flat landscapes to stand behind a chat (backgrounds.ts), pine's own. Each is drawn here
// as an SVG when it is first shown, the same every time, so there is no picture file and it is sharp at any size.
// What matters in a scene is near its middle: a phone shows only that.

const W = 1600;
const H = 1000;

/** Numbers that look random and are the same each time. */
function seeded(seed: number): () => number {
	let n = seed;
	return () => {
		n = (n + 0x6d2b79f5) | 0;
		let t = Math.imul(n ^ (n >>> 15), 1 | n);
		t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
		return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
	};
}

type Line = (x: number) => number;

/** The height of a skyline at each x: a few waves of noise, `sharp` with straight slopes between them, else rounded. */
function ridge(seed: number, base: number, high: number, wide: number, sharp = false): Line {
	const next = seeded(seed);
	const waves = (sharp ? [1, 0.38, 0.16, 0.07] : [1, 0.3]).map((size, i) => ({ size, wide: wide / 2.3 ** i, at: Array.from({ length: 200 }, next) }));
	return (x) => {
		let up = 0;
		for (const w of waves) {
			const p = (x + 200) / w.wide;
			const i = Math.floor(p);
			const t = sharp ? p - i : (1 - Math.cos((p - i) * Math.PI)) / 2;
			up += w.size * (w.at[i % 200]! * (1 - t) + w.at[(i + 1) % 200]! * t);
		}
		return base - (high * up) / 1.4;
	};
}

const n = (v: number) => String(Math.round(v));
/** All that lies under a skyline. */
const land = (line: Line, fill: string, step = 10): string => {
	let d = `M0 ${H}`;
	for (let x = 0; x <= W; x += step) d += `L${x} ${n(line(x))}`;
	return `<path fill="${fill}" d="${d}L${W} ${H}Z"/>`;
};

/** Pines along a skyline, from `small` to `large` high. `where` leaves some out: a clearing, a lake. */
function pines(seed: number, line: Line, fill: string, gap: number, small: number, large: number, where: (x: number) => boolean = () => true): string {
	const next = seeded(seed);
	let out = "";
	for (let x = -10; x < W + 20; x += gap * (0.5 + next())) {
		const high = small + (large - small) * next() ** 1.6;
		if (where(x)) out += `<use href="#p${next() < 0.5 ? 1 : 2}" transform="translate(${n(x)} ${n(line(x) + high * 0.13)}) scale(${(high / 100).toFixed(2)})"/>`;
	}
	return `<g fill="${fill}">${out}</g>`;
}
const PINES = '<path id="p1" d="M0-100 9-76 5-77 16-54 10-55 23-30 15-32 28-6 3-9V3H-3V-9L-28-6-15-32-23-30-10-55-16-54-5-77-9-76Z"/><path id="p2" d="M0-100 6-80 3-80 11-62 6-62 15-44 9-45 19-26 11-27 22-5 3-8V3H-3V-8L-22-5-11-27-19-26-9-45-15-44-6-62-11-62-3-80-6-80Z"/>';

function stars(seed: number, count: number, down: number, fill = "#fff"): string {
	const next = seeded(seed);
	return `<g fill="${fill}">${Array.from({ length: count }, () => { const y = next() * down; return `<circle cx="${n(next() * W)}" cy="${n(y)}" r="${(0.8 + next() * 1.7).toFixed(1)}" opacity="${((1 - y / down) * (0.3 + next() * 0.7)).toFixed(2)}"/>`; }).join("")}</g>`;
}

const disc = (x: number, y: number, r: number, fill: string, opacity = 1) => `<circle cx="${x}" cy="${y}" r="${r}" fill="${fill}"${opacity < 1 ? ` opacity="${opacity}"` : ""}/>`;
/** A light with its glow around it. */
const glow = (x: number, y: number, r: number, color: string) => `<radialGradient id="g"><stop stop-color="${color}" stop-opacity=".75"/><stop offset=".45" stop-color="${color}" stop-opacity=".25"/><stop offset="1" stop-color="${color}" stop-opacity="0"/></radialGradient>${disc(x, y, r, "url(#g)")}`;
const fade = (id: string, colors: string[], turned = false) => `<linearGradient id="${id}" x2="${turned ? 1 : 0}" y2="1">${colors.map((c, i) => `<stop offset="${(i / (colors.length - 1)).toFixed(2)}" stop-color="${c}"/>`).join("")}</linearGradient>`;
const sky = (...colors: string[]) => `${fade("s", colors)}<rect width="${W}" height="${H}" fill="url(#s)"/>`;
const cloud = (x: number, y: number, size: number, fill: string, opacity: number) => `<path transform="translate(${x} ${y}) scale(${size})" fill="${fill}" opacity="${opacity}" d="M-110 0C-90-16-66-10-58-22-44-44-10-42 0-26 14-38 40-32 46-16 66-20 84-12 110 0Z"/>`;

/** The same drawing in several places: x, y and size of each. */
const each = (at: number[][], draw: string) => at.map(([x, y, size = 1]) => `<g transform="translate(${x} ${y}) scale(${size})">${draw}</g>`).join("");
const range = (count: number) => Array.from({ length: count }, (_, i) => i);

const DRAWN: Record<string, () => string> = {
	// Curtains of light over snowy ground, and one small tent.
	"northern-lights": () => {
		const curtain = (seed: number, y: number, high: number, fill: string, opacity: number) => { const low = ridge(seed, y, 150, 460), up = ridge(seed + 1, 1, 0.5, 170), lit = ridge(seed + 2, 1, 0.8, 120); return `<g fill="${fill}" opacity="${opacity}" shape-rendering="crispEdges">${range(134).map((k) => { const x = k * 12, y0 = low(x); return `<path d="M${x} ${n(y0)}h12V${n(y0 - high * up(x))}h-12Z" opacity="${lit(x).toFixed(2)}"/>`; }).join("")}</g>`; };
		const back = ridge(22, 760, 130, 300, true), snow = ridge(28, 860, 60, 560);
		return sky("#0c1030", "#1a2354", "#2c3f7c") + stars(4, 120, 600) + fade("a", ["#7affc400", "#5cf2b8", "#7affc400"]) + fade("b", ["#c58bff00", "#a77bf0", "#c58bff00"]) + curtain(6, 480, 420, "url(#b)", 0.55) + curtain(15, 580, 380, "url(#a)", 0.6) + land(back, "#33457f") + land(snow, "#b9c8ea") + pines(5, snow, "#24315f", 34, 40, 130, (x) => x < 520 || x > 1120) +
			glow(820, 850, 130, "#ffcf7a") + '<path fill="#ff9d5c" d="M760 890 820 800 880 890Z"/><path fill="#ffd98a" d="M806 890 820 830 836 890Z"/>' + land(ridge(29, 960, 60, 700), "#dfe7f8");
	},
	// A lighthouse on its rock, its beam over a calm evening sea.
	"lighthouse": () => sky("#27466b", "#5d7fa0", "#c9b8ae") + stars(3, 50, 260) + `<path fill="#ffe9a8" opacity=".28" d="M828 392 0 210V420ZM828 392 1600 300V520Z"/><rect y="690" width="${W}" height="310" fill="#35607f"/>` + [0, 1, 2, 3].map((i) => `<path fill="${["#2f5876", "#294e6b", "#23445f", "#1d3a52"][i]}" d="M0 ${740 + i * 68}${range(9).map((k) => `q100 ${i % 2 ? 26 : -26} 200 0`).join("")}V1000H0Z"/>`).join("") +
		'<path fill="#1b2b3e" d="M560 800C600 740 660 742 700 706 740 672 900 668 950 704 990 736 1060 744 1100 800Z"/><path fill="#26394f" d="M700 706C740 672 900 668 950 704 900 722 860 760 800 800H560C600 740 660 742 700 706Z"/><path fill="#f3ece0" d="M790 690 802 430H854L866 690Z"/><path fill="#d2604f" d="M799 500H857L860 560H796ZM793 620H863L866 680H790Z"/><path fill="#00000022" d="M838 430H854L866 690H842Z"/><path fill="#1b2b3e" d="M792 418H864V432H792ZM800 366H856L828 336Z"/><path fill="#ffe9a8" d="M806 366H850V418H806Z"/>',
	// Rows of lavender that meet at a far farmhouse.
	"lavender": () => `${sky("#fbe6cf", "#f6cfc4", "#e9b9cf")}${disc(560, 330, 60, "#fff6e4")}${land(ridge(33, 540, 70, 420), "#b79ccc")}${land(ridge(37, 590, 50, 360), "#9a80ba")}<rect y="590" width="${W}" height="410" fill="#8fae7d"/>${range(25).map((i) => { const a = (i - 12) * 190 + 800, b = (i - 12) * 17 + 860; return `<path fill="${i % 2 ? "#7d5cb0" : "#9272c4"}" d="M${b - 5} 592H${b + 5}L${a + 72} 1000H${a - 72}Z"/>`; }).join("")}<path fill="#fff2df" d="M826 552H900V596H826Z"/><path fill="#c8674f" d="M816 554 838 526H890L910 554Z"/><path fill="#7a4d3f" d="M856 570H870V596H856Z"/>${each([[946, 596, 1], [972, 598, 0.8], [784, 597, 0.9]], '<path fill="#4f6f58" d="M0-78C14-50 14-14 0 0-14-14-14-50 0-78Z"/>')}`,
	// Flat-topped rocks and cacti at noon.
	"mesa": () => {
		const mesa = (x: number, y: number, w: number, h: number, a: string, b: string) => `<path fill="${a}" d="M${x - w * 0.36} ${y}H${x + w * 0.34}L${x + w * 0.38} ${y + h * 0.5} ${x + w * 0.6} ${y + h}H${x - w * 0.6}L${x - w * 0.4} ${y + h * 0.5}Z"/><path fill="${b}" d="M${x + w * 0.1} ${y}H${x + w * 0.34}L${x + w * 0.38} ${y + h * 0.5} ${x + w * 0.6} ${y + h}H${x + w * 0.2}L${x + w * 0.14} ${y + h * 0.5}Z"/><path fill="${b}" opacity=".5" d="M${x - w * 0.37} ${y + h * 0.18}H${x + w * 0.35}V${y + h * 0.24}H${x - w * 0.375}Z"/>`;
		const cactus = '<path d="M-13 0V-150a13 13 0 0 1 26 0V-74H30V-108a10 10 0 0 1 20 0V-66a14 14 0 0 1-14 14H13V0ZM-13-48H-36a14 14 0 0 1-14-14V-92a10 10 0 0 1 20 0V-70H-13Z"/>';
		return sky("#8ed1d1", "#c9e4cf", "#fbe7b8") + disc(980, 230, 62, "#fffbe8") + cloud(520, 270, 1.6, "#fff", 0.7) + cloud(1180, 380, 1.1, "#fff", 0.5) + mesa(420, 500, 420, 240, "#eab07f", "#d99a70") + mesa(1220, 460, 460, 280, "#eab07f", "#d99a70") + mesa(800, 540, 330, 220, "#dc8a5e", "#c2714e") + land(ridge(43, 760, 40, 480), "#eebf7c") + land(ridge(47, 850, 50, 620), "#dfa25f") + `<g fill="#3f7d62">${each([[610, 860, 1], [1050, 880, 1.25], [250, 890, 1.4], [1400, 860, 0.9]], cactus)}</g>` + land(ridge(49, 950, 40, 520), "#c98448");
	},
	// Balloons over hills in the morning mist.
	"balloons": () => {
		const balloon = (a: string, b: string) => `<path fill="${a}" d="M0-150C62-150 92-106 92-62 92-12 40 28 20 52H-20C-40 28-92-12-92-62-92-106-62-150 0-150Z"/><path fill="${b}" d="M0-150C30-150 40-106 40-62 40-12 18 28 9 52H-9C-18 28-40-12-40-62-40-106-30-150 0-150Z"/><path stroke="#5b4a52" stroke-width="3" d="M-17 52-12 82M17 52 12 82"/><path fill="#8a5a44" d="M-15 82H15L12 106H-12Z"/>`;
		return sky("#a9d8e8", "#dcebe0", "#fde3bd") + disc(760, 520, 90, "#fff4d6") + land(ridge(51, 640, 90, 420), "#a7c9c4") + land(ridge(53, 730, 90, 380), "#7fb0a8") + land(ridge(57, 820, 90, 460), "#579187") + pines(9, ridge(59, 920, 80, 540), "#2f6a64", 40, 40, 120) + land(ridge(59, 920, 80, 540), "#2f6a64") +
			each([[640, 330, 1.15]], balloon("#e4604e", "#f6d9a8")) + each([[1010, 460, 0.78]], balloon("#3f7fa6", "#f4efe2")) + each([[330, 500, 0.6], [1330, 300, 0.7]], balloon("#e8a23f", "#c9563f")) + each([[850, 210, 0.42]], balloon("#6c5a94", "#e7b7c4"));
	},
	// A wood of glowing mushrooms, with fireflies.
	"mushroom-wood": () => {
		const next = seeded(27), shroom = (cap: string, under: string) => `<path fill="#d9cdb8" d="M-16 0C-10-60-12-110-9-150H9C12-110 10-60 16 0Z"/><ellipse cy="-148" rx="88" ry="16" fill="${under}"/><path fill="${cap}" d="M-100-146C-92-226-40-252 0-252S92-226 100-146C60-160-60-160-100-146Z"/><g fill="#fff" opacity=".55"><circle cx="-42" cy="-196" r="11"/><circle cx="8" cy="-222" r="8"/><circle cx="46" cy="-186" r="13"/></g>`;
		const trunks = (seed: number, fill: string, wide: number, gap: number) => { const r = seeded(seed); let d = ""; for (let x = r() * gap; x < W; x += gap * (0.6 + r())) { const w = wide * (0.6 + r() * 0.8); d += `M${n(x)} 0H${n(x + w)}L${n(x + w * 1.25)} ${H}H${n(x - w * 0.25)}Z`; } return `<path fill="${fill}" d="${d}"/>`; };
		return sky("#183a4a", "#1f5560", "#2f7a70") + trunks(3, "#1c4b58", 34, 130) + trunks(8, "#153c4a", 58, 260) + land(ridge(61, 800, 60, 420), "#14404a") + glow(800, 700, 420, "#ffb46b") + each([[590, 830, 0.85], [1290, 850, 0.8], [260, 850, 0.9]], shroom("#c4553f", "#f1c79a")) + each([[820, 900, 1.6]], shroom("#e0694a", "#ffd9a3")) + each([[1040, 905, 0.75], [690, 920, 0.5]], shroom("#e8a04c", "#ffe3b0")) + land(ridge(63, 940, 50, 500), "#0c2a33") + `<g fill="#ffe79a">${range(36).map(() => disc(Math.round(next() * W), Math.round(300 + next() * 600), 3 + Math.round(next() * 3), "#ffe79a", 0.4 + Math.round(next() * 5) / 10)).join("")}</g>`;
	},
	// A handful of cabins in the snow, their windows lit.
	"snow-village": () => {
		const next = seeded(35), cabin = (wall: string) => `<path fill="${wall}" d="M-60 0V-62L0-116 60-62V0Z"/><path fill="#f4f7fd" d="M-78-52 0-124 78-52 66-42 0-100-66-42Z"/><path fill="${wall}" d="M28-120H44V-86L28-100Z"/><path fill="#ffd27a" d="M-36-46H-10V-20H-36ZM12-46H38V-20H12Z"/>`;
		const a = ridge(65, 640, 90, 480), b = ridge(67, 760, 80, 520), c = ridge(69, 890, 70, 600);
		return sky("#5b6fa3", "#93a5cb", "#d9d3e4") + disc(1010, 230, 54, "#fdf4e3") + land(ridge(64, 570, 150, 300, true), "#8896c0") + land(a, "#aebbd9") + pines(4, a, "#6b7dab", 30, 26, 80) + land(b, "#ccd6ea") + each([[600, 730, 0.8], [1080, 735, 0.75]], cabin("#7d4f4c")) + pines(11, b, "#4d6190", 60, 50, 140, (x) => x < 480 || x > 1180) + each([[830, 830, 1.35]], cabin("#93564a")) + land(c, "#e8eef8") + pines(13, c, "#35466f", 90, 110, 260, (x) => x < 420 || x > 1200) + land(ridge(70, 970, 40, 700), "#f7f9fd") + `<g fill="#fff">${range(110).map(() => disc(Math.round(next() * W), Math.round(next() * 960), 2 + Math.round(next() * 3), "#fff", 0.5 + Math.round(next() * 4) / 10)).join("")}</g>`;
	},
	// One small boat on rows of rounded waves.
	"sailing": () => {
		const row = (y: number, r: number, a: string, b: string, shift: number) => range(Math.ceil(W / (r * 2)) + 2).map((i) => { const x = i * r * 2 - shift; return disc(x, y + r, r, a) + disc(x, y + r, Math.round(r * 0.7), b) + disc(x, y + r, Math.round(r * 0.4), a); }).join("") + `<rect y="${y + r}" width="${W}" height="${H}" fill="${a}"/>`;
		return sky("#fdf1dc", "#fbdcc0", "#f5bfae") + disc(1040, 300, 96, "#ef7d5f") + cloud(500, 260, 1.7, "#fff", 0.75) + cloud(1300, 420, 1.2, "#fff", 0.6) + row(610, 60, "#7cc3bd", "#a6d9d0", 0) + '<g transform="translate(760 690) rotate(-4)"><path fill="#8c4a3c" d="M-120-20H130C120 30 90 50 60 50H-60C-90 50-112 20-120-20Z"/><path fill="#5e3530" d="M-3-290H5V-20H-3Z"/><path fill="#fffaf0" d="M12-280C90-200 110-110 104-44H12Z"/><path fill="#f2cf8f" d="M-10-250C-60-180-92-110-98-44H-10Z"/></g>' + row(690, 74, "#4fa3a5", "#7cc3bd", 74) + row(790, 90, "#2f7f8c", "#4fa3a5", 0) + row(900, 104, "#1f5f73", "#2f7f8c", 104);
	},
	// Rice terraces that step down to the front, wet and dry by turns.
	"terraces": () => `${sky("#f7ecc9", "#f9d9a7", "#f3bd8a")}${disc(700, 260, 70, "#fff7df")}${land(ridge(72, 480, 120, 340), "#c9b27f")}${land(ridge(74, 540, 90, 300), "#a5a767")}${range(9).map((i) => { const line: Line = (x) => 560 + i * 50 + (20 + i * 3) * Math.sin(x / (210 + i * 12) + i * 1.7) + 14 * Math.sin(x / 90 + i); return land((x) => line(x) - 9, "#f2e2a4") + land(line, ["#87a352", "#9fcfc4", "#76964b", "#8cc3bb", "#648743", "#79b5b0", "#52773b", "#68a6a4", "#3f6433"][i]!); }).join("")}${each([[980, 640, 0.9]], '<path fill="#7d5540" d="M-34 0V-34H34V0Z"/><path fill="#c98f4e" d="M-56-30 0-78 56-30Z"/>')}`,
	// A river that winds through a snowy wood, seen from above it.
	"frozen-river": () => {
		const b = ridge(84, 640, 90, 360), c = ridge(86, 790, 100, 440), d = ridge(88, 950, 90, 520);
		return sky("#cfd4f0", "#e6dcee", "#fbe6dc") + land(ridge(82, 540, 160, 260, true), "#b3b8dc") + land(b, "#dfe3f3") + pines(2, b, "#8b93c4", 22, 24, 70, (x) => Math.abs(x - 860) > 90) + `<path fill="#8fc4dc" d="M850 600C900 640 1010 660 930 710 830 760 600 780 690 850 760 905 1040 920 1000 1000H480C470 900 500 850 560 800 650 730 860 720 850 680 845 650 830 630 850 600Z"/><path fill="#c3e3ee" d="M868 640C900 670 940 680 890 715 800 760 640 790 700 850 640 820 650 780 740 745 850 705 890 690 868 640Z"/>` + `<g>${pines(16, c, "#5f6aa3", 40, 60, 160, (x) => x < 540 || x > 1090)}</g>` + `<path fill="#eef0fa" d="M0 ${n(c(0))}C260 770 420 800 500 1000H0ZM1600 ${n(c(1600))}C1300 760 1120 820 1060 1000H1600Z"/>` + pines(18, d, "#3b4580", 76, 130, 330, (x) => x < 440 || x > 1180);
	},
	// A bridge over a wide river at night, and its lights on the water.
	"night-bridge": () => {
		const deck = 650, hang = (x0: number, x1: number, dip: number) => { const y = (x: number) => { const t = (x - x0) / (x1 - x0); return 330 + dip * 4 * t * (1 - t); }; return `<path fill="none" stroke="#8fb3d9" stroke-width="5" d="M${x0} 330Q${(x0 + x1) / 2} ${330 + dip * 2} ${x1} 330"/><path stroke="#6d8fb8" stroke-width="2" d="${range(Math.floor((x1 - x0) / 40) - 1).map((i) => { const x = x0 + (i + 1) * 40; return `M${x} ${n(y(x))}V${deck}`; }).join("")}"/>`; };
		const tower = (x: number) => `<path fill="#c25b63" d="M${x - 26} 300H${x - 10}V800H${x - 26}ZM${x + 10} 300H${x + 26}V800H${x + 10}ZM${x - 26} 400H${x + 26}V416H${x - 26}ZM${x - 26} 530H${x + 26}V546H${x - 26}Z"/>`;
		const next = seeded(44), far = range(40).map((i) => { const h = 40 + next() * 130; return `M${i * 42} 740V${n(740 - h)}h${n(26 + next() * 14)}V740Z`; }).join("");
		return sky("#0f1a3a", "#1f3560", "#40608f") + stars(18, 110, 420) + disc(800, 200, 46, "#f7f1d8") + `<path fill="#2a4474" d="${far}"/><g fill="#ffd98a">${range(70).map(() => `<path d="M${n(next() * W)} ${n(640 + next() * 80)}h6v8h-6z"/>`).join("")}</g><rect y="740" width="${W}" height="260" fill="#142549"/>` + hang(420, 1180, 135) + hang(-340, 420, 135) + hang(1180, 1940, 135) + `<rect y="${deck}" width="${W}" height="18" fill="#a94c58"/>` + tower(420) + tower(1180) + range(20).map((i) => { const x = i * 84 + 2; return disc(x, deck - 8, 6, "#ffe6a6") + `<path fill="#ffd98a" opacity=".35" d="M${x - 4} 770h8v${n(40 + next() * 90)}h-8z"/>`; }).join("") + `<g fill="#f7f1d8" opacity=".35"><path d="M750 790h100v7H750zM770 830h70v6h-70zM742 872h84v6h-84zM782 914h50v6h-50z"/></g>`;
	},
	// A ringed world, seen from the ground of its moon.
	"ringed-world": () => {
		const rings = (part: string) => `<g transform="rotate(-16 830 400)" clip-path="url(#${part})"><g fill="none"><ellipse cx="830" cy="400" rx="400" ry="70" stroke="#f0c9a0" stroke-width="26"/><ellipse cx="830" cy="400" rx="336" ry="55" stroke="#c98fa0" stroke-width="16"/></g></g>`;
		const next = seeded(52), pits = range(9).map((i) => { const x = 90 + i * 175 + next() * 60, y = 880 + next() * 90, r = 26 + next() * 40; return `<ellipse cx="${n(x)}" cy="${n(y)}" rx="${n(r)}" ry="${n(r * 0.3)}" fill="#6f5f92"/><ellipse cx="${n(x)}" cy="${n(y + 5)}" rx="${n(r * 0.84)}" ry="${n(r * 0.2)}" fill="#5a4b7d"/>`; }).join("");
		return `<clipPath id="u"><rect x="300" y="200" width="1100" height="200"/></clipPath><clipPath id="d"><rect x="300" y="400" width="1100" height="200"/></clipPath><clipPath id="w">${disc(830, 400, 220, "#000")}</clipPath>` + sky("#141332", "#2a1f52", "#55356f") + stars(24, 190, 900) + rings("u") + `<g clip-path="url(#w)">${disc(830, 400, 220, "#e58f6f")}<g transform="rotate(-16 830 400)"><path fill="#f0b088" d="M590 240H1070V290H590ZM590 350H1070V384H590Z"/><path fill="#cf6f66" d="M590 440H1070V490H590ZM590 530H1070V640H590Z"/></g><path fill="#141332" opacity=".28" d="M830 180A220 220 0 0 1 830 620 300 300 0 0 0 830 180Z"/></g>` + rings("d") + disc(380, 250, 34, "#9fc4d6") + disc(1290, 560, 20, "#e7d29a") + land(ridge(90, 830, 90, 360, true), "#4a3c6b") + land(ridge(92, 880, 50, 520), "#83719f") + pits;
	},
};

export const SCENES = [
	{ id: "northern-lights", name: "Northern lights" },
	{ id: "lighthouse", name: "Lighthouse" },
	{ id: "lavender", name: "Lavender" },
	{ id: "mesa", name: "Mesa" },
	{ id: "balloons", name: "Balloons" },
	{ id: "mushroom-wood", name: "Mushrooms" },
	{ id: "snow-village", name: "Snow village" },
	{ id: "sailing", name: "Sailing" },
	{ id: "terraces", name: "Terraces" },
	{ id: "frozen-river", name: "Frozen river" },
	{ id: "night-bridge", name: "Night bridge" },
	{ id: "ringed-world", name: "Ringed world" },
] as const;

const made = new Map<string, string>();

/** A scene as the address of a picture; nothing for one that is not here. */
export function sceneUrl(id: string): string | undefined {
	const draw = Object.hasOwn(DRAWN, id) ? DRAWN[id] : undefined;
	if (draw && !made.has(id)) made.set(id, `data:image/svg+xml,${encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}"><defs>${PINES}</defs>${draw()}</svg>`)}`);
	return made.get(id);
}
