// Shared ActivityKit attributes for Pine iOS Live Activities (compiled into both App and PineLiveActivity).
// PRIVACY INVARIANT: Apple delivers `apns-push-type: liveactivity` directly to SpringBoard without
// passing through the Notification Service Extension, so ContentState MUST ONLY carry minimal
// non-sensitive run telemetry (never prompts, commands, file paths, or assistant text).
import ActivityKit
import Foundation

public struct PineRunAttributes: ActivityAttributes {
	public struct RunItem: Codable, Hashable {
		public var agent: String
		public var agentInitials: String
		public var accentHex: String
		/// `"running" | "approval" | "question"`
		public var status: String
		public var phase: String
		public var step: Int
		public var total: Int
		public var startedAt: Double

		public init(
			agent: String,
			agentInitials: String = "",
			accentHex: String = "",
			status: String = "running",
			phase: String = "",
			step: Int = -1,
			total: Int = 0,
			startedAt: Double = 0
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

		public init(from decoder: Decoder) throws {
			let c = try decoder.container(keyedBy: CodingKeys.self)
			self.agent = (try? c.decode(String.self, forKey: .agent)) ?? "Pine"
			self.agentInitials = (try? c.decode(String.self, forKey: .agentInitials)) ?? ""
			self.accentHex = (try? c.decode(String.self, forKey: .accentHex)) ?? ""
			self.status = (try? c.decode(String.self, forKey: .status)) ?? "running"
			self.phase = (try? c.decode(String.self, forKey: .phase)) ?? ""
			self.step = (try? c.decode(Int.self, forKey: .step)) ?? -1
			self.total = (try? c.decode(Int.self, forKey: .total)) ?? 0
			self.startedAt = (try? c.decode(Double.self, forKey: .startedAt)) ?? 0
		}

		public var isWaiting: Bool {
			status == "approval" || status == "question" || status == "waiting"
		}

		public var effectiveInitials: String {
			let trimmed = agentInitials.trimmingCharacters(in: .whitespacesAndNewlines)
			if !trimmed.isEmpty { return String(trimmed.prefix(2)).uppercased() }
			let clean = agent.trimmingCharacters(in: .whitespacesAndNewlines)
			return clean.isEmpty ? "P" : String(clean.prefix(2)).uppercased()
		}

		public var displayStatus: String {
			switch status {
			case "approval": return "Needs approval"
			case "question": return "Question"
			case "waiting": return "Waiting"
			default:
				if total > 0, step >= 0 { return "\(min(step, total))/\(total)" }
				if phase == "goal" { return "Goal" }
				if phase == "swarm" { return "Swarm" }
				if phase == "board" { return "Board" }
				return "Working…"
			}
		}
	}

	public struct ContentState: Codable, Hashable {
		public var agent: String
		public var agentInitials: String
		public var accentHex: String
		/// `"running" | "approval" | "question" | "done" | "error"` (also tolerates legacy `"working"` / `"waiting"`).
		public var status: String
		/// Optional short generic phase (`"goal" | "swarm" | "board"`).
		public var phase: String
		public var step: Int
		public var total: Int
		/// Run start timestamp in Unix milliseconds.
		public var startedAt: Double
		/// Total concurrent active runs consolidated into this Live Activity (`1` for a single run).
		public var activeCount: Int
		/// Top concurrent runs (minimal telemetry only) when `activeCount > 1`.
		public var runs: [RunItem]

		public init(
			agent: String,
			agentInitials: String = "",
			accentHex: String = "",
			status: String = "running",
			phase: String = "",
			step: Int = -1,
			total: Int = 0,
			startedAt: Double = 0,
			activeCount: Int = 1,
			runs: [RunItem] = []
		) {
			self.agent = agent
			self.agentInitials = agentInitials
			self.accentHex = accentHex
			self.status = status
			self.phase = phase
			self.step = step
			self.total = total
			self.startedAt = startedAt
			self.activeCount = max(1, activeCount)
			self.runs = runs
		}

		public init(from decoder: Decoder) throws {
			let c = try decoder.container(keyedBy: CodingKeys.self)
			self.agent = (try? c.decode(String.self, forKey: .agent)) ?? "Pine"
			self.agentInitials = (try? c.decode(String.self, forKey: .agentInitials)) ?? ""
			self.accentHex = (try? c.decode(String.self, forKey: .accentHex)) ?? ""
			self.status = (try? c.decode(String.self, forKey: .status)) ?? "running"
			self.phase = (try? c.decode(String.self, forKey: .phase)) ?? ""
			self.step = (try? c.decode(Int.self, forKey: .step)) ?? -1
			self.total = (try? c.decode(Int.self, forKey: .total)) ?? 0
			self.startedAt = (try? c.decode(Double.self, forKey: .startedAt)) ?? (Date().timeIntervalSince1970 * 1000.0)
			let decodedRuns = (try? c.decode([RunItem].self, forKey: .runs)) ?? []
			self.runs = decodedRuns
			let decodedCount = (try? c.decode(Int.self, forKey: .activeCount)) ?? max(1, decodedRuns.count)
			self.activeCount = max(1, decodedCount)
		}

		public var isRunning: Bool {
			status == "running" || status == "working"
		}

		public var isWaiting: Bool {
			status == "approval" || status == "question" || status == "waiting"
		}

		public var anyWaiting: Bool {
			isWaiting || runs.contains { $0.isWaiting }
		}

		public var effectiveInitials: String {
			let trimmed = agentInitials.trimmingCharacters(in: .whitespacesAndNewlines)
			if !trimmed.isEmpty { return String(trimmed.prefix(2)).uppercased() }
			let clean = agent.trimmingCharacters(in: .whitespacesAndNewlines)
			return clean.isEmpty ? "P" : String(clean.prefix(2)).uppercased()
		}

		public var displayPhase: String {
			switch status {
			case "approval": return "Needs approval"
			case "question": return "Question"
			case "waiting": return "Waiting"
			case "done": return "Done"
			case "error": return "Error"
			default:
				if phase == "goal" { return "Goal" }
				if phase == "swarm" { return "Swarm" }
				if phase == "board" { return "Board" }
				if !phase.isEmpty { return phase }
				return "Working…"
			}
		}

		public var multiHeaderTitle: String {
			if let first = runs.first, runs.allSatisfy({ $0.agent == first.agent }) {
				return "\(first.agent) · \(activeCount) active"
			}
			return "Pine · \(activeCount) active"
		}
	}

	public var conversationKey: String

	public init(conversationKey: String) {
		self.conversationKey = conversationKey
	}
}
