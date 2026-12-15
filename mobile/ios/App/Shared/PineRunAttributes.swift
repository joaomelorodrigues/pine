// Shared ActivityKit attributes for Pine iOS Live Activities (compiled into both App and PineLiveActivity).
// PRIVACY INVARIANT: Apple delivers `apns-push-type: liveactivity` directly to SpringBoard without
// passing through the Notification Service Extension, so ContentState MUST ONLY carry minimal
// non-sensitive run telemetry (never prompts, commands, file paths, or assistant text).
import ActivityKit
import Foundation

public struct PineRunAttributes: ActivityAttributes {
	public struct ContentState: Codable, Hashable {
		public var agent: String
		public var agentInitials: String
		public var accentHex: String
		/// `"working" | "waiting" | "done" | "error"`
		public var status: String
		/// Short generic phase label (e.g. `"Working"`, `"Waiting for approval"`, `"Done"`).
		public var phase: String
		public var step: Int
		public var total: Int
		/// Run start timestamp in Unix milliseconds.
		public var startedAt: Double

		public init(
			agent: String,
			agentInitials: String,
			accentHex: String,
			status: String,
			phase: String,
			step: Int,
			total: Int,
			startedAt: Double
		) {
			self.agent = agent
			self.agentInitials = agentInitials
			self.accentHex = accentHex
			self.status = status
			self.phase = phase
			self.step = step
			self.total = total
			self.startedAt = startedAt
		}
	}

	public var conversationKey: String

	public init(conversationKey: String) {
		self.conversationKey = conversationKey
	}
}
