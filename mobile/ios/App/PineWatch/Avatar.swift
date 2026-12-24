import SwiftUI

/** An agent's avatar, as the app draws it (desktop/src/components/agent-avatar.tsx): initials, or pine's mark, on the agent's color. */
struct Avatar: View {
	let agent: Agent

	var body: some View {
		let own = Color(hex: agent.color)
		let on: Color = own == nil || !light ? .white : Color(white: 0.08)
		ZStack {
			RoundedRectangle(cornerRadius: 7).fill(own ?? Color(white: 0.28))
			if let initials = agent.initials {
				Text(initials).font(.footnote).lineLimit(1).foregroundStyle(on)
			} else {
				PineMark().fill(on).frame(width: 13, height: 13)
			}
		}
		.frame(width: 28, height: 28)
		.accessibilityHidden(true)
	}

	/** Whether dark letters read better on the agent's color than white ones: by its WCAG luminance, as Avatar.kt. */
	private var light: Bool {
		guard let n = agent.color.flatMap({ UInt32($0.dropFirst(), radix: 16) }) else { return false }
		func part(_ shift: UInt32) -> Double {
			let c = Double(n >> shift & 0xff) / 255
			return c <= 0.04045 ? c / 12.92 : pow((c + 0.055) / 1.055, 2.4)
		}
		return 0.2126 * part(16) + 0.7152 * part(8) + 0.0722 * part(0) > 0.195
	}
}

/** desktop/src/components/logo.tsx */
private struct PineMark: Shape {
	func path(in box: CGRect) -> Path {
		let arm = box.width * 240 / 520
		return Path { p in
			p.addRect(CGRect(x: box.minX, y: box.minY, width: box.width, height: arm))
			p.addRect(CGRect(x: box.maxX - arm, y: box.minY + arm, width: arm, height: box.height - arm))
		}
	}
}
