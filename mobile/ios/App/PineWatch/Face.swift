import SwiftUI

/** `FACES` of desktop/src/components/agent-face.tsx, on the same 100 by 100 grid. */
private let FACES: [String: (d: String, x: Double, y: Double, gap: Double)] = [
	"pine": ("M50 13 72 42H63L84 80H16L37 42H28Z", 50, 63, 17),
	"acorn": ("M14 42C14 24 30 15 50 15S86 24 86 42ZM22 57H78C77 74 63 82 50 90 37 82 23 74 22 57Z", 50, 67, 20),
	"mushroom": ("M12 52C12 28 30 14 50 14S88 28 88 52ZM36 52H64V86H36Z", 50, 38, 22),
	"leaf": ("M18 82C12 42 40 16 84 16 88 58 60 88 18 82Z", 51, 49, 20),
	"owl": ("M20 15 38 25H62L80 15V60C80 78 67 87 50 87S20 78 20 60Z", 50, 48, 26),
	"sprout": ("M50 46C38.4 46 29 55.4 29 67 29 78.6 38.4 88 50 88 61.6 88 71 78.6 71 67 71 55.4 61.6 46 50 46ZM50 40C49 25 37 16 21 17 22 32 34 41 50 40ZM50 40C51 25 63 16 79 17 78 32 66 41 50 40Z", 50, 66, 17),
	"log": ("M14 42H56V22H70V42H86V80H14Z", 48, 61, 22),
	"stone": ("M24 80C10 76 10 52 24 37 40 21 66 21 79 39 92 58 88 80 73 81Z", 51, 56, 22),
	"mountain": ("M12 80 38 27 55 56 66 42 88 80Z", 42, 64, 17),
	"cabin": ("M50 16 85 47V84H15V47Z", 50, 61, 22),
]

/** An agent's avatar, as the app draws it: a shape in the agent's color, with two eyes. */
struct Face: View {
	let face: String
	let color: Color

	var body: some View {
		let shape = FACES[face] ?? FACES["pine"]!
		Canvas { canvas, size in
			canvas.scaleBy(x: size.width / 100, y: size.height / 100)
			let path = outline(shape.d)
			canvas.fill(path, with: .color(color))
			canvas.stroke(path, with: .color(color), style: StrokeStyle(lineWidth: 10, lineJoin: .round))
			for side in [-0.5, 0.5] {
				canvas.fill(Path(ellipseIn: CGRect(x: shape.x + side * shape.gap - 6, y: shape.y - 6, width: 12, height: 12)), with: .color(Color(white: 0.08)))
			}
		}
		.aspectRatio(1, contentMode: .fit)
		.accessibilityHidden(true)
	}
}

/** A path as SVG writes it, of the commands the shapes above use: M, L, H, V, C, S and Z, all absolute. */
private func outline(_ d: String) -> Path {
	var path = Path()
	var at = CGPoint.zero
	var bend = CGPoint.zero
	for part in d.matches(of: #/([MLHVCSZ])([^MLHVCSZ]*)/#) {
		let n = part.2.split(separator: " ").compactMap { Double($0) }
		func point(_ i: Int) -> CGPoint { CGPoint(x: n[i], y: n[i + 1]) }
		func curve(_ one: CGPoint, _ two: CGPoint, to end: CGPoint) {
			path.addCurve(to: end, control1: one, control2: two)
			(at, bend) = (end, two)
		}
		switch part.1 {
		case "M", "L":
			for i in stride(from: 0, to: n.count, by: 2) {
				at = point(i)
				if part.1 == "M", i == 0 { path.move(to: at) } else { path.addLine(to: at) }
			}
		case "H": at.x = n[0]; path.addLine(to: at)
		case "V": at.y = n[0]; path.addLine(to: at)
		case "C": for i in stride(from: 0, to: n.count, by: 6) { curve(point(i), point(i + 2), to: point(i + 4)) }
		// The first control point mirrors the last one of the curve before; after a line it is where the line ended.
		case "S": for i in stride(from: 0, to: n.count, by: 4) { curve(CGPoint(x: 2 * at.x - bend.x, y: 2 * at.y - bend.y), point(i), to: point(i + 2)) }
		default: path.closeSubpath()
		}
		if part.1 != "C", part.1 != "S" { bend = at }
	}
	return path
}
