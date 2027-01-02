// The native plugin the mobile bridge talks to (mobile/src/plugin.ts, registered as `Pine`): what
// Electron's main process is for the desktop page, and PinePlugin.kt on Android. It holds the SSH
// sessions and the daemons' tokens and makes every call; the page never sees either. A computer
// paired by its link is reached the same way, SSH over a data channel the core opens. What it
// decides lives in the core (mobile/ios-core, PineCore, tested by `swift test`): this file is the
// iOS glue around it (the Keychain, the app's defaults, Safari, the share sheet, the status bar,
// the app's life). PineViewController registers it and hardens the web view.
import ActivityKit
import AVFoundation
import Capacitor
import Foundation
import Network
import PineCore
import UIKit
import UniformTypeIdentifiers
import UserNotifications
import WebKit

@objc(PinePlugin)
public class PinePlugin: CAPPlugin, CAPBridgedPlugin {
	public let identifier = "PinePlugin"
	public let jsName = "Pine"
	public let pluginMethods: [CAPPluginMethod] = [
		"state", "ready", "call", "retry", "use", "addHost", "forgetHost", "loadPrefs", "savePrefs",
		"openExternal", "share", "copy", "copyImage", "systemBars", "leave", "publicKey", "trustHostKey", "forgetHostKey",
		"pair", "cancelPairing", "nearby", "pairNearby", "readSharedFile", "clearShare", "setShareTargets",
		"pushStatus", "pushRequestPermission", "pushConfigure", "pushOpenSettings", "pushConsumeTap", "pushClearAll",
		"voiceStart", "voiceStop", "speak", "speakStop", "speechSession",
		"voiceModelsStatus", "voiceModelSelect", "voiceModelDownload", "voiceModelCancel", "voiceModelDelete",
		"wakeWordStatus", "wakeWordSetEnabled", "wakeWordSetPhrase", "wakeWordCancelDownload", "wakeWordDeleteModel",
	].map { CAPPluginMethod(name: $0, returnType: CAPPluginReturnPromise) }

	private(set) var pines: Pines?
	private var deviceKey: DeviceKey?
	private var observers: [NSObjectProtocol] = []
	private var focusCheck: Task<Void, Never>?
	private var pathMonitor: NWPathMonitor?
	private let networkLock = NSLock()
	private var lastPathKey: String?
	private var inForeground = true
	/**
	 * How an address of the web leaves the app: Safari. The smoke run puts a recorder in its place,
	 * so that a link it follows is noted and not opened.
	 */
	var opener: (URL) -> Void = { UIApplication.shared.open($0) }
	/**
	 * What the computer is told this phone is called when it pairs, and what it lists in its Settings >
	 * Browser access: "Pine on iPhone" (or iPad). iOS gives an app the kind of device, not the owner's
	 * name for it, and no model name without a table of hardware ids that would age.
	 */
	private var phone = deviceName(nil)
	/** Computers that announce themselves on this network, looked for only while the page asks (`nearby`). */
	private var browser: NearbyBrowser?
	/** On-demand neural TTS voice pack catalog & bounded storage manager. */
	private var voiceModels: PineVoiceModels?
	/** Thread-safe sherpa-onnx neural TTS runner. */
	private var neuralTts: PineNeuralTts?
	/** On-device dictation, started only when the owner taps the microphone in the composer. */
	private var voice: PineVoice?
	/** On-device text-to-speech for Read Aloud. */
	private var speech: PineSpeech?
	/** On-device wake-word spotter ("Hey Pine" / "Pine"). */
	private var wakeWord: PineWakeWord?

	override public func load() {
		phone = deviceName(UIDevice.current.model)
		let store = KeychainSecretStore()
		let device = DeviceKey(store)
		deviceKey = device
		let remote = Remote(key: device, known: KnownHosts(store))
		let pines = Pines(remote: remote, shelf: DefaultsShelf(), page: PageOut(self))
		self.pines = pines
		Task { @MainActor in WatchLink.shared.use(pines) }
		PinePushManager.shared.onToken = { [weak self] token in
			self?.notifyListeners("pushToken", data: ["token": token])
		}
		PinePushManager.shared.onLiveStartToken = { [weak self] token in
			self?.notifyListeners("pushLiveStartToken", data: ["token": token])
		}
		PinePushManager.shared.onLiveActivityToken = { [weak self] key, token in
			self?.notifyListeners("pushLiveToken", data: ["conversationKey": key, "token": token])
		}
		PinePushManager.shared.onTap = { [weak self] tap in
			self?.notifyListeners("notificationTap", data: tap, retainUntilConsumed: true)
		}
		browser = NearbyBrowser { [weak self] event in self?.notifyListeners("nearby", data: event) }
		let models = PineVoiceModels(
			onChange: { [weak self] status in self?.notifyListeners("voiceModels", data: status) },
			onActiveChanged: { [weak self] _ in
				let neural = self?.neuralTts
				DispatchQueue.global(qos: .utility).async { neural?.unload() }
			}
		)
		let neural = PineNeuralTts(models: models)
		let wake = PineWakeWord(
			onState: { [weak self] status in self?.notifyListeners("wakeWord", data: status) },
			onTriggered: { [weak self] event in self?.notifyListeners("wakeWordTriggered", data: event) }
		)
		voiceModels = models
		neuralTts = neural
		wakeWord = wake
		wake.startIfEnabled()
		Task { @MainActor [weak self] in
			guard let self else { return }
			self.voice = PineVoice { [weak self] event in
				if let type = event["type"] as? String {
					if type == "done" {
						self?.wakeWord?.setPaused("dictating", paused: false)
					} else if type == "ready" || type == "partial" || type == "model" {
						self?.wakeWord?.setPaused("dictating", paused: true)
					}
				}
				self?.notifyListeners("voice", data: event)
			}
		}
		DispatchQueue.global(qos: .utility).async { IncomingShare.pruneStale() }
		// When Wi-Fi, cellular, or VPN switches while the app is open, preempt any stale dial and reconnect at once.
		let monitor = NWPathMonitor()
		monitor.pathUpdateHandler = { [weak self] path in
			guard let self, path.status == .satisfied else { return }
			let ifaces = path.availableInterfaces.map { "\($0.name):\($0.type)" }.sorted().joined(separator: ",")
			let key = "\(ifaces)|exp=\(path.isExpensive)|con=\(path.isConstrained)"
			let shouldCheck: Bool = self.networkLock.withLock {
				let changed = self.lastPathKey != nil && self.lastPathKey != key
				self.lastPathKey = key
				return changed && self.inForeground
			}
			guard shouldCheck, let pines = self.pines else { return }
			Task { await pines.check(networkChanged: true) }
		}
		monitor.start(queue: DispatchQueue(label: "pine.network", qos: .utility))
		pathMonitor = monitor
		// Background keeps nothing on purpose: iOS may cut the link there. On the return the pine in
		// use is checked (and connected again when it no longer answers) before the page has the focus.
		let centre = NotificationCenter.default
		observers.append(centre.addObserver(forName: UIApplication.didEnterBackgroundNotification, object: nil, queue: .main) { [weak self] _ in
			// Looking for computers stops in the back, and starts again on the return if the page still asks.
			self?.networkLock.withLock { self?.inForeground = false }
			self?.focusCheck?.cancel()
			self?.wakeWord?.setPaused("hidden", paused: true)
			MainActor.assumeIsolated {
				self?.voice?.cancelFromLifecycle()
			}
			self?.browser?.pause()
			self?.pines?.pause()
			self?.notifyListeners("focus", data: ["focused": false])
		})
		observers.append(centre.addObserver(forName: UIApplication.willResignActiveNotification, object: nil, queue: .main) { [weak self] _ in
			self?.wakeWord?.setPaused("hidden", paused: true)
		})
		observers.append(centre.addObserver(forName: UIApplication.didBecomeActiveNotification, object: nil, queue: .main) { [weak self] _ in
			self?.wakeWord?.setPaused("hidden", paused: false)
			self?.wakeWord?.startIfEnabled()
		})
		observers.append(centre.addObserver(forName: UIApplication.willEnterForegroundNotification, object: nil, queue: .main) { [weak self] _ in
			guard let self, let pines = self.pines else { return }
			self.networkLock.withLock { self.inForeground = true }
			self.browser?.resume()
			self.focusCheck?.cancel()
			self.focusCheck = Task { @MainActor [weak self] in
				await pines.check()
				if !Task.isCancelled { self?.notifyListeners("focus", data: ["focused": true]) }
			}
		})
	}

	deinit {
		pathMonitor?.cancel()
		observers.forEach(NotificationCenter.default.removeObserver)
		focusCheck?.cancel()
		let v = voice
		let s = speech
		let models = voiceModels
		let neural = neuralTts
		let wake = wakeWord
		models?.shutdown()
		wake?.shutdown()
		Task { @MainActor in
			v?.cancelFromLifecycle()
			s?.shutdown()
		}
		DispatchQueue.global(qos: .utility).async { neural?.unload() }
		browser?.stop()
		if let pines { Task { await pines.close() } }
	}

	// The page stays the page; subframes load the sandboxed design/canvas frames (plus nested https: embeds inside canvas.html); an address of the web opens in Safari, anything else nowhere. Runs
	// before Capacitor's own policy, which would open any scheme in whatever app takes it.
	override public func shouldOverrideLoad(_ action: WKNavigationAction) -> NSNumber? {
		let url = action.request.url?.absoluteString ?? ""
		let isMainFrame = action.targetFrame?.isMainFrame ?? true
		if isMainFrame {
			if stays(url) { return nil }
			if outside(url), let address = action.request.url { openOutside(address) }
			return true
		}
		if url == "\(appOrigin)/design.html" || url == "\(appOrigin)/canvas.html" || url.hasPrefix("https://") { return nil }
		return true
	}

	func openOutside(_ url: URL) {
		guard outside(url.absoluteString) else { return }
		DispatchQueue.main.async { self.opener(url) }
	}

	/** Runs `job` off the bridge's queue; what it throws is the call's rejection, in words the page shows. */
	private func later(_ call: CAPPluginCall, _ job: @escaping (Pines) async throws -> [String: Any]?) {
		guard let pines else { return call.reject("The app has not started yet.") }
		Task {
			do {
				if let out = try await job(pines) { call.resolve(out) } else { call.resolve() }
			} catch {
				call.reject(Self.words(error))
			}
		}
	}

	private static func words(_ e: Error) -> String {
		switch e {
		case let e as RemoteError: return e.message
		case let e as SecretStoreError: return e.message
		default: return String(describing: e)
		}
	}

	private func hostOf(_ call: CAPPluginCall) throws -> String {
		guard let host = call.getString("host") else { throw RemoteError("ssh", "Name the machine.") }
		return host
	}

	@objc func state(_ call: CAPPluginCall) {
		guard let pines else { return call.reject("The app has not started yet.") }
		let version = Bundle.main.object(forInfoDictionaryKey: "CFBundleShortVersionString") as? String ?? ""
		// This build pairs with a computer by its link (the page then offers pairing first).
		// It also finds computers on this network and pairs with them without a code.
		call.resolve(["state": pines.state(), "connected": pines.connected, "version": version, "canPair": true, "canPairNearby": true])
	}

	/**
	 * The owner's yes, in the page, to a pairing link: read again by the core (an https service only,
	 * the machine id and code of their shape), which rejects anything else, or a second pairing.
	 */
	@objc func pair(_ call: CAPPluginCall) {
		let link = call.getString("link") ?? ""
		later(call) { [phone] in try $0.pair(link, name: phone); return nil }
	}

	@objc func cancelPairing(_ call: CAPPluginCall) { later(call) { $0.cancelPairing(); return nil } }

	/**
	 * Start or stop looking for computers on this network; what is found comes as `nearby` events,
	 * none at first. Only this asks iOS for the local network, so its prompt never comes at launch.
	 */
	@objc func nearby(_ call: CAPPluginCall) {
		guard let on = call.getBool("on") else { return call.reject("Say whether to look: on, true or false.") }
		if on { browser?.start() } else { browser?.stop() }
		call.resolve()
	}

	/**
	 * The owner's tap on a computer found on the network: paired without a code, as user
	 * `nearby.<nonce>` with the nonce of its announcement. The core checks the id, the service and the
	 * nonce again (a machine id, an https origin, 22 base64url characters), and refuses a second pairing.
	 */
	@objc func pairNearby(_ call: CAPPluginCall) {
		let id = call.getString("id") ?? ""
		let service = call.getString("service") ?? ""
		let nonce = call.getString("nonce") ?? ""
		later(call) { [phone] in try $0.pairNearby(id: id, service: service, nonce: nonce, name: phone); return nil }
	}

	/**
	 * An address of the app's own scheme the app was opened with (the web client's "Open in the Pine
	 * app" on an iPhone). It starts nothing: the page reads it as it reads a pasted link, says so when
	 * it is not one, and otherwise asks the owner, whose yes calls `pair`. Kept until the page listens,
	 * for an address the app was started with. Only what comes as the web client's address for the
	 * app (the core's `openedLink`, mobile/cases/opened-links.json).
	 */
	func opened(_ url: URL) {
		if let shareId = IncomingShare.shareId(from: url) {
			if let payload = IncomingShare.load(id: shareId) {
				notifyListeners("share", data: payload, retainUntilConsumed: true)
			}
			return
		}
		guard let link = openedLink(url.absoluteString) else { return }
		notifyListeners("link", data: ["link": link], retainUntilConsumed: true)
	}

	@objc func readSharedFile(_ call: CAPPluginCall) {
		let id = call.getString("id") ?? ""
		let fileId = call.getString("fileId") ?? ""
		DispatchQueue.global(qos: .userInitiated).async {
			do {
				let data = try IncomingShare.readFileBase64(id: id, fileId: fileId)
				call.resolve(["data": data])
			} catch {
				call.reject(error.localizedDescription)
			}
		}
	}

	@objc func clearShare(_ call: CAPPluginCall) {
		let id = call.getString("id") ?? ""
		DispatchQueue.global(qos: .utility).async {
			IncomingShare.clear(id: id)
			call.resolve()
		}
	}

	/** No-op on iOS (Direct Share shortcuts are Android-only). */
	@objc func setShareTargets(_ call: CAPPluginCall) {
		call.resolve()
	}

	@objc func ready(_ call: CAPPluginCall) { later(call) { $0.ready(); return nil } }

	@objc func call(_ call: CAPPluginCall) {
		let method = call.getString("method") ?? ""
		let url = call.getString("url") ?? ""
		let body = call.options["body"].flatMap { $0 is NSNull ? nil : $0 }
		later(call) { (await $0.call(method: method, url: url, body: body)).json }
	}

	@objc func retry(_ call: CAPPluginCall) { later(call) { $0.retry(); return nil } }

	@objc func use(_ call: CAPPluginCall) { later(call) { [self] in try $0.use(try hostOf(call)); return nil } }

	@objc func addHost(_ call: CAPPluginCall) { later(call) { [self] in ["hosts": try $0.addHost(try hostOf(call))] } }

	@objc func forgetHost(_ call: CAPPluginCall) { later(call) { [self] in ["hosts": try $0.forgetHost(try hostOf(call))] } }

	@objc func loadPrefs(_ call: CAPPluginCall) {
		later(call) { pines in
			var out: [String: Any] = ["hosts": pines.hosts]
			if let text = pines.prefs, let prefs = try? JSONSerialization.jsonObject(with: Data(text.utf8)) as? [String: Any] { out["prefs"] = prefs }
			if let use = pines.inUse { out["use"] = use }
			// The names paired computers gave, which the page shows in place of their machine ids.
			let names = pines.names
			if !names.isEmpty { out["names"] = names }
			return out
		}
	}

	@objc func savePrefs(_ call: CAPPluginCall) {
		guard let prefs = call.options["prefs"], JSONSerialization.isValidJSONObject(prefs), prefs is [AnyHashable: Any],
		      let data = try? JSONSerialization.data(withJSONObject: prefs) else { return call.reject("No preferences given.") }
		later(call) { $0.prefs = String(decoding: data, as: UTF8.self); return nil }
	}

	@objc func openExternal(_ call: CAPPluginCall) {
		let url = call.getString("url") ?? ""
		guard outside(url), let address = URL(string: url) else { return call.reject("Only an address of the web (http or https) opens outside the app.") }
		openOutside(address)
		call.resolve()
	}

	@objc func share(_ call: CAPPluginCall) {
		let text = call.getString("text").flatMap { $0.isEmpty ? nil : $0 }
		let urlString = call.getString("url").flatMap { $0.isEmpty ? nil : $0 }
		var shareURL: URL?
		if let urlString {
			guard outside(urlString), let parsed = URL(string: urlString) else {
				return call.reject("Only an address of the web (http or https) can be shared as a link.")
			}
			shareURL = parsed
		}
		let rawFiles = (call.options["files"] as? [[String: Any]]) ?? []
		if rawFiles.count > 10 {
			return call.reject("At most 10 files can be shared at once.")
		}
		let anchorObj = call.options["anchor"] as? [String: Any]
		let anchorRect: CGRect? = {
			guard let a = anchorObj,
			      let x = (a["x"] as? NSNumber)?.doubleValue,
			      let y = (a["y"] as? NSNumber)?.doubleValue,
			      let w = (a["width"] as? NSNumber)?.doubleValue,
			      let h = (a["height"] as? NSNumber)?.doubleValue,
			      x.isFinite, y.isFinite, w.isFinite, h.isFinite else { return nil }
			return CGRect(x: x, y: y, width: max(0, w), height: max(0, h))
		}()

		var tempDir: URL?
		var fileURLs: [URL] = []
		if !rawFiles.isEmpty {
			let dir = FileManager.default.temporaryDirectory.appendingPathComponent("pine-share-\(UUID().uuidString)", isDirectory: true)
			do {
				try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
				tempDir = dir
				var usedNames = Set<String>()
				var totalBytes = 0
				for item in rawFiles {
					guard let b64 = item["base64"] as? String, let data = Data(base64Encoded: b64) else {
						throw NSError(domain: "PineShare", code: 1, userInfo: [NSLocalizedDescriptionKey: "Invalid shared file."])
					}
					totalBytes += data.count
					if totalBytes > 50 * 1024 * 1024 {
						throw NSError(domain: "PineShare", code: 2, userInfo: [NSLocalizedDescriptionKey: "Shared files exceed the 50 MB limit."])
					}
					let rawName = (item["name"] as? String) ?? ""
					let fileName = Self.uniqueShareName(Self.cleanShareName(rawName), used: &usedNames)
					let fileURL = dir.appendingPathComponent(fileName)
					try data.write(to: fileURL, options: .atomic)
					fileURLs.append(fileURL)
				}
			} catch {
				if let dir = tempDir { try? FileManager.default.removeItem(at: dir) }
				return call.reject(error.localizedDescription)
			}
		}

		var items: [Any] = []
		if let text { items.append(text) }
		if let shareURL { items.append(shareURL) }
		items.append(contentsOf: fileURLs)
		guard !items.isEmpty else {
			if let dir = tempDir { try? FileManager.default.removeItem(at: dir) }
			return call.reject("Nothing to share.")
		}

		DispatchQueue.main.async {
			guard let presenter = self.bridge?.viewController else {
				if let dir = tempDir { try? FileManager.default.removeItem(at: dir) }
				return call.reject("Nothing to show the share sheet over.")
			}
			let sheet = UIActivityViewController(activityItems: items, applicationActivities: nil)
			// On an iPad the sheet is a popover: anchor to the triggering control when known, else centre.
			if let popover = sheet.popoverPresentationController {
				popover.sourceView = presenter.view
				if let rect = anchorRect, let webView = self.bridge?.webView {
					let converted = webView.convert(rect, to: presenter.view)
					let clamped = converted.intersection(presenter.view.bounds)
					popover.sourceRect = clamped.isNull || clamped.isEmpty
						? CGRect(x: presenter.view.bounds.midX, y: presenter.view.bounds.midY, width: 0, height: 0)
						: clamped
				} else {
					popover.sourceRect = CGRect(x: presenter.view.bounds.midX, y: presenter.view.bounds.midY, width: 0, height: 0)
				}
			}
			let dirToClean = tempDir
			var settled = false
			sheet.completionWithItemsHandler = { _, completed, _, _ in
				if let dirToClean { try? FileManager.default.removeItem(at: dirToClean) }
				if !settled {
					settled = true
					call.resolve(["completed": completed])
				}
			}
			presenter.present(sheet, animated: true) {
				// Fallback resolve only if completion handler never runs; normally completionWithItemsHandler settles it.
			}
		}
	}

	private static func cleanShareName(_ raw: String) -> String {
		let cleaned = raw.unicodeScalars.filter { $0.value >= 0x20 && $0.value != 0x7f }.map(String.init).joined().trimmingCharacters(in: .whitespacesAndNewlines)
		let last = cleaned.split { $0 == "/" || $0 == "\\" }.last.map(String.init) ?? ""
		let safe = last.replacingOccurrences(of: #"[:<>"|?*]"#, with: "_", options: .regularExpression).trimmingCharacters(in: .whitespacesAndNewlines)
		if safe.isEmpty || safe == "." || safe == ".." { return "shared-file" }
		return String(safe.prefix(200))
	}

	private static func uniqueShareName(_ base: String, used: inout Set<String>) -> String {
		if used.insert(base).inserted { return base }
		let ns = base as NSString
		let ext = ns.pathExtension
		let stem = ext.isEmpty ? base : ns.deletingPathExtension
		var n = 2
		while true {
			let candidate = ext.isEmpty ? "\(stem)-\(n)" : "\(stem)-\(n).\(ext)"
			if used.insert(candidate).inserted { return candidate }
			n += 1
		}
	}

	@objc func copy(_ call: CAPPluginCall) {
		let text = call.getString("text") ?? ""
		DispatchQueue.main.async {
			UIPasteboard.general.string = text
			call.resolve()
		}
	}

	private static let maxClipboardImage = 25 * 1024 * 1024
	private static let maxClipboardImageBase64 = ((maxClipboardImage + 2) / 3) * 4
	private static let pngHeader: [UInt8] = [0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A]

	@objc func copyImage(_ call: CAPPluginCall) {
		let encoded = (call.getString("base64") ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
		guard !encoded.isEmpty, encoded.count <= Self.maxClipboardImageBase64 else {
			return call.reject("not an image")
		}
		DispatchQueue.global(qos: .userInitiated).async {
			guard let data = Data(base64Encoded: encoded),
			      !data.isEmpty,
			      data.count <= Self.maxClipboardImage,
			      data.starts(with: Self.pngHeader),
			      UIImage(data: data) != nil else {
				return call.reject("not a valid image")
			}
			DispatchQueue.main.async {
				UIPasteboard.general.setData(data, forPasteboardType: UTType.png.identifier)
				call.resolve()
			}
		}
	}

	// The page's theme, reported by the bridge: a #rrggbb colour and a boolean, and nothing else is taken.
	@objc func systemBars(_ call: CAPPluginCall) {
		let colour = call.getString("color") ?? ""
		// A JSON boolean, not a number that would pass for one.
		guard let rgb = Self.rgb(colour), let flag = call.options["dark"] as? NSNumber, CFGetTypeID(flag) == CFBooleanGetTypeID() else {
			return call.reject("The system bars take a colour as #rrggbb and whether the theme is dark.")
		}
		DispatchQueue.main.async {
			(self.bridge?.viewController as? PineViewController)?.paint(rgb, dark: flag.boolValue)
			call.resolve()
		}
	}

	private static func rgb(_ text: String) -> UIColor? {
		guard text.count == 7, text.hasPrefix("#"), text.dropFirst().allSatisfy(\.isHexDigit), let n = UInt32(text.dropFirst(), radix: 16) else { return nil }
		return UIColor(red: CGFloat(n >> 16 & 0xff) / 255, green: CGFloat(n >> 8 & 0xff) / 255, blue: CGFloat(n & 0xff) / 255, alpha: 1)
	}

	// An iOS app is not left by itself: the owner goes home with the system's gesture.
	@objc func leave(_ call: CAPPluginCall) { call.resolve() }

	@objc func publicKey(_ call: CAPPluginCall) { later(call) { ["key": try $0.publicKey()] } }

	@objc func trustHostKey(_ call: CAPPluginCall) {
		let fingerprint = call.getString("fingerprint") ?? ""
		later(call) { [self] in try $0.trust(host: try hostOf(call), fingerprint: fingerprint); return nil }
	}

	@objc func forgetHostKey(_ call: CAPPluginCall) { later(call) { [self] in try $0.forgetKey(try hostOf(call)); return nil } }

	@objc func pushStatus(_ call: CAPPluginCall) {
		Task {
			let status = await buildPushStatus()
			call.resolve(status)
		}
	}

	@objc func pushRequestPermission(_ call: CAPPluginCall) {
		Task {
			let center = UNUserNotificationCenter.current()
			let granted = (try? await center.requestAuthorization(options: [.alert, .sound, .badge, .providesAppNotificationSettings])) ?? false
			if granted {
				PushSharedStore.isEnabled = true
				await MainActor.run {
					UIApplication.shared.registerForRemoteNotifications()
				}
			}
			let status = await buildPushStatus()
			call.resolve(status)
		}
	}

	@objc func pushConfigure(_ call: CAPPluginCall) {
		if let enabled = call.options["enabled"] as? Bool {
			PushSharedStore.isEnabled = enabled
			if enabled {
				DispatchQueue.main.async {
					UIApplication.shared.registerForRemoteNotifications()
				}
			}
		}
		if let live = call.options["liveActivities"] as? Bool {
			PushSharedStore.liveActivitiesEnabled = live
		}
		let machineId = (call.getString("machineId") ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
		let service = (call.getString("service") ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
		let hostPushKey = (call.getString("hostPushKey") ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
		if !machineId.isEmpty, !service.isEmpty, !hostPushKey.isEmpty {
			PushSharedStore.saveHostRoute(PushHostRoute(machineId: machineId, service: service, hostPushKey: hostPushKey))
		}
		Task {
			let status = await buildPushStatus()
			call.resolve(status)
		}
	}

	@objc func pushOpenSettings(_ call: CAPPluginCall) {
		DispatchQueue.main.async {
			if let url = URL(string: UIApplication.openNotificationSettingsURLString) {
				UIApplication.shared.open(url)
			}
			call.resolve()
		}
	}

	@objc func pushConsumeTap(_ call: CAPPluginCall) {
		if let tap = PinePushManager.shared.consumePendingTap() {
			call.resolve(["tap": tap])
		} else {
			call.resolve([:])
		}
	}

	@objc func pushClearAll(_ call: CAPPluginCall) {
		Task {
			let center = UNUserNotificationCenter.current()
			center.removeAllDeliveredNotifications()
			try? await center.setBadgeCount(0)
			call.resolve()
		}
	}

	@objc func voiceStart(_ call: CAPPluginCall) {
		let language = call.getString("language")
		Task { @MainActor [weak self] in
			guard let self else { return call.reject("The app is closing.") }
			self.wakeWord?.setPaused("dictating", paused: true)
			let v = self.voice ?? {
				let created = PineVoice { [weak self] event in
					if let type = event["type"] as? String {
						if type == "done" {
							self?.wakeWord?.setPaused("dictating", paused: false)
						} else if type == "ready" || type == "partial" || type == "model" {
							self?.wakeWord?.setPaused("dictating", paused: true)
						}
					}
					self?.notifyListeners("voice", data: event)
				}
				self.voice = created
				return created
			}()
			do {
				try await v.start(language: language)
				call.resolve()
			} catch {
				self.wakeWord?.setPaused("dictating", paused: false)
				call.reject(error.localizedDescription)
			}
		}
	}

	@objc func voiceStop(_ call: CAPPluginCall) {
		let cancel = call.getBool("cancel") ?? false
		Task { @MainActor [weak self] in
			self?.voice?.stop(cancel: cancel)
			if cancel {
				self?.wakeWord?.setPaused("dictating", paused: false)
			}
			call.resolve()
		}
	}

	@MainActor
	private func ensureSpeech() -> PineSpeech {
		if let existing = speech { return existing }
		let created = PineSpeech(neuralTts: neuralTts) { [weak self] event in
			if let type = event["type"] as? String {
				if type == "start" {
					self?.wakeWord?.setPaused("speaking", paused: true)
				} else if type == "done" || type == "remoteStop" {
					self?.wakeWord?.setPaused("speaking", paused: false)
				}
			}
			self?.notifyListeners("speech", data: event)
		}
		speech = created
		return created
	}

	@objc func speak(_ call: CAPPluginCall) {
		let text = call.getString("text") ?? ""
		let id = call.getString("id")
		let language = call.getString("language")
		let flush = call.getBool("flush") ?? false
		Task { @MainActor [weak self] in
			guard let self else { return call.reject("The app is closing.") }
			if !text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
				self.wakeWord?.setPaused("speaking", paused: true)
			}
			self.ensureSpeech().speak(text: text, id: id, language: language, flush: flush)
			call.resolve()
		}
	}

	@objc func speakStop(_ call: CAPPluginCall) {
		Task { @MainActor [weak self] in
			self?.speech?.stop()
			self?.wakeWord?.setPaused("speaking", paused: false)
			call.resolve()
		}
	}

	@objc func speechSession(_ call: CAPPluginCall) {
		let active = call.getBool("active") ?? false
		let title = call.getString("title")
		let subtitle = call.getString("subtitle")
		Task { @MainActor [weak self] in
			guard let self else { return call.reject("The app is closing.") }
			if active {
				let s = self.ensureSpeech()
				s.setSession(active: true, title: title, subtitle: subtitle)
				s.warmUpNeural()
			} else {
				self.speech?.setSession(active: false, title: title, subtitle: subtitle)
			}
			call.resolve()
		}
	}

	@objc func voiceModelsStatus(_ call: CAPPluginCall) {
		guard let models = voiceModels else { return call.reject("Voice models are not initialised.") }
		call.resolve(models.statusDict())
	}

	@objc func voiceModelSelect(_ call: CAPPluginCall) {
		guard let models = voiceModels else { return call.reject("Voice models are not initialised.") }
		let id = call.getString("id") ?? PineVoiceModels.systemId
		do {
			call.resolve(try models.select(id))
		} catch {
			call.reject(error.localizedDescription)
		}
	}

	@objc func voiceModelDownload(_ call: CAPPluginCall) {
		guard let models = voiceModels else { return call.reject("Voice models are not initialised.") }
		guard let id = call.getString("id") else { return call.reject("Missing voice pack id.") }
		do {
			call.resolve(try models.startDownload(id))
		} catch {
			call.reject(error.localizedDescription)
		}
	}

	@objc func voiceModelCancel(_ call: CAPPluginCall) {
		guard let models = voiceModels else { return call.reject("Voice models are not initialised.") }
		guard let id = call.getString("id") else { return call.reject("Missing voice pack id.") }
		call.resolve(models.cancelDownload(id))
	}

	@objc func voiceModelDelete(_ call: CAPPluginCall) {
		guard let models = voiceModels else { return call.reject("Voice models are not initialised.") }
		guard let id = call.getString("id") else { return call.reject("Missing voice pack id.") }
		Task { @MainActor [weak self] in
			self?.speech?.stop()
			let neural = self?.neuralTts
			await Task.detached(priority: .utility) {
				neural?.unload()
			}.value
			do {
				let status = try await Task.detached(priority: .utility) {
					try models.deletePack(id)
				}.value
				call.resolve(status)
			} catch {
				call.reject(error.localizedDescription)
			}
		}
	}

	@objc func wakeWordStatus(_ call: CAPPluginCall) {
		guard let wake = wakeWord else { return call.reject("Wake word is not initialised.") }
		call.resolve(wake.statusDict())
	}

	@objc func wakeWordSetEnabled(_ call: CAPPluginCall) {
		guard let wake = wakeWord else { return call.reject("Wake word is not initialised.") }
		let enabled = call.getBool("enabled") ?? false
		if !enabled {
			call.resolve(wake.setEnabled(false))
			return
		}
		Task {
			let granted = await AVAudioApplication.requestRecordPermission()
			guard granted else {
				call.reject("Pine may not use the microphone. Allow Microphone in Settings > Pine > Microphone, then try again.")
				return
			}
			call.resolve(wake.setEnabled(true))
		}
	}

	@objc func wakeWordSetPhrase(_ call: CAPPluginCall) {
		guard let wake = wakeWord else { return call.reject("Wake word is not initialised.") }
		call.resolve(wake.setPhrase(call.getString("phrase")))
	}

	@objc func wakeWordCancelDownload(_ call: CAPPluginCall) {
		guard let wake = wakeWord else { return call.reject("Wake word is not initialised.") }
		call.resolve(wake.cancelDownload())
	}

	@objc func wakeWordDeleteModel(_ call: CAPPluginCall) {
		guard let wake = wakeWord else { return call.reject("Wake word is not initialised.") }
		Task.detached(priority: .utility) {
			call.resolve(wake.deleteModel())
		}
	}

	private func buildPushStatus() async -> [String: Any] {
		let settings = await UNUserNotificationCenter.current().notificationSettings()
		let permission: String
		switch settings.authorizationStatus {
		case .authorized, .provisional, .ephemeral: permission = "granted"
		case .denied: permission = "denied"
		case .notDetermined: permission = "prompt"
		@unknown default: permission = "prompt"
		}
		let deviceId = (try? deviceKey?.deviceId()) ?? ""
		let pushKey = (try? PushSharedStore.publicKeyBase64Url()) ?? ""
		let liveSupported = ActivityAuthorizationInfo().areActivitiesEnabled
		var out: [String: Any] = [
			"supported": true,
			"platform": "ios",
			"permission": permission,
			"enabled": PushSharedStore.isEnabled,
			"liveActivities": PushSharedStore.liveActivitiesEnabled,
			"liveActivitiesSupported": liveSupported,
			"deviceId": deviceId,
			"pushKey": pushKey,
		]
		if let token = PushSharedStore.apnsToken { out["token"] = token }
		if let startToken = PushSharedStore.liveStartToken { out["liveStartToken"] = startToken }
		return out
	}
}

/**
 * Looking for computers that announce themselves on this network (`_pine._tcp`, the Pine app's
 * Bonjour record) with NWBrowser, their TXT records read by the core (`nearbyComputer`) and listed
 * once per machine id. A record is never trusted: only the owner's tap starts a pairing, which
 * checks the host key against the machine id. When iOS refuses the local network to the app, the
 * page is told so (`denied`), so that it can say where to allow it. A browser that failed is started
 * again while the page still asks, after a wait that doubles from one second to thirty.
 */
private final class NearbyBrowser: @unchecked Sendable {
	/** DNS-SD's "the system's policy refuses this" (dns_sd.h `kDNSServiceErr_PolicyDenied`): the local network is not allowed. */
	private static let policyDenied: DNSServiceErrorType = -65570

	private let queue = DispatchQueue(label: "pine.nearby")
	private let tell: ([String: Any]) -> Void
	private var browser: NWBrowser?
	/** Whether the page asks to look (kept while the app is in the back, where nothing is looked for). */
	private var wanted = false
	private var paused = false
	private var told: [NearbyComputer]?
	/**
	 * The TXT record last read for each service still found. While a computer changes its nonce the
	 * system reports the service without a record for a moment (its goodbye, then the new record): the
	 * computer stays listed with what was read before, instead of leaving the list and coming back.
	 */
	private var lastRead: [String: [String: String?]] = [:]
	private var toldDenied = false
	private var denied = false
	/** The wait before a browser that failed is started again; back to the first once one is ready. */
	private var wait = NearbyBrowser.firstWait
	private var again: DispatchWorkItem?
	private static let firstWait: TimeInterval = 1
	private static let longestWait: TimeInterval = 30

	init(_ tell: @escaping ([String: Any]) -> Void) {
		self.tell = tell
	}

	func start() {
		queue.async {
			self.wanted = true
			self.wait = Self.firstWait
			self.begin()
		}
	}
	func stop() { queue.async { self.wanted = false; self.end() } }
	func pause() { queue.async { self.paused = true; self.end() } }
	func resume() { queue.async { self.paused = false; if self.wanted { self.begin() } } }

	/** `retry`: a browser that failed is started again, and the page keeps what it was told meanwhile. */
	private func begin(retry: Bool = false) {
		guard !paused, browser == nil else { return }
		if !retry {
			told = nil
			lastRead = [:]
			denied = false
			say([])
		}
		let browser = NWBrowser(for: .bonjourWithTXTRecord(type: NEARBY_TYPE, domain: nil), using: NWParameters())
		browser.stateUpdateHandler = { [weak self, weak browser] state in
			guard let self, let browser, self.browser === browser else { return }
			switch state {
			case let .waiting(error), let .failed(error):
				if case let .dns(code) = error, code == Self.policyDenied {
					self.denied = true
					self.say([])
				}
				if case .failed = state {
					self.end()
					self.later()
				}
			case .ready:
				self.wait = Self.firstWait
				if self.denied {
					self.denied = false
					self.found(browser.browseResults)
				}
			default:
				break
			}
		}
		browser.browseResultsChangedHandler = { [weak self, weak browser] results, _ in
			guard let self, let browser, self.browser === browser else { return }
			self.found(results)
		}
		self.browser = browser
		browser.start(queue: queue)
	}

	/** Ends the browser, and a start again that waits. */
	private func end() {
		again?.cancel()
		again = nil
		browser?.cancel()
		browser = nil
	}

	/** Starts a browser again after `wait`, while the page still asks; the wait doubles up to `longestWait`. */
	private func later() {
		guard wanted else { return }
		let item = DispatchWorkItem { [weak self] in
			guard let self, self.wanted, self.browser == nil else { return }
			self.again = nil
			self.begin(retry: true)
		}
		again = item
		queue.asyncAfter(deadline: .now() + wait, execute: item)
		wait = min(wait * 2, Self.longestWait)
	}

	/** The whole list again from what the browser holds now; the page is told when it changed. */
	private func found(_ results: Set<NWBrowser.Result>) {
		let list = NearbyFound()
		// In a fixed order, so that the same services make the same list.
		var read: [String: [String: String?]] = [:]
		for (name, result) in results.map({ ("\($0.endpoint)|\($0.interfaces.map(\.name))", $0) }).sorted(by: { $0.0 < $1.0 }) {
			if case let .bonjour(record) = result.metadata, record.count > 0 {
				read[name] = record.dictionary.mapValues { Optional($0) }
			} else if let before = lastRead[name] {
				read[name] = before
			}
			guard let txt = read[name] else { continue }
			list.found(name, nearbyComputer(txt))
		}
		lastRead = read
		say(list.list)
	}

	private func say(_ computers: [NearbyComputer]) {
		if told == computers, toldDenied == denied { return }
		told = computers
		toldDenied = denied
		var event: [String: Any] = ["computers": computers.map(\.json)]
		if denied { event["denied"] = true }
		tell(event)
	}
}

/** What the core tells the page, as the plugin's events. */
private final class PageOut: Page, @unchecked Sendable {
	private weak var plugin: PinePlugin?

	init(_ plugin: PinePlugin) {
		self.plugin = plugin
	}

	func service(_ state: [String: Any]) { plugin?.notifyListeners("service", data: ["state": state]) }
	func events(_ batch: [Any]) { plugin?.notifyListeners("events", data: ["events": batch]) }
	func connection(_ up: Bool) { plugin?.notifyListeners("connection", data: ["connected": up]) }
}

/** The machines, the one in use and the page's preferences: the app's own defaults, not secret. */
struct DefaultsShelf: Shelf {
	private static let prefix = "pine."

	func get(_ name: String) -> String? { UserDefaults.standard.string(forKey: Self.prefix + name) }

	func set(_ name: String, _ value: String?) {
		if let value { UserDefaults.standard.set(value, forKey: Self.prefix + name) } else { UserDefaults.standard.removeObject(forKey: Self.prefix + name) }
	}
}
