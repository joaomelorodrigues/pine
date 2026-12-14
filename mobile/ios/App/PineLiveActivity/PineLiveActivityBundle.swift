// WidgetKit + ActivityKit Live Activity extension (`PineLiveActivity`) for Pine.
// Renders Dynamic Island (compact, minimal, expanded) and Lock Screen progress cards for active
// agent turns using strictly non-sensitive telemetry from `PineRunAttributes.ContentState`.
import ActivityKit
import SwiftUI
import WidgetKit

@main
struct PineLiveActivityBundle: WidgetBundle {
	var body: some Widget {
		PineRunLiveActivity()
	}
}

struct PineRunLiveActivity: Widget {
	var body: some WidgetConfiguration {
		ActivityConfiguration(for: PineRunAttributes.self) { context in
			PineLockScreenBanner(state: context.state)
				.activityBackgroundTint(Color(red: 0.10, green: 0.12, blue: 0.16).opacity(0.92))
				.activitySystemActionForegroundColor(.white)
		} dynamicIsland: { context in
			let accent = colorFromHex(context.state.accentHex)
			let startedDate = Date(timeIntervalSince1970: context.state.startedAt / 1000.0)
			return DynamicIsland {
				DynamicIslandExpandedRegion(.leading) {
					HStack(spacing: 8) {
						AgentMonogramBadge(initials: context.state.agentInitials, accent: accent, size: 28)
						VStack(alignment: .leading, spacing: 1) {
							Text(context.state.agent)
								.font(.subheadline.weight(.semibold))
								.foregroundStyle(.white)
								.lineLimit(1)
							Text(context.state.phase)
								.font(.caption2)
								.foregroundStyle(.secondary)
								.lineLimit(1)
						}
					}
				}
				DynamicIslandExpandedRegion(.trailing) {
					VStack(alignment: .trailing, spacing: 2) {
						if context.state.status == "working" {
							Text(timerInterval: startedDate...Date.distantFuture, countsDown: false)
								.font(.caption.monospacedDigit().weight(.medium))
								.foregroundStyle(.white.opacity(0.85))
						} else {
							StatusPill(status: context.state.status, accent: accent)
						}
						if context.state.total > 0, context.state.step >= 0 {
							Text("\(min(context.state.step, context.state.total))/\(context.state.total)")
								.font(.caption2.monospacedDigit())
								.foregroundStyle(.secondary)
						}
					}
				}
				DynamicIslandExpandedRegion(.bottom) {
					if context.state.total > 0, context.state.step >= 0 {
						ProgressView(
							value: Double(min(context.state.step, context.state.total)),
							total: Double(context.state.total)
						)
						.tint(accent)
						.padding(.top, 4)
					}
				}
			} compactLeading: {
				AgentMonogramBadge(initials: context.state.agentInitials, accent: accent, size: 20)
			} compactTrailing: {
				if context.state.total > 0, context.state.step >= 0 {
					Text("\(min(context.state.step, context.state.total))/\(context.state.total)")
						.font(.caption2.monospacedDigit().weight(.semibold))
						.foregroundStyle(accent)
				} else if context.state.status == "waiting" {
					Image(systemName: "exclamationmark.circle.fill")
						.font(.caption2)
						.foregroundStyle(.orange)
				} else if context.state.status == "done" {
					Image(systemName: "checkmark.circle.fill")
						.font(.caption2)
						.foregroundStyle(accent)
				} else if context.state.status == "error" {
					Image(systemName: "xmark.circle.fill")
						.font(.caption2)
						.foregroundStyle(.red)
				} else {
					Text(timerInterval: startedDate...Date.distantFuture, countsDown: false)
						.font(.caption2.monospacedDigit())
						.frame(maxWidth: 44)
				}
			} minimal: {
				AgentMonogramBadge(initials: context.state.agentInitials, accent: accent, size: 20)
			}
		}
	}
}

private struct PineLockScreenBanner: View {
	let state: PineRunAttributes.ContentState

	var body: some View {
		let accent = colorFromHex(state.accentHex)
		let startedDate = Date(timeIntervalSince1970: state.startedAt / 1000.0)
		VStack(alignment: .leading, spacing: 8) {
			HStack(spacing: 10) {
				AgentMonogramBadge(initials: state.agentInitials, accent: accent, size: 32)
				VStack(alignment: .leading, spacing: 2) {
					Text(state.agent)
						.font(.subheadline.weight(.semibold))
						.foregroundStyle(.white)
						.lineLimit(1)
					Text(state.phase)
						.font(.caption)
						.foregroundStyle(.white.opacity(0.75))
						.lineLimit(1)
				}
				Spacer(minLength: 8)
				VStack(alignment: .trailing, spacing: 2) {
					if state.status == "working" {
						Text(timerInterval: startedDate...Date.distantFuture, countsDown: false)
							.font(.caption.monospacedDigit().weight(.semibold))
							.foregroundStyle(.white)
					} else {
						StatusPill(status: state.status, accent: accent)
					}
					if state.total > 0, state.step >= 0 {
						Text("Step \(min(state.step, state.total)) of \(state.total)")
							.font(.caption2.monospacedDigit())
							.foregroundStyle(.white.opacity(0.65))
					}
				}
			}
			if state.total > 0, state.step >= 0 {
				ProgressView(
					value: Double(min(state.step, state.total)),
					total: Double(state.total)
				)
				.tint(accent)
			}
		}
		.padding(14)
	}
}

private struct AgentMonogramBadge: View {
	let initials: String
	let accent: Color
	let size: CGFloat

	var body: some View {
		ZStack {
			Circle().fill(accent)
			Text(String(initials.prefix(2)).uppercased())
				.font(.system(size: size * 0.44, weight: .bold, design: .rounded))
				.foregroundStyle(.white)
		}
		.frame(width: size, height: size)
	}
}

private struct StatusPill: View {
	let status: String
	let accent: Color

	var body: some View {
		let label: String = switch status {
		case "waiting": "Waiting"
		case "done": "Done"
		case "error": "Error"
		default: "Active"
		}
		let tint: Color = switch status {
		case "waiting": .orange
		case "error": .red
		default: accent
		}
		Text(label)
			.font(.caption2.weight(.semibold))
			.padding(.horizontal, 7)
			.padding(.vertical, 2)
			.background(tint.opacity(0.22), in: Capsule())
			.foregroundStyle(tint)
	}
}

private func colorFromHex(_ hex: String) -> Color {
	let cleaned = hex.trimmingCharacters(in: .whitespacesAndNewlines).replacingOccurrences(of: "#", with: "")
	guard cleaned.count == 6, let rgb = UInt32(cleaned, radix: 16) else {
		return Color(red: 0.18, green: 0.62, blue: 0.40)
	}
	return Color(
		red: Double((rgb >> 16) & 0xff) / 255.0,
		green: Double((rgb >> 8) & 0xff) / 255.0,
		blue: Double(rgb & 0xff) / 255.0
	)
}
