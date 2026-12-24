// Pine on the owner's watch asks here, over WatchConnectivity, also while the app is in the back:
// iOS starts it for a request. What it may ask is the core's `WatchDesk`; the keys and the token
// stay on the phone. The connection is the open app's, or one of its own, let go of shortly after
// the last request.
import Foundation
import PineCore
import UIKit
import WatchConnectivity

@MainActor
final class WatchLink: NSObject {
	static let shared = WatchLink()
	/** The watch gives up on a request in the end: the phone says what is wrong before that, and before iOS puts the app to sleep. */
	private static let reach: Duration = .seconds(20)
	private static let idle: Duration = .seconds(10)

	private weak var app: Pines?
	private var own: Pines?
	private var asking = 0
	private var rest: Task<Void, Never>?

	func start() {
		guard WCSession.isSupported() else { return }
		WCSession.default.delegate = self
		WCSession.default.activate()
	}

	/** The open app's connection, used from now on in place of one of the watch's own. */
	func use(_ pines: Pines) {
		app = pines
		if asking == 0 { letGo() }
	}

	private func answer(_ data: Data) async -> [String: Any] {
		guard let ask = try? JSONSerialization.jsonObject(with: data) as? [String: Any] else { return WatchDesk.refusal("The phone could not read this request.") }
		let awake = UIApplication.shared.beginBackgroundTask(withName: "pine-watch")
		asking += 1
		rest?.cancel()
		let theirs = app
		let pines = theirs ?? own ?? open()
		if theirs == nil { own = pines }
		defer {
			// The app in the back stays as it was: a lost link waits for its return.
			if let theirs, UIApplication.shared.applicationState == .background { theirs.pause() }
			asking -= 1
			if asking == 0 {
				rest = Task {
					try? await Task.sleep(for: Self.idle)
					if !Task.isCancelled, asking == 0 { letGo() }
				}
			}
			UIApplication.shared.endBackgroundTask(awake)
		}
		if let trouble = await pines.reach(within: Self.reach) { return WatchDesk.refusal(trouble) }
		var out = await WatchDesk { method, url, body in await pines.call(method: method, url: url, body: body) }.answer(ask)
		out["computer"] = pines.inUse.map { pines.names[$0] ?? String($0.split(separator: "@").last ?? "") } ?? ""
		return out
	}

	private func open() -> Pines {
		let store = KeychainSecretStore()
		return Pines(remote: Remote(key: DeviceKey(store), known: KnownHosts(store)), shelf: DefaultsShelf(), page: NoPage())
	}

	private func letGo() {
		guard let old = own else { return }
		own = nil
		Task { await old.close() }
	}
}

extension WatchLink: WCSessionDelegate {
	nonisolated func session(_: WCSession, activationDidCompleteWith _: WCSessionActivationState, error _: Error?) {}
	nonisolated func sessionDidBecomeInactive(_: WCSession) {}
	/** Another watch is worn now. */
	nonisolated func sessionDidDeactivate(_ session: WCSession) { session.activate() }

	nonisolated func session(_: WCSession, didReceiveMessageData data: Data, replyHandler: @escaping (Data) -> Void) {
		nonisolated(unsafe) let reply = replyHandler
		Task { @MainActor in
			let out = await self.answer(data)
			reply((try? JSONSerialization.data(withJSONObject: out)) ?? Data())
		}
	}
}

private struct NoPage: Page {
	func service(_: [String: Any]) {}
	func events(_: [Any]) {}
	func connection(_: Bool) {}
}
