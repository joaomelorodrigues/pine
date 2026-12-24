import SwiftUI

@main
struct PineWatchApp: App {
	@State private var phone = Phone()

	var body: some Scene {
		WindowGroup { HomeScreen(pine: phone).tint(.pine) }
	}
}

extension Color {
	/** Pine's green (desktop/src/index.css). */
	static let pine = Color(red: 0x7F / 255, green: 0xD6 / 255, blue: 0xA9 / 255)

	/** An agent's own color, `#rrggbb`. */
	init?(hex: String?) {
		guard let hex, hex.count == 7, hex.first == "#", let n = UInt32(hex.dropFirst(), radix: 16) else { return nil }
		self.init(red: Double(n >> 16 & 0xff) / 255, green: Double(n >> 8 & 0xff) / 255, blue: Double(n & 0xff) / 255)
	}
}
