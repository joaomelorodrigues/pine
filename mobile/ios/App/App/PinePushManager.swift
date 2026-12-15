// Main-app iOS push coordinator:
// - Registers interactive notification categories (`PINE_APPROVAL_2`, `PINE_APPROVAL_3`, `PINE_REPLY`,
//   `PINE_CHOICES_2`, `PINE_CHOICES_3`) with `.authenticationRequired`
// - Handles background inline notification actions (`Allow` / `Always here` / `Deny` / Quick Choice /
//   Quick Reply) via E2E-sealed + Ed25519-signed `POST <service>/push/action`
// - Handles silent `dismiss` remote notifications (`removeDeliveredNotifications` + `setBadgeCount`)
// - Observes iOS 17.2+ ActivityKit `pushToStartTokenUpdates` and per-activity `pushTokenUpdates`
// - Bridges notification taps & token refreshes to `PinePlugin`
import ActivityKit
import Foundation
import PineCore
import UIKit
import UserNotifications

final class PinePushManager: NSObject, UNUserNotificationCenterDelegate, @unchecked Sendable {
	static let shared = PinePushManager()

	private let lock = NSLock()
	private var pendingTap: [String: Any]?
	private var liveTasks: [Task<Void, Never>] = []
	private var observedActivities = Set<String>()

	/// Callbacks wired by `PinePlugin.load()`.
	var onToken: ((String) -> Void)?
	var onLiveStartToken: ((String) -> Void)?
	var onLiveActivityToken: ((String, String) -> Void)?
	var onTap: (([String: Any]) -> Void)?

	private override init() {
		super.init()
	}

	func install() {
		let center = UNUserNotificationCenter.current()
		center.delegate = self
		registerCategories(on: center)
		startObservingLiveActivities()
	}

	private func registerCategories(on center: UNUserNotificationCenter) {
		let allow = UNNotificationAction(identifier: "PINE_ALLOW", title: "Allow", options: [.authenticationRequired])
		let always = UNNotificationAction(identifier: "PINE_ALWAYS", title: "Always here", options: [.authenticationRequired])
		let deny = UNNotificationAction(identifier: "PINE_DENY", title: "Deny", options: [.authenticationRequired, .destructive])

		let reply = UNTextInputNotificationAction(
			identifier: "PINE_QUICK_REPLY",
			title: "Reply",
			options: [.authenticationRequired],
			textInputButtonTitle: "Send",
			textInputPlaceholder: "Reply..."
		)

		let choice0 = UNNotificationAction(identifier: "PINE_CHOICE_0", title: "Option 1", options: [.authenticationRequired])
		let choice1 = UNNotificationAction(identifier: "PINE_CHOICE_1", title: "Option 2", options: [.authenticationRequired])
		let choice2 = UNNotificationAction(identifier: "PINE_CHOICE_2", title: "Option 3", options: [.authenticationRequired])

		let categories: Set<UNNotificationCategory> = [
			UNNotificationCategory(identifier: "PINE_APPROVAL_2", actions: [allow, deny], intentIdentifiers: [], options: []),
			UNNotificationCategory(identifier: "PINE_APPROVAL_3", actions: [allow, always, deny], intentIdentifiers: [], options: []),
			UNNotificationCategory(identifier: "PINE_REPLY", actions: [reply], intentIdentifiers: [], options: []),
			UNNotificationCategory(identifier: "PINE_CHOICES_2", actions: [choice0, choice1, reply], intentIdentifiers: [], options: []),
			UNNotificationCategory(identifier: "PINE_CHOICES_3", actions: [choice0, choice1, choice2, reply], intentIdentifiers: [], options: []),
		]
		center.setNotificationCategories(categories)
	}

	func didRegisterForRemoteNotifications(deviceToken: Data) {
		let hex = deviceToken.map { String(format: "%02x", $0) }.joined()
		PushSharedStore.apnsToken = hex
		onToken?(hex)
	}

	func handleSilentRemoteNotification(_ userInfo: [AnyHashable: Any], completion: @escaping (UIBackgroundFetchResult) -> Void) {
		guard let sealed = userInfo["sealed"] as? String,
		      let deviceId = userInfo["deviceId"] as? String,
		      let plain = PushSharedStore.decryptEnvelope(recipientId: deviceId, sealed: sealed),
		      let payload = (try? JSONSerialization.jsonObject(with: plain)) as? [String: Any] else {
			completion(.noData)
			return
		}
		if (payload["kind"] as? String) == "dismiss", let id = payload["id"] as? String, !id.isEmpty {
			let center = UNUserNotificationCenter.current()
			center.getDeliveredNotifications { list in
				let matchingIds = list.filter { notif in
					if notif.request.identifier == id { return true }
					let meta = notif.request.content.userInfo["pine"] as? [String: Any]
					return (meta?["id"] as? String) == id
				}.map { $0.request.identifier }
				let toRemove = Array(Set(matchingIds + [id]))
				center.removeDeliveredNotifications(withIdentifiers: toRemove)
				let removeSet = Set(toRemove)
				let remaining = list.filter { !removeSet.contains($0.request.identifier) }.count
				center.setBadgeCount(remaining) { _ in
					completion(.newData)
				}
			}
			return
		}
		completion(.noData)
	}

	func consumePendingTap() -> [String: Any]? {
		lock.lock()
		defer { lock.unlock() }
		let tap = pendingTap
		pendingTap = nil
		return tap
	}

	private func recordTap(_ tap: [String: Any]) {
		lock.lock()
		pendingTap = tap
		lock.unlock()
		onTap?(tap)
	}

	// Foreground presentation: suppress banners while Pine is active on screen; update badge only.
	func userNotificationCenter(
		_ center: UNUserNotificationCenter,
		willPresent notification: UNNotification,
		withCompletionHandler completionHandler: @escaping (UNNotificationPresentationOptions) -> Void
	) {
		completionHandler([.badge])
	}

	// Handles taps and inline actions (Allow / Always here / Deny / Quick Choice / Quick Reply).
	func userNotificationCenter(
		_ center: UNUserNotificationCenter,
		didReceive response: UNNotificationResponse,
		withCompletionHandler completionHandler: @escaping () -> Void
	) {
		let userInfo = response.notification.request.content.userInfo
		let meta = (userInfo["pine"] as? [String: Any]) ?? [:]
		let alertId = (meta["id"] as? String) ?? response.notification.request.identifier
		let machineId = (meta["machineId"] as? String) ?? ""
		let agent = (meta["agent"] as? String) ?? ""
		let session = (meta["session"] as? String) ?? ""
		let approvalId = meta["approvalId"] as? String
		let questionId = meta["questionId"] as? Int

		var tap: [String: Any] = [:]
		if !machineId.isEmpty { tap["machineId"] = machineId }
		if !agent.isEmpty { tap["agent"] = agent }
		if !session.isEmpty { tap["session"] = session }
		if let approvalId, !approvalId.isEmpty { tap["approvalId"] = approvalId }
		if let questionId { tap["questionId"] = questionId }
		if !alertId.isEmpty { tap["alertId"] = alertId }

		let actionId = response.actionIdentifier
		if actionId == UNNotificationDefaultActionIdentifier || actionId == UNNotificationDismissActionIdentifier {
			if actionId == UNNotificationDefaultActionIdentifier {
				recordTap(tap)
			}
			completionHandler()
			return
		}

		// Build inner action JSON matching daemon `PushInlineAction` (`src/push-crypto.ts`).
		var actionBody: [String: Any]?
		switch actionId {
		case "PINE_ALLOW":
			if let approvalId { actionBody = ["kind": "approval", "id": approvalId, "allow": true, "always": false] }
		case "PINE_ALWAYS":
			if let approvalId { actionBody = ["kind": "approval", "id": approvalId, "allow": true, "always": true] }
		case "PINE_DENY":
			if let approvalId { actionBody = ["kind": "approval", "id": approvalId, "allow": false, "always": false] }
		case "PINE_CHOICE_0", "PINE_CHOICE_1", "PINE_CHOICE_2":
			if let questionId, let idx = Int(actionId.replacingOccurrences(of: "PINE_CHOICE_", with: "")) {
				let choices = (meta["choices"] as? [String]) ?? []
				if idx >= 0, idx < choices.count, !choices[idx].isEmpty {
					actionBody = ["kind": "question", "id": questionId, "answer": choices[idx]]
				}
			}
		case "PINE_QUICK_REPLY":
			let text = (response as? UNTextInputNotificationResponse)?.userText.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
			if !text.isEmpty {
				if let questionId {
					actionBody = ["kind": "question", "id": questionId, "answer": text]
				} else if !agent.isEmpty {
					actionBody = ["kind": "reply", "agent": agent, "session": session.isEmpty ? "main" : session, "text": text]
				}
			}
		default:
			break
		}

		guard let payload = actionBody,
		      let route = PushSharedStore.hostRoute(machineId: machineId) else {
			recordTap(tap)
			completionHandler()
			return
		}

		Task {
			let ok = await self.sendSignedAction(route: route, action: payload)
			if ok {
				let reqId = response.notification.request.identifier
				center.removeDeliveredNotifications(withIdentifiers: Array(Set([alertId, reqId])))
				let remaining = await center.deliveredNotifications().filter {
					$0.request.identifier != alertId && $0.request.identifier != reqId
				}.count
				try? await center.setBadgeCount(remaining)
			} else {
				// Mac offline or unreachable: queue tap so opening Pine lands straight on the item.
				self.recordTap(tap)
			}
			completionHandler()
		}
	}

	private func sendSignedAction(route: PushHostRoute, action: [String: Any]) async -> Bool {
		let device = DeviceKey(KeychainSecretStore())
		guard let body = try? PushEnvelope.buildSignedActionRequest(
			device: device,
			machineId: route.machineId,
			hostPushKey: route.hostPushKey,
			action: action
		) else {
			return false
		}
		let base = route.service.hasSuffix("/") ? String(route.service.dropLast()) : route.service
		guard let url = URL(string: "\(base)/push/action") else { return false }
		var req = URLRequest(url: url)
		req.httpMethod = "POST"
		req.httpBody = body
		req.setValue("application/json", forHTTPHeaderField: "Content-Type")
		req.timeoutInterval = 12
		do {
			let (_, resp) = try await URLSession.shared.data(for: req)
			let code = (resp as? HTTPURLResponse)?.statusCode ?? 0
			return (200...299).contains(code) || code == 409
		} catch {
			return false
		}
	}

	// Observes iOS 17.2+ Live Activity push-to-start tokens and per-activity update tokens.
	private func startObservingLiveActivities() {
		guard ActivityAuthorizationInfo().areActivitiesEnabled else { return }
		if #available(iOS 17.2, *) {
			let startTask = Task { [weak self] in
				for await data in Activity<PineRunAttributes>.pushToStartTokenUpdates {
					let hex = data.map { String(format: "%02x", $0) }.joined()
					PushSharedStore.liveStartToken = hex
					self?.onLiveStartToken?(hex)
				}
			}
			liveTasks.append(startTask)
		}
		let activitiesTask = Task { [weak self] in
			for await activity in Activity<PineRunAttributes>.activityUpdates {
				self?.observeActivity(activity)
			}
		}
		liveTasks.append(activitiesTask)
		for activity in Activity<PineRunAttributes>.activities {
			observeActivity(activity)
		}
	}

	private func observeActivity(_ activity: Activity<PineRunAttributes>) {
		lock.lock()
		let fresh = observedActivities.insert(activity.id).inserted
		lock.unlock()
		guard fresh else { return }
		let conversationKey = activity.attributes.conversationKey
		let task = Task { [weak self] in
			for await data in activity.pushTokenUpdates {
				let hex = data.map { String(format: "%02x", $0) }.joined()
				self?.onLiveActivityToken?(conversationKey, hex)
			}
		}
		liveTasks.append(task)
	}
}
