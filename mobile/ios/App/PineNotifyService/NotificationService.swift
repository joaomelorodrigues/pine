// iOS Notification Service Extension (`PineNotifyService`):
// Decrypts E2E `pine-push-v1` sealed APNs alert payloads before display using the shared X25519
// private key, assigns `.timeSensitive` interruption level for approvals/questions, attaches
// inline action categories, and enriches the notification with a Communication Notification
// (`INSendMessageIntent` + circular agent monogram avatar).
import Intents
import UIKit
import UserNotifications

final class NotificationService: UNNotificationServiceExtension {
	private var contentHandler: ((UNNotificationContent) -> Void)?
	private var bestAttempt: UNMutableNotificationContent?

	override func didReceive(
		_ request: UNNotificationRequest,
		withContentHandler contentHandler: @escaping (UNNotificationContent) -> Void
	) {
		self.contentHandler = contentHandler
		guard let best = request.content.mutableCopy() as? UNMutableNotificationContent else {
			contentHandler(request.content)
			return
		}
		self.bestAttempt = best

		let userInfo = request.content.userInfo
		guard let sealed = userInfo["sealed"] as? String,
		      let deviceId = userInfo["deviceId"] as? String,
		      let plain = PushSharedStore.decryptEnvelope(recipientId: deviceId, sealed: sealed),
		      let payload = (try? JSONSerialization.jsonObject(with: plain)) as? [String: Any] else {
			// Fallback to generic redacted content if decryption fails.
			best.title = "Pine"
			best.body = "New notification"
			contentHandler(best)
			return
		}

		let category = (payload["category"] as? String) ?? "done"
		let agent = (payload["agent"] as? String) ?? "Pine"
		// What the owner calls it is for the screen: a tap and an answer go by `agent`.
		let agentName = (payload["agentName"] as? String) ?? agent
		let session = (payload["session"] as? String) ?? ""
		let title = (payload["title"] as? String) ?? agentName
		let subtitle = (payload["subtitle"] as? String) ?? ""
		var body = (payload["body"] as? String) ?? ""
		let groupId = (payload["groupId"] as? String) ?? agent
		let badge = (payload["badge"] as? Int) ?? 0
		let initials = (payload["agentInitials"] as? String) ?? String(agentName.prefix(2)).uppercased()
		let accentHex = (payload["agentColor"] as? String) ?? (payload["accentHex"] as? String) ?? "#2f9e66"
		let actions = (payload["actions"] as? [[String: Any]]) ?? []
		let choices = (payload["choices"] as? [String]) ?? []
		let quickReply = (payload["quickReply"] as? Bool) ?? false

		if category == "question", !choices.isEmpty {
			let summary = choices.prefix(3).enumerated().map { idx, label in
				"\(idx + 1). \(label)"
			}.joined(separator: " · ")
			if !summary.isEmpty {
				body = body.isEmpty ? summary : "\(body)\n\(summary)"
			}
		}

		best.title = title
		if !subtitle.isEmpty { best.subtitle = subtitle }
		best.body = body
		best.threadIdentifier = "pine:\(groupId)"
		if badge > 0 { best.badge = NSNumber(value: badge) }
		best.sound = .default

		switch category {
		case "approval":
			best.interruptionLevel = .timeSensitive
			best.relevanceScore = 1.0
		case "question":
			best.interruptionLevel = .timeSensitive
			best.relevanceScore = 0.9
		default:
			best.interruptionLevel = .active
			best.relevanceScore = 0.5
		}

		// Attach matching interactive category identifier registered by the main app.
		let machineId = (payload["machineId"] as? String) ?? ""
		let canRunInline = !machineId.isEmpty && PushSharedStore.hostRoute(machineId: machineId) != nil
		if canRunInline {
			let hasAllow = actions.contains { ($0["allow"] as? Bool) == true }
			let hasAlways = actions.contains { ($0["always"] as? Bool) == true }
			if category == "approval" && hasAllow {
				best.categoryIdentifier = hasAlways ? "PINE_APPROVAL_3" : "PINE_APPROVAL_2"
			} else if category == "question" && choices.count == 2 {
				best.categoryIdentifier = "PINE_CHOICES_2"
			} else if category == "question" && choices.count >= 3 {
				best.categoryIdentifier = "PINE_CHOICES_3"
			} else if quickReply {
				best.categoryIdentifier = "PINE_REPLY"
			}
		}

		// Preserve decrypted action/routing fields in userInfo for the main app's delegate.
		var pineMeta: [String: Any] = [
			"id": (payload["id"] as? String) ?? "",
			"category": category,
			"machineId": machineId,
			"agent": agent,
			"session": session,
		]
		if let apId = payload["approvalId"] as? String { pineMeta["approvalId"] = apId }
		if let qId = payload["questionId"] as? Int { pineMeta["questionId"] = qId }
		if !choices.isEmpty { pineMeta["choices"] = Array(choices.prefix(3)) }
		var nextInfo = best.userInfo
		nextInfo["pine"] = pineMeta
		best.userInfo = nextInfo

		// Enrich with Communication Notification (circular monogram avatar on banner & Lock Screen).
		let enriched = applyCommunicationStyle(content: best, agent: agent, title: title, initials: initials, accentHex: accentHex, groupId: groupId)
		contentHandler(enriched)
	}

	override func serviceExtensionTimeWillExpire() {
		if let contentHandler, let bestAttempt {
			contentHandler(bestAttempt)
		}
	}

	private func applyCommunicationStyle(
		content: UNMutableNotificationContent,
		agent: String,
		title: String,
		initials: String,
		accentHex: String,
		groupId: String
	) -> UNNotificationContent {
		let avatarImage = renderAvatar(initials: initials, hex: accentHex)
		let inImage = avatarImage.flatMap { $0.pngData() }.map { INImage(imageData: $0) }
		let handle = INPersonHandle(value: "pine:agent:\(agent)", type: .unknown)
		let sender = INPerson(
			personHandle: handle,
			nameComponents: nil,
			displayName: title,
			image: inImage,
			contactIdentifier: nil,
			customIdentifier: "pine:agent:\(agent)",
			isMe: false,
			suggestionType: .none
		)
		let intent = INSendMessageIntent(
			recipients: nil,
			outgoingMessageType: .outgoingMessageText,
			content: content.body,
			speakableGroupName: nil,
			conversationIdentifier: "pine:\(groupId)",
			serviceName: "Pine",
			sender: sender,
			attachments: nil
		)
		if let inImage {
			intent.setImage(inImage, forParameterNamed: \.sender)
		}
		let interaction = INInteraction(intent: intent, response: nil)
		interaction.direction = .incoming
		interaction.donate(completion: nil)
		if let updated = try? content.updating(from: intent) {
			return updated
		}
		return content
	}

	private func renderAvatar(initials: String, hex: String) -> UIImage? {
		let size = CGSize(width: 96, height: 96)
		let renderer = UIGraphicsImageRenderer(size: size)
		return renderer.image { ctx in
			let color = parseColor(hex) ?? UIColor(red: 0.18, green: 0.62, blue: 0.40, alpha: 1.0)
			color.setFill()
			ctx.cgContext.fillEllipse(in: CGRect(origin: .zero, size: size))

			let label = String(initials.prefix(2)).uppercased()
			let attrs: [NSAttributedString.Key: Any] = [
				.font: UIFont.systemFont(ofSize: 38, weight: .bold),
				.foregroundColor: UIColor.white,
			]
			let textSize = (label as NSString).size(withAttributes: attrs)
			let rect = CGRect(
				x: (size.width - textSize.width) / 2,
				y: (size.height - textSize.height) / 2,
				width: textSize.width,
				height: textSize.height
			)
			(label as NSString).draw(in: rect, withAttributes: attrs)
		}
	}

	private func parseColor(_ hex: String) -> UIColor? {
		let cleaned = hex.trimmingCharacters(in: .whitespacesAndNewlines).replacingOccurrences(of: "#", with: "")
		guard cleaned.count == 6, let rgb = UInt32(cleaned, radix: 16) else { return nil }
		return UIColor(
			red: CGFloat((rgb >> 16) & 0xff) / 255.0,
			green: CGFloat((rgb >> 8) & 0xff) / 255.0,
			blue: CGFloat(rgb & 0xff) / 255.0,
			alpha: 1.0
		)
	}
}
